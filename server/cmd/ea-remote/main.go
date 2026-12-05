package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"education-advisor/server/internal/agent"
	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/relay"
	"github.com/pion/turn/v3"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: ea-remote <serve|agent>")
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "serve":
		err = runServe(os.Args[2:])
	case "agent":
		err = runAgent(os.Args[2:])
	case "version":
		fmt.Println("ea-remote 1")
	default:
		fmt.Fprintln(os.Stderr, "unknown command")
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func runServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	addr := fs.String("addr", "127.0.0.1:8080", "HTTP listen address")
	publicURL := fs.String("public-url", "", "public relay origin, for example https://remote.example.com")
	dataDir := fs.String("data-dir", "", "device registry directory (default user data directory)")
	cookieSecret := fs.String("cookie-secret-file", "", "file containing at least 32 bytes of cookie signing secret")
	tlsCert := fs.String("tls-cert", "", "optional TLS certificate")
	tlsKey := fs.String("tls-key", "", "optional TLS key")
	devHTTP := fs.Bool("dev-http", false, "allow plaintext HTTP only when -addr is loopback")
	turnEnabled := fs.Bool("turn", false, "enable embedded Pion TURN UDP listener")
	turnListen := fs.String("turn-listen", ":3478", "TURN UDP listen address")
	turnPublicIP := fs.String("turn-public-ip", "", "TURN advertised public IP (required with -turn; not the public URL hostname)")
	turnSecret := fs.String("turn-secret", "", "TURN REST shared secret (required with -turn)")
	turnPortMin := fs.Uint("turn-port-min", 49160, "minimum TURN relay port")
	turnPortMax := fs.Uint("turn-port-max", 49200, "maximum TURN relay port")
	var stun []string
	var externalTURN []string
	fs.Var(stringList{&stun}, "stun", "external STUN URL (repeatable)")
	fs.Var(stringList{&externalTURN}, "external-turn", "external TURN URL (repeatable; uses -turn-secret)")
	authUser := fs.String("auth-user", "", "require devices to log in as this account before registering")
	authPasswordFile := fs.String("auth-password-file", "", "file containing the account password (or EA_REMOTE_AUTH_PASSWORD)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *publicURL == "" {
		return errors.New("-public-url is required")
	}
	origin, err := protocol.NormalizeRelayURL(*publicURL)
	if err != nil {
		return err
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return errors.New("invalid public URL")
	}
	if *dataDir == "" {
		home, _ := os.UserHomeDir()
		*dataDir = filepath.Join(home, ".ea-remote", "relay")
	}
	key := make([]byte, 32)
	if *cookieSecret != "" {
		secret, err := os.ReadFile(*cookieSecret)
		if err != nil {
			return errors.New("cannot read cookie secret")
		}
		if len(strings.TrimSpace(string(secret))) < 32 {
			return errors.New("cookie secret must contain at least 32 bytes")
		}
		copy(key, []byte(strings.TrimSpace(string(secret))))
	} else {
		raw, err := protocol.RandomBytes(32)
		if err != nil {
			return err
		}
		copy(key, raw)
	}
	if *turnSecret == "" {
		*turnSecret = os.Getenv("EA_REMOTE_TURN_SECRET")
	}
	if os.Getenv("EA_REMOTE_DEV_HTTP") == "1" {
		*devHTTP = true
	}
	if (*tlsCert == "") != (*tlsKey == "") {
		return errors.New("both -tls-cert and -tls-key are required")
	}
	if *tlsCert == "" && !*devHTTP {
		return errors.New("plaintext HTTP requires -dev-http and a loopback -addr (or use -tls-cert/-tls-key)")
	}
	if *tlsCert == "" && !isLoopbackListenAddr(*addr) {
		return errors.New("-dev-http is restricted to loopback listeners")
	}
	if *turnEnabled && (*turnSecret == "" || *turnPublicIP == "") {
		return errors.New("-turn requires EA_REMOTE_TURN_SECRET (or -turn-secret) and -turn-public-ip")
	}
	if *turnPortMin == 0 || *turnPortMin > 65535 || *turnPortMax < *turnPortMin || *turnPortMax > 65535 {
		return errors.New("invalid TURN relay port range")
	}
	var external []protocol.ICEServer
	for _, raw := range externalTURN {
		if *turnSecret == "" {
			return errors.New("external TURN requires EA_REMOTE_TURN_SECRET or -turn-secret")
		}
		username, credential, err := externalCredential(*turnSecret)
		if err != nil {
			return err
		}
		external = append(external, protocol.ICEServer{URLs: mustJSON([]string{raw}), Username: username, Credential: credential})
	}
	turn, err := relay.StartTURN(relay.TURNConfig{Enabled: *turnEnabled, ListenAddr: *turnListen, PublicAddress: *turnPublicIP, Realm: "ea-remote", SharedSecret: *turnSecret, RelayMinPort: uint16(*turnPortMin), RelayMaxPort: uint16(*turnPortMax), ExternalSTUN: stun, ExternalTURN: external})
	if err != nil {
		return fmt.Errorf("start TURN: %w", err)
	}
	if turn != nil {
		defer turn.Close()
	}
	ice := func() []protocol.ICEServer {
		if turn != nil {
			return turn.ICEServers()
		}
		return external
	}
	accountUser, accountPassword, err := readAccountAuth(*authUser, *authPasswordFile)
	if err != nil {
		return err
	}
	r, err := relay.New(relay.Config{PublicURL: origin, DataDir: *dataDir, CookieKey: key, ICEProvider: ice, AuthUser: accountUser, AuthPassword: accountPassword})
	if err != nil {
		return err
	}
	defer r.Close()
	pairPage, pairScript := relay.Assets()
	srv := &http.Server{Addr: *addr, Handler: relay.NewServer(r, pairPage, pairScript).Handler(), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 120 * time.Second, MaxHeaderBytes: 32 << 10}
	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		return err
	}
	if *tlsCert != "" || *tlsKey != "" {
		cert, err := tls.LoadX509KeyPair(*tlsCert, *tlsKey)
		if err != nil {
			listener.Close()
			return errors.New("cannot load TLS certificate")
		}
		srv.TLSConfig = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
		listener = tls.NewListener(listener, srv.TLSConfig)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()
	slog.Info("remote relay listening", "addr", listener.Addr().String(), "accountLogin", accountUser != "")
	err = srv.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func runAgent(args []string) error {
	fs := flag.NewFlagSet("agent", flag.ContinueOnError)
	if err := fs.Parse(args); err != nil {
		return err
	}
	reader := bufio.NewReaderSize(os.Stdin, 64<<10)
	line, err := reader.ReadBytes('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return errors.New("cannot read agent configuration")
	}
	if len(line) > 64<<10 {
		return errors.New("agent configuration too large")
	}
	var cfg protocol.AgentConfig
	if err := json.Unmarshal(line, &cfg); err != nil {
		return errors.New("invalid agent configuration")
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	if os.Getenv("EA_REMOTE_AGENT_DEBUG") == "1" {
		logger = slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelDebug}))
	}
	a, err := agent.New(cfg, os.Stdout, logger)
	if err != nil {
		return errors.New("invalid agent configuration")
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	commandsDone := make(chan error, 1)
	go func() { commandsDone <- a.Commands(ctx, reader) }()
	runDone := make(chan error, 1)
	go func() { runDone <- a.Run(ctx) }()
	select {
	case err := <-commandsDone:
		cancel()
		<-runDone
		return err
	case err := <-runDone:
		cancel()
		return err
	case <-ctx.Done():
		cancel()
		return nil
	}
}

type stringList struct{ target *[]string }

func isLoopbackListenAddr(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (s stringList) String() string     { return strings.Join(*s.target, ",") }
func (s stringList) Set(v string) error { *s.target = append(*s.target, v); return nil }

// readAccountAuth 解析「必须登录才能用」的运维账号。账号与口令必须同时给出:
// 只填其一按配置错误处理——宁可启动失败,也不能悄悄变成谁都能用的开放中继。
// 口令优先从文件读(不进进程命令行),其次用环境变量;两者都不填即不启用登录。
func readAccountAuth(user, passwordFile string) (string, string, error) {
	user = strings.TrimSpace(user)
	if user == "" {
		user = strings.TrimSpace(os.Getenv("EA_REMOTE_AUTH_USER"))
	}
	password := ""
	if passwordFile != "" {
		raw, err := os.ReadFile(passwordFile)
		if err != nil {
			return "", "", errors.New("cannot read account password file")
		}
		password = strings.TrimSpace(string(raw))
	} else {
		password = os.Getenv("EA_REMOTE_AUTH_PASSWORD")
	}
	if (user == "") != (password == "") {
		return "", "", errors.New("account login needs both the account name and a password (-auth-user plus -auth-password-file, or EA_REMOTE_AUTH_USER plus EA_REMOTE_AUTH_PASSWORD)")
	}
	return user, password, nil
}

func externalCredential(secret string) (string, string, error) {
	return turn.GenerateLongTermTURNRESTCredentials(secret, fmt.Sprintf("%d:ea", time.Now().Add(time.Hour).Unix()), time.Hour)
}

func mustJSON(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
