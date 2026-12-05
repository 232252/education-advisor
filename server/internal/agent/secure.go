package agent

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/wsjson"
	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"
)

func (a *Agent) writeJSON(ctx context.Context, v any) error {
	a.mu.RLock()
	conn := a.conn
	a.mu.RUnlock()
	if conn == nil {
		return errors.New("relay offline")
	}
	a.writeMu.Lock()
	defer a.writeMu.Unlock()
	return wsjson.WriteJSON(ctx, conn, v)
}

func (a *Agent) processSecure(frame protocol.SecureFrame) error {
	if frame.V != protocol.Version {
		return errors.New("version rejected")
	}
	a.mu.RLock()
	epoch := a.epoch
	cipher := a.cipher
	a.mu.RUnlock()
	if epoch == 0 || frame.Epoch != epoch || cipher == nil {
		return errors.New("epoch rejected")
	}
	raw, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	plain, err := cipher.Open(raw)
	if err != nil {
		return err
	}
	var inner protocol.InnerMessage
	if err := json.Unmarshal(plain, &inner); err != nil {
		return err
	}
	if inner.Kind == "rpc" {
		var text string
		if err := json.Unmarshal(inner.Payload, &text); err != nil {
			return err
		}
		return a.rpc(epoch, text)
	}
	if inner.Kind != "signal" {
		return errors.New("inner type rejected")
	}
	var signal agentSignal
	if err := json.Unmarshal(inner.Payload, &signal); err != nil {
		return err
	}
	return a.signal(epoch, signal)
}

type agentSignal struct {
	Type      string          `json:"type"`
	SDP       string          `json:"sdp,omitempty"`
	Candidate json.RawMessage `json:"candidate,omitempty"`
	// Step / OK 只用于 handover(中继 → P2P 的切换握手)。
	Step string `json:"step,omitempty"`
	OK   bool   `json:"ok,omitempty"`
}

func (a *Agent) sendInner(epoch uint64, inner protocol.InnerMessage) error {
	return a.sendInnerVia(epoch, inner, false)
}

// sendInnerVia seals inner and writes it on the current downlink carrier. The whole
// sequence runs under sendMu, so downlink sequence numbers are assigned in write order
// (two goroutines can no longer seal 5 and 6 but write 6 first). forceRelay pins the
// frame to WSS regardless of the DataChannel state: the handover `ready` notice has to
// be the last downlink frame on that ordered stream.
//
// DataChannel is only used after the handover handshake set d2cViaDC. "Open" alone is
// not enough: with relay-first the controller is already exchanging frames over WSS, and
// a receiver rejects any frame whose sequence number is not strictly increasing, so
// frames arriving out of order across the two carriers would be dropped as replays.
func (a *Agent) sendInnerVia(epoch uint64, inner protocol.InnerMessage, forceRelay bool) error {
	a.sendMu.Lock()
	defer a.sendMu.Unlock()
	return a.sendLocked(epoch, inner, forceRelay)
}

// sendLocked is sendInnerVia with sendMu already held; callers own the lock.
func (a *Agent) sendLocked(epoch uint64, inner protocol.InnerMessage, forceRelay bool) error {
	a.mu.RLock()
	cipher := a.cipher
	current := a.epoch
	dc := a.dc
	a.mu.RUnlock()
	if current != epoch || cipher == nil {
		return errors.New("epoch rejected")
	}
	plain, err := json.Marshal(inner)
	if err != nil {
		return err
	}
	frame, err := cipher.Seal(plain)
	if err != nil {
		return err
	}
	if !forceRelay && a.d2cViaDC && dc != nil && dc.ReadyState() == webrtc.DataChannelStateOpen {
		return dc.SendText(string(frame))
	}
	if !a.allowRelay && inner.Kind == "rpc" {
		return errors.New("relay disabled by owner")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return a.writeJSON(ctx, json.RawMessage(frame))
}

// setDownlinkDC switches the downlink carrier; new epochs and carrier changes go through
// here so the flag is never written without holding sendMu.
func (a *Agent) setDownlinkDC(viaDC bool) {
	a.sendMu.Lock()
	a.d2cViaDC = viaDC
	a.sendMu.Unlock()
}

func (a *Agent) rpc(epoch uint64, text string) error {
	local, err := a.ensureLocal(epoch)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return local.Write(ctx, websocket.MessageText, []byte(text))
}

func (a *Agent) ensureLocal(epoch uint64) (*websocket.Conn, error) {
	a.mu.RLock()
	current := a.epoch
	local := a.local
	a.mu.RUnlock()
	if current != epoch {
		return nil, errors.New("epoch rejected")
	}
	if local != nil {
		return local, nil
	}
	u, err := url.Parse(a.cfg.GatewayURL)
	if err != nil {
		return nil, err
	}
	if u.Scheme == "http" {
		u.Scheme = "ws"
	} else {
		u.Scheme = "wss"
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/ws"
	u.RawQuery = ""
	u.Fragment = ""
	hdr := http.Header{}
	hdr.Set("Authorization", "Bearer "+a.cfg.BridgeToken)
	hdr.Set("Origin", a.origin)
	conn, _, err := websocket.Dial(context.Background(), u.String(), &websocket.DialOptions{HTTPHeader: hdr, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return nil, errors.New("local WebUI unavailable")
	}
	a.mu.Lock()
	if a.epoch != epoch || a.local != nil {
		a.mu.Unlock()
		conn.CloseNow()
		if a.epoch != epoch {
			return nil, errors.New("epoch rejected")
		}
		a.mu.RLock()
		local = a.local
		a.mu.RUnlock()
		return local, nil
	}
	a.local = conn
	a.mu.Unlock()
	go a.localReadLoop(epoch, conn)
	return conn, nil
}

func (a *Agent) localReadLoop(epoch uint64, conn *websocket.Conn) {
	defer func() {
		a.mu.Lock()
		if a.local == conn {
			a.local = nil
		}
		a.mu.Unlock()
		conn.CloseNow()
	}()
	for {
		typ, data, err := conn.Read(context.Background())
		if err != nil {
			return
		}
		if typ != websocket.MessageText {
			continue
		}
		_ = a.sendInner(epoch, protocol.InnerMessage{Kind: "rpc", Payload: mustRaw(string(data))})
	}
}

func (a *Agent) signal(epoch uint64, signal agentSignal) error {
	a.mu.RLock()
	pc := a.pc
	a.mu.RUnlock()
	switch signal.Type {
	case "offer":
		if pc != nil {
			_ = pc.Close()
		}
		var err error
		pc, err = a.newPeer(epoch)
		if err != nil {
			return err
		}
		a.mu.Lock()
		if a.epoch != epoch {
			a.mu.Unlock()
			pc.Close()
			return errors.New("epoch rejected")
		}
		a.pc = pc
		a.mu.Unlock()
		if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: signal.SDP}); err != nil {
			return err
		}
		a.flushICE(pc)
		answer, err := pc.CreateAnswer(nil)
		if err != nil {
			return err
		}
		if err := pc.SetLocalDescription(answer); err != nil {
			return err
		}
		return a.sendInner(epoch, protocol.InnerMessage{Kind: "signal", Payload: mustRaw(agentSignal{Type: "answer", SDP: answer.SDP})})
	case "answer":
		if pc == nil {
			return errors.New("unexpected answer")
		}
		if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: signal.SDP}); err != nil {
			return err
		}
		a.flushICE(pc)
		return nil
	case "candidate":
		if len(signal.Candidate) == 0 {
			return nil
		}
		var candidate webrtc.ICECandidateInit
		if err := json.Unmarshal(signal.Candidate, &candidate); err != nil {
			return err
		}
		if pc == nil || pc.RemoteDescription() == nil {
			a.mu.Lock()
			if a.epoch == epoch {
				a.pendingICE = append(a.pendingICE, candidate)
			}
			a.mu.Unlock()
			return nil
		}
		return pc.AddICECandidate(candidate)
	case "handover":
		return a.handover(epoch, signal)
	}
	return errors.New("unknown signal")
}

// handover 实现中继 → P2P 的无感切换。WSS(over TCP)与 ordered DataChannel 都是
// 有序流,所以用分界帧就能保证不乱序:
//
//	offer  控制端经 WSS 发出,是 WSS 上最后一条上行;之后的上行先在控制端暂存
//	ready  Agent 经 WSS 回复,是 WSS 上最后一条下行;此后下行只走 DataChannel
//	go     控制端经 DataChannel 发出;此后上行只走 DataChannel,暂存帧依序补发
//
// 新纪元或 DataChannel 断开时下行退回 WSS(fallback 或本地状态变化),与今天
// 「P2P 断开后回退中继」的行为一致。
func (a *Agent) handover(epoch uint64, signal agentSignal) error {
	switch signal.Step {
	case "offer":
		a.mu.RLock()
		current := a.epoch
		dc := a.dc
		a.mu.RUnlock()
		if current != epoch {
			return errors.New("epoch rejected")
		}
		ok := dc != nil && dc.ReadyState() == webrtc.DataChannelStateOpen
		// sendMu 把「写 ready」和「翻转通道」并成一个动作:ready 之后不可能再有
		// 下行帧落到 WSS 上。ready 没发出去就继续走 WSS,控制端会留在中继。
		a.sendMu.Lock()
		err := a.sendLocked(epoch, protocol.InnerMessage{Kind: "signal", Payload: mustRaw(agentSignal{Type: "handover", Step: "ready", OK: ok})}, true)
		a.d2cViaDC = err == nil && ok
		a.sendMu.Unlock()
		return err
	case "fallback":
		a.setDownlinkDC(false)
		return nil
	case "go":
		a.mu.RLock()
		current := a.epoch
		pc := a.pc
		a.mu.RUnlock()
		if current == epoch && pc != nil {
			go a.reportPeerMode(pc, epoch)
		}
		return nil
	}
	return errors.New("unknown handover step")
}

func (a *Agent) reportPeerMode(pc *webrtc.PeerConnection, epoch uint64) {
	stats := pc.GetStats()
	mode := "p2p"
	for _, stat := range stats {
		pair, ok := stat.(webrtc.ICECandidatePairStats)
		if !ok || !pair.Nominated {
			continue
		}
		if local, ok := stats[pair.LocalCandidateID].(webrtc.ICECandidateStats); ok && local.CandidateType == webrtc.ICECandidateTypeRelay {
			mode = "turn"
		}
		break
	}
	a.mu.RLock()
	current := a.epoch
	a.mu.RUnlock()
	if current == epoch {
		a.setStatus("controlled", mode, nil)
	}
}

func (a *Agent) flushICE(pc *webrtc.PeerConnection) {
	a.mu.Lock()
	pending := a.pendingICE
	a.pendingICE = nil
	a.mu.Unlock()
	for _, candidate := range pending {
		_ = pc.AddICECandidate(candidate)
	}
}

func (a *Agent) newPeer(epoch uint64) (*webrtc.PeerConnection, error) {
	a.mu.RLock()
	servers := append([]protocol.ICEServer(nil), a.ice...)
	a.mu.RUnlock()
	ice := webrtc.Configuration{}
	for _, server := range servers {
		var urls []string
		if len(server.URLs) > 0 && server.URLs[0] == '"' {
			if err := json.Unmarshal(server.URLs, &urls); err != nil {
				urls = []string{string(server.URLs)}
			}
		} else {
			_ = json.Unmarshal(server.URLs, &urls)
			if len(urls) == 0 {
				urls = []string{string(server.URLs)}
			}
		}
		for _, u := range urls {
			ice.ICEServers = append(ice.ICEServers, webrtc.ICEServer{URLs: []string{u}, Username: server.Username, Credential: server.Credential})
		}
	}
	pc, err := webrtc.NewPeerConnection(ice)
	if err != nil {
		return nil, err
	}
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil {
			_ = a.sendInner(epoch, protocol.InnerMessage{Kind: "signal", Payload: mustRaw(agentSignal{Type: "candidate", Candidate: mustRaw(c.ToJSON())})})
		}
	})
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		a.mu.Lock()
		if a.epoch != epoch {
			a.mu.Unlock()
			dc.Close()
			return
		}
		a.dc = dc
		a.mu.Unlock()
		dc.OnOpen(func() { go a.reportPeerMode(pc, epoch) })
		dc.OnClose(func() {
			// DataChannel 没了就不能再把下行帧往里写:退回 WSS。
			a.setDownlinkDC(false)
			if a.allowRelay {
				a.setStatus("controlled", "relay", nil)
			} else {
				a.setStatus("controlled", "offline", nil)
			}
		})
		dc.OnMessage(func(msg webrtc.DataChannelMessage) {
			if !msg.IsString {
				return
			}
			var frame protocol.SecureFrame
			if json.Unmarshal(msg.Data, &frame) == nil {
				_ = a.processSecure(frame)
			}
		})
	})
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed {
			a.setDownlinkDC(false)
		}
		if state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateDisconnected {
			a.setStatus("controlled", "relay", nil)
		}
	})
	return pc, nil
}
