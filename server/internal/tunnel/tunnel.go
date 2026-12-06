// Package tunnel implements the independent smux HTTP/WebSocket transport.
package tunnel

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/xtaci/smux"
)

const MaxStreamBytes = 256 << 20

// DefaultConfig is shared by Relay and Agent so smux limits cannot drift.
// MaxFrameSize is a wire-frame limit, not an HTTP upload limit; smux fragments
// larger HTTP bodies across multiple frames.
func DefaultConfig() *smux.Config {
	cfg := smux.DefaultConfig()
	cfg.Version = 2
	cfg.KeepAliveInterval = 20 * time.Second
	cfg.KeepAliveTimeout = 60 * time.Second
	cfg.MaxFrameSize = 32 << 10
	cfg.MaxReceiveBuffer = 4 << 20
	return cfg
}

type SessionProvider interface {
	OpenStream() (*smux.Stream, error)
}

type Transport struct {
	Provider SessionProvider
	Timeout  time.Duration
}

func (t *Transport) RoundTrip(req *http.Request) (*http.Response, error) {
	if t.Provider == nil {
		return nil, errors.New("tunnel unavailable")
	}
	stream, err := t.Provider.OpenStream()
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(req.Context(), func() { _ = stream.Close() })
	out := req.Clone(req.Context())
	out.RequestURI = ""
	out.URL.Scheme = "http"
	out.URL.Host = req.Host
	if out.URL.Host == "" {
		out.URL.Host = "remote-web"
	}
	ScrubRequest(out)
	if err := out.Write(stream); err != nil {
		stop()
		_ = stream.Close()
		return nil, fmt.Errorf("write tunnel request: %w", err)
	}
	if cw, ok := any(stream).(interface{ CloseWrite() error }); ok && !strings.EqualFold(out.Header.Get("Upgrade"), "websocket") {
		_ = cw.CloseWrite()
	}
	reader := bufio.NewReaderSize(stream, 32<<10)
	resp, err := http.ReadResponse(reader, out)
	if err != nil {
		stop()
		_ = stream.Close()
		return nil, fmt.Errorf("read tunnel response: %w", err)
	}
	resp.Body = &responseBody{ReadCloser: resp.Body, reader: reader, stream: stream, upgraded: resp.StatusCode == http.StatusSwitchingProtocols, stop: func() { stop(); _ = stream.Close() }}
	return resp, nil
}

type responseBody struct {
	io.ReadCloser
	reader   *bufio.Reader
	stream   *smux.Stream
	stop     func()
	once     sync.Once
	upgraded bool
}

func (b *responseBody) Read(p []byte) (int, error) {
	if b.upgraded {
		// http.ReadResponse does not install a dechunking body for 101. The
		// buffered reader owns the raw upgraded byte stream instead.
		return b.reader.Read(p)
	}
	return b.ReadCloser.Read(p)
}
func (b *responseBody) Write(p []byte) (int, error) { return b.stream.Write(p) }
func (b *responseBody) Close() error {
	b.once.Do(func() { b.stop(); _ = b.ReadCloser.Close() })
	return nil
}

var hopHeaders = []string{
	"Connection", "Proxy-Connection", "Keep-Alive", "Proxy-Authenticate",
	"Proxy-Authorization", "Te", "Trailer", "Transfer-Encoding", "Upgrade",
}

// ScrubRequest removes all visitor credentials and hop-by-hop headers. The
// Agent alone adds the loopback bridge token after crossing the tunnel.
// WebSocket Upgrade/Connection survive because they define the tunneled
// protocol rather than end-to-end credentials.
func ScrubRequest(req *http.Request) {
	upgrade := strings.EqualFold(req.Header.Get("Upgrade"), "websocket")
	connectionTokens := strings.Split(req.Header.Get("Connection"), ",")
	for _, h := range hopHeaders {
		if upgrade && (h == "Connection" || h == "Upgrade") {
			continue
		}
		req.Header.Del(h)
	}
	if upgrade {
		req.Header.Set("Connection", "Upgrade")
	} else {
		for _, h := range connectionTokens {
			req.Header.Del(strings.TrimSpace(h))
		}
		req.Header.Del("Connection")
	}
	req.Header.Del("Authorization")
	req.Header.Del("Cookie")
	req.Header.Del("X-Ea-Token")
	req.Header.Del("X-EA-Token")
	req.Header.Del("Forwarded")
	req.Header.Del("X-Forwarded-For")
	req.Header.Del("X-Forwarded-Host")
	req.Header.Del("X-Forwarded-Proto")
}

func DialGateway(stream *smux.Stream, bridgeToken, gatewayURL string) error {
	reader := bufio.NewReaderSize(stream, 32<<10)
	req, err := http.ReadRequest(reader)
	if err != nil {
		return fmt.Errorf("read gateway request: %w", err)
	}
	if req.ContentLength > MaxStreamBytes {
		return errors.New("request body too large")
	}
	if req.Body != nil {
		req.Body = &limitedBody{ReadCloser: req.Body, remaining: MaxStreamBytes}
	}
	u, err := url.Parse(gatewayURL)
	if err != nil || u.Host == "" {
		return errors.New("invalid gateway URL")
	}
	addr := u.Host
	if u.Port() == "" {
		switch u.Scheme {
		case "https":
			addr = net.JoinHostPort(u.Hostname(), "443")
		default:
			addr = net.JoinHostPort(u.Hostname(), "80")
		}
	}
	conn, err := net.DialTimeout("tcp", addr, 10*time.Second)
	if err != nil {
		return fmt.Errorf("connect gateway: %w", err)
	}
	if u.Scheme == "https" {
		tlsConn := tls.Client(conn, &tls.Config{MinVersion: tls.VersionTLS12, ServerName: u.Hostname()})
		if err := tlsConn.Handshake(); err != nil {
			conn.Close()
			return err
		}
		conn = tlsConn
	}
	out := req.Clone(req.Context())
	out.RequestURI = ""
	out.URL.Scheme = u.Scheme
	out.URL.Host = u.Host
	if out.URL.Path == "" {
		out.URL.Path = "/"
	}
	// Keep the original path/query and Content-Length intact.
	ScrubRequest(out)
	out.Header.Set("Authorization", "Bearer "+bridgeToken)
	out.Header.Set("X-EA-Surface", "remote-web")
	out.Header.Set("X-EA-Principal", "teacher")
	// The loopback gateway validates Host against its bind address. Preserve
	// Origin for its allow-list, but never forward the public relay Host.
	out.Host = u.Host
	upgrade := strings.EqualFold(req.Header.Get("Upgrade"), "websocket")
	out.Close = !upgrade
	if err := writeGatewayRequest(conn, out); err != nil {
		conn.Close()
		return fmt.Errorf("write gateway request: %w", err)
	}
	if strings.EqualFold(req.Header.Get("Upgrade"), "websocket") {
		go func() { _, _ = io.Copy(stream, conn); _ = stream.Close() }()
		_, _ = io.Copy(conn, io.MultiReader(reader, stream))
		return conn.Close()
	}
	_, _ = io.Copy(stream, conn)
	_ = conn.Close()
	return nil
}

// maxBufferedRequestBytes 以内的请求把请求头与正文攒成一次写出;更大的(上传)照旧边读边写。
const maxBufferedRequestBytes = 32 << 10

// writeGatewayRequest 把请求写给 loopback 网关。
//
// 小请求必须一次写完:网关读到请求头就可能应答并关闭连接,晚一步才到的正文留在内核
// 接收缓冲里。Windows 关闭这种连接时发的是 RST 而不是 FIN,已经发回来的响应会随之
// 被丢弃——Agent 这边读到 0 字节就报「连接被重置」,中继那头只能回 502
// 「device tunnel unavailable」。带正文的小请求(提交、导入)因此会偶发失败。
// 大请求的正文网关本来就要读完,不存在这个窗口。
func writeGatewayRequest(conn net.Conn, out *http.Request) error {
	if out.ContentLength < 0 || out.ContentLength > maxBufferedRequestBytes {
		return out.Write(conn)
	}
	var buf bytes.Buffer
	buf.Grow(int(out.ContentLength) + 1024)
	if err := out.Write(&buf); err != nil {
		return err
	}
	_, err := conn.Write(buf.Bytes())
	return err
}

// HandleConnection is the Agent-side accept loop. Read-ahead is avoided here
// intentionally: the request body remains attached to the smux stream.
func HandleConnection(session *smux.Session, bridgeToken, gatewayURL string) {
	HandleConnectionLogged(session, bridgeToken, gatewayURL, nil)
}

func HandleConnectionLogged(session *smux.Session, bridgeToken, gatewayURL string, logger *slog.Logger) {
	sem := make(chan struct{}, 128)
	for {
		stream, err := session.AcceptStream()
		if err != nil {
			if logger != nil {
				logger.Debug("tunnel AcceptStream ended", "error", err)
			}
			return
		}
		select {
		case sem <- struct{}{}:
		case <-session.CloseChan():
			_ = stream.Close()
			return
		}
		go func() {
			defer func() { <-sem }()
			defer stream.Close()
			if err := DialGateway(stream, bridgeToken, gatewayURL); err != nil && logger != nil {
				logger.Debug("tunnel gateway stream failed", "error", err)
			}
		}()
	}
}

type limitedBody struct {
	io.ReadCloser
	remaining int64
}

func (b *limitedBody) Read(p []byte) (int, error) {
	if b.remaining <= 0 {
		return 0, errors.New("request body exceeds tunnel limit")
	}
	if int64(len(p)) > b.remaining {
		p = p[:b.remaining]
	}
	n, err := b.ReadCloser.Read(p)
	b.remaining -= int64(n)
	return n, err
}
