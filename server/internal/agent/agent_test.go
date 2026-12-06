package agent

import (
	"bytes"
	"context"
	"io"
	"strings"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
	"github.com/pion/webrtc/v4"
)

func TestAllowRelayOnlyBlocksRPCFallback(t *testing.T) {
	a := &Agent{allowRelay: false, epoch: 4}
	key := bytes.Repeat([]byte{1}, 32)
	cipher, err := protocol.NewSecureCipher(key, 4, protocol.D2C, 4096)
	if err != nil {
		t.Fatal(err)
	}
	a.cipher = cipher
	if err := a.sendInner(4, protocol.InnerMessage{Kind: "rpc", Payload: []byte(`"hello"`)}); err == nil || !strings.Contains(err.Error(), "relay disabled") {
		t.Fatalf("RPC fallback error=%v", err)
	}
	if err := a.sendInner(4, protocol.InnerMessage{Kind: "signal", Payload: []byte(`{"type":"offer"}`)}); err == nil || strings.Contains(err.Error(), "relay disabled") {
		t.Fatalf("signal should use authenticated WSS: %v", err)
	}
}

func TestPairingOnlyEmittedAfterRelayAck(t *testing.T) {
	var out bytes.Buffer
	a := &Agent{out: &out, deviceID: "device", cfg: protocol.AgentConfig{RelayURL: "https://relay.example"}, allowRelay: true}
	key, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	a.key = key
	a.deviceID, _ = protocol.DeviceID(protocol.PublicKey(a.key))
	// No control connection: command fails and no QR event is emitted.
	if err := a.CreatePairing("request-1"); err == nil {
		t.Fatal("expected offline error")
	}
	if out.Len() != 0 {
		t.Fatalf("premature pairing event: %s", out.String())
	}
	a.control(context.Background(), nil, protocol.ControlMessage{Type: "pairing.created", RequestID: "other"})
	if out.Len() != 0 {
		t.Fatal("unsolicited ack emitted pairing")
	}
}

func TestActivateConsumesPairing(t *testing.T) {
	host, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	viewer, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	pkcs8, err := marshalPrivate(host)
	if err != nil {
		t.Fatal(err)
	}
	code, err := protocol.RandomBytes(16)
	if err != nil {
		t.Fatal(err)
	}
	pairing := &protocol.RemotePairingPayload{Code: protocol.EncodeBytes(code)}
	a := &Agent{out: io.Discard, pairing: pairing, pairingExpires: 123, hostPrivateKey: pkcs8}
	if err := a.activate(1, protocol.PublicKey(viewer), false); err != nil {
		t.Fatal(err)
	}
	if a.pairing != nil || a.pairingExpires != 0 || a.hostPrivateKey != "" {
		t.Fatalf("pairing was not consumed: pairing=%v expires=%d hostKey=%q", a.pairing, a.pairingExpires, a.hostPrivateKey)
	}
}

func TestPionDataChannelLoopback(t *testing.T) {
	offerer, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer offerer.Close()
	answerer, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer answerer.Close()
	received := make(chan string, 1)
	answerer.OnDataChannel(func(dc *webrtc.DataChannel) {
		dc.OnMessage(func(msg webrtc.DataChannelMessage) { received <- string(msg.Data) })
	})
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
	waitGather := func(pc *webrtc.PeerConnection) {
		t.Helper()
		select {
		case <-webrtc.GatheringCompletePromise(pc):
		case <-time.After(5 * time.Second):
			t.Fatal("ICE gathering timeout")
		}
	}
	waitGather(offerer)
	waitGather(answerer)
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
	if err := dc.SendText("rpc"); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-received:
		if got != "rpc" {
			t.Fatalf("got %q", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("data channel echo timeout")
	}
}
