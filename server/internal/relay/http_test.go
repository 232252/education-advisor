package relay

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestAppProxyAllowsPOSTUpload(t *testing.T) {
	var method, path, body string
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		method = r.Method
		path = r.URL.Path
		b, _ := io.ReadAll(r.Body)
		body = string(b)
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"text/plain"}}, Body: io.NopCloser(strings.NewReader("uploaded")), ContentLength: 8, Request: r}, nil
	})
	h := newAppProxy(transport, nil)
	req := httptest.NewRequest(http.MethodPost, "http://relay.example/app/device/upload", strings.NewReader("file"))
	req.Header.Set("Authorization", "Bearer guest")
	req.Header.Set("Cookie", "guest=1")
	w := httptest.NewRecorder()
	proxyAppRequest(w, req, "device", h)
	if w.Code != 200 || w.Body.String() != "uploaded" {
		t.Fatalf("status=%d body=%q", w.Code, w.Body.String())
	}
	if method != http.MethodPost || path != "/upload" || body != "file" {
		t.Fatalf("request %s %s %q", method, path, body)
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("upload response cacheable")
	}
}

func TestStripAppPrefix(t *testing.T) {
	tests := []struct {
		name, target, wantPath, wantRawPath, wantQuery string
	}{
		{name: "bare mount", target: "/app/device?x=1", wantPath: "/", wantQuery: "x=1"},
		{name: "mount slash", target: "/app/device/", wantPath: "/"},
		{name: "static", target: "/app/device/assets/app.js?v=1", wantPath: "/assets/app.js", wantQuery: "v=1"},
		{name: "upload", target: "/app/device/upload?name=a", wantPath: "/upload", wantQuery: "name=a"},
		{name: "im", target: "/app/device/im/rooms/1?x=%2F", wantPath: "/im/rooms/1", wantQuery: "x=%2F"},
		{name: "escaped slash", target: "/app/device/a%2Fb?x=1", wantPath: "/a/b", wantRawPath: "/a%2Fb", wantQuery: "x=1"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://relay.example"+tt.target, nil)
			original := req.URL.String()
			got := stripAppPrefix(req, "device")
			if got.URL.Path != tt.wantPath || got.URL.RawPath != tt.wantRawPath || got.URL.RawQuery != tt.wantQuery {
				t.Fatalf("got path=%q raw=%q query=%q", got.URL.Path, got.URL.RawPath, got.URL.RawQuery)
			}
			if req.URL.String() != original {
				t.Fatal("original request URL was mutated")
			}
		})
	}
}

func TestAppProxyRestoresStaticUploadAndIMPaths(t *testing.T) {
	tests := []struct {
		name, method, target, body, wantPath, wantQuery string
	}{
		{name: "static", method: http.MethodGet, target: "/app/device/assets/app.js?v=1", wantPath: "/assets/app.js", wantQuery: "v=1"},
		{name: "upload", method: http.MethodPost, target: "/app/device/upload?name=a", body: "file", wantPath: "/upload", wantQuery: "name=a"},
		{name: "im", method: http.MethodGet, target: "/app/device/im/rooms/1?x=%2F", wantPath: "/im/rooms/1", wantQuery: "x=%2F"},
		{name: "im websocket", method: http.MethodGet, target: "/app/device/im/ws?room=1", wantPath: "/im/ws", wantQuery: "room=1"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var gotMethod, gotPath, gotQuery, gotBody string
			transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
				gotMethod, gotPath, gotQuery = r.Method, r.URL.Path, r.URL.RawQuery
				if r.Body != nil {
					b, _ := io.ReadAll(r.Body)
					gotBody = string(b)
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"text/plain"}}, Body: io.NopCloser(strings.NewReader("ok")), ContentLength: 2, Request: r}, nil
			})
			h := newAppProxy(transport, nil)
			req := httptest.NewRequest(tt.method, "http://relay.example"+tt.target, strings.NewReader(tt.body))
			w := httptest.NewRecorder()
			proxyAppRequest(w, req, "device", h)
			if w.Code != 200 {
				t.Fatalf("status=%d", w.Code)
			}
			if gotMethod != tt.method || gotPath != tt.wantPath || gotQuery != tt.wantQuery || gotBody != tt.body {
				t.Fatalf("got %s %s?%s body=%q", gotMethod, gotPath, gotQuery, gotBody)
			}
		})
	}
}

func TestIMWebSocketIsNotSecureControlRoute(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	p := createTestPairing(t, r, d)
	claim, sessionID, err := r.Claim(p.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	page, script := Assets()
	srv := NewServer(r, page, script)
	req := httptest.NewRequest(http.MethodGet, "http://relay.example/app/"+d.id+"/im/ws", nil)
	req.AddCookie(r.SessionCookie(d.id, claim.Epoch, sessionID))
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, req)
	if w.Code != http.StatusBadGateway {
		t.Fatalf("/im/ws was hijacked by secure control route: status=%d", w.Code)
	}
}

func TestAppProxyDoesNotInjectBrowserScript(t *testing.T) {
	const html = "<!doctype html><html><head><title>webui</title></head><body>ok</body></html>"
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"text/html"}}, Body: io.NopCloser(strings.NewReader(html)), ContentLength: int64(len(html)), Request: r}, nil
	})
	h := newAppProxy(transport, nil)
	req := httptest.NewRequest(http.MethodGet, "http://relay.example/app/device/", nil)
	w := httptest.NewRecorder()
	proxyAppRequest(w, req, "device", h)
	if w.Code != 200 || w.Body.String() != html {
		t.Fatalf("HTML was modified: status=%d body=%q", w.Code, w.Body.String())
	}
}

func TestAppRouteIsNotGETOnly(t *testing.T) {
	r := newTestRelay(t)
	page, script := Assets()
	srv := NewServer(r, page, script)
	req := httptest.NewRequest(http.MethodPost, "http://relay.example/app/unknown/upload", nil)
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, req)
	if w.Code == http.StatusMethodNotAllowed {
		t.Fatal("app route still GET-only")
	}
}

func TestClaimHTTPAndOrigin(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	p := createTestPairing(t, r, d)
	page, script := Assets()
	srv := NewServer(r, page, script)
	payload := `{"code":"` + p.Code + `","eph":"` + viewerKey(t) + `"}`
	req := httptest.NewRequest(http.MethodPost, "http://relay.example/pair/claim", strings.NewReader(payload))
	req.Header.Set("Origin", "https://relay.example")
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("claim status=%d body=%s", w.Code, w.Body.String())
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != "ea-remote-session" || !cookies[0].Secure || !cookies[0].HttpOnly {
		t.Fatalf("bad cookies %#v", cookies)
	}
	req = httptest.NewRequest(http.MethodPost, "http://relay.example/pair/claim", strings.NewReader(payload))
	req.Header.Set("Origin", "https://evil.example")
	w = httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("bad origin status=%d", w.Code)
	}
}

func TestRateLimitAppliesToUnpairedRequests(t *testing.T) {
	r := newTestRelay(t)
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	throttled := 0
	for i := 0; i < 45; i++ {
		req := httptest.NewRequest(http.MethodGet, "http://relay.example/app/unknown/", nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code == http.StatusTooManyRequests {
			throttled++
		}
	}
	if throttled != 5 {
		t.Fatalf("unpaired requests beyond the 40-request budget: throttled=%d, want 5", throttled)
	}
}

func TestPairedAppRequestsAreNotRateLimited(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	p := createTestPairing(t, r, d)
	claim, sessionID, err := r.Claim(p.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	page, script := Assets()
	handler := NewServer(r, page, script).Handler()
	// Drain the per-address budget first: paired traffic must not depend on it.
	for i := 0; i < 45; i++ {
		req := httptest.NewRequest(http.MethodPost, "http://relay.example/pair/claim", strings.NewReader("{}"))
		req.Header.Set("Origin", "https://relay.example")
		handler.ServeHTTP(httptest.NewRecorder(), req)
	}
	throttled := 0
	for i := 0; i < 120; i++ {
		req := httptest.NewRequest(http.MethodGet, "http://relay.example/app/"+d.id+"/assets/app.js", nil)
		req.AddCookie(r.SessionCookie(d.id, claim.Epoch, sessionID))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code == http.StatusTooManyRequests {
			throttled++
		}
	}
	if throttled != 0 {
		t.Fatalf("paired app requests were throttled: %d of 120", throttled)
	}
	// A forged session cookie must not buy the bypass.
	req := httptest.NewRequest(http.MethodGet, "http://relay.example/app/"+d.id+"/assets/app.js", nil)
	req.AddCookie(&http.Cookie{Name: "ea-remote-session", Value: "forged.value"})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("forged session status=%d, want %d", w.Code, http.StatusTooManyRequests)
	}
}
