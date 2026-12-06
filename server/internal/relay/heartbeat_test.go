package relay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/wsjson"
	"github.com/coder/websocket"
)

// 心跳调快到 40 毫秒:用例在一秒内跨过十几个心跳周期。
const fastHeartbeat = 40 * time.Millisecond

func newFastRelay(t *testing.T) *Relay {
	t.Helper()
	r, err := New(Config{DataDir: t.TempDir(), PublicURL: "https://relay.example", AllowedOrigin: "https://relay.example", Heartbeat: fastHeartbeat})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close() })
	return r
}

func newRelayServer(t *testing.T, r *Relay) *httptest.Server {
	t.Helper()
	page, script := Assets()
	srv := httptest.NewServer(NewServer(r, page, script).Handler())
	t.Cleanup(srv.Close)
	return srv
}

func expectRouted(t *testing.T, d testDevice, frame []byte) {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case msg := <-d.agent.messages:
			if raw, ok := msg.(json.RawMessage); ok {
				if string(raw) != string(frame) {
					t.Fatalf("routed frame=%s want=%s", raw, frame)
				}
				return
			}
		case <-deadline:
			t.Fatalf("secure frame never reached the agent: %s", frame)
		}
	}
}

func TestVisitorKeepsRoutingAcrossHeartbeats(t *testing.T) {
	r := newFastRelay(t)
	d := registerTestDevice(t, r, true)
	p := createTestPairing(t, r, d)
	claim, sessionID, err := r.Claim(p.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	srv := newRelayServer(t, r)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	hdr := http.Header{}
	hdr.Set("Origin", "https://relay.example")
	cookie := r.SessionCookie(d.id, claim.Epoch, sessionID)
	hdr.Set("Cookie", cookie.Name+"="+cookie.Value)
	conn, _, err := websocket.Dial(ctx, "ws://"+srv.Listener.Addr().String()+"/app/"+d.id+"/ws", &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		t.Fatalf("visitor dial: %v", err)
	}
	defer conn.CloseNow()
	// 控制端照常在读(浏览器就是这样):库只在读的时候才回 pong。
	go func() {
		for {
			if _, _, err := conn.Read(ctx); err != nil {
				return
			}
		}
	}()
	time.Sleep(10 * fastHeartbeat)
	first := fakeFrame(t, claim.Epoch, protocol.C2D)
	if err := conn.Write(ctx, websocket.MessageText, first); err != nil {
		t.Fatal(err)
	}
	expectRouted(t, d, first)
	// 第二帧才照出缺陷:旧实现在路由完第一帧后停进 Ping 等 pong,之后再不读手机发来的任何东西。
	second := fakeFrame(t, claim.Epoch, protocol.C2D)
	if err := conn.Write(ctx, websocket.MessageText, second); err != nil {
		t.Fatal(err)
	}
	expectRouted(t, d, second)
}

func TestDeviceHeartbeatDropsAgentThatNeverPongs(t *testing.T) {
	r := newFastRelay(t)
	srv := newRelayServer(t, r)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	hdr := http.Header{}
	hdr.Set("Origin", "https://relay.example")
	conn, _, err := websocket.Dial(ctx, "ws://"+srv.Listener.Addr().String()+"/device", &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		t.Fatalf("device dial: %v", err)
	}
	defer conn.CloseNow()
	var challenge protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &challenge); err != nil || challenge.Type != "challenge" {
		t.Fatalf("challenge=%+v err=%v", challenge, err)
	}
	key, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	proof, err := protocol.SignNonce(key, challenge.Nonce)
	if err != nil {
		t.Fatal(err)
	}
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "register", PublicKey: protocol.PublicKey(key), Proof: proof, DeviceName: "silent"}); err != nil {
		t.Fatal(err)
	}
	var registered protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &registered); err != nil || registered.Type != "registered" {
		t.Fatalf("registered=%+v err=%v", registered, err)
	}
	// 注册完就不再读:库只在读的时候回 pong。心跳超时之后,中继应当把这台设备当作掉线。
	host, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	code, err := protocol.RandomBytes(16)
	if err != nil {
		t.Fatal(err)
	}
	deviceID := registered.DeviceID
	payload := protocol.RemotePairingPayload{V: 1, Relay: "https://relay.example", Device: deviceID, Pub: protocol.PublicKey(key), Eph: protocol.PublicKey(host), Code: protocol.EncodeBytes(code), Expires: time.Now().Add(110 * time.Second).Unix()}
	if payload.Sig, err = protocol.SignPayload(key, payload); err != nil {
		t.Fatal(err)
	}
	deadline := time.After(5 * time.Second)
	for {
		// 设备掉线后控制连接被撤下,再让它签发配对码会报 ErrOffline。
		err := r.CreatePairing(deviceID, payload, time.Now())
		if errors.Is(err, ErrOffline) {
			return
		}
		if err != nil {
			t.Fatalf("pairing before heartbeat timeout: %v", err)
		}
		select {
		case <-deadline:
			t.Fatal("relay kept a device that never answers heartbeat pings")
		case <-time.After(20 * time.Millisecond):
		}
	}
}
