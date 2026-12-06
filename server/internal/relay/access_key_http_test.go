package relay

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/wsjson"
	"github.com/coder/websocket"
)

func newKeyServer(t *testing.T) (*Relay, *httptest.Server, testDevice, protocol.RemotePairingPayload) {
	t.Helper()
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	payload, _ := registerTestKey(t, r, d)
	return r, newRelayServer(t, r), d, payload
}

func postJSON(t *testing.T, handler http.Handler, target, origin, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "http://relay.example"+target, strings.NewReader(body))
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", "application/json")
	for _, cookie := range cookies {
		req.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	return w
}

func cookieNamed(t *testing.T, w *httptest.ResponseRecorder, name string) *http.Cookie {
	t.Helper()
	for _, cookie := range w.Result().Cookies() {
		if cookie.Name == name {
			return cookie
		}
	}
	t.Fatalf("cookie %s missing (got %v)", name, w.Result().Cookies())
	return nil
}

// 扫访问钥匙的二维码:应答标记 viaKey、不回码,并给手机发一枚 HttpOnly 的「记住这台手机」凭据。
func TestClaimByAccessKeyIssuesRememberCookie(t *testing.T) {
	r, _, d, payload := newKeyServer(t)
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	w := postJSON(t, handler, "/pair/claim", "https://relay.example", `{"code":"`+payload.Code+`","eph":"`+viewerKey(t)+`"}`)
	if w.Code != 200 {
		t.Fatalf("claim status=%d body=%s", w.Code, w.Body.String())
	}
	var resp protocol.ClaimResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.ViaKey || resp.PairingCode != "" || resp.DeviceID != d.id || resp.HostEphemeralPublicKey != payload.Eph {
		t.Fatalf("unexpected key claim response: %+v", resp)
	}
	if strings.Contains(w.Body.String(), payload.Code) {
		t.Fatal("claim response echoed the access key code")
	}
	remember := cookieNamed(t, w, "ea-remote-remember")
	if !remember.HttpOnly || !remember.Secure || remember.SameSite != http.SameSiteStrictMode {
		t.Fatalf("remember cookie must be HttpOnly + Secure + SameSite=Strict: %#v", remember)
	}
	if remember.Value == "" || remember.Value == payload.Code || remember.Path != "/app/"+d.id+"/" {
		t.Fatalf("remember cookie must be a random token scoped to the device path: %#v", remember)
	}
	// 一次性二维码不发放「记住」凭据。
	p := createTestPairing(t, r, d)
	w = postJSON(t, handler, "/pair/claim", "https://relay.example", `{"code":"`+p.Code+`","eph":"`+viewerKey(t)+`"}`)
	if w.Code != 200 {
		t.Fatalf("one-time claim status=%d", w.Code)
	}
	for _, cookie := range w.Result().Cookies() {
		if cookie.Name == "ea-remote-remember" {
			t.Fatal("one-time claim issued a remember cookie")
		}
	}
}

// 恢复接口:凭「记住的手机」重新建立会话。没有 / 伪造的凭据 401;电脑离线 503;另一台手机
// 正连着 409;成功时发新的会话 Cookie,并把「记住」凭据续期。
func TestResumeEndpoint(t *testing.T) {
	r, _, d, payload := newKeyServer(t)
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	target := "/app/" + d.id + "/resume"
	body := `{"eph":"` + viewerKey(t) + `"}`
	if w := postJSON(t, handler, target, "https://relay.example", body); w.Code != http.StatusUnauthorized {
		t.Fatalf("resume without a remember cookie: %d", w.Code)
	}
	forged := &http.Cookie{Name: "ea-remote-remember", Value: "forged-token"}
	if w := postJSON(t, handler, target, "https://relay.example", body, forged); w.Code != http.StatusUnauthorized {
		t.Fatalf("forged remember cookie: %d", w.Code)
	}
	_, _, token := claimByKey(t, r, payload)
	remember := r.RememberCookie(d.id, token)
	if w := postJSON(t, handler, target, "https://evil.example", body, remember); w.Code != http.StatusForbidden {
		t.Fatalf("cross-origin resume: %d", w.Code)
	}
	if w := postJSON(t, handler, target, "https://relay.example", `{"eph":1}`, remember); w.Code != http.StatusBadRequest {
		t.Fatalf("malformed resume: %d", w.Code)
	}
	// 电脑离线:钥匙还在,只是连不上。
	control := d.control
	r.DetachControl(d.id, control)
	if w := postJSON(t, handler, target, "https://relay.example", body, remember); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("resume while offline: %d %s", w.Code, w.Body.String())
	}
	if err := r.AttachControl(d.id, control); err != nil {
		t.Fatal(err)
	}
	// 另一台手机的控制通道正连着:不抢座。
	first, sid, _ := claimByKey(t, r, payload)
	phone := newFakeConnection()
	phoneControl := phone.control()
	if err := r.BindController(d.id, first.Epoch, sid, phoneControl); err != nil {
		t.Fatal(err)
	}
	if w := postJSON(t, handler, target, "https://relay.example", body, remember); w.Code != http.StatusConflict {
		t.Fatalf("resume while another controller is bound: %d", w.Code)
	}
	if r.Epoch(d.id) != first.Epoch || phone.closed.Load() {
		t.Fatal("a refused resume disturbed the live controller")
	}
	r.UnbindController(d.id, first.Epoch, phoneControl)
	w := postJSON(t, handler, target, "https://relay.example", body, remember)
	if w.Code != 200 {
		t.Fatalf("resume status=%d body=%s", w.Code, w.Body.String())
	}
	var resp protocol.ClaimResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.ViaKey || resp.Epoch != first.Epoch+1 || resp.HostEphemeralPublicKey != payload.Eph {
		t.Fatalf("unexpected resumed session: %+v", resp)
	}
	session := cookieNamed(t, w, "ea-remote-session")
	renewed := cookieNamed(t, w, "ea-remote-remember")
	if renewed.Value != token || renewed.MaxAge <= 0 {
		t.Fatalf("remember cookie must be renewed with the same token: %#v", renewed)
	}
	// 新会话 Cookie 能过会话校验,旧的作废。
	if _, _, err := r.ParseSessionCookie(d.id, session); err != nil {
		t.Fatalf("resumed session cookie rejected: %v", err)
	}
	if _, _, err := r.ParseSessionCookie(d.id, r.SessionCookie(d.id, first.Epoch, sid)); !errors.Is(err, ErrEpoch) {
		t.Fatalf("superseded session still accepted: %v", err)
	}
}

// 带有效「记住」凭据的请求不受未配对限流:手机等电脑上线时会隔几秒试一次,
// 而线上所有手机在中继看来是同一个来源地址。伪造的凭据买不到这个豁免。
func TestRememberedRequestsAreNotRateLimited(t *testing.T) {
	r, _, d, payload := newKeyServer(t)
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	_, _, token := claimByKey(t, r, payload)
	remember := r.RememberCookie(d.id, token)
	r.DetachControl(d.id, d.control)
	target := "/app/" + d.id + "/resume"
	body := `{"eph":"` + viewerKey(t) + `"}`
	// 先把这一来源的 40 个配额用光。
	for i := 0; i < 45; i++ {
		postJSON(t, handler, "/pair/claim", "https://relay.example", "{}")
	}
	throttled := 0
	for i := 0; i < 30; i++ {
		if w := postJSON(t, handler, target, "https://relay.example", body, remember); w.Code == http.StatusTooManyRequests {
			throttled++
		}
	}
	if throttled != 0 {
		t.Fatalf("remembered phone was throttled: %d of 30", throttled)
	}
	forged := &http.Cookie{Name: "ea-remote-remember", Value: "forged-token"}
	if w := postJSON(t, handler, target, "https://relay.example", body, forged); w.Code != http.StatusTooManyRequests {
		t.Fatalf("forged remember cookie status=%d, want 429", w.Code)
	}
}

// 页面导航没带有效会话时,不再回一行「session required」,而是给恢复页:手机凭「记住」的凭据
// 自动重新建立会话后回到应用。接口请求、WebSocket 升级照旧 401,不混进 HTML。
func TestPageNavigationWithoutSessionGetsResumePage(t *testing.T) {
	r, _, d, payload := newKeyServer(t)
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	_, sid, _ := claimByKey(t, r, payload)
	navigate := func(target, fetchDest, accept string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "http://relay.example"+target, nil)
		if fetchDest != "" {
			req.Header.Set("Sec-Fetch-Dest", fetchDest)
		}
		req.Header.Set("Accept", accept)
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}
	// 没有会话的页面导航 → 恢复页(200,同源 CSP,禁缓存)。
	w := navigate("/app/"+d.id+"/", "document", "text/html,application/xhtml+xml")
	if w.Code != 200 || !strings.Contains(w.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("navigation without a session: status=%d type=%q", w.Code, w.Header().Get("Content-Type"))
	}
	if !strings.Contains(w.Body.String(), `id="ea-resume"`) || !strings.Contains(w.Body.String(), "/resume.js") {
		t.Fatalf("navigation did not get the resume page: %q", w.Body.String())
	}
	if w.Header().Get("Content-Security-Policy") != entryPageCSP || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("resume page headers: CSP=%q cache=%q", w.Header().Get("Content-Security-Policy"), w.Header().Get("Cache-Control"))
	}
	// 深链接(带路径、带查询、会话已失效)也回落到恢复页。
	if w := navigate("/app/"+d.id+"/settings/remote?tab=1", "document", "text/html", &http.Cookie{Name: "ea-remote-session", Value: "stale"}); w.Code != 200 || !strings.Contains(w.Body.String(), `id="ea-resume"`) {
		t.Fatalf("stale-session navigation: status=%d", w.Code)
	}
	// 接口请求与 WebSocket 升级不拿 HTML。
	if w := navigate("/app/"+d.id+"/api/state", "empty", "application/json"); w.Code != http.StatusUnauthorized {
		t.Fatalf("XHR without a session: %d", w.Code)
	}
	if w := navigate("/app/"+d.id+"/ws", "websocket", "*/*"); w.Code != http.StatusUnauthorized {
		t.Fatalf("websocket without a session: %d", w.Code)
	}
	// 没有 Sec-Fetch-Dest 的客户端(老浏览器、curl):只看 Accept 里有没有 text/html。
	if w := navigate("/app/"+d.id+"/", "", "*/*"); w.Code != http.StatusUnauthorized {
		t.Fatalf("Accept */* without a session: %d", w.Code)
	}
	// 有效会话照常进应用(这里没有隧道,所以是 502,但绝不是恢复页)。
	if w := navigate("/app/"+d.id+"/", "document", "text/html", r.SessionCookie(d.id, r.Epoch(d.id), sid)); w.Code == 200 && strings.Contains(w.Body.String(), `id="ea-resume"`) {
		t.Fatal("valid session got the resume page")
	}
	// 恢复页与脚本本身是静态入口,不限流。
	for i := 0; i < 45; i++ {
		postJSON(t, handler, "/pair/claim", "https://relay.example", "{}")
	}
	for _, target := range []string{"/resume", "/resume.js"} {
		req := httptest.NewRequest(http.MethodGet, "http://relay.example"+target+"?deviceId="+d.id, nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != 200 {
			t.Fatalf("GET %s: %d", target, w.Code)
		}
		if target == "/resume" && (!strings.Contains(w.Body.String(), `id="ea-resume"`) || w.Header().Get("Content-Security-Policy") != entryPageCSP) {
			t.Fatalf("GET /resume served the wrong page: %q", w.Body.String())
		}
	}
}

// 桌面端据 /health 判断中继是否支持访问钥匙(旧中继上钥匙不可用,界面要如实提示)。
func TestHealthAnnouncesAccessKeySupport(t *testing.T) {
	r := newTestRelay(t)
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	req := httptest.NewRequest(http.MethodGet, "http://relay.example/health", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"accessKey":true`) {
		t.Fatalf("health: %d %s", w.Code, w.Body.String())
	}
}

// dialDevice 经真实控制通道用 key 注册一台设备;features 是 register 里申报的能力。
func dialKeyDevice(t *testing.T, srv *httptest.Server, key *ecdhKey, features []string) (*websocket.Conn, protocol.ControlMessage) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	t.Cleanup(cancel)
	hdr := http.Header{}
	hdr.Set("Origin", "https://relay.example")
	conn, _, err := websocket.Dial(ctx, "ws://"+srv.Listener.Addr().String()+"/device", &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		t.Fatalf("device dial: %v", err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	var challenge protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &challenge); err != nil || challenge.Type != "challenge" {
		t.Fatalf("challenge=%+v err=%v", challenge, err)
	}
	proof, err := protocol.SignNonce(key, challenge.Nonce)
	if err != nil {
		t.Fatal(err)
	}
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "register", PublicKey: protocol.PublicKey(key), Proof: proof, DeviceName: "probe", Features: features}); err != nil {
		t.Fatal(err)
	}
	var registered protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &registered); err != nil || registered.Type != "registered" {
		t.Fatalf("registered=%+v err=%v", registered, err)
	}
	return conn, registered
}

func keyPayloadForTest(t *testing.T, device *ecdhKey, deviceID string) protocol.RemotePairingPayload {
	t.Helper()
	host, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(host)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := protocol.RandomBytes(protocol.AccessKeyBytes)
	if err != nil {
		t.Fatal(err)
	}
	payload, err := protocol.NewAccessKeyPayload(device, "https://relay.example", deviceID, protocol.AccessKeyConfig{Code: protocol.EncodeBytes(raw), HostPrivateKey: protocol.EncodeBytes(pkcs8)})
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

// 控制通道上的钥匙同步:key.register 登记成功回 key.registered;残缺的载荷回 invalid_key;
// key.revoke 作废。
func TestDeviceKeyRegisterAndRevoke(t *testing.T) {
	r := newTestRelay(t)
	srv := newRelayServer(t, r)
	key, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	conn, registered := dialKeyDevice(t, srv, key, []string{protocol.FeatureAccessKey})
	payload := keyPayloadForTest(t, key, registered.DeviceID)
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "key.register", RequestID: "k1", Payload: mustJSON(payload)}); err != nil {
		t.Fatal(err)
	}
	var reply protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &reply); err != nil || reply.Type != "key.registered" || reply.RequestID != "k1" {
		t.Fatalf("key.register reply=%+v err=%v", reply, err)
	}
	if _, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now()); err != nil {
		t.Fatalf("registered key does not claim: %v", err)
	}
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "key.register", RequestID: "k2", Payload: mustJSON(protocol.RemotePairingPayload{V: 1})}); err != nil {
		t.Fatal(err)
	}
	if err := wsjson.ReadJSON(ctx, conn, &reply); err != nil || reply.Type != "error" || reply.Code != "invalid_key" || reply.RequestID != "k2" {
		t.Fatalf("malformed key.register reply=%+v err=%v", reply, err)
	}
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "key.revoke"}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now()); errors.Is(err, ErrInvalid) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("key.revoke did not revoke the key")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// 不申报 access-key 能力的旧版桌面端一注册,中继就清掉这台设备的钥匙:中继上的钥匙状态
// 永远跟得上电脑端的能力(降级之后不能留着一把永久有效的钥匙)。
func TestOldAgentRegistrationClearsAccessKey(t *testing.T) {
	r := newTestRelay(t)
	srv := newRelayServer(t, r)
	key, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	conn, registered := dialKeyDevice(t, srv, key, []string{protocol.FeatureAccessKey})
	payload := keyPayloadForTest(t, key, registered.DeviceID)
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "key.register", RequestID: "k1", Payload: mustJSON(payload)}); err != nil {
		t.Fatal(err)
	}
	var reply protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &reply); err != nil || reply.Type != "key.registered" {
		t.Fatalf("key.register reply=%+v err=%v", reply, err)
	}
	if _, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now()); err != nil {
		t.Fatal(err)
	}
	dialKeyDevice(t, srv, key, nil)
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now()); errors.Is(err, ErrInvalid) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("an old agent's registration left the access key in place")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// dialVisitor 打开手机的控制通道;返回连接与「关闭时收到的状态码」。
// 握手完成到中继把它登记成控制者之间有个很短的窗口:等登记完再返回,否则调用方紧接着的动作
// (断开设备、作废钥匙)可能落在登记之前,连接被按「会话已失效」(4005)关掉,原因码就对不上。
func dialVisitor(t *testing.T, r *Relay, srv *httptest.Server, d testDevice, cookie *http.Cookie) (*websocket.Conn, <-chan websocket.StatusCode) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	t.Cleanup(cancel)
	epoch, _, err := r.ParseSessionCookie(d.id, cookie)
	if err != nil {
		t.Fatalf("visitor cookie: %v", err)
	}
	hdr := http.Header{}
	hdr.Set("Origin", "https://relay.example")
	hdr.Set("Cookie", cookie.Name+"="+cookie.Value)
	conn, _, err := websocket.Dial(ctx, "ws://"+srv.Listener.Addr().String()+"/app/"+d.id+"/ws", &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		t.Fatalf("visitor dial: %v", err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	for !r.ControllerBound(d.id, epoch) {
		select {
		case <-ctx.Done():
			t.Fatalf("the visitor was never bound as the controller")
		case <-time.After(2 * time.Millisecond):
		}
	}
	codes := make(chan websocket.StatusCode, 1)
	go func() {
		for {
			if _, _, err := conn.Read(ctx); err != nil {
				codes <- websocket.CloseStatus(err)
				return
			}
		}
	}()
	return conn, codes
}

func expectCloseCode(t *testing.T, codes <-chan websocket.StatusCode, want websocket.StatusCode, label string) {
	t.Helper()
	select {
	case got := <-codes:
		if got != want {
			t.Fatalf("%s: close code %d, want %d", label, got, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("%s: the visitor was never closed", label)
	}
}

// 手机的控制通道被中继关闭时带可区分的状态码:手机端据此决定自动恢复还是停下来等人点。
func TestVisitorCloseCodes(t *testing.T) {
	r, srv, d, payload := newKeyServer(t)
	visit := func() (<-chan websocket.StatusCode, uint64) {
		out, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now())
		if err != nil {
			t.Fatal(err)
		}
		conn, codes := dialVisitor(t, r, srv, d, r.SessionCookie(d.id, out.Response.Epoch, out.SessionID))
		t.Cleanup(func() { conn.CloseNow() })
		return codes, out.Response.Epoch
	}
	codes, _ := visit()
	r.Revoke(d.id, ReasonOwner)
	expectCloseCode(t, codes, closeOwner, "owner revoke")

	codes, _ = visit()
	visit()
	expectCloseCode(t, codes, closeReplaced, "replaced by a new controller")

	codes, _ = visit()
	control := d.control
	r.DetachControl(d.id, control)
	expectCloseCode(t, codes, closeDeviceOffline, "device offline")
	if err := r.AttachControl(d.id, control); err != nil {
		t.Fatal(err)
	}

	codes, revokedEpoch := visit()
	r.ClearKey(d.id)
	expectCloseCode(t, codes, closeKeyRevoked, "key revoked")

	// 会话早已失效的旧 Cookie:连握手都过不了(HTTP 401)。手机端看不到关闭码,
	// 要靠恢复接口的应答判断是「电脑离线」还是「钥匙作废」。
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	hdr := http.Header{}
	hdr.Set("Origin", "https://relay.example")
	stale := r.SessionCookie(d.id, revokedEpoch, "no-such-session")
	hdr.Set("Cookie", stale.Name+"="+stale.Value)
	if staleConn, _, err := websocket.Dial(ctx, "ws://"+srv.Listener.Addr().String()+"/app/"+d.id+"/ws", &websocket.DialOptions{HTTPHeader: hdr}); err == nil {
		staleConn.CloseNow()
		t.Fatal("a stale session completed the WebSocket handshake")
	}
}
