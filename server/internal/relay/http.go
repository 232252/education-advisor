package relay

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"slices"
	"strconv"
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
	// 实验申请页:与配对页一样由中继提供、免登录,靠一次性申请码授权。
	ApplyPage   []byte
	ApplyScript []byte
	ApplyStyle  []byte
	// 恢复页:没带有效会话的页面导航回落到这里,手机凭「记住这台手机」的凭据自动重新建立会话。
	ResumePage   []byte
	ResumeScript []byte
	// EntryScript / EntryStyle 是配对页与恢复页共用的脚本(签名验证、编解码)与样式。
	EntryScript []byte
	EntryStyle  []byte
	log         *slog.Logger
	rateMu      sync.Mutex
	rates       map[string]*tokenBucket
}

// entryPageCSP 是中继自己提供的入口页(配对页、申请页、恢复页)的 CSP:脚本与样式只许同源。
const entryPageCSP = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

// 手机 ↔ 中继控制通道的关闭码(4000–4999 是应用自定义区间)。手机端(remote-transport.ts)按它
// 决定「跳到恢复页自动重连」还是「停下来等人点」。
const (
	closeReplaced      = 4001 // 被新的控制者替换:不自动重连,否则两台手机会互相挤
	closeOwner         = 4002 // 电脑端主动断开:恢复页给「重新连接」按钮,不自动
	closeKeyRevoked    = 4003 // 访问钥匙作废
	closeDeviceOffline = 4004 // 电脑掉线:自动恢复
	closeSessionEnded  = 4005 // 会话已失效(过期或被替换之后才连上来)
)

func closeCodeFor(reason string) websocket.StatusCode {
	switch reason {
	case ReasonOwner:
		return closeOwner
	case ReasonKeyRevoked:
		return closeKeyRevoked
	case ReasonDeviceOffline:
		return closeDeviceOffline
	case ReasonExpired:
		return closeSessionEnded
	}
	return closeReplaced
}

func NewServer(r *Relay, pairPage, pairScript []byte) *Server {
	page, script, style := ApplyAssets()
	resumePage, resumeScript := ResumeAssets()
	entryScript, entryStyle := EntryAssets()
	return &Server{Relay: r, PairPage: pairPage, PairScript: pairScript, ApplyPage: page, ApplyScript: script, ApplyStyle: style, ResumePage: resumePage, ResumeScript: resumeScript, EntryScript: entryScript, EntryStyle: entryStyle, log: slog.Default(), rates: map[string]*tokenBucket{}}
}

// entryPage 以入口页的口径写出一段静态内容(禁缓存在外层统一设置)。
func (s *Server) entryPage(w http.ResponseWriter, contentType string, body []byte, html bool) {
	w.Header().Set("Content-Type", contentType)
	if html {
		w.Header().Set("Content-Security-Policy", entryPageCSP)
	}
	_, _ = w.Write(body)
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.health)
	mux.HandleFunc("GET /pair", s.pair)
	mux.HandleFunc("GET /remote-entry.js", func(w http.ResponseWriter, req *http.Request) {
		s.entryPage(w, "text/javascript; charset=utf-8", s.EntryScript, false)
	})
	mux.HandleFunc("GET /entry.css", func(w http.ResponseWriter, req *http.Request) {
		s.entryPage(w, "text/css; charset=utf-8", s.EntryStyle, false)
	})
	mux.HandleFunc("GET /pair.js", s.pairJS)
	mux.HandleFunc("POST /pair/claim", s.claim)
	mux.HandleFunc("POST /auth/login", s.login)
	mux.HandleFunc("GET /resume", s.resumeStatic)
	mux.HandleFunc("GET /resume.js", func(w http.ResponseWriter, req *http.Request) {
		s.entryPage(w, "text/javascript; charset=utf-8", s.ResumeScript, false)
	})
	mux.HandleFunc("GET /apply", s.applyPage)
	mux.HandleFunc("GET /apply.js", s.applyJS)
	mux.HandleFunc("GET /apply.css", s.applyCSS)
	mux.HandleFunc("POST /apply/catalog", s.applyCatalog)
	mux.HandleFunc("POST /apply/submit", s.applySubmit)
	mux.HandleFunc("GET /device", s.device)
	mux.HandleFunc("GET /device/tunnel", s.deviceTunnel)
	mux.HandleFunc("/app/{deviceId}", s.app)
	mux.HandleFunc("/app/{deviceId}/{rest...}", s.app)
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		// 静态入口页不受来源限流;配对声明、登录、申请提交等未配对入口照旧限流。
		switch req.URL.Path {
		case "/health", "/pair", "/pair.js", "/remote-entry.js", "/entry.css", "/resume", "/resume.js", "/apply", "/apply.js", "/apply.css":
			mux.ServeHTTP(w, req)
			return
		}
		if !s.pairedAppRequest(req) && !s.rememberedAppRequest(req) && !s.rate(req.RemoteAddr) {
			http.Error(w, "too many requests", http.StatusTooManyRequests)
			return
		}
		mux.ServeHTTP(w, req)
	})
}

// rememberedAppRequest 报告 req 是否带着这台设备「记住的手机」的凭据。带它的请求不受未配对限流:
// 手机等电脑上线时每隔几秒试一次恢复,而线上经反代后所有手机是同一个来源地址。
// 凭据是 256 位随机数,猜不出来;伪造的买不到豁免(这里查的是登记过的散列)。
func (s *Server) rememberedAppRequest(req *http.Request) bool {
	rest, ok := strings.CutPrefix(req.URL.Path, "/app/")
	if !ok {
		return false
	}
	deviceID, _, _ := strings.Cut(rest, "/")
	if deviceID == "" {
		return false
	}
	cookie, err := req.Cookie("ea-remote-remember")
	if err != nil {
		return false
	}
	return s.Relay.Remembers(deviceID, cookie.Value)
}

// pairedAppRequest reports whether req addresses /app/<deviceId>/… with a session cookie
// that is valid for that device. The per-address limiter protects the endpoints that are
// reachable before pairing (claims, tunnel upgrades). Applying it to paired traffic broke
// every page load: one app load is 46+ requests, and behind a reverse proxy all clients
// share the proxy's address. A paired controller is authorized by the session itself.
func (s *Server) pairedAppRequest(req *http.Request) bool {
	rest, ok := strings.CutPrefix(req.URL.Path, "/app/")
	if !ok {
		return false
	}
	deviceID, _, _ := strings.Cut(rest, "/")
	if deviceID == "" {
		return false
	}
	cookie, err := req.Cookie("ea-remote-session")
	if err != nil {
		return false
	}
	_, _, err = s.Relay.ParseSessionCookie(deviceID, cookie)
	return err == nil
}

func (s *Server) health(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	// 桌面端据 auth 决定要不要先登录:auth=required 表示设备注册必须带账号 token。
	// accessKey 表示中继支持访问钥匙;旧中继上桌面端会提示「中继版本过旧」。
	auth := "off"
	if s.Relay.Auth().Enabled() {
		auth = "required"
	}
	_, _ = fmt.Fprintf(w, "{\"status\":\"ok\",\"auth\":%q,\"accessKey\":true}\n", auth)
}

func (s *Server) pair(w http.ResponseWriter, req *http.Request) {
	s.entryPage(w, "text/html; charset=utf-8", s.PairPage, true)
}
func (s *Server) pairJS(w http.ResponseWriter, req *http.Request) {
	s.entryPage(w, "text/javascript; charset=utf-8", s.PairScript, false)
}
func (s *Server) resumeStatic(w http.ResponseWriter, req *http.Request) {
	s.entryPage(w, "text/html; charset=utf-8", s.ResumePage, true)
}

// claimBodyLimit 限制配对 / 恢复请求体的大小:里面只有一串码和一把公钥。
const claimBodyLimit = 16 << 10

func decodeClaim(w http.ResponseWriter, req *http.Request, label string) (protocol.ClaimRequest, bool) {
	req.Body = http.MaxBytesReader(w, req.Body, claimBodyLimit)
	var in protocol.ClaimRequest
	dec := json.NewDecoder(req.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		http.Error(w, label, http.StatusBadRequest)
		return in, false
	}
	return in, true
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
	in, ok := decodeClaim(w, req, "invalid claim")
	if !ok {
		return
	}
	out, err := s.Relay.ClaimWithKey(in.Code, in.Eph, time.Now())
	if err != nil {
		status := http.StatusBadRequest
		switch {
		case errors.Is(err, ErrOffline):
			status = http.StatusServiceUnavailable
		case errors.Is(err, ErrBusy):
			status = http.StatusConflict
		}
		http.Error(w, "claim rejected", status)
		return
	}
	http.SetCookie(w, s.Relay.SessionCookie(out.Response.DeviceID, out.Response.Epoch, out.SessionID))
	// 扫的是访问钥匙:给这台手机发「记住」凭据(HttpOnly,脚本读不到),以后断线凭它自动恢复。
	if out.RememberToken != "" {
		http.SetCookie(w, s.Relay.RememberCookie(out.Response.DeviceID, out.RememberToken))
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out.Response)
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
	basePath := "/app/" + deviceID
	// 恢复接口不要会话:它的用处就是在会话没了之后重新建立一个。凭据是「记住的手机」Cookie。
	if req.URL.Path == basePath+"/resume" {
		s.resume(w, req, deviceID)
		return
	}
	cookie, err := req.Cookie("ea-remote-session")
	if err != nil {
		s.rejectApp(w, req, "session required")
		return
	}
	epoch, _, err := s.Relay.ParseSessionCookie(deviceID, cookie)
	if err != nil {
		s.rejectApp(w, req, "session rejected")
		return
	}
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

// rejectApp 处理没带有效会话的 /app/ 请求。接口请求与 WebSocket 升级照旧 401;页面导航
// (地址栏、书签、历史)改给恢复页——否则手机上只有一行「session required」,看起来只能重扫。
func (s *Server) rejectApp(w http.ResponseWriter, req *http.Request, message string) {
	if isPageNavigation(req) {
		s.resumeStatic(w, req)
		return
	}
	http.Error(w, message, http.StatusUnauthorized)
}

// isPageNavigation 判断 req 是不是浏览器在打开一个页面。优先看 Sec-Fetch-Dest(现代浏览器都带);
// 没有这个头的客户端(老浏览器、curl)只看 Accept 里有没有 text/html。
func isPageNavigation(req *http.Request) bool {
	if req.Method != http.MethodGet {
		return false
	}
	switch dest := req.Header.Get("Sec-Fetch-Dest"); dest {
	case "document":
		return true
	case "":
		return strings.Contains(req.Header.Get("Accept"), "text/html")
	default:
		return false
	}
}

// resume 让「记住的手机」重新建立会话。不抢座:另一台手机的控制通道还连着时回 409。
// 成功时发新的会话 Cookie,并给「记住」凭据续期。
func (s *Server) resume(w http.ResponseWriter, req *http.Request, deviceID string) {
	if !s.checkOrigin(req) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	if req.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	in, ok := decodeClaim(w, req, "invalid resume")
	if !ok {
		return
	}
	token := ""
	if cookie, err := req.Cookie("ea-remote-remember"); err == nil {
		token = cookie.Value
	}
	resp, sessionID, err := s.Relay.Resume(deviceID, token, in.Eph, time.Now())
	if err != nil {
		status, message := http.StatusBadGateway, "resume failed"
		switch {
		case errors.Is(err, ErrNotFound):
			status, message = http.StatusNotFound, "device not found"
		case errors.Is(err, ErrOffline):
			status, message = http.StatusServiceUnavailable, "device offline"
		case errors.Is(err, ErrBusy):
			status, message = http.StatusConflict, "controller busy"
		case errors.Is(err, ErrInvalid):
			status, message = http.StatusUnauthorized, "remember rejected"
		}
		http.Error(w, message, status)
		return
	}
	http.SetCookie(w, s.Relay.SessionCookie(deviceID, resp.Epoch, sessionID))
	if token != "" {
		http.SetCookie(w, s.Relay.RememberCookie(deviceID, token))
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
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
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// 被中继关闭时带上原因对应的状态码:手机端据此决定自动恢复还是停下来等人点。
	ctrl := &controlConnection{
		send:      func(ctx context.Context, v any) error { return wsjson.WriteJSON(ctx, conn, v) },
		close:     func() { _ = conn.Close(websocket.StatusPolicyViolation, "controller replaced") },
		closeWith: func(reason string) { _ = conn.Close(closeCodeFor(reason), reason) },
	}
	if err := s.Relay.BindController(deviceID, epoch, sessionID, ctrl); err != nil {
		// app() 校验过会话,到这里又不成立:两次之间会话没了(被替换、过期)。手机端去恢复页。
		_ = conn.Close(closeSessionEnded, "session ended")
		return
	}
	s.Relay.ControllerClaimed(deviceID)
	defer func() {
		_ = conn.Close(websocket.StatusNormalClosure, "")
		s.Relay.UnbindController(deviceID, epoch, ctrl)
	}()
	// 心跳在独立 goroutine 里跑(见 wsjson.Heartbeat),手机不回 pong 时由它关闭连接;
	// 下面的读循环只管读。以前 ping 与 Read 在同一个循环里:路由完心跳到期后的第一帧
	// 就停在 Ping 里,之后手机发来的帧再也不读。
	go func() { _ = wsjson.Heartbeat(ctx, conn, s.Relay.cfg.Heartbeat) }()
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		if typ != websocket.MessageText {
			_ = conn.Close(websocket.StatusUnsupportedData, "text required")
			return
		}
		if err := s.Relay.RouteSecure(deviceID, epoch, data, true); err != nil {
			_ = conn.Close(websocket.StatusPolicyViolation, "routing rejected")
			return
		}
	}
}

func mustCookie(req *http.Request, name string) *http.Cookie { c, _ := req.Cookie(name); return c }

func (s *Server) device(w http.ResponseWriter, req *http.Request) {
	if origin := req.Header.Get("Origin"); origin != "" && !s.Relay.OriginAllowed(origin) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	// 必须登录才能用:开启了账号登录的中继,设备注册要先带有效的登录 token。
	// 手机端不经这里——它由一次性二维码授权。
	if auth := s.Relay.Auth(); auth.Enabled() {
		token := strings.TrimSpace(strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer "))
		if !auth.Verify(token, time.Now()) {
			http.Error(w, "account login required", http.StatusUnauthorized)
			return
		}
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
	// 旧版桌面端(不申报 access-key 能力)一注册,中继就清掉这台设备的访问钥匙:
	// 降级之后不能留着一把永久有效的钥匙。支持钥匙的 Agent 随后用 key.register 重新登记。
	if !slices.Contains(reg.Features, protocol.FeatureAccessKey) {
		s.Relay.ClearKey(rec.DeviceID)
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
		case "apply.create":
			// 实验申请一次性链接:中继生成申请码,Agent 只负责转发载荷。
			if msg.RequestID == "" {
				_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "error", Code: "invalid_apply", Message: "invalid apply request"})
				continue
			}
			applyPayload, err := s.Relay.CreateApply(rec.DeviceID, time.Now())
			if err != nil {
				_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "error", Code: "apply_rejected", Message: "apply request rejected"})
				continue
			}
			_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "apply.created", RequestID: msg.RequestID, Payload: mustJSON(applyPayload), ExpiresAt: applyPayload.Expires})
		case "key.register":
			// 访问钥匙登记:Agent 每次注册后都会重新登记一遍(中继重启后靠它恢复)。
			var payload protocol.RemotePairingPayload
			if msg.RequestID == "" || len(msg.Payload) == 0 || json.Unmarshal(msg.Payload, &payload) != nil {
				_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "error", RequestID: msg.RequestID, Code: "invalid_key", Message: "invalid access key"})
				continue
			}
			if err := s.Relay.RegisterKey(rec.DeviceID, payload, time.Now()); err != nil {
				_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "error", RequestID: msg.RequestID, Code: "invalid_key", Message: "access key rejected"})
				continue
			}
			_ = wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "key.registered", RequestID: msg.RequestID})
		case "key.revoke":
			s.Relay.ClearKey(rec.DeviceID)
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
	// 设备端的读循环在 device() 里;这里只负责 ping,设备不回 pong 就把连接关掉。
	// 以前 Ping 没有超时:设备不再读的时候这里永远等下去,那条连接也永远不被收尾。
	_ = wsjson.Heartbeat(ctx, conn, s.Relay.cfg.Heartbeat)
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

// hashedAssetName 是带内容哈希的静态资源:/assets/<名字>-<至少 8 位哈希>.<扩展名>(vite 的产物形状),
// 路径是去掉 /app/<deviceId>/ 之后的。这类文件内容变了文件名就变,可以让浏览器长期缓存。
var hashedAssetName = regexp.MustCompile(`^/assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$`)

func hashedAssetPath(path string) bool { return hashedAssetName.MatchString(path) }

// immutableAssetCacheControl 判断电脑端给的 Cache-Control 是不是「只进浏览器缓存、长期、内容不变」。
// 三个条件都要有:private——路径里带设备号,应用文档与接口必须每次经中继鉴权,绝不能让共享缓存
// (Cloudflare / Nginx)存下来;immutable;max-age 至少一天,免得把短命的内容钉住。
func immutableAssetCacheControl(value string) bool {
	var private, immutable bool
	maxAge := 0
	for _, directive := range strings.Split(value, ",") {
		name, arg, _ := strings.Cut(strings.TrimSpace(directive), "=")
		switch strings.ToLower(name) {
		case "private":
			private = true
		case "immutable":
			immutable = true
		case "max-age":
			if n, err := strconv.Atoi(strings.TrimSpace(arg)); err == nil {
				maxAge = n
			}
		case "public", "no-store", "no-cache":
			return false
		}
	}
	return private && immutable && maxAge >= 24*60*60
}

// newAppProxy 把 /app/<deviceId>/… 代理到电脑端的 loopback 网关。
//
// 手机的 Accept-Encoding 原样带给电脑端,电脑端压缩过的正文原样回给手机(以前一律改成 identity,
// 电脑端只能发不压缩的正文)。Cache-Control 由这里定,默认一律 no-store;唯一的例外是带哈希的
// 静态资源且电脑端明确说「只进浏览器缓存、长期、不变」——手机重开应用时这些就不必再经中继取一遍。
func newAppProxy(transport http.RoundTripper, metadata func(*http.Request)) http.Handler {
	proxy := &httputil.ReverseProxy{
		ModifyResponse: func(resp *http.Response) error {
			upstream := strings.TrimSpace(resp.Header.Get("Cache-Control"))
			path := ""
			if resp.Request != nil {
				path = resp.Request.URL.Path
			}
			if hashedAssetPath(path) && immutableAssetCacheControl(upstream) {
				resp.Header.Set("Cache-Control", upstream)
			} else {
				resp.Header.Set("Cache-Control", "no-store")
			}
			return nil
		},
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "http"
			pr.Out.URL.Host = pr.In.Host
			pr.Out.Host = pr.In.Host
			tunnel.ScrubRequest(pr.Out)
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
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "device tunnel unavailable", http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		// 外层 Handler() 已经在响应上写了 no-store。值由上面的 ModifyResponse 决定:删掉再让代理写,
		// 免得并列两份(两份并列时浏览器按更严的那份执行,「可以长期缓存」就白给了)。
		w.Header().Del("Cache-Control")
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
