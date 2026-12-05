package relay

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sync"
	"time"

	"education-advisor/server/internal/protocol"
)

var (
	ErrApplyBusy  = errors.New("apply link already in use")
	ErrApplyLimit = errors.New("too many active apply links")
)

const (
	// 申请链接的有效期(protocol.ApplyTTLSeconds)。一次成功提交即消费;打开页面、
	// 拉取目录不消耗——微信内置浏览器生成链接预览时会预先抓取,「打开即失效」会被误烧。
	maxAppliesPerDevice  = 16
	maxApplyCatalogBytes = 1 << 10
	maxApplySubmitBytes  = 16 << 10
	maxLoginBytes        = 4 << 10

	// 设备侧 loopback 网关上的固定路径:申请码只能到达这两条,不能当通用代理用。
	applyCatalogPath = "/lab-apply/catalog"
	applySubmitPath  = "/lab-apply/submit"
)

type applyRecord struct {
	deviceID string
	expires  time.Time
	pending  bool
	// consumed:已成功提交。记录留到过期再清,让再次提交能得到「已使用」而不是「无效」。
	consumed bool
}

func hashApplyCode(code string) [32]byte {
	return sha256.Sum256([]byte("ea-remote-apply-v1\x00" + code))
}

// ApplyTTL 是申请链接的有效期(10 分钟)。
func ApplyTTL() time.Duration {
	return time.Duration(protocol.ApplyTTLSeconds) * time.Second
}

// CreateApply 为在线设备签发一个一次性申请码。与配对码同规格:128 位随机、
// 只存散列、绑定设备;Agent 只拿到载荷用于生成二维码,中继是唯一的签发者。
func (r *Relay) CreateApply(deviceID string, now time.Time) (protocol.RemoteApplyPayload, error) {
	var out protocol.RemoteApplyPayload
	rawCode, err := protocol.RandomBytes(16)
	if err != nil {
		return out, err
	}
	code := protocol.EncodeBytes(rawCode)
	expires := now.Add(ApplyTTL())
	r.mu.Lock()
	defer r.mu.Unlock()
	d := r.devices[deviceID]
	if d == nil || d.control == nil {
		return out, ErrOffline
	}
	active := 0
	for _, a := range r.applies {
		if a.deviceID == deviceID && !a.consumed && now.Before(a.expires) {
			active++
		}
	}
	if active >= maxAppliesPerDevice {
		return out, ErrApplyLimit
	}
	out = protocol.RemoteApplyPayload{V: protocol.Version, Relay: r.cfg.AllowedOrigin, Device: deviceID, Code: code, Expires: expires.Unix()}
	r.applies[hashApplyCode(code)] = &applyRecord{deviceID: deviceID, expires: expires}
	return out, nil
}

// ApplyValid 只读校验(拉取目录用):申请码存在、未过期、未使用、不属于另一次提交、设备在线。
func (r *Relay) ApplyValid(deviceID, code string, now time.Time) error {
	r.mu.RLock()
	defer r.mu.RUnlock()
	a := r.applies[hashApplyCode(code)]
	if a == nil || a.deviceID != deviceID {
		return ErrInvalid
	}
	if a.consumed || !now.Before(a.expires) {
		return ErrExpired
	}
	if a.pending {
		return ErrApplyBusy
	}
	if d := r.devices[deviceID]; d == nil || d.control == nil {
		return ErrOffline
	}
	return nil
}

// BeginApply 原子地把申请码标记为「提交中」并返回收尾函数:ok=true 表示设备已入库,
// 申请码作废;ok=false(设备离线、拒绝、超时)则恢复可用,申请人可在有效期内重试。
// 两个并发提交只有第一个能拿到收尾函数,同一个申请码不可能入库两次。
func (r *Relay) BeginApply(deviceID, code string, now time.Time) (func(ok bool), error) {
	key := hashApplyCode(code)
	r.mu.Lock()
	a := r.applies[key]
	if a == nil || a.deviceID != deviceID {
		r.mu.Unlock()
		return nil, ErrInvalid
	}
	if a.consumed || !now.Before(a.expires) {
		r.mu.Unlock()
		return nil, ErrExpired
	}
	if a.pending {
		r.mu.Unlock()
		return nil, ErrApplyBusy
	}
	a.pending = true
	r.mu.Unlock()
	var once sync.Once
	return func(ok bool) {
		once.Do(func() {
			r.mu.Lock()
			defer r.mu.Unlock()
			// 成功:标记为已使用(留到过期再清),同一个申请码不可能入库两次。
			// 失败:恢复可用,申请人可在有效期内重试。
			a.pending = false
			a.consumed = ok
		})
	}, nil
}

// ---- HTTP ----

func (s *Server) applyPage(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", entryPageCSP)
	_, _ = w.Write(s.ApplyPage)
}

func (s *Server) applyJS(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	_, _ = w.Write(s.ApplyScript)
}

func (s *Server) applyCSS(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/css; charset=utf-8")
	_, _ = w.Write(s.ApplyStyle)
}

// login 是电脑端的账号登录。桌面主进程不是浏览器、不带 Origin;带了就必须是本站。
// 请求体是 JSON,跨站页面发不出来(没有 CORS 放行),所以不另做 CSRF 令牌。
func (s *Server) login(w http.ResponseWriter, req *http.Request) {
	if origin := req.Header.Get("Origin"); origin != "" && !s.Relay.OriginAllowed(origin) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	if req.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	auth := s.Relay.Auth()
	if !auth.Enabled() {
		http.Error(w, "account login is not enabled", http.StatusNotFound)
		return
	}
	req.Body = http.MaxBytesReader(w, req.Body, maxLoginBytes)
	var in protocol.LoginRequest
	dec := json.NewDecoder(req.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		http.Error(w, "invalid login request", http.StatusBadRequest)
		return
	}
	token, expires, err := auth.Login(in.Username, in.Password, time.Now())
	w.Header().Set("Content-Type", "application/json")
	switch {
	case errors.Is(err, ErrLocked):
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, "{\"error\":\"too many attempts\"}\n")
	case err != nil:
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, "{\"error\":\"invalid credentials\"}\n")
	default:
		_ = json.NewEncoder(w).Encode(protocol.LoginResponse{Token: token, ExpiresAt: expires.Unix()})
	}
}

type applyTicket struct {
	DeviceID string `json:"deviceId"`
	Code     string `json:"code"`
}

type applySubmitRequest struct {
	DeviceID    string          `json:"deviceId"`
	Code        string          `json:"code"`
	Application json.RawMessage `json:"application"`
}

func (s *Server) applyCatalog(w http.ResponseWriter, req *http.Request) {
	if !s.checkOrigin(req) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	if req.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var in applyTicket
	if !s.decodeApplyBody(w, req, maxApplyCatalogBytes, &in) {
		return
	}
	if err := s.Relay.ApplyValid(in.DeviceID, in.Code, time.Now()); err != nil {
		s.writeApplyError(w, err)
		return
	}
	s.proxyApply(w, req, in.DeviceID, http.MethodGet, applyCatalogPath, nil)
}

func (s *Server) applySubmit(w http.ResponseWriter, req *http.Request) {
	if !s.checkOrigin(req) {
		http.Error(w, "origin rejected", http.StatusForbidden)
		return
	}
	if req.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var in applySubmitRequest
	if !s.decodeApplyBody(w, req, maxApplySubmitBytes, &in) {
		return
	}
	trimmed := bytes.TrimSpace(in.Application)
	if len(trimmed) == 0 || trimmed[0] != '{' || !json.Valid(trimmed) {
		http.Error(w, "application must be a JSON object", http.StatusBadRequest)
		return
	}
	finish, err := s.Relay.BeginApply(in.DeviceID, in.Code, time.Now())
	if err != nil {
		s.writeApplyError(w, err)
		return
	}
	status := s.proxyApply(w, req, in.DeviceID, http.MethodPost, applySubmitPath, trimmed)
	// 设备确认入库才消费申请码;离线或被拒时保留,申请人可在有效期内重试。
	finish(status >= 200 && status < 300)
}

func (s *Server) decodeApplyBody(w http.ResponseWriter, req *http.Request, limit int64, dst any) bool {
	req.Body = http.MaxBytesReader(w, req.Body, limit)
	dec := json.NewDecoder(req.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		http.Error(w, "invalid apply request", http.StatusBadRequest)
		return false
	}
	return true
}

func (s *Server) writeApplyError(w http.ResponseWriter, err error) {
	status, message := http.StatusBadRequest, "invalid apply link"
	switch {
	case errors.Is(err, ErrOffline):
		status, message = http.StatusServiceUnavailable, "device offline"
	case errors.Is(err, ErrExpired):
		status, message = http.StatusGone, "apply link expired or already used"
	case errors.Is(err, ErrApplyBusy):
		status, message = http.StatusConflict, "apply link is being submitted"
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": message})
}

// proxyApply 把请求经设备隧道转到 loopback 网关上的固定路径,返回设备侧的状态码。
func (s *Server) proxyApply(w http.ResponseWriter, req *http.Request, deviceID, method, path string, body []byte) int {
	handler, err := s.Relay.AppHandler(deviceID)
	if err != nil {
		http.Error(w, "device unavailable", http.StatusServiceUnavailable)
		return http.StatusServiceUnavailable
	}
	if err := s.Relay.AcquireVisitor(deviceID); err != nil {
		http.Error(w, "device busy", http.StatusServiceUnavailable)
		return http.StatusServiceUnavailable
	}
	defer s.Relay.ReleaseVisitor(deviceID)
	rec := &applyStatusWriter{ResponseWriter: w, status: http.StatusOK}
	handler.ServeHTTP(rec, applyUpstream(req, method, path, body))
	return rec.status
}

// applyUpstream 构造发给设备的请求:路径固定为上面两条,访客带来的头一概不带
// (设备侧只认 JSON 正文;桥接凭据由 Agent 在隧道另一端注入)。
func applyUpstream(req *http.Request, method, path string, body []byte) *http.Request {
	out := req.Clone(req.Context())
	out.Method = method
	out.URL.Path = path
	out.URL.RawPath = ""
	out.URL.RawQuery = ""
	out.URL.Fragment = ""
	out.Host = "lab-apply"
	out.RequestURI = ""
	out.Header = http.Header{}
	out.Header.Set("Accept", "application/json")
	out.Body = http.NoBody
	out.ContentLength = 0
	if body != nil {
		out.Header.Set("Content-Type", "application/json")
		out.Body = io.NopCloser(bytes.NewReader(body))
		out.ContentLength = int64(len(body))
	}
	return out
}

// applyStatusWriter 记录设备侧状态码,供调用方决定消费还是恢复申请码。
type applyStatusWriter struct {
	http.ResponseWriter
	status int
}

func (w *applyStatusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func (w *applyStatusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
