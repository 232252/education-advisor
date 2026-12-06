package relay

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/wsjson"
	"github.com/coder/websocket"
)

const (
	testAccountUser  = "admin"
	testAccountPass  = "correct horse battery"
	testAccountWrong = "wrong password"
)

// newAuthRelay 建一个开启了账号登录的中继。KDF 轮数只影响速度,调低不改变被验证的逻辑
// (签发与校验用同一轮数)。
func newAuthRelay(t *testing.T, ttl time.Duration) *Relay {
	t.Helper()
	r, err := New(Config{DataDir: t.TempDir(), PublicURL: "https://relay.example", AuthUser: testAccountUser, AuthPassword: testAccountPass, AccountTokenTTL: ttl, AccountKDFIterations: 1_000})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close() })
	return r
}

func TestAccountLoginIssuesAndVerifiesToken(t *testing.T) {
	r := newAuthRelay(t, 0)
	auth := r.Auth()
	now := time.Now()
	if !auth.Enabled() {
		t.Fatal("auth should be enabled")
	}
	if _, _, err := auth.Login(testAccountUser, testAccountWrong, now); err != ErrCredentials {
		t.Fatalf("wrong password: %v", err)
	}
	if _, _, err := auth.Login("someone-else", testAccountPass, now); err != ErrCredentials {
		t.Fatalf("wrong username: %v", err)
	}
	token, expires, err := auth.Login(testAccountUser, testAccountPass, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(token) < 32 || !expires.Equal(now.Add(AccountTokenTTL)) {
		t.Fatalf("token=%q expires=%v", token, expires)
	}
	if !auth.Verify(token, now) || !auth.Verify(token, now.Add(AccountTokenTTL-time.Second)) {
		t.Fatal("issued token should verify")
	}
	if auth.Verify(token+"x", now) || auth.Verify("", now) || auth.Verify("forged", now) {
		t.Fatal("forged token verified")
	}
	// 过期即失效,且从表里清掉
	if auth.Verify(token, now.Add(AccountTokenTTL)) {
		t.Fatal("expired token verified")
	}
	auth.mu.Lock()
	left := len(auth.tokens)
	auth.mu.Unlock()
	if left != 0 {
		t.Fatalf("expired token kept: %d", left)
	}
}

func TestAccountLoginLocksAfterRepeatedFailures(t *testing.T) {
	r := newAuthRelay(t, 0)
	auth := r.Auth()
	now := time.Now()
	for i := 0; i < accountLockSteps; i++ {
		if _, _, err := auth.Login(testAccountUser, testAccountWrong, now); err != ErrCredentials {
			t.Fatalf("failure %d: %v", i, err)
		}
	}
	// 锁定期间密码对了也进不来(暴力猜解不能靠继续试撞开)
	if _, _, err := auth.Login(testAccountUser, testAccountPass, now.Add(time.Second)); err != ErrLocked {
		t.Fatalf("expected lock, got %v", err)
	}
	afterLock := now.Add(accountLockBase + time.Second)
	token, _, err := auth.Login(testAccountUser, testAccountPass, afterLock)
	if err != nil || token == "" {
		t.Fatalf("login after lock expiry: %v", err)
	}
	// 连续两轮失败:第二轮锁的时间翻倍
	auth2 := newAuthRelay(t, 0).Auth()
	for i := 0; i < accountLockSteps; i++ {
		_, _, _ = auth2.Login(testAccountUser, testAccountWrong, now)
	}
	if _, _, err := auth2.Login(testAccountUser, testAccountPass, now); err != ErrLocked {
		t.Fatalf("first lock: %v", err)
	}
	secondRound := now.Add(accountLockBase + time.Second)
	for i := 0; i < accountLockSteps; i++ {
		_, _, err := auth2.Login(testAccountUser, testAccountWrong, secondRound)
		if err != ErrCredentials {
			t.Fatalf("second round failure %d: %v", i, err)
		}
	}
	// 若第二轮仍只锁 30 秒,这个时刻应该已经能登录
	if _, _, err := auth2.Login(testAccountUser, testAccountPass, secondRound.Add(accountLockBase)); err != ErrLocked {
		t.Fatalf("second lock should be twice as long: %v", err)
	}
	if _, _, err := auth2.Login(testAccountUser, testAccountPass, secondRound.Add(2*accountLockBase+time.Second)); err != nil {
		t.Fatalf("login after doubled lock: %v", err)
	}
}

func TestRelayWithoutOrHalfConfiguredAccount(t *testing.T) {
	open := newTestRelay(t)
	if open.Auth().Enabled() {
		t.Fatal("relay without account config must not require login")
	}
	// 只填账号或只填口令都是配置错误:不能悄悄变成开放中继
	for _, cfg := range []Config{
		{DataDir: t.TempDir(), PublicURL: "https://relay.example", AuthUser: "admin"},
		{DataDir: t.TempDir(), PublicURL: "https://relay.example", AuthPassword: "short"},
		{DataDir: t.TempDir(), PublicURL: "https://relay.example", AuthUser: "admin", AuthPassword: "short"},
	} {
		if _, err := New(cfg); err == nil {
			t.Fatalf("half-configured account accepted: %+v", cfg)
		}
	}
}

func TestHealthReportsAuthMode(t *testing.T) {
	for _, tc := range []struct {
		name string
		r    *Relay
		want string
	}{
		{"off", newTestRelay(t), `{"status":"ok","auth":"off","accessKey":true}`},
		{"required", newAuthRelay(t, 0), `{"status":"ok","auth":"required","accessKey":true}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page, script := Assets()
			w := httptest.NewRecorder()
			NewServer(tc.r, page, script).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "https://relay.example/health", nil))
			if strings.TrimSpace(w.Body.String()) != tc.want {
				t.Fatalf("health=%q want=%q", w.Body.String(), tc.want)
			}
		})
	}
}

func TestLoginHTTPEndpoint(t *testing.T) {
	r := newAuthRelay(t, 0)
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	post := func(origin, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "https://relay.example/auth/login", strings.NewReader(body))
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}
	if w := post("https://evil.example", `{}`); w.Code != http.StatusForbidden {
		t.Fatalf("cross-origin login status=%d", w.Code)
	}
	if w := post("", `{"username":"admin","password":"x","extra":1}`); w.Code != http.StatusBadRequest {
		t.Fatalf("unknown-field login status=%d", w.Code)
	}
	if w := post("", strings.Repeat("a", maxLoginBytes+1)); w.Code != http.StatusBadRequest {
		t.Fatalf("oversized login status=%d", w.Code)
	}
	if w := post("", `{"username":"admin","password":"nope-nope"}`); w.Code != http.StatusUnauthorized {
		t.Fatalf("wrong credentials status=%d", w.Code)
	}
	// 桌面主进程不带 Origin
	w := post("", `{"username":"admin","password":"`+testAccountPass+`"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("login status=%d body=%s", w.Code, w.Body.String())
	}
	var resp protocol.LoginResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || resp.Token == "" || resp.ExpiresAt <= time.Now().Unix() {
		t.Fatalf("login response=%s err=%v", w.Body.String(), err)
	}
	if !r.Auth().Verify(resp.Token, time.Now()) {
		t.Fatal("token from HTTP login does not verify")
	}
	// 未启用登录的中继上这个接口不存在
	w = httptest.NewRecorder()
	NewServer(newTestRelay(t), page, script).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "https://relay.example/auth/login", strings.NewReader(`{}`)))
	if w.Code != http.StatusNotFound {
		t.Fatalf("login on open relay status=%d", w.Code)
	}
}

func TestDeviceRegistrationRequiresAccountToken(t *testing.T) {
	for _, tc := range []struct {
		name    string
		r       *Relay
		wantOK  bool
		want401 bool
	}{
		{"open relay", newTestRelay(t), true, false},
		{"auth without token", newAuthRelay(t, 0), false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dialDevice(t, tc.r, "", tc.wantOK, tc.want401)
		})
	}
	t.Run("auth with forged token", func(t *testing.T) {
		dialDevice(t, newAuthRelay(t, 0), "forged", false, true)
	})
	t.Run("auth with valid token", func(t *testing.T) {
		r := newAuthRelay(t, 0)
		token, _, err := r.Auth().Login(testAccountUser, testAccountPass, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		dialDevice(t, r, token, true, false)
	})
}

// dialDevice 真实走一次 WebSocket 升级:通过时应当收到 challenge。
func dialDevice(t *testing.T, r *Relay, token string, wantOK, want401 bool) {
	t.Helper()
	page, script := Assets()
	srv := httptest.NewServer(NewServer(r, page, script).Handler())
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	hdr := http.Header{}
	hdr.Set("Origin", "https://relay.example")
	if token != "" {
		hdr.Set("Authorization", "Bearer "+token)
	}
	conn, resp, err := websocket.Dial(ctx, "ws://"+srv.Listener.Addr().String()+"/device", &websocket.DialOptions{HTTPHeader: hdr})
	if wantOK {
		if err != nil {
			t.Fatalf("device dial: %v (status=%v)", err, statusOf(resp))
		}
		defer conn.CloseNow()
		var challenge protocol.ControlMessage
		if err := wsjson.ReadJSON(ctx, conn, &challenge); err != nil || challenge.Type != "challenge" {
			t.Fatalf("challenge=%+v err=%v", challenge, err)
		}
		return
	}
	if err == nil {
		conn.CloseNow()
		t.Fatal("device dial should have been rejected")
	}
	if want401 && statusOf(resp) != http.StatusUnauthorized {
		t.Fatalf("status=%v, want 401 (err=%v)", statusOf(resp), err)
	}
}

func statusOf(resp *http.Response) int {
	if resp == nil {
		return 0
	}
	return resp.StatusCode
}
