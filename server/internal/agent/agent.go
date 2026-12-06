// Package agent implements the desktop-side remote access bridge.
package agent

import (
	"bufio"
	"context"
	"crypto/ecdh"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/tunnel"
	"education-advisor/server/internal/wsjson"
	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"
	"github.com/xtaci/smux"
)

type Agent struct {
	cfg            protocol.AgentConfig
	key            *ecdhPrivateKey
	deviceID       string
	origin         string
	out            io.Writer
	outMu          sync.Mutex
	writeMu        sync.Mutex
	conn           *websocket.Conn
	hostPrivateKey string
	pendingICE     []webrtc.ICECandidateInit
	log            *slog.Logger

	mu             sync.RWMutex
	epoch          uint64
	viewerPublic   string
	cipher         *protocol.SecureCipher
	pc             *webrtc.PeerConnection
	dc             *webrtc.DataChannel
	local          *websocket.Conn
	ice            []protocol.ICEServer
	status         protocol.AccessStatus
	allowRelay     bool
	pairing        *protocol.RemotePairingPayload
	pairingRequest string
	pairingExpires int64
	// applyRequest 是在途的 apply.create 请求号(实验申请一次性链接)。
	applyRequest string
	// accessKey 是访问钥匙(材料 + 签好的载荷),由 Electron 的 keystore 交来;没有钥匙为 nil。
	accessKey     *agentAccessKey
	accessKeyUsed int64
	// controllerViaKey:当前控制者是凭访问钥匙连上的(作废钥匙时要把它断开)。
	controllerViaKey bool
	// sendMu 把「密封 + 选通道 + 写出」串行化:d2c 帧的序号顺序等于写出顺序,
	// 切换握手里的 ready 也才能保证是 WSS 上最后一条下行帧。d2cViaDC 由握手驱动。
	sendMu   sync.Mutex
	d2cViaDC bool
}

type ecdhPrivateKey = ecdh.PrivateKey

// agentAccessKey 是 Agent 手里的访问钥匙:材料加签好的载荷。载荷只签一次——ECDSA 每次签名
// 的结果都不一样,而二维码上的、发给中继登记的、手机校验的必须是同一份。
type agentAccessKey struct {
	material protocol.AccessKeyConfig
	payload  protocol.RemotePairingPayload
	since    int64
}

// newAgentAccessKey 校验材料并签出载荷。createdAt 是电脑端记下的生成时间(> 0 时沿用)。
func newAgentAccessKey(deviceKey *ecdhPrivateKey, relayURL, deviceID string, material protocol.AccessKeyConfig) (*agentAccessKey, error) {
	payload, err := protocol.NewAccessKeyPayload(deviceKey, relayURL, deviceID, material)
	if err != nil {
		return nil, errors.New("invalid access key")
	}
	since := material.CreatedAt
	if since <= 0 {
		since = time.Now().Unix()
	}
	return &agentAccessKey{material: material, payload: payload, since: since}, nil
}

func New(cfg protocol.AgentConfig, out io.Writer, logger *slog.Logger) (*Agent, error) {
	relay, err := protocol.NormalizeRelayURL(cfg.RelayURL)
	if err != nil {
		return nil, err
	}
	cfg.RelayURL = relay
	if cfg.GatewayURL == "" || cfg.BridgeToken == "" {
		return nil, errors.New("gateway URL and bridge token required")
	}
	u, err := url.Parse(cfg.GatewayURL)
	if err != nil || u.Host == "" {
		return nil, errors.New("invalid gateway URL")
	}
	u2, err := url.Parse(relay)
	if err != nil {
		return nil, err
	}
	key, err := protocol.ParsePrivateKey(cfg.DevicePrivateKey)
	if err != nil {
		return nil, err
	}
	id, err := protocol.DeviceID(protocol.PublicKey(key))
	if err != nil {
		return nil, err
	}
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	allowRelay := true
	if cfg.AllowRelay != nil {
		allowRelay = *cfg.AllowRelay
	}
	agent := &Agent{cfg: cfg, key: key, deviceID: id, origin: u2.Scheme + "://" + u2.Host, out: out, log: logger, allowRelay: allowRelay, status: protocol.AccessStatus{State: "starting", RelayURL: relay, DeviceID: id, ConnectionMode: "offline"}}
	if cfg.AccessKey != nil {
		accessKey, err := newAgentAccessKey(key, relay, id, *cfg.AccessKey)
		if err != nil {
			return nil, err
		}
		agent.accessKey = accessKey
	}
	return agent, nil
}

func (a *Agent) event(event protocol.AgentEvent) {
	a.outMu.Lock()
	defer a.outMu.Unlock()
	if err := json.NewEncoder(a.out).Encode(event); err != nil {
		a.log.Debug("event write failed")
	}
}
func (a *Agent) setStatus(state, mode string, err error) {
	a.mu.Lock()
	a.status.State = state
	a.status.ConnectionMode = mode
	if err != nil {
		a.status.Error = err.Error()
	} else {
		a.status.Error = ""
	}
	if a.pairing != nil {
		a.status.Pairing = a.pairing
		a.status.PairingExpiresAt = a.pairingExpires
	} else {
		a.status.Pairing = nil
		a.status.PairingExpiresAt = 0
	}
	a.status.ControllerEpoch = a.epoch
	a.decorateKeyStatusLocked()
	status := a.status
	a.mu.Unlock()
	a.event(protocol.AgentEvent{Type: "status", Status: mustRaw(status)})
}

// decorateKeyStatusLocked 填上访问钥匙相关的两个只读字段(不改变连接状态)。
func (a *Agent) decorateKeyStatusLocked() {
	if a.accessKey != nil {
		a.status.AccessKey = &protocol.AccessKeyStatus{CreatedAt: a.accessKey.since, LastUsedAt: a.accessKeyUsed}
	} else {
		a.status.AccessKey = nil
	}
	a.status.ControllerViaKey = a.controllerViaKey && a.epoch != 0
}

// publishStatus 按当前连接状态原样再发一次:钥匙信息变了、连接状态没变时用。
func (a *Agent) publishStatus() {
	a.mu.Lock()
	a.decorateKeyStatusLocked()
	status := a.status
	a.mu.Unlock()
	a.event(protocol.AgentEvent{Type: "status", Status: mustRaw(status)})
}
func (a *Agent) emitPairing(p *protocol.RemotePairingPayload, exp int64) {
	a.mu.Lock()
	a.pairing = p
	a.pairingExpires = exp
	copy := *p
	a.mu.Unlock()
	a.event(protocol.AgentEvent{Type: "pairing", Pairing: mustRaw(copy)})
	a.setStatus("pairing", "relay", nil)
}

// stableSession 是「跑够了就算稳定」的会话时长:稳定过的会话结束后,重连退避从头再来。
var stableSession = 30 * time.Second

func (a *Agent) Run(ctx context.Context) error {
	a.setStatus("online", "offline", nil)
	// 启动时就带着钥匙:先把载荷回给 Electron(界面要拿它出二维码)。
	a.mu.RLock()
	key := a.accessKey
	a.mu.RUnlock()
	if key != nil {
		a.event(protocol.AgentEvent{Type: "key", Key: mustRaw(key.payload)})
	}
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return nil
		}
		started := time.Now()
		err := a.session(ctx)
		if ctx.Err() != nil {
			return nil
		}
		// 稳定跑过一段的会话结束后退避从头再来;否则掉线几次攒下的间隔会一直留到应用重启。
		if time.Since(started) >= stableSession {
			backoff = time.Second
		}
		a.log.Debug("relay control session ended", "error", err)
		a.setStatus("online", "offline", err)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

func (a *Agent) session(parent context.Context) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	u, err := url.Parse(a.cfg.RelayURL)
	if err != nil {
		return err
	}
	if strings.HasPrefix(a.cfg.RelayURL, "http://") {
		u.Scheme = "ws"
	} else {
		u.Scheme = "wss"
	}
	u.Path = "/device"
	u.RawQuery = ""
	hdr := http.Header{}
	hdr.Set("Origin", a.origin)
	// 必须登录才能用:中继开启了账号登录时,设备注册要带电脑端登录拿到的 token。
	if a.cfg.AccountToken != "" {
		hdr.Set("Authorization", "Bearer "+a.cfg.AccountToken)
	}
	conn, resp, err := websocket.Dial(ctx, u.String(), &websocket.DialOptions{HTTPHeader: hdr, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		a.reportRelayRejection(resp)
		return err
	}
	defer conn.CloseNow()
	conn.SetReadLimit(protocol.MaxControlBytes)
	var challenge protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &challenge); err != nil {
		return err
	}
	if challenge.Type != "challenge" {
		return errors.New("invalid relay challenge")
	}
	proof, err := protocol.SignNonce(a.key, challenge.Nonce)
	if err != nil {
		return err
	}
	allowRelay := a.allowRelay
	// Features 让中继知道这一版桌面端懂访问钥匙(不申报的旧版一注册,中继就清掉钥匙)。
	if err := wsjson.WriteJSON(ctx, conn, protocol.ControlMessage{Type: "register", PublicKey: protocol.PublicKey(a.key), Proof: proof, DeviceName: a.cfg.DeviceName, AllowRelay: &allowRelay, Features: []string{protocol.FeatureAccessKey}}); err != nil {
		return err
	}
	var registered protocol.ControlMessage
	if err := wsjson.ReadJSON(ctx, conn, &registered); err != nil {
		return err
	}
	if registered.Type != "registered" || registered.DeviceID != a.deviceID {
		return errors.New("device registration rejected")
	}
	a.mu.Lock()
	a.conn = conn
	a.status.Enabled = true
	a.status.DeviceID = a.deviceID
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		if a.conn == conn {
			a.conn = nil
		}
		a.mu.Unlock()
	}()
	a.setStatus("online", "relay", nil)
	a.log.Debug("device registered", "deviceId", a.deviceID)
	go a.runTunnel(ctx, conn, registered.TunnelTicket)
	// 每次注册后把钥匙状态同步给中继:中继重启后靠它恢复;没有钥匙就明确作废。
	a.syncAccessKey()
	// 心跳在独立 goroutine 里跑(见 wsjson.Heartbeat):下面的读循环只管读。
	// 以前 ping 与 Read 在同一个循环里,而 Ping 要靠并发的 Reader 读回 pong——
	// 上线超过一个心跳间隔后,处理完手里那条消息就停在 Ping 里,之后的消息再也不读。
	heartbeatCtx, stopHeartbeat := context.WithCancel(ctx)
	heartbeatDone := make(chan struct{})
	var heartbeatErr error
	go func() {
		defer close(heartbeatDone)
		heartbeatErr = wsjson.Heartbeat(heartbeatCtx, conn, time.Duration(registered.HeartbeatMS)*time.Millisecond)
	}()
	defer func() {
		stopHeartbeat()
		<-heartbeatDone
	}()
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			// 心跳超时关掉的连接,报「对端不回应」而不是「连接已关闭」。
			stopHeartbeat()
			<-heartbeatDone
			if heartbeatErr != nil {
				return heartbeatErr
			}
			return err
		}
		if typ != websocket.MessageText {
			return errors.New("invalid relay frame type")
		}
		var msg protocol.ControlMessage
		if err := json.Unmarshal(data, &msg); err != nil {
			return err
		}
		if msg.Type == "" {
			var frame protocol.SecureFrame
			if err := json.Unmarshal(data, &frame); err != nil {
				return err
			}
			if err := a.processSecure(frame); err != nil {
				a.log.Debug("secure frame rejected")
			}
			continue
		}
		if err := a.control(ctx, conn, msg); err != nil {
			return err
		}
	}
}

func (a *Agent) control(ctx context.Context, conn *websocket.Conn, msg protocol.ControlMessage) error {
	switch msg.Type {
	case "pairing.created":
		if msg.RequestID == "" || len(msg.Payload) == 0 {
			return nil
		}
		a.mu.RLock()
		pending := a.pairingRequest
		a.mu.RUnlock()
		if pending == "" || pending != msg.RequestID {
			return nil
		}
		var p protocol.RemotePairingPayload
		if err := json.Unmarshal(msg.Payload, &p); err != nil || p.Device != a.deviceID {
			return errors.New("invalid pairing response")
		}
		if err := protocol.VerifyPayload(p.Pub, p); err != nil {
			return err
		}
		a.emitPairing(&p, msg.ExpiresAt)
		a.mu.Lock()
		a.pairingRequest = ""
		a.mu.Unlock()
		if msg.ExpiresAt > 0 {
			time.AfterFunc(time.Until(time.Unix(msg.ExpiresAt, 0)), func() {
				a.mu.Lock()
				expired := a.pairingExpires == msg.ExpiresAt
				if expired {
					a.pairing = nil
					a.pairingExpires = 0
				}
				a.mu.Unlock()
				if expired {
					a.setStatus("online", "relay", nil)
				}
			})
		}
	case "apply.created":
		// 只认自己在途的那一次请求;载荷由中继签发,这里原样转给 Electron 生成二维码。
		a.mu.RLock()
		pending := a.applyRequest
		a.mu.RUnlock()
		if pending == "" || pending != msg.RequestID || len(msg.Payload) == 0 {
			return nil
		}
		var p protocol.RemoteApplyPayload
		if err := json.Unmarshal(msg.Payload, &p); err != nil || p.Device != a.deviceID || p.Code == "" {
			return errors.New("invalid apply response")
		}
		a.clearApplyRequest(msg.RequestID)
		a.event(protocol.AgentEvent{Type: "apply", RequestID: msg.RequestID, Apply: mustRaw(p)})
	case "controller.claimed":
		if msg.Epoch <= a.currentEpoch() {
			return nil
		}
		if err := a.activate(msg.Epoch, msg.ViewerPublicKey, msg.ViaKey); err != nil {
			if msg.ViaKey {
				// 凭钥匙的会话激活不了(钥匙刚被作废):记一笔就好,不必为此拆掉整条控制连接。
				a.log.Debug("key-based controller could not be activated")
				return nil
			}
			return err
		}
		a.setStatus("controlled", "relay", nil)
	case "controller.revoked":
		a.mu.RLock()
		current := a.epoch
		a.mu.RUnlock()
		if msg.Epoch != current && msg.Reason != "owner" {
			return nil
		}
		a.deactivate()
		if msg.Reason == "replaced" {
			a.setStatus("online", "relay", nil)
		} else {
			a.setStatus("online", "offline", nil)
		}
	case "key.registered":
		// 中继确认钥匙已登记;登记失败时中继回 error,与别的控制消息一样只进日志。
	case "signal":
		a.mu.RLock()
		current := a.epoch
		ice := append([]protocol.ICEServer(nil), a.ice...)
		a.mu.RUnlock()
		if msg.Epoch != current {
			return nil
		}
		var payload map[string]json.RawMessage
		if err := json.Unmarshal([]byte(msg.Payload), &payload); err != nil {
			return nil
		}
		if string(payload["type"]) == `"iceServers"` {
			var servers []protocol.ICEServer
			if err := json.Unmarshal(payload["servers"], &servers); err == nil {
				a.mu.Lock()
				a.ice = servers
				a.mu.Unlock()
			}
		}
		_ = ice
	case "error":
		// Relay error details are deliberately generic and contain no secrets.
		a.log.Debug("relay rejected control command")
	}
	return nil
}

func (a *Agent) currentEpoch() uint64 { a.mu.RLock(); defer a.mu.RUnlock(); return a.epoch }

// reportRelayRejection 把「中继要求登录 / token 已失效」单独报给 Electron(auth 事件),
// 由它重新登录并重启 Agent——按退避一遍遍重试同一个失效 token 没有意义。
func (a *Agent) reportRelayRejection(resp *http.Response) {
	if resp == nil || resp.StatusCode != http.StatusUnauthorized {
		return
	}
	a.event(protocol.AgentEvent{Type: "auth", Message: "account login required"})
}

// CreateApplyLink 让中继签发一个实验申请一次性链接;载荷在中继回 apply.created 后才输出。
func (a *Agent) CreateApplyLink(requestID string) error {
	if requestID == "" {
		return errors.New("apply request id required")
	}
	a.mu.Lock()
	a.applyRequest = requestID
	a.mu.Unlock()
	if err := a.writeControl(protocol.ControlMessage{Type: "apply.create", RequestID: requestID}); err != nil {
		a.clearApplyRequest(requestID)
		return err
	}
	return nil
}

func (a *Agent) clearApplyRequest(requestID string) {
	a.mu.Lock()
	if a.applyRequest == requestID {
		a.applyRequest = ""
	}
	a.mu.Unlock()
}

// errAccessKeyUnavailable:中继说这个会话是凭访问钥匙建立的,本机却没有钥匙(多半刚被作废)。
var errAccessKeyUnavailable = errors.New("access key unavailable")

// activate 为新的控制者建立会话密钥与通道状态。
//
// 一次性二维码(默认):用配对时的主机临时密钥,派生材料是配对码,配对码用后即焚。
// 凭访问钥匙(viaKey):用钥匙的主机密钥,派生材料是主机公钥——钥匙的码不回给手机
// (长期有效的秘密只在扫码那一刻出现一次),而且钥匙不消耗,可以一次又一次地配对。
func (a *Agent) activate(epoch uint64, viewer string, viaKey bool) error {
	a.mu.RLock()
	pairing := a.pairing
	oldLocal := a.local
	oldPC := a.pc
	hostPrivate := a.hostPrivateKey
	accessKey := a.accessKey
	a.mu.RUnlock()
	var host *ecdhPrivateKey
	var binding string
	if viaKey {
		if accessKey == nil {
			return errAccessKeyUnavailable
		}
		var err error
		if host, err = protocol.ParsePrivateKey(accessKey.material.HostPrivateKey); err != nil {
			return err
		}
		binding = protocol.PublicKey(host)
	} else {
		if pairing == nil {
			return errors.New("pairing unavailable")
		}
		var err error
		if host, err = protocol.ParsePrivateKey(hostPrivate); err != nil {
			return err
		}
		binding = pairing.Code
	}
	key, err := protocol.DeriveKey(host, viewer, a.deviceID, epoch, binding)
	if err != nil {
		return err
	}
	cipher, err := protocol.NewSecureCipher(key, epoch, protocol.D2C, protocol.MaxSecureFrameBytes)
	if err != nil {
		return err
	}
	if oldLocal != nil {
		oldLocal.CloseNow()
	}
	if oldPC != nil {
		oldPC.Close()
	}
	a.mu.Lock()
	a.epoch = epoch
	a.viewerPublic = viewer
	a.cipher = cipher
	a.controllerViaKey = viaKey
	if viaKey {
		a.accessKeyUsed = time.Now().Unix()
	} else {
		a.hostPrivateKey = ""
		a.pairing = nil
		a.pairingExpires = 0
	}
	a.pendingICE = nil
	a.mu.Unlock()
	// 新纪元 = 新的密钥与通道状态:下行先回到 WSS,等下一次切换握手再上 DataChannel。
	a.setDownlinkDC(false)
	return nil
}

// syncAccessKey 把钥匙状态告诉中继:有钥匙就登记(幂等),没有就作废。
// 走 writeControl:可能与别的控制消息并发,按 Agent 的惯例串行化。
func (a *Agent) syncAccessKey() {
	a.mu.RLock()
	key := a.accessKey
	a.mu.RUnlock()
	if key == nil {
		_ = a.writeControl(protocol.ControlMessage{Type: "key.revoke"})
		return
	}
	_ = a.writeControl(protocol.ControlMessage{Type: "key.register", RequestID: "sync", Payload: mustRaw(key.payload)})
}

// SetAccessKey 是 key.set 指令:收下 Electron 交来的钥匙材料,把二维码载荷(key 事件)回过去,
// 并登记到中继。登记失败(中继离线 / 版本过旧)不影响载荷:下次注册时会再同步一遍。
func (a *Agent) SetAccessKey(requestID string, material *protocol.AccessKeyConfig) error {
	if material == nil {
		return errors.New("access key required")
	}
	key, err := newAgentAccessKey(a.key, a.cfg.RelayURL, a.deviceID, *material)
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.accessKey = key
	a.accessKeyUsed = 0
	a.mu.Unlock()
	a.event(protocol.AgentEvent{Type: "key", RequestID: requestID, Key: mustRaw(key.payload)})
	a.publishStatus()
	a.syncAccessKey()
	return nil
}

// RevokeAccessKey 是 key.revoke 指令:丢掉钥匙、让中继作废它。凭这把钥匙连着的控制者
// 就地断开——不等中继的 key-revoked 通知,免得通知在路上丢了它还挂着。
func (a *Agent) RevokeAccessKey(requestID string) error {
	a.mu.Lock()
	a.accessKey = nil
	a.accessKeyUsed = 0
	viaKey := a.controllerViaKey
	a.mu.Unlock()
	if viaKey {
		a.deactivate()
		a.mu.RLock()
		mode := a.status.ConnectionMode
		a.mu.RUnlock()
		a.setStatus("online", mode, nil)
	}
	a.event(protocol.AgentEvent{Type: "key", RequestID: requestID, Key: json.RawMessage("null")})
	a.publishStatus()
	a.syncAccessKey()
	return nil
}

// hostPrivateKey is populated by pair.create and cleared after the first one-time claim.
// It is protected by Agent.mu and never emitted or logged.
func (a *Agent) deactivate() {
	a.mu.Lock()
	local := a.local
	pc := a.pc
	a.local = nil
	a.pc = nil
	a.dc = nil
	a.epoch = 0
	a.cipher = nil
	a.hostPrivateKey = ""
	a.controllerViaKey = false
	a.mu.Unlock()
	a.setDownlinkDC(false)
	if local != nil {
		local.CloseNow()
	}
	if pc != nil {
		pc.Close()
	}
}

func (a *Agent) CreatePairing(requestID string) error {
	codeBytes, err := protocol.RandomBytes(16)
	if err != nil {
		return err
	}
	host, err := protocol.GenerateKey()
	if err != nil {
		return err
	}
	// Persist only in memory; Electron owns the long-term private key.
	pkcs8, err := marshalPrivate(host)
	if err != nil {
		return err
	}
	code := protocol.EncodeBytes(codeBytes)
	expires := time.Now().Add(time.Duration(protocol.PairingTTL) * time.Second).Unix()
	p := protocol.RemotePairingPayload{V: protocol.Version, Relay: a.cfg.RelayURL, Device: a.deviceID, Pub: protocol.PublicKey(a.key), Eph: protocol.PublicKey(host)}
	p.Code = code
	p.Expires = expires
	p.Sig, err = protocol.SignPayload(a.key, p)
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.pairing = &p
	a.pairingRequest = requestID
	a.pairingExpires = expires
	a.hostPrivateKey = pkcs8
	a.mu.Unlock()
	if err := a.writeControl(protocol.ControlMessage{Type: "pairing.create", RequestID: requestID, Payload: mustRaw(p)}); err != nil {
		a.mu.Lock()
		if a.pairingRequest == requestID {
			a.pairing = nil
			a.pairingRequest = ""
			a.pairingExpires = 0
			a.hostPrivateKey = ""
		}
		a.mu.Unlock()
		return err
	}
	return nil
}

func (a *Agent) writeControl(msg protocol.ControlMessage) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return a.writeJSON(ctx, msg)
}

func (a *Agent) Revoke() error {
	a.deactivate()
	a.mu.Lock()
	a.pairing = nil
	a.pairingRequest = ""
	a.pairingExpires = 0
	a.hostPrivateKey = ""
	a.mu.Unlock()
	return a.writeControl(protocol.ControlMessage{Type: "revoke"})
}

// runTunnel 承载页面与文件的隧道。control 是这条隧道所属会话的控制连接:隧道断了要靠
// 重连控制连接来换新票,只能动自己这一条。
func (a *Agent) runTunnel(ctx context.Context, control *websocket.Conn, ticket string) {
	u, _ := url.Parse(a.cfg.RelayURL)
	u.Path = "/device/tunnel"
	u.RawQuery = ""
	if strings.HasPrefix(a.cfg.RelayURL, "http://") {
		u.Scheme = "ws"
	} else {
		u.Scheme = "wss"
	}
	hdr := http.Header{}
	hdr.Set("Authorization", "Bearer "+ticket)
	hdr.Set("Origin", a.origin)
	// A ticket is single-use and Relay consumes it after upgrade. A failed
	// dial is ambiguous (the upgrade may have succeeded), so never retry the
	// same ticket; renew it through control-channel registration instead.
	conn, _, err := websocket.Dial(ctx, u.String(), &websocket.DialOptions{HTTPHeader: hdr, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		a.log.Debug("tunnel dial failed; reconnecting control for a fresh ticket", "error", err)
		a.closeControlForTunnelRenewal(control)
		return
	}
	netConn := websocket.NetConn(ctx, conn, websocket.MessageBinary)
	session, err := smux.Client(netConn, tunnel.DefaultConfig())
	if err != nil {
		a.log.Debug("tunnel upgraded but smux setup failed; reconnecting control for a fresh ticket", "error", err)
		netConn.Close()
		a.closeControlForTunnelRenewal(control)
		return
	}
	a.log.Debug("smux tunnel established")
	tunnel.HandleConnectionLogged(session, a.cfg.BridgeToken, a.cfg.GatewayURL, a.log)
	a.log.Debug("smux tunnel closed; reconnecting control for a fresh ticket")
	_ = session.Close()
	_ = conn.CloseNow()
	a.closeControlForTunnelRenewal(control)
}

func (a *Agent) closeControlForTunnelRenewal(control *websocket.Conn) {
	// A consumed ticket cannot be reused. Closing the control connection
	// forces registration and issuance of a fresh one-time ticket.
	// 只关这条隧道所属会话的控制连接:旧会话的隧道协程可能在新会话注册之后才退出,
	// 那时 a.conn 已经是别人的了。
	a.mu.RLock()
	current := a.conn
	a.mu.RUnlock()
	if current != nil && current == control {
		control.CloseNow()
	}
}

func (a *Agent) Commands(ctx context.Context, in io.Reader) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 4096), protocol.MaxControlBytes)
	for scanner.Scan() {
		var cmd protocol.AgentCommand
		if err := json.Unmarshal(scanner.Bytes(), &cmd); err != nil {
			continue
		}
		a.log.Debug("agent command received", "type", cmd.Type)
		switch cmd.Type {
		case "pair.create":
			if err := a.CreatePairing(cmd.RequestID); err != nil {
				a.log.Debug("pairing command failed", "error", err)
				a.event(protocol.AgentEvent{Type: "log", Message: "pairing command failed"})
			}
		case "revoke":
			_ = a.Revoke()
		case "apply.create":
			if err := a.CreateApplyLink(cmd.RequestID); err != nil {
				a.log.Debug("apply link command failed", "error", err)
				a.event(protocol.AgentEvent{Type: "log", Message: "apply link command failed"})
			}
		case "key.set":
			if err := a.SetAccessKey(cmd.RequestID, cmd.AccessKey); err != nil {
				a.log.Debug("access key command failed", "error", err)
				a.event(protocol.AgentEvent{Type: "log", Message: "access key command failed"})
			}
		case "key.revoke":
			_ = a.RevokeAccessKey(cmd.RequestID)
		case "shutdown":
			return nil
		}
	}
	return scanner.Err()
}

func newLineScanner(in io.Reader) *bufio.Scanner {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 4096), protocol.MaxControlBytes)
	return scanner
}

func marshalPrivate(key *ecdhPrivateKey) (string, error) {
	raw, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", err
	}
	return protocol.EncodeBytes(raw), nil
}

func mustRaw(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
