package relay

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"education-advisor/server/internal/tunnel"
	"github.com/xtaci/smux"
)

func TestBindTunnelTicketRemainsUsableForHTTP(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Authorization") != "Bearer bridge-token" {
			t.Errorf("bridge token missing")
		}
		_, _ = io.WriteString(w, "tunnel-ok")
	}))
	defer backend.Close()

	relayConn, agentConn := net.Pipe()
	serverCfg := smux.DefaultConfig()
	serverCfg.Version = 2
	clientCfg := smux.DefaultConfig()
	clientCfg.Version = 2
	serverSession, err := smux.Server(relayConn, serverCfg)
	if err != nil {
		t.Fatal(err)
	}
	agentSession, err := smux.Client(agentConn, clientCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer serverSession.Close()
	defer agentSession.Close()
	go tunnel.HandleConnection(agentSession, "bridge-token", backend.URL)

	boundID, err := r.BindTunnelTicket(d.ticket, serverSession)
	if err != nil {
		t.Fatalf("bind tunnel: %v", err)
	}
	if boundID != d.id {
		t.Fatalf("bound device=%s want=%s", boundID, d.id)
	}
	if r.ActiveTunnel(d.id) != serverSession {
		t.Fatal("active tunnel was not retained")
	}
	if _, err := r.BindTunnelTicket(d.ticket, serverSession); err == nil {
		t.Fatal("one-time ticket was reused")
	}

	transport := &tunnel.Transport{Provider: serverSession}
	req, err := http.NewRequest(http.MethodGet, "http://relay.example/", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := transport.RoundTrip(req)
	if err != nil {
		t.Fatalf("HTTP through bound tunnel: %v", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil || string(body) != "tunnel-ok" {
		t.Fatalf("body=%q err=%v", body, err)
	}

	r.DetachControl(d.id, d.control)
	if r.ActiveTunnel(d.id) != nil {
		t.Fatal("device-offline did not clear tunnel")
	}
}

func TestBindTunnelTicketRejectsStaleEpoch(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	r.Revoke(d.id, "owner")
	relayConn, agentConn := net.Pipe()
	defer relayConn.Close()
	defer agentConn.Close()
	session, err := newSmuxServer(relayConn)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	if _, err := r.BindTunnelTicket(d.ticket, session); err == nil {
		t.Fatal("stale-epoch ticket accepted")
	}
	if r.ActiveTunnel(d.id) != nil {
		t.Fatal("failed bind installed a tunnel")
	}
}
