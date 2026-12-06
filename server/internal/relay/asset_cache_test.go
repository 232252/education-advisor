package relay

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

// proxyFor 用假的传输层架起「中继 → 电脑端」这一段:respond 看到的就是中继发给电脑端的请求。
func proxyFor(respond func(*http.Request) *http.Response) http.Handler {
	return newAppProxy(roundTripFunc(func(r *http.Request) (*http.Response, error) { return respond(r), nil }), nil)
}

func scriptResponse(r *http.Request, body string, headers map[string]string) *http.Response {
	h := http.Header{"Content-Type": []string{"application/javascript"}}
	for k, v := range headers {
		h.Set(k, v)
	}
	return &http.Response{StatusCode: 200, Header: h, Body: io.NopCloser(strings.NewReader(body)), ContentLength: int64(len(body)), Request: r}
}

// 手机的 Accept-Encoding 原样带给电脑端(电脑端的网关据此压缩);手机没带就不带。
// 以前这里一律改成 identity,电脑端永远只能发不压缩的正文。
func TestAppProxyForwardsAcceptEncoding(t *testing.T) {
	var seen []string
	h := proxyFor(func(r *http.Request) *http.Response {
		seen = append(seen, r.Header.Get("Accept-Encoding"))
		return scriptResponse(r, "ok", nil)
	})
	for _, header := range []string{"gzip, deflate, br, zstd", ""} {
		req := httptest.NewRequest(http.MethodGet, "http://relay.example/app/device/assets/app-abc12345.js", nil)
		if header != "" {
			req.Header.Set("Accept-Encoding", header)
		}
		w := httptest.NewRecorder()
		proxyAppRequest(w, req, "device", h)
		if w.Code != 200 {
			t.Fatalf("status=%d", w.Code)
		}
	}
	if !reflect.DeepEqual(seen, []string{"gzip, deflate, br, zstd", ""}) {
		t.Fatalf("Accept-Encoding seen by the desktop: %q", seen)
	}
}

// 电脑端压缩过的正文原样回给手机:编码、长度、Vary 都不动(中继不解压也不重压)。
func TestAppProxyKeepsCompressedBodyIntact(t *testing.T) {
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	if _, err := gz.Write([]byte(strings.Repeat("console.log('hello');", 300))); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	compressed := buf.Bytes()
	h := proxyFor(func(r *http.Request) *http.Response {
		// 隧道那头是 http.ReadResponse:线上的 Content-Length 原样留在头部里
		return scriptResponse(r, string(compressed), map[string]string{
			"Content-Encoding": "gzip", "Vary": "Accept-Encoding", "Content-Length": strconv.Itoa(len(compressed)),
		})
	})
	req := httptest.NewRequest(http.MethodGet, "http://relay.example/app/device/assets/app-abc12345.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	proxyAppRequest(w, req, "device", h)
	if w.Code != 200 {
		t.Fatalf("status=%d", w.Code)
	}
	if !bytes.Equal(w.Body.Bytes(), compressed) {
		t.Fatalf("compressed body was altered: %d bytes, want %d", w.Body.Len(), len(compressed))
	}
	for name, want := range map[string]string{"Content-Encoding": "gzip", "Vary": "Accept-Encoding", "Content-Length": strconv.Itoa(len(compressed))} {
		if got := w.Header().Get(name); got != want {
			t.Fatalf("%s = %q, want %q", name, got, want)
		}
	}
}

// 只有带哈希的静态资源可以让浏览器长期缓存,而且电脑端必须是说「只进浏览器缓存」;
// 其余响应(应用文档、接口、连接中心的资源、没带哈希的文件、下载)一律 no-store。
func TestAppProxyCachesOnlyHashedAssets(t *testing.T) {
	const immutable = "private, max-age=31536000, immutable"
	cases := []struct{ name, target, upstream, want string }{
		{"hashed script", "/app/device/assets/app-abc12345.js", immutable, immutable},
		{"hashed font", "/app/device/assets/inter-latin-wght-normal-Dx4kXJAl.woff2", immutable, immutable},
		{"desktop asked for a shared cache", "/app/device/assets/app-abc12345.js", "public, max-age=31536000, immutable", "no-store"},
		{"desktop did not ask", "/app/device/assets/app-abc12345.js", "", "no-store"},
		{"short-lived", "/app/device/assets/app-abc12345.js", "private, max-age=60, immutable", "no-store"},
		{"document", "/app/device/", immutable, "no-store"},
		{"unhashed asset", "/app/device/assets/app.js", immutable, "no-store"},
		{"connection-center asset", "/app/device/im/assets/app-abc12345.js", immutable, "no-store"},
		{"api", "/app/device/api/data-abc12345.js", immutable, "no-store"},
		{"outside assets", "/app/device/data-abc12345.js", immutable, "no-store"},
		{"download", "/app/device/download?ticket=t", immutable, "no-store"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := proxyFor(func(r *http.Request) *http.Response {
				return scriptResponse(r, "body", map[string]string{"Cache-Control": tc.upstream})
			})
			req := httptest.NewRequest(http.MethodGet, "http://relay.example"+tc.target, nil)
			w := httptest.NewRecorder()
			// 外层 Handler() 进来之前已经在响应上写了 no-store:代理给出的值必须取代它,而不是并列两份
			// (两份并列时浏览器按更严的那份执行,「可以长期缓存」就白给了)。
			w.Header().Set("Cache-Control", "no-store")
			proxyAppRequest(w, req, "device", h)
			if w.Code != 200 {
				t.Fatalf("status=%d", w.Code)
			}
			if got := w.Header().Values("Cache-Control"); !reflect.DeepEqual(got, []string{tc.want}) {
				t.Fatalf("Cache-Control = %q, want exactly [%q]", got, tc.want)
			}
		})
	}
}

// 电脑端连不上时的 502 也不能漏掉缓存头。
func TestAppProxyErrorsAreNotCacheable(t *testing.T) {
	h := newAppProxy(roundTripFunc(func(*http.Request) (*http.Response, error) { return nil, ErrOffline }), nil)
	req := httptest.NewRequest(http.MethodGet, "http://relay.example/app/device/assets/app-abc12345.js", nil)
	w := httptest.NewRecorder()
	w.Header().Set("Cache-Control", "no-store")
	proxyAppRequest(w, req, "device", h)
	if w.Code != http.StatusBadGateway {
		t.Fatalf("status=%d", w.Code)
	}
	if got := w.Header().Values("Cache-Control"); !reflect.DeepEqual(got, []string{"no-store"}) {
		t.Fatalf("Cache-Control = %q, want exactly [no-store]", got)
	}
}

func TestImmutableAssetCacheControl(t *testing.T) {
	cases := map[string]bool{
		"private, max-age=31536000, immutable":           true,
		"max-age=31536000, private, immutable":           true,
		"private,max-age=86400,immutable":                true,
		"public, max-age=31536000, immutable":            false,
		"public, private, max-age=31536000, immutable":   false,
		"private, max-age=31536000":                      false,
		"private, immutable":                             false,
		"private, max-age=60, immutable":                 false,
		"private, max-age=31536000, immutable, no-store": false,
		"private, max-age=31536000, immutable, no-cache": false,
		"max-age=31536000, immutable":                    false,
		"":                                               false,
	}
	for input, want := range cases {
		if got := immutableAssetCacheControl(input); got != want {
			t.Fatalf("immutableAssetCacheControl(%q) = %v, want %v", input, got, want)
		}
	}
}

func TestHashedAssetPath(t *testing.T) {
	yes := []string{
		"/assets/index-MX0IUb8B.css",
		"/assets/vendor-echarts-6RcqEadv.js",
		"/assets/inter-latin-wght-normal-Dx4kXJAl.woff2",
		"/assets/zh-_Qz9HlAY.js",
		"/assets/some.name-AbCd1234.mjs",
	}
	no := []string{
		"/", "/index.html", "/app.js", "/assets/app.js",
		"/assets/app-abc.js", "/assets/app-abc12345", "/assets/-abc12345.js",
		"/assets/app.js?v=1", "/assets/app-abc12345.js.map.json",
		"/assets/app-abcd.js", "/app-abc12345.js",
		"/assets/../app-abc12345.js", "/assets/nested/app-abc12345.js", "/assets/app-abc12345.js/",
		"/im/assets/app-abc12345.js", "/data/assets/app-abc12345.js",
		"/assets/app-abc12345.js%00",
	}
	for _, p := range yes {
		if !hashedAssetPath(p) {
			t.Fatalf("%q should be a hashed asset", p)
		}
	}
	for _, p := range no {
		if hashedAssetPath(p) {
			t.Fatalf("%q must not be treated as a hashed asset", p)
		}
	}
}
