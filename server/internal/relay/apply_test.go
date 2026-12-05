package relay

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/tunnel"
	"github.com/xtaci/smux"
)

// bindTestTunnel 把测试设备接到一个真实的 HTTP 后端(smux over net.Pipe),与线上链路同构。
func bindTestTunnel(t *testing.T, r *Relay, d testDevice, backend http.Handler) {
	t.Helper()
	srv := httptest.NewServer(backend)
	t.Cleanup(srv.Close)
	relayConn, agentConn := net.Pipe()
	serverSession, err := newSmuxServer(relayConn)
	if err != nil {
		t.Fatal(err)
	}
	clientSession, err := smux.Client(agentConn, tunnel.DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = serverSession.Close()
		_ = clientSession.Close()
	})
	go tunnel.HandleConnection(clientSession, "bridge-token", srv.URL)
	if _, err := r.BindTunnelTicket(d.ticket, serverSession); err != nil {
		t.Fatalf("bind tunnel: %v", err)
	}
	// smux 的握手是异步的:等第一条 stream 真能开出来再返回,免得首个请求撞上「还没建好」
	deadline := time.Now().Add(5 * time.Second)
	for {
		stream, err := serverSession.OpenStream()
		if err == nil {
			_ = stream.Close()
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("tunnel never became ready: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestApplyLinkIsOneShotAndBoundToDevice(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	other := registerTestDevice(t, r, true)
	now := time.Now()
	p, err := r.CreateApply(d.id, now)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := protocol.DecodeBytes(p.Code)
	if err != nil || len(raw) != 16 {
		t.Fatalf("apply code must be 128-bit random: %v", err)
	}
	if p.V != protocol.Version || p.Device != d.id || p.Relay != "https://relay.example" || p.Expires != now.Add(ApplyTTL()).Unix() {
		t.Fatalf("payload=%+v", p)
	}
	// 拉目录是只读校验:反复通过,不消耗
	for i := 0; i < 3; i++ {
		if err := r.ApplyValid(d.id, p.Code, now); err != nil {
			t.Fatalf("catalog check %d: %v", i, err)
		}
	}
	if err := r.ApplyValid(other.id, p.Code, now); !errors.Is(err, ErrInvalid) {
		t.Fatalf("code bound to another device: %v", err)
	}
	if err := r.ApplyValid(d.id, "forged-code", now); !errors.Is(err, ErrInvalid) {
		t.Fatalf("forged code: %v", err)
	}

	// 提交中:第二个并发提交拿不到收尾函数
	finish, err := r.BeginApply(d.id, p.Code, now)
	if err != nil || finish == nil {
		t.Fatalf("begin: %v", err)
	}
	if _, err := r.BeginApply(d.id, p.Code, now); !errors.Is(err, ErrApplyBusy) {
		t.Fatalf("concurrent submit: %v", err)
	}
	if err := r.ApplyValid(d.id, p.Code, now); !errors.Is(err, ErrApplyBusy) {
		t.Fatalf("catalog during submit: %v", err)
	}
	// 设备拒绝 / 离线:申请码恢复可用
	finish(false)
	if err := r.ApplyValid(d.id, p.Code, now); err != nil {
		t.Fatalf("link not restored after device rejection: %v", err)
	}

	// 设备入库:申请码作废(之后再提交提示「已使用或已过期」,而不是「无效」),收尾函数重复调用无副作用
	finish, err = r.BeginApply(d.id, p.Code, now)
	if err != nil {
		t.Fatal(err)
	}
	finish(true)
	finish(false)
	if err := r.ApplyValid(d.id, p.Code, now); !errors.Is(err, ErrExpired) {
		t.Fatalf("consumed link still valid: %v", err)
	}
	if _, err := r.BeginApply(d.id, p.Code, now); !errors.Is(err, ErrExpired) {
		t.Fatalf("consumed link can be submitted again: %v", err)
	}
	// 已使用的链接不占设备名额
	for i := 0; i < maxAppliesPerDevice; i++ {
		if _, err := r.CreateApply(d.id, now); err != nil {
			t.Fatalf("issue %d after consumption: %v", i, err)
		}
	}
}

func TestApplyLinkExpiresAndNeedsOnlineDevice(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	now := time.Now()
	p, err := r.CreateApply(d.id, now)
	if err != nil {
		t.Fatal(err)
	}
	// 同一时刻可存在多个申请链接(管理员可以连续给几位申请人发)
	if _, err := r.CreateApply(d.id, now); err != nil {
		t.Fatal(err)
	}
	if err := r.ApplyValid(d.id, p.Code, now.Add(ApplyTTL()-time.Second)); err != nil {
		t.Fatalf("still valid one second before expiry: %v", err)
	}
	if err := r.ApplyValid(d.id, p.Code, now.Add(ApplyTTL())); !errors.Is(err, ErrExpired) {
		t.Fatalf("expired link: %v", err)
	}
	if _, err := r.BeginApply(d.id, p.Code, now.Add(ApplyTTL())); !errors.Is(err, ErrExpired) {
		t.Fatalf("expired link can begin: %v", err)
	}
	r.mu.Lock()
	left := len(r.applies)
	r.mu.Unlock()
	if left != 2 {
		t.Fatalf("unexpected live apply records: %d", left)
	}
	// 清理协程回收过期链接
	r.expire(now.Add(ApplyTTL() + time.Second))
	r.mu.Lock()
	left = len(r.applies)
	r.mu.Unlock()
	if left != 0 {
		t.Fatalf("janitor left %d expired links", left)
	}

	// 设备离线:不能签发,已签发的也暂不可用
	r.DetachControl(d.id, d.control)
	if _, err := r.CreateApply(d.id, now); !errors.Is(err, ErrOffline) {
		t.Fatalf("issue for offline device: %v", err)
	}
	control := newFakeConnection().control()
	if err := r.AttachControl(d.id, control); err != nil {
		t.Fatal(err)
	}
	p, err = r.CreateApply(d.id, now)
	if err != nil {
		t.Fatal(err)
	}
	r.DetachControl(d.id, control)
	if err := r.ApplyValid(d.id, p.Code, now); !errors.Is(err, ErrOffline) {
		t.Fatalf("offline device: %v", err)
	}
}

func TestApplyLinksPerDeviceAreCapped(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	now := time.Now()
	for i := 0; i < maxAppliesPerDevice; i++ {
		if _, err := r.CreateApply(d.id, now); err != nil {
			t.Fatalf("issue %d: %v", i, err)
		}
	}
	if _, err := r.CreateApply(d.id, now); !errors.Is(err, ErrApplyLimit) {
		t.Fatalf("cap not enforced: %v", err)
	}
	// 过期的链接不占名额
	if _, err := r.CreateApply(d.id, now.Add(ApplyTTL()+time.Second)); err != nil {
		t.Fatalf("issue after earlier links expired: %v", err)
	}
}

func TestApplyHTTPIssuesCatalogAndSubmitThroughTunnel(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	var mu sync.Mutex
	var seen []string
	bindTestTunnel(t, r, d, http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, _ := io.ReadAll(req.Body)
		mu.Lock()
		seen = append(seen, req.Method+" "+req.URL.Path+"?"+req.URL.RawQuery+" "+string(body))
		mu.Unlock()
		if req.Header.Get("Authorization") != "Bearer bridge-token" {
			t.Errorf("bridge token missing on %s", req.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		switch req.URL.Path {
		case applyCatalogPath:
			_, _ = io.WriteString(w, `{"experiments":[{"id":"exp-1","name":"探究凸透镜成像","tag":"八年级物理"}]}`)
		case applySubmitPath:
			_, _ = io.WriteString(w, `{"ok":true,"id":"apply-1"}`)
		default:
			t.Errorf("apply code reached an unexpected device path: %s", req.URL.Path)
			http.NotFound(w, req)
		}
	}))
	p, err := r.CreateApply(d.id, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	page, script, style := ApplyAssets()
	handler := NewServer(r, page, script).Handler()
	post := func(path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "https://relay.example"+path, strings.NewReader(body))
		req.Header.Set("Origin", "https://relay.example")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}

	// 入口页与配对页一样免登录、带同源 CSP
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "https://relay.example/apply", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "实验申请") || !strings.Contains(w.Header().Get("Content-Security-Policy"), "script-src 'self'") {
		t.Fatalf("apply page status=%d", w.Code)
	}
	if !strings.Contains(string(style), "choices") || !strings.Contains(string(script), "/apply/submit") {
		t.Fatal("apply assets are not embedded")
	}
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "https://relay.example/apply.css", nil))
	if w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/css") {
		t.Fatalf("apply stylesheet status=%d type=%q", w.Code, w.Header().Get("Content-Type"))
	}

	ticket := fmt.Sprintf(`{"deviceId":%q,"code":%q}`, d.id, p.Code)
	// 跨站与多字段请求被拒
	req := httptest.NewRequest(http.MethodPost, "https://relay.example/apply/catalog", strings.NewReader(ticket))
	req.Header.Set("Origin", "https://evil.example")
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("cross-origin catalog status=%d", w.Code)
	}
	if w := post("/apply/catalog", `{"deviceId":"x","code":"y","extra":1}`); w.Code != http.StatusBadRequest {
		t.Fatalf("unknown-field catalog status=%d", w.Code)
	}
	// 拉目录:到达设备的固定路径;重复拉取不消耗
	for i := 0; i < 2; i++ {
		w = post("/apply/catalog", ticket)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "探究凸透镜成像") {
			t.Fatalf("catalog status=%d body=%s", w.Code, w.Body.String())
		}
	}
	if w := post("/apply/catalog", fmt.Sprintf(`{"deviceId":%q,"code":"forged"}`, d.id)); w.Code != http.StatusBadRequest {
		t.Fatalf("forged catalog status=%d", w.Code)
	}

	// 提交:正文原样到达设备,成功后申请码作废
	application := `{"applicantName":"测试甲","experimentIds":["exp-1"]}`
	w = post("/apply/submit", fmt.Sprintf(`{"deviceId":%q,"code":%q,"application":%s}`, d.id, p.Code, application))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"id":"apply-1"`) {
		t.Fatalf("submit status=%d body=%s", w.Code, w.Body.String())
	}
	if w := post("/apply/submit", fmt.Sprintf(`{"deviceId":%q,"code":%q,"application":%s}`, d.id, p.Code, application)); w.Code != http.StatusGone {
		t.Fatalf("second submit status=%d, want 410", w.Code)
	}
	if w := post("/apply/submit", fmt.Sprintf(`{"deviceId":%q,"code":%q,"application":[]}`, d.id, "x")); w.Code != http.StatusBadRequest {
		t.Fatalf("non-object application status=%d", w.Code)
	}
	mu.Lock()
	defer mu.Unlock()
	joined := strings.Join(seen, "\n")
	if !strings.Contains(joined, "GET "+applyCatalogPath+"? ") || !strings.Contains(joined, "POST "+applySubmitPath+"? "+application) {
		t.Fatalf("device saw unexpected requests:\n%s", joined)
	}
	if strings.Contains(joined, "/ws") || strings.Contains(joined, "Cookie") {
		t.Fatalf("apply request leaked beyond the fixed paths:\n%s", joined)
	}
}

func TestApplySubmitKeepsLinkWhenDeviceRejects(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	var reject atomic.Bool
	reject.Store(true)
	bindTestTunnel(t, r, d, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if reject.Load() {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusConflict)
			_, _ = io.WriteString(w, `{"error":"lab_disabled","message":"实验室已在设置里关闭"}`)
			return
		}
		_, _ = io.WriteString(w, `{"ok":true,"id":"apply-2"}`)
	}))
	p, err := r.CreateApply(d.id, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	body := fmt.Sprintf(`{"deviceId":%q,"code":%q,"application":{"applicantName":"测试甲"}}`, d.id, p.Code)
	submit := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "https://relay.example/apply/submit", strings.NewReader(body))
		req.Header.Set("Origin", "https://relay.example")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}
	// 设备拒绝(实验室已关闭):状态与说明原样回给申请人,申请码仍有效
	w := submit()
	if w.Code != http.StatusConflict {
		t.Fatalf("rejected submit status=%d body=%s", w.Code, w.Body.String())
	}
	var explained map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &explained); err != nil || explained["message"] != "实验室已在设置里关闭" {
		t.Fatalf("device explanation not passed through: %s", w.Body.String())
	}
	if err := r.ApplyValid(d.id, p.Code, time.Now()); err != nil {
		t.Fatalf("link consumed by a rejected submit: %v", err)
	}
	reject.Store(false)
	if w := submit(); w.Code != http.StatusOK {
		t.Fatalf("retry after device recovers status=%d body=%s", w.Code, w.Body.String())
	}
}
