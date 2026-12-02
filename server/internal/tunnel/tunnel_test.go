package tunnel

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/xtaci/smux"
)

func smuxPair(t *testing.T) (*smux.Session, *smux.Session) {
	t.Helper()
	a, b := net.Pipe()
	serverCfg := smux.DefaultConfig()
	serverCfg.Version = 2
	clientCfg := smux.DefaultConfig()
	clientCfg.Version = 2
	server, err := smux.Server(a, serverCfg)
	if err != nil {
		t.Fatal(err)
	}
	client, err := smux.Client(b, clientCfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { server.Close(); client.Close() })
	return server, client
}

func TestSmuxHTTPHeaderInjectionAndStripping(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/upload" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		if r.Host != r.URL.Host && !strings.HasPrefix(r.Host, "127.0.0.1:") {
			t.Errorf("public Host leaked: %s", r.Host)
		}
		if r.Header.Get("Origin") != "https://relay.example" {
			t.Errorf("origin lost: %q", r.Header.Get("Origin"))
		}
		if r.Header.Get("Authorization") != "Bearer bridge-secret" {
			t.Errorf("bridge token not injected: %q", r.Header.Get("Authorization"))
		}
		if r.Header.Get("Cookie") != "" || r.Header.Get("X-EA-Token") != "" {
			t.Error("visitor credential leaked")
		}
		if r.ContentLength != 7 {
			t.Errorf("content length changed: %d", r.ContentLength)
		}
		body, err := io.ReadAll(r.Body)
		if err != nil || string(body) != "payload" {
			t.Errorf("body=%q err=%v", body, err)
		}
		w.Header().Set("Content-Type", "text/plain")
		_, _ = io.WriteString(w, "ok")
	}))
	defer gateway.Close()
	server, client := smuxPair(t)
	go HandleConnection(server, "bridge-secret", gateway.URL)
	transport := &Transport{Provider: staticProvider{client}}
	req, err := http.NewRequest(http.MethodPost, "http://relay.example/upload", strings.NewReader("payload"))
	if err != nil {
		t.Fatal(err)
	}
	req.Host = "relay.example"
	req.Header.Set("Origin", "https://relay.example")
	req.Header.Set("Authorization", "Bearer guest")
	req.Header.Set("Cookie", "guest=1")
	req.Header.Set("X-EA-Token", "guest")
	resp, err := transport.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil || string(body) != "ok" {
		t.Fatalf("response=%q err=%v", body, err)
	}
}

type staticProvider struct{ session *smux.Session }

func (p staticProvider) OpenStream() (*smux.Stream, error) { return p.session.OpenStream() }

func TestSmuxWebSocketUpgradeRoundTrip(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "https://relay.example" {
			t.Errorf("bad origin %q", r.Header.Get("Origin"))
			return
		}
		if r.Header.Get("Authorization") != "Bearer bridge-secret" {
			t.Errorf("bad bridge auth")
			return
		}
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: []string{"https://relay.example"}})
		if err != nil {
			return
		}
		defer c.CloseNow()
		typ, data, err := c.Read(context.Background())
		if err != nil {
			return
		}
		_ = c.Write(context.Background(), typ, data)
	}))
	defer backend.Close()
	server, client := smuxPair(t)
	go HandleConnection(server, "bridge-secret", backend.URL)
	transport := &Transport{Provider: staticProvider{client}}
	proxy := &httputil.ReverseProxy{Transport: transport, Rewrite: func(pr *httputil.ProxyRequest) { pr.Out.URL.Scheme = "http"; pr.Out.URL.Host = pr.In.Host }, FlushInterval: -1}
	front := httptest.NewServer(proxy)
	defer front.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	hdr := http.Header{}
	hdr.Set("Origin", "https://relay.example")
	hdr.Set("Authorization", "Bearer guest")
	hdr.Set("Cookie", "guest=1")
	u, _ := url.Parse(front.URL)
	u.Scheme = "ws"
	u.Path = "/app/device/im/ws"
	conn, _, err := websocket.Dial(ctx, u.String(), &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	if err := conn.Write(ctx, websocket.MessageText, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	typ, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if typ != websocket.MessageText || string(data) != "hello" {
		t.Fatalf("upgrade echo %d %q", typ, data)
	}
}

func TestLimitedBodyEnforcesChunkedLimit(t *testing.T) {
	b := &limitedBody{ReadCloser: io.NopCloser(strings.NewReader("abcdef")), remaining: 3}
	buf := make([]byte, 8)
	n, err := b.Read(buf)
	if n != 3 || err != nil {
		t.Fatalf("first read n=%d err=%v", n, err)
	}
	if _, err := b.Read(buf); err == nil {
		t.Fatal("oversized body accepted")
	}
}
