package relay

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/tunnel"
	"education-advisor/server/internal/wsjson"
	"github.com/coder/websocket"
)

type Server struct {
	Relay      *Relay
	PairPage   []byte
	PairScript []byte
	log        *slog.Logger
	rateMu     sync.Mutex
	rates      map[string]*tokenBucket
}

func NewServer(r *Relay, pairPage, pairScript []byte) *Server {
	return &Server{Relay: r, PairPage: pairPage, PairScript: pairScript, log: slog.Default(), rates: map[string]*tokenBucket{}}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.health)
	mux.HandleFunc("GET /pair", s.pair)
	mux.HandleFunc("GET /pair.js", s.pairJS)
	mux.HandleFunc("POST /pair/claim", s.claim)
	mux.HandleFunc("GET /device", s.device)
	mux.HandleFunc("GET /device/tunnel", s.deviceTunnel)
	mux.HandleFunc("/app/{deviceId}", s.app)
	mux.HandleFunc("/app/{deviceId}/{rest...}", s.app)
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		if req.URL.Path == "/health" || req.URL.Path == "/pair" || req.URL.Path == "/pair.js" {
			mux.ServeHTTP(w, req)
			return
		}
		if !s.rate(req.RemoteAddr) {
			http.Error(w, "too many requests", http.StatusTooManyRequests)
			return
		}
		mux.ServeHTTP(w, req)
	})
}

func (s *Server) health(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, "{\"status\":\"ok\"}\n")
}

func (s *Server) pair(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	_, _ = w.Write(s.PairPage)
}
func (s *Server) pairJS(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	_, _ = w.Write(s.PairScript)
}

func (s *Server) claim(w http.ResponseWriter, req *http.Request) {
	if !s.checkOrigin(req) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	if req.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	req.Body = http.MaxBytesReader(w, req.Body, 16<<10)
	var in protocol.ClaimRequest
	dec := json.NewDecoder(req.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		http.Error(w, "invalid claim", http.StatusBadRequest)
		return
	}
	resp, sessionID, err := s.Relay.Claim(in.Code, in.Eph, time.Now())
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, ErrOffline) {
			status = http.StatusServiceUnavailable
		}
		http.Error(w, "claim rejected", status)
		return
	}
	http.SetCookie(w, s.Relay.SessionCookie(resp.DeviceID, resp.Epoch, sessionID))
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *Server) checkOrigin(req *http.Request) bool {
	origin := req.Header.Get("Origin")
	return origin != "" && s.Relay.OriginAllowed(origin)
}

func (s *Server) app(w http.ResponseWriter, req *http.Request) {
	deviceID := req.PathValue("deviceId")
	if deviceID == "" || strings.Contains(deviceID, "/") {
		http.NotFound(w, req)
		return
	}
	cookie, err := req.Cookie("ea-remote-session")
	if err != nil {
		http.Error(w, "session required", http.StatusUnauthorized)
		return
	}
	epoch, _, err := s.Relay.ParseSessionCookie(deviceID, cookie)
	if err != nil {
		http.Error(w, "session rejected", http.StatusUnauthorized)
		return
	}
	basePath := "/app/" + deviceID
	if req.URL.Path == basePath+"/ws" {
		s.visitor(w, req, deviceID, epoch)
		return
	}
	proxyHandler, err := s.Relay.AppHandler(deviceID)
	if err != nil {
		http.Error(w, "device unavailable", http.StatusServiceUnavailable)
		return
	}
	if err := s.Relay.AcquireVisitor(deviceID); err != nil {
		http.Error(w, "device busy", http.StatusTooManyRequests)
		return
	}
	defer s.Relay.ReleaseVisitor(deviceID)
	proxyAppRequest(w, req, deviceID, proxyHandler)
}

// stripAppPrefix converts a public /app/<deviceId>/... URL into the loopback
// gateway path. It clones the request, preserves RawPath/RawQuery, and maps the
// bare app mount and its trailing-slash form to "/".
func stripAppPrefix(req *http.Request, deviceID string) *http.Request {
	out := req.Clone(req.Context())
	prefix := "/app/" + deviceID
	switch {
	case out.URL.Path == prefix:
		out.URL.Path = "/"
	case strings.HasPrefix(out.URL.Path, prefix+"/"):
		out.URL.Path = strings.TrimPrefix(out.URL.Path, prefix)
	default:
		return out
	}
	if out.URL.RawPath != "" {
		switch {
		case out.URL.RawPath == prefix:
			out.URL.RawPath = ""
		case strings.HasPrefix(out.URL.RawPath, prefix+"/"):
			out.URL.RawPath = strings.TrimPrefix(out.URL.RawPath, prefix)
		default:
			out.URL.RawPath = ""
		}
	}
	if out.URL.RawPath != "" {
		decoded, err := url.PathUnescape(out.URL.RawPath)
		if err != nil || decoded != out.URL.Path {
			out.URL.RawPath = ""
		}
	}
	out.RequestURI = ""
	return out
}

func proxyAppRequest(w http.ResponseWriter, req *http.Request, deviceID string, handler http.Handler) {
	handler.ServeHTTP(w, stripAppPrefix(req, deviceID))
}

func (s *Server) visitor(w http.ResponseWriter, req *http.Request, deviceID string, epoch uint64) {
	if !s.checkOrigin(req) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	_, sessionID, _ := s.Relay.ParseSessionCookie(deviceID, mustCookie(req, "ea-remote-session"))
	conn, err := websocket.Accept(w, req, &websocket.AcceptOptions{OriginPatterns: []string{s.Relay.cfg.AllowedOrigin}, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	conn.SetReadLimit(protocol.MaxSecureFrameBytes)
	ctx := context.Background()
	ctrl := &controlConnection{send: func(ctx context.Context, v any) error { return wsjson.WriteJSON(ctx, conn, v) }, close: func() { _ = conn.Close(websocket.StatusPolicyViolation, "controller replaced") }}
	if err := s.Relay.BindController(deviceID, epoch, sessionID, ctrl); err != nil {
		_ = conn.Close(websocket.StatusPolicyViolation, "epoch rejected")
		return
	}
	s.Relay.ControllerClaimed(deviceID)
	defer func() {
		_ = conn.Close(websocket.StatusNormalClosure, "")
		s.Relay.UnbindController(deviceID, epoch, ctrl)
	}()
	heartbeat := time.NewTicker(s.Relay.cfg.Heartbeat)
	defer heartbeat.Stop()
	deadline := time.NewTimer(s.Relay.cfg.Heartbeat * 3)
	defer deadline.Stop()
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		if !deadline.Stop() {
			select {
			case <-deadline.C:
			default:
			}
		}
		deadline.Reset(s.Relay.cfg.Heartbeat * 3)
		if typ != websocket.MessageText {
			_ = conn.Close(websocket.StatusUnsupportedData, "text required")
			return
		}
		if err := s.Relay.RouteSecure(deviceID, epoch, data, true); err != nil {
			_ = conn.Close(websocket.StatusPolicyViolation, "routing rejected")
			return
		}
		select {
		case <-heartbeat.C:
			if err := conn.Ping(ctx); err != nil {
				return
			}
		default:
		}
	}
}

func mustCookie(req *http.Request, name string) *http.Cookie { c, _ := req.Cookie(name); return c }

func (s *Server) device(w http.ResponseWriter, req *http.Request) {
	if origin := req.Header.Get("Origin"); origin != "" && !s.Relay.OriginAllowed(origin) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	conn, err := websocket.Accept(w, req, &websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	conn.SetReadLimit(protocol.MaxControlBytes)
	ctx := context.Background()
	nonce, err := s.Relay.NewChallenge()
	if err != nil {
		conn.CloseNow()
		return
	}
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "challenge", Nonce: nonce}); err != nil {
		conn.CloseNow()
		return
	}
	var reg protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &reg); err != nil || reg.Type != "register" {
		_ = conn.Close(websocket.StatusPolicyViolation, "registration required")
		return
	}
	allowRelay := true
	if reg.AllowRelay != nil {
		allowRelay = *reg.AllowRelay
	}
	rec, ticket, err := s.Relay.Register(reg.PublicKey, reg.Proof, nonce, reg.DeviceName, allowRelay)
	if err != nil {
		_ = conn.Close(websocket.StatusPolicyViolation, "registration rejected")
		return
	}
	ctrl := &controlConnection{send: func(ctx context.Context, v any) error { return wsjson.WriteJSON(ctx, conn, v) }, close: func() { _ = conn.Close(websocket.StatusPolicyViolation, "device connection replaced") }}
	if err := s.Relay.AttachControl(rec.DeviceID, ctrl); err != nil {
		conn.CloseNow()
		return
	}
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "registered", DeviceID: rec.DeviceID, TunnelTicket: ticket, HeartbeatMS: int(s.Relay.cfg.Heartbeat.Milliseconds())}); err != nil {
		s.Relay.DetachControl(rec.DeviceID, ctrl)
		return
	}
	defer s.Relay.DetachControl(rec.DeviceID, ctrl)
	go s.deviceHeartbeat(ctx, conn)
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		if typ != websocket.MessageText {
			continue
		}
		var msg protocol.ControlMessage
		if err := json.Unmarshal(data, &msg); err != nil {
			continue
		}
		if msg.Type == "" {
			var frame protocol.SecureFrame
			if err := json.Unmarshal(data, &frame); err != nil {
				continue
			}
			if err := s.Relay.RouteSecure(rec.DeviceID, frame.Epoch, data, false); err != nil {
				continue
			}
			continue
		}
		switch msg.Type {
		case "pairing.create":
			if msg.RequestID == "" || len(msg.Payload) == 0 {
				_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "error", Code: "invalid_pairing", Message: "invalid pairing request"})
				continue
			}
			var payload protocol.RemotePairingPayload
			if err := json.Unmarshal(msg.Payload, &payload); err != nil {
				_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "error", Code: "invalid_pairing", Message: "invalid pairing request"})
				continue
			}
			if err := s.Relay.CreatePairing(rec.DeviceID, payload, time.Now()); err != nil {
				_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "error", Code: "pairing_rejected", Message: "pairing rejected"})
				continue
			}
			_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "pairing.created", RequestID: msg.RequestID, Payload: msg.Payload, ExpiresAt: payload.Expires})
		case "revoke":
			s.Relay.Revoke(rec.DeviceID, "owner")
		case "shutdown":
			s.Relay.Revoke(rec.DeviceID, "owner")
			_ = conn.Close(websocket.StatusNormalClosure, "shutdown")
			return
		case "pong":
		default:
			_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "error", Code: "unsupported", Message: "unsupported control message"})
		}
	}
}

func (s *Server) deviceHeartbeat(ctx context.Context, conn *websocket.Conn) {
	t := time.NewTicker(s.Relay.cfg.Heartbeat)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if err := conn.Ping(ctx); err != nil {
				_ = conn.Close(websocket.StatusPolicyViolation, "heartbeat timeout")
				return
			}
		}
	}
}

func (s *Server) deviceTunnel(w http.ResponseWriter, req *http.Request) {
	if origin := req.Header.Get("Origin"); origin != "" && !s.Relay.OriginAllowed(origin) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	auth := req.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		http.Error(w, "tunnel authentication required", http.StatusUnauthorized)
		return
	}
	conn, err := websocket.Accept(w, req, &websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	netConn := websocket.NetConn(context.Background(), conn, websocket.MessageBinary)
	session, err := newSmuxServer(netConn)
	if err != nil {
		netConn.Close()
		return
	}
	// Resolve device from the one-time ticket only after the authenticated
	// upgrade; tickets are never placed in URLs.
	deviceID, err := s.Relay.BindTunnelTicket(strings.TrimSpace(strings.TrimPrefix(auth, "Bearer ")), session)
	if err != nil {
		s.log.Warn("device tunnel bind failed", "error", err)
		_ = session.Close()
		return
	}
	s.log.Debug("device tunnel bound", "deviceId", deviceID)
	defer func() {
		_ = session.Close()
		s.Relay.DetachTunnel(deviceID, session)
		s.log.Debug("device tunnel detached", "deviceId", deviceID)
	}()
	<-session.CloseChan()
}

func newAppProxy(transport http.RoundTripper, metadata func(*http.Request)) http.Handler {
	proxy := &httputil.ReverseProxy{
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Set("Cache-Control", "no-store")
			return nil
		},
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "http"
			pr.Out.URL.Host = pr.In.Host
			pr.Out.Host = pr.In.Host
			tunnel.ScrubRequest(pr.Out)
			pr.Out.Header.Set("Accept-Encoding", "identity")
			if metadata != nil {
				metadata(pr.Out)
			}
			// The reverse proxy is the TLS trust boundary; do not propagate
			// forwarding headers that could bypass loopback gateway checks.
			pr.Out.Header.Del("X-EA-Relay-Origin")
		},
		Transport:     transport,
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, req *http.Request, err error) {
			http.Error(w, "device tunnel unavailable", http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		proxy.ServeHTTP(w, req)
	})
}

func (s *Server) clientIP(remote string) string {
	h, _, err := net.SplitHostPort(remote)
	if err == nil {
		return h
	}
	return remote
}
func (s *Server) rate(remote string) bool {
	key := s.clientIP(remote)
	now := time.Now()
	s.rateMu.Lock()
	defer s.rateMu.Unlock()
	if len(s.rates) > 4096 {
		for key, bucket := range s.rates {
			if now.Sub(bucket.last) > time.Minute {
				delete(s.rates, key)
			}
		}
	}
	b := s.rates[key]
	if b == nil {
		b = &tokenBucket{tokens: 40, last: now}
		s.rates[key] = b
	}
	if now.Sub(b.last) > time.Minute {
		b.tokens = 40
		b.last = now
	}
	if b.tokens <= 0 {
		return false
	}
	b.tokens--
	return true
}

type tokenBucket struct {
	tokens int
	last   time.Time
}
