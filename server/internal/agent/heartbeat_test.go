package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/tunnel"
	"education-advisor/server/internal/wsjson"
	"github.com/coder/websocket"
	"github.com/xtaci/smux"
)

// sessionRelay 是只够跑通 session() 的中继替身:/device 走一遍 challenge → register → registered,
// 心跳间隔由测试给,收到 pairing.create 就回 pairing.created;/device/tunnel 升级后保持 smux 会话,
// 免得 Agent 因为隧道失败去重连控制连接。silent 为 true 时注册完就不再读——它永远不回 pong。
type sessionRelay struct {
	url       string
	up        chan []byte
	down      chan []byte
	dials     atomic.Int32
	rejects   atomic.Int32
	control   atomic.Pointer[websocket.Conn]
	register  atomic.Pointer[protocol.ControlMessage]
	deviceID  string
	heartbeat time.Duration
	silent    bool
}

func newSessionRelay(t *testing.T, deviceID string, heartbeat time.Duration, silent bool) *sessionRelay {
	t.Helper()
	r := &sessionRelay{up: make(chan []byte, 256), down: make(chan []byte, 16), deviceID: deviceID, heartbeat: heartbeat, silent: silent}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/device/tunnel" {
			r.dials.Add(1)
			if r.rejects.Load() > 0 {
				r.rejects.Add(-1)
				http.Error(w, "unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		c, err := websocket.Accept(w, req, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer c.CloseNow()
		if req.URL.Path == "/device/tunnel" {
			session, err := smux.Server(websocket.NetConn(ctx, c, websocket.MessageBinary), tunnel.DefaultConfig())
			if err != nil {
				return
			}
			defer session.Close()
			<-session.CloseChan()
			return
		}
		_ = wsjson.WriteJSON(ctx, c, protocol.ControlMessage{Type: "challenge", Nonce: "challenge-nonce"})
		var reg protocol.ControlMessage
		if wsjson.ReadJSON(ctx, c, &reg) != nil || reg.Type != "register" {
			return
		}
		r.register.Store(&reg)
		r.control.Store(c)
		_ = wsjson.WriteJSON(ctx, c, protocol.ControlMessage{Type: "registered", DeviceID: r.deviceID, TunnelTicket: "ticket", HeartbeatMS: int(r.heartbeat / time.Millisecond)})
		if !r.silent {
			// 这条读循环是唯一在读的 goroutine:库只在读的时候回 pong、处理关闭帧。
			go func() {
				for {
					typ, data, err := c.Read(ctx)
					if err != nil {
						return
					}
					if typ != websocket.MessageText {
						continue
					}
					var msg protocol.ControlMessage
					if json.Unmarshal(data, &msg) == nil && msg.Type == "pairing.create" {
						_ = wsjson.WriteJSON(ctx, c, protocol.ControlMessage{Type: "pairing.created", RequestID: msg.RequestID, Payload: msg.Payload, ExpiresAt: time.Now().Add(110 * time.Second).Unix()})
						continue
					}
					if json.Unmarshal(data, &msg) == nil && msg.Type == "key.register" {
						_ = wsjson.WriteJSON(ctx, c, protocol.ControlMessage{Type: "key.registered", RequestID: msg.RequestID})
					}
					select {
					case r.up <- data:
					default:
					}
				}
			}()
		}
		for {
			select {
			case <-ctx.Done():
				return
			case msg := <-r.down:
				if c.Write(ctx, websocket.MessageText, msg) != nil {
					return
				}
			}
		}
	}))
	t.Cleanup(srv.Close)
	r.url = "http://" + srv.Listener.Addr().String()
	return r
}

// eventFeed 逐行读 Agent 写到 stdout 的事件。
type eventFeed struct {
	events chan protocol.AgentEvent
}

func newEventFeed(t *testing.T) (*eventFeed, io.Writer) {
	t.Helper()
	pr, pw := io.Pipe()
	f := &eventFeed{events: make(chan protocol.AgentEvent, 256)}
	done := make(chan struct{})
	go func() {
		defer close(done)
		scanner := bufio.NewScanner(pr)
		for scanner.Scan() {
			var ev protocol.AgentEvent
			if json.Unmarshal(scanner.Bytes(), &ev) != nil {
				continue
			}
			select {
			case f.events <- ev:
			default:
			}
		}
	}()
	t.Cleanup(func() {
		pr.Close()
		pw.Close()
		<-done
	})
	return f, pw
}

func (f *eventFeed) status(t *testing.T, what string, match func(protocol.AccessStatus) bool) protocol.AccessStatus {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case ev := <-f.events:
			if ev.Type != "status" {
				continue
			}
			var st protocol.AccessStatus
			if json.Unmarshal(ev.Status, &st) != nil {
				t.Fatalf("status event is not JSON: %s", ev.Status)
			}
			if match(st) {
				return st
			}
		case <-deadline:
			t.Fatalf("timed out waiting for status: %s", what)
			return protocol.AccessStatus{}
		}
	}
}

func (f *eventFeed) pairing(t *testing.T) protocol.RemotePairingPayload {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case ev := <-f.events:
			if ev.Type != "pairing" {
				continue
			}
			var p protocol.RemotePairingPayload
			if json.Unmarshal(ev.Pairing, &p) != nil {
				t.Fatalf("pairing event is not JSON: %s", ev.Pairing)
			}
			return p
		case <-deadline:
			t.Fatal("pairing was never emitted: the pairing.created ack was swallowed by the heartbeat ping")
			return protocol.RemotePairingPayload{}
		}
	}
}

// awaitControl 等中继替身收到指定类型的控制消息(丢弃排在前面别的消息)。
func (r *sessionRelay) awaitControl(t *testing.T, typ string) protocol.ControlMessage {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case data := <-r.up:
			var msg protocol.ControlMessage
			if json.Unmarshal(data, &msg) == nil && msg.Type == typ {
				return msg
			}
		case <-deadline:
			t.Fatalf("relay never received a %q control message", typ)
			return protocol.ControlMessage{}
		}
	}
}

// key 等下一条 key 事件(key.set / key.revoke 的应答)。
func (f *eventFeed) key(t *testing.T) protocol.AgentEvent {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case ev := <-f.events:
			if ev.Type == "key" {
				return ev
			}
		case <-deadline:
			t.Fatal("key event was never emitted")
			return protocol.AgentEvent{}
		}
	}
}

func viewerPublicKey(t *testing.T) string {
	t.Helper()
	key, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	return protocol.PublicKey(key)
}

// agentDeviceID 给出测试用 Agent 的 deviceId 与设备私钥:中继替身回 registered 时要报对 deviceId。
func agentDeviceID(t *testing.T) (string, string) {
	t.Helper()
	key, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	private, err := marshalPrivate(key)
	if err != nil {
		t.Fatal(err)
	}
	id, err := protocol.DeviceID(protocol.PublicKey(key))
	if err != nil {
		t.Fatal(err)
	}
	return id, private
}

func TestControlSessionKeepsReadingAcrossHeartbeats(t *testing.T) {
	const heartbeat = 40 * time.Millisecond
	deviceID, private := agentDeviceID(t)
	relay := newSessionRelay(t, deviceID, heartbeat, false)
	feed, out := newEventFeed(t)
	a, err := New(protocol.AgentConfig{RelayURL: relay.url, GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.Run(ctx)
	commands, commandOut := io.Pipe()
	defer commands.Close()
	defer commandOut.Close()
	go a.Commands(ctx, commands)
	feed.status(t, "registered", func(s protocol.AccessStatus) bool { return s.State == "online" && s.ConnectionMode == "relay" })

	// 跨过若干个心跳之后再发第一条上行。旧实现在这里卡死:心跳 ping 与 Read 在同一个循环里,
	// ping 等一个只能由 Read 读回来的 pong,刚读到的 pairing.created 被丢在一边。
	time.Sleep(10 * heartbeat)
	if _, err := io.WriteString(commandOut, "{\"type\":\"pair.create\",\"requestId\":\"req-1\"}\n"); err != nil {
		t.Fatal(err)
	}
	p := feed.pairing(t)
	if p.Device != deviceID || p.Code == "" {
		t.Fatalf("pairing payload=%+v", p)
	}
	relay.down <- mustRaw(protocol.ControlMessage{Type: "controller.claimed", Epoch: 1, ViewerPublicKey: viewerPublicKey(t)})
	feed.status(t, "controlled", func(s protocol.AccessStatus) bool { return s.State == "controlled" })
	time.Sleep(5 * heartbeat)
	relay.down <- mustRaw(protocol.ControlMessage{Type: "controller.revoked", Epoch: 1, Reason: "replaced"})
	feed.status(t, "back online after revoke", func(s protocol.AccessStatus) bool { return s.State == "online" })
}

func TestControlSessionEndsWhenRelayStopsPonging(t *testing.T) {
	deviceID, private := agentDeviceID(t)
	relay := newSessionRelay(t, deviceID, 40*time.Millisecond, true)
	_, out := newEventFeed(t)
	a, err := New(protocol.AgentConfig{RelayURL: relay.url, GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.Run(ctx)
	// 心跳超时 → 断开 → 退避后重连。中继永远不回 pong,第二次拨号应当在几秒内出现。
	deadline := time.After(6 * time.Second)
	for relay.dials.Load() < 2 {
		select {
		case <-deadline:
			t.Fatalf("dials=%d: the agent kept waiting on a relay that never answers heartbeat pings", relay.dials.Load())
		case <-time.After(20 * time.Millisecond):
		}
	}
}

func TestReconnectBackoffResetsAfterStableSession(t *testing.T) {
	previous := stableSession
	stableSession = 150 * time.Millisecond
	t.Cleanup(func() { stableSession = previous })
	deviceID, private := agentDeviceID(t)
	relay := newSessionRelay(t, deviceID, 40*time.Millisecond, false)
	relay.rejects.Store(2)
	feed, out := newEventFeed(t)
	a, err := New(protocol.AgentConfig{RelayURL: relay.url, GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.Run(ctx)
	// 前两次拨号被拒(退避 1 秒、2 秒),第三次接上并稳定跑了一阵。
	feed.status(t, "registered after two rejected dials", func(s protocol.AccessStatus) bool { return s.State == "online" && s.ConnectionMode == "relay" })
	time.Sleep(stableSession + 150*time.Millisecond)
	control := relay.control.Load()
	if control == nil {
		t.Fatal("relay did not keep the control connection")
	}
	before := relay.dials.Load()
	closed := time.Now()
	control.CloseNow()
	// 稳定过的会话结束后退避从头再来:约 1 秒后重连,而不是接着失败时攒下的 4 秒。
	// 不归零的话,掉线几次之后每次断开都要等满 30 秒,直到应用重启。
	deadline := time.After(3 * time.Second)
	for relay.dials.Load() <= before {
		select {
		case <-deadline:
			t.Fatalf("no reconnect within 3s of losing a stable session (dials=%d)", relay.dials.Load())
		case <-time.After(20 * time.Millisecond):
		}
	}
	if elapsed := time.Since(closed); elapsed < 500*time.Millisecond {
		t.Fatalf("reconnected after %s: the backoff was skipped entirely", elapsed)
	}
}

func TestStaleTunnelRenewalOnlyClosesItsOwnControl(t *testing.T) {
	current := newFakeRelay(t)
	a := &Agent{}
	a.conn = current.client
	// 探针用「写一帧」而不是 Ping:Ping 要有并发的 Reader 才会返回,正是这次修的那个坑。
	alive := func() error {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		return current.client.Write(ctx, websocket.MessageText, []byte(`{"type":"pong"}`))
	}
	// 旧会话的隧道协程晚一步才退出:它要换票,只能关自己那条控制连接。
	a.closeControlForTunnelRenewal(newFakeRelay(t).client)
	if err := alive(); err != nil {
		t.Fatalf("stale tunnel renewal closed the current control connection: %v", err)
	}
	a.closeControlForTunnelRenewal(current.client)
	if err := alive(); err == nil {
		t.Fatal("current control connection was not closed for tunnel renewal")
	}
}
