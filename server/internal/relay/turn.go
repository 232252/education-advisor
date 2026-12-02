package relay

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"strings"
	"time"

	"education-advisor/server/internal/protocol"
	"github.com/pion/logging"
	"github.com/pion/turn/v3"
)

type TURNConfig struct {
	Enabled       bool
	ListenAddr    string
	PublicAddress string
	Realm         string
	SharedSecret  string
	RelayMinPort  uint16
	RelayMaxPort  uint16
	ExternalSTUN  []string
	ExternalTURN  []protocol.ICEServer
}

type EmbeddedTURN struct {
	server *turn.Server
	conn   net.PacketConn
	cfg    TURNConfig
}

func StartTURN(cfg TURNConfig) (*EmbeddedTURN, error) {
	if !cfg.Enabled {
		return nil, nil
	}
	if cfg.ListenAddr == "" {
		cfg.ListenAddr = ":3478"
	}
	if cfg.Realm == "" {
		cfg.Realm = "ea-remote"
	}
	if cfg.SharedSecret == "" {
		return nil, errors.New("TURN shared secret required")
	}
	if cfg.PublicAddress == "" {
		return nil, errors.New("TURN public address required")
	}
	conn, err := net.ListenPacket("udp", cfg.ListenAddr)
	if err != nil {
		return nil, err
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	relayIP := net.ParseIP(cfg.PublicAddress)
	if relayIP == nil {
		ips, err := net.LookupIP(cfg.PublicAddress)
		if err != nil || len(ips) == 0 {
			conn.Close()
			return nil, errors.New("invalid TURN public address")
		}
		relayIP = ips[0]
	}
	server, err := turn.NewServer(turn.ServerConfig{
		Realm:             cfg.Realm,
		AuthHandler:       turn.LongTermTURNRESTAuthHandler(cfg.SharedSecret, turnLogger{logger: logger}),
		PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: conn, RelayAddressGenerator: &turn.RelayAddressGeneratorPortRange{RelayAddress: relayIP, Address: "0.0.0.0", MinPort: cfg.RelayMinPort, MaxPort: cfg.RelayMaxPort}}},
		LoggerFactory:     loggingFactory{logger},
	})
	if err != nil {
		conn.Close()
		return nil, err
	}
	return &EmbeddedTURN{server: server, conn: conn, cfg: cfg}, nil
}

// Pion accepts a logging.LoggerFactory. This adapter discards allocation and
// authentication logs, which can include endpoint information.
type loggingFactory struct{ logger *slog.Logger }

func (f loggingFactory) NewLogger(name string) logging.LeveledLogger {
	return turnLogger{logger: f.logger}
}

type turnLogger struct{ logger *slog.Logger }

func (l turnLogger) Trace(string)          {}
func (l turnLogger) Tracef(string, ...any) {}
func (l turnLogger) Debug(string)          {}
func (l turnLogger) Debugf(string, ...any) {}
func (l turnLogger) Info(string)           {}
func (l turnLogger) Infof(string, ...any)  {}
func (l turnLogger) Warn(string)           {}
func (l turnLogger) Warnf(string, ...any)  {}
func (l turnLogger) Error(string)          { l.logger.Debug("TURN request rejected") }
func (l turnLogger) Errorf(string, ...any) { l.logger.Debug("TURN request rejected") }

func (t *EmbeddedTURN) Close() error {
	if t == nil {
		return nil
	}
	return t.server.Close()
}

func (t *EmbeddedTURN) ICEServers() []protocol.ICEServer {
	if t == nil {
		return nil
	}
	username, credential, err := turn.GenerateLongTermTURNRESTCredentials(t.cfg.SharedSecret, protocol.EncodeBytes(mustRandom(12)), time.Hour)
	if err != nil {
		return nil
	}
	host := t.cfg.PublicAddress
	if strings.Contains(host, ":") && net.ParseIP(host) == nil {
		host = strings.Trim(host, "[]")
	}
	urls := []string{fmt.Sprintf("turn:%s:3478?transport=udp", host), fmt.Sprintf("turn:%s:3478?transport=tcp", host)}
	// The embedded MVP listens on UDP. TCP URLs are advertised only when a
	// deployment explicitly adds an external TURN/TCP server.
	urls = urls[:1]
	servers := []protocol.ICEServer{{URLs: mustJSON(urls), Username: username, Credential: credential}}
	for _, stun := range t.cfg.ExternalSTUN {
		servers = append([]protocol.ICEServer{{URLs: mustJSON(stun)}}, servers...)
	}
	servers = append(servers, t.cfg.ExternalTURN...)
	return servers
}

func mustRandom(n int) []byte {
	b, err := protocol.RandomBytes(n)
	if err != nil {
		panic(err)
	}
	return b
}
