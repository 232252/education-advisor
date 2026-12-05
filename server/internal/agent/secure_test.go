package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"
)

// fakeRelay 是中继替身:一条真实的 WebSocket 连接,收集 Agent 的上行,并可往 Agent 发下行。
type fakeRelay struct {
	client *websocket.Conn
	up     chan []byte
	down   chan []byte
}

func newFakeRelay(t *testing.T) *fakeRelay {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	up := make(chan []byte, 256)
	down := make(chan []byte, 16)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer c.CloseNow()
		go func() {
			for {
				typ, data, err := c.Read(ctx)
				if err != nil {
					return
				}
				if typ == websocket.MessageText {
					select {
					case up <- data:
					default:
					}
				}
			}
		}()
		for {
			select {
			case <-ctx.Done():
				return
			case msg := <-down:
				if c.Write(ctx, websocket.MessageText, msg) != nil {
					return
				}
			}
		}
	}))
	t.Cleanup(cancel)
	t.Cleanup(srv.Close)
	client, _, err := websocket.Dial(ctx, "ws://"+srv.Listener.Addr().String()+"/device", nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.CloseNow() })
	return &fakeRelay{client: client, up: up, down: down}
}

// testCiphers 给 Agent 与控制端各建一个密码器(同一把密钥):Agent 发下行,控制端发上行。
func testCiphers(t *testing.T, epoch uint64) (agentSide, controller *protocol.SecureCipher) {
	t.Helper()
	key := bytes.Repeat([]byte{7}, 32)
	agentSide, err := protocol.NewSecureCipher(key, epoch, protocol.D2C, 65536)
	if err != nil {
		t.Fatal(err)
	}
	controller, err = protocol.NewSecureCipher(key, epoch, protocol.C2D, 65536)
	if err != nil {
		t.Fatal(err)
	}
	return agentSide, controller
}

// nextUp 取下一条上行帧并用控制端的密码器解密——它会严格校验序号单调递增。
func nextUp(t *testing.T, r *fakeRelay, controller *protocol.SecureCipher) (protocol.SecureFrame, protocol.InnerMessage) {
	t.Helper()
	select {
	case raw := <-r.up:
		var frame protocol.SecureFrame
		if err := json.Unmarshal(raw, &frame); err != nil {
			t.Fatalf("upstream frame: %v", err)
		}
		plain, err := controller.Open(raw)
		if err != nil {
			t.Fatalf("controller rejected upstream frame seq=%d: %v", frame.Seq, err)
		}
		var inner protocol.InnerMessage
		if err := json.Unmarshal(plain, &inner); err != nil {
			t.Fatal(err)
		}
		return frame, inner
	case <-time.After(3 * time.Second):
		t.Fatal("no upstream frame")
		return protocol.SecureFrame{}, protocol.InnerMessage{}
	}
}

func TestHandoverWithoutDataChannelDeclinesAndStaysOnRelay(t *testing.T) {
	a := &Agent{allowRelay: true, epoch: 3}
	var controller *protocol.SecureCipher
	a.cipher, controller = testCiphers(t, 3)
	relay := newFakeRelay(t)
	a.conn = relay.client

	if err := a.signal(3, agentSignal{Type: "handover", Step: "offer"}); err != nil {
		t.Fatal(err)
	}
	_, inner := nextUp(t, relay, controller)
	var notice agentSignal
	if err := json.Unmarshal(inner.Payload, &notice); err != nil {
		t.Fatal(err)
	}
	if notice.Type != "handover" || notice.Step != "ready" || notice.OK {
		t.Fatalf("expected a declining ready, got %+v", notice)
	}
	a.sendMu.Lock()
	viaDC := a.d2cViaDC
	a.sendMu.Unlock()
	if viaDC {
		t.Fatal("downlink switched to a DataChannel that is not open")
	}
	// 之后 rpc 仍走 WSS,序号紧接 ready 之后
	if err := a.sendInner(3, protocol.InnerMessage{Kind: "rpc", Payload: []byte(`"after"`) }); err != nil {
		t.Fatal(err)
	}
	frame, inner := nextUp(t, relay, controller)
	if inner.Kind != "rpc" || frame.Dir != protocol.D2C || string(inner.Payload) != `"after"` {
		t.Fatalf("unexpected frame %+v %+v", frame, inner)
	}
	if err := a.signal(3, agentSignal{Type: "handover", Step: "go"}); err != nil {
		t.Fatalf("go without a peer: %v", err)
	}
	if err := a.signal(3, agentSignal{Type: "handover", Step: "sideways"}); err == nil {
		t.Fatal("unknown handover step accepted")
	}
}

// pionPair 建一条真实的 DataChannel(控制端 → Agent 端),返回控制端的那一端。
func pionPair(t *testing.T, onAgentDataChannel func(*webrtc.DataChannel)) *webrtc.DataChannel {
	t.Helper()
	offerer, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = offerer.Close() })
	answerer, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = answerer.Close() })
	answerer.OnDataChannel(onAgentDataChannel)
	offerCandidates := make(chan *webrtc.ICECandidate, 16)
	answerCandidates := make(chan *webrtc.ICECandidate, 16)
	offerer.OnICECandidate(func(c *webrtc.ICECandidate) { offerCandidates <- c })
	answerer.OnICECandidate(func(c *webrtc.ICECandidate) { answerCandidates <- c })
	dc, err := offerer.CreateDataChannel(protocol.DataChannelLabel, nil)
	if err != nil {
		t.Fatal(err)
	}
	offer, err := offerer.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := offerer.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	if err := answerer.SetRemoteDescription(offer); err != nil {
		t.Fatal(err)
	}
	answer, err := answerer.CreateAnswer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := answerer.SetLocalDescription(answer); err != nil {
		t.Fatal(err)
	}
	for _, pc := range []*webrtc.PeerConnection{offerer, answerer} {
		select {
		case <-webrtc.GatheringCompletePromise(pc):
		case <-time.After(5 * time.Second):
			t.Fatal("ICE gathering timeout")
		}
	}
	if err := offerer.SetRemoteDescription(answer); err != nil {
		t.Fatal(err)
	}
	for len(offerCandidates) > 0 {
		c := <-offerCandidates
		if c != nil {
			if err := answerer.AddICECandidate(c.ToJSON()); err != nil {
				t.Fatal(err)
			}
		}
	}
	for len(answerCandidates) > 0 {
		c := <-answerCandidates
		if c != nil {
			if err := offerer.AddICECandidate(c.ToJSON()); err != nil {
				t.Fatal(err)
			}
		}
	}
	deadline := time.Now().Add(5 * time.Second)
	for dc.ReadyState() != webrtc.DataChannelStateOpen && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if dc.ReadyState() != webrtc.DataChannelStateOpen {
		t.Fatal("data channel did not open")
	}
	return dc
}

func TestHandoverMovesDownlinkToDataChannelWithoutReordering(t *testing.T) {
	a := &Agent{allowRelay: true, epoch: 5}
	var controller *protocol.SecureCipher
	a.cipher, controller = testCiphers(t, 5)
	relay := newFakeRelay(t)
	a.conn = relay.client

	agentOpened := make(chan struct{})
	onChannel := func(dc *webrtc.DataChannel) {
		dc.OnOpen(func() {
			a.mu.Lock()
			a.dc = dc
			a.mu.Unlock()
			close(agentOpened)
		})
	}
	controllerSide := pionPair(t, onChannel)
	received := make(chan []byte, 64)
	controllerSide.OnMessage(func(msg webrtc.DataChannelMessage) {
		received <- append([]byte(nil), msg.Data...)
	})
	select {
	case <-agentOpened:
	case <-time.After(3 * time.Second):
		t.Fatal("agent-side data channel did not open")
	}

	// 切换前:两条 rpc 经 WSS 下行
	for _, text := range []string{`"one"`, `"two"`} {
		if err := a.sendInner(5, protocol.InnerMessage{Kind: "rpc", Payload: []byte(text)}); err != nil {
			t.Fatal(err)
		}
	}
	_, first := nextUp(t, relay, controller)
	_, second := nextUp(t, relay, controller)
	if string(first.Payload) != `"one"` || string(second.Payload) != `"two"` {
		t.Fatalf("relay downlink order: %s %s", first.Payload, second.Payload)
	}
	// DataChannel 打开本身不改变通道:只有握手才切
	a.sendMu.Lock()
	viaDC := a.d2cViaDC
	a.sendMu.Unlock()
	if viaDC {
		t.Fatal("an open DataChannel alone switched the downlink")
	}

	// offer → ready:ready 是 WSS 上最后一条下行
	if err := a.signal(5, agentSignal{Type: "handover", Step: "offer"}); err != nil {
		t.Fatal(err)
	}
	readyFrame, ready := nextUp(t, relay, controller)
	var notice agentSignal
	if err := json.Unmarshal(ready.Payload, &notice); err != nil {
		t.Fatal(err)
	}
	if notice.Type != "handover" || notice.Step != "ready" || !notice.OK {
		t.Fatalf("expected an accepting ready, got %+v", notice)
	}
	a.sendMu.Lock()
	viaDC = a.d2cViaDC
	a.sendMu.Unlock()
	if !viaDC {
		t.Fatal("downlink did not switch to the DataChannel")
	}

	// 切换后的下行只到 DataChannel,序号紧接 ready;WSS 上不再出现任何帧
	if err := a.sendInner(5, protocol.InnerMessage{Kind: "rpc", Payload: []byte(`"three"`)}); err != nil {
		t.Fatal(err)
	}
	select {
	case raw := <-received:
		plain, err := controller.Open(raw)
		if err != nil {
			t.Fatalf("controller rejected DataChannel frame: %v", err)
		}
		var frame protocol.SecureFrame
		var viaChannel protocol.InnerMessage
		_ = json.Unmarshal(raw, &frame)
		_ = json.Unmarshal(plain, &viaChannel)
		if viaChannel.Kind != "rpc" || string(viaChannel.Payload) != `"three"` {
			t.Fatalf("DataChannel payload=%s", plain)
		}
		if frame.Seq != readyFrame.Seq+1 {
			t.Fatalf("DataChannel frame seq=%d (ready=%d)", frame.Seq, readyFrame.Seq)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("downlink frame never arrived on the DataChannel")
	}
	select {
	case raw := <-relay.up:
		t.Fatalf("frame leaked to WSS after ready: %s", raw)
	case <-time.After(150 * time.Millisecond):
	}
	if err := a.signal(5, agentSignal{Type: "handover", Step: "go"}); err != nil {
		t.Fatal(err)
	}

	// DataChannel 断开 + fallback:下行退回 WSS,序号仍然连续
	a.mu.Lock()
	a.dc = nil
	a.mu.Unlock()
	if err := a.signal(5, agentSignal{Type: "handover", Step: "fallback"}); err != nil {
		t.Fatal(err)
	}
	if err := a.sendInner(5, protocol.InnerMessage{Kind: "rpc", Payload: []byte(`"four"`)}); err != nil {
		t.Fatal(err)
	}
	frame, back := nextUp(t, relay, controller)
	if string(back.Payload) != `"four"` || frame.Seq != readyFrame.Seq+2 {
		t.Fatalf("fallback frame seq=%d payload=%s", frame.Seq, back.Payload)
	}
}

func TestDownlinkSequenceFollowsWriteOrderUnderConcurrency(t *testing.T) {
	a := &Agent{allowRelay: true, epoch: 9}
	var controller *protocol.SecureCipher
	a.cipher, controller = testCiphers(t, 9)
	relay := newFakeRelay(t)
	a.conn = relay.client
	const frames = 60
	var wg sync.WaitGroup
	for i := 0; i < frames; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_ = a.sendInner(9, protocol.InnerMessage{Kind: "rpc", Payload: mustRaw(i)})
		}(i)
	}
	wg.Wait()
	// 控制端严格校验「序号单调递增」:任何一对并发密封乱序,这里就会被拒
	for i := 0; i < frames; i++ {
		nextUp(t, relay, controller)
	}
}

func TestApplyLinkEventOnlyForOwnRequestAfterRelayAck(t *testing.T) {
	var out bytes.Buffer
	a := &Agent{out: &out, deviceID: "device", cfg: protocol.AgentConfig{RelayURL: "https://relay.example"}, allowRelay: true}
	// 没有控制连接:命令失败,不出事件(没有中继签发的申请码就没有二维码)
	if err := a.CreateApplyLink("req-1"); err == nil {
		t.Fatal("expected offline error")
	}
	if out.Len() != 0 {
		t.Fatalf("premature apply event: %s", out.String())
	}
	if err := a.CreateApplyLink(""); err == nil {
		t.Fatal("empty request id accepted")
	}
	relay := newFakeRelay(t)
	a.conn = relay.client
	if err := a.CreateApplyLink("req-2"); err != nil {
		t.Fatal(err)
	}
	select {
	case raw := <-relay.up:
		var msg protocol.ControlMessage
		if err := json.Unmarshal(raw, &msg); err != nil || msg.Type != "apply.create" || msg.RequestID != "req-2" {
			t.Fatalf("control message=%s", raw)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("apply.create never sent")
	}
	// 别的请求号的应答、换了设备的载荷、没有申请码的载荷都不认
	_ = a.control(context.Background(), nil, protocol.ControlMessage{Type: "apply.created", RequestID: "other", Payload: mustRaw(protocol.RemoteApplyPayload{Code: "x"})})
	for _, p := range []protocol.RemoteApplyPayload{
		{V: 1, Device: "another-device", Code: "c", Expires: 1},
		{V: 1, Device: "device", Expires: 1},
	} {
		if err := a.control(context.Background(), nil, protocol.ControlMessage{Type: "apply.created", RequestID: "req-2", Payload: mustRaw(p)}); err == nil {
			t.Fatalf("invalid apply response accepted: %+v", p)
		}
	}
	if out.Len() != 0 {
		t.Fatalf("unsolicited ack emitted an apply event: %s", out.String())
	}
	payload := protocol.RemoteApplyPayload{V: 1, Relay: "https://relay.example", Device: "device", Code: "apply-code", Expires: time.Now().Add(600 * time.Second).Unix()}
	if err := a.control(context.Background(), nil, protocol.ControlMessage{Type: "apply.created", RequestID: "req-2", ExpiresAt: payload.Expires, Payload: mustRaw(payload)}); err != nil {
		t.Fatal(err)
	}
	var event protocol.AgentEvent
	if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &event); err != nil {
		t.Fatalf("apply event: %v (%s)", err, out.String())
	}
	var got protocol.RemoteApplyPayload
	if err := json.Unmarshal(event.Apply, &got); err != nil || event.Type != "apply" || event.RequestID != "req-2" || got.Code != "apply-code" {
		t.Fatalf("apply event=%s", out.String())
	}
	// 同一请求号的重复应答不再出事件
	out.Reset()
	_ = a.control(context.Background(), nil, protocol.ControlMessage{Type: "apply.created", RequestID: "req-2", Payload: mustRaw(payload)})
	if out.Len() != 0 {
		t.Fatalf("duplicate ack emitted another event: %s", out.String())
	}
}

func TestRelayRejectionReportsAuthEvent(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		want   bool
	}{
		{"unauthorized", http.StatusUnauthorized, true},
		{"server error", http.StatusBadGateway, false},
		{"no response", 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var out bytes.Buffer
			a := &Agent{out: &out}
			var resp *http.Response
			if tc.status != 0 {
				resp = &http.Response{StatusCode: tc.status}
			}
			a.reportRelayRejection(resp)
			if !tc.want {
				if out.Len() != 0 {
					t.Fatalf("unexpected event: %s", out.String())
				}
				return
			}
			if !strings.Contains(out.String(), `"type":"auth"`) {
				t.Fatalf("auth event missing: %s", out.String())
			}
		})
	}
}
