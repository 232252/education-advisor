// Package relay implements the multi-device remote access coordinator.
package relay

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"education-advisor/server/internal/protocol"
	"education-advisor/server/internal/tunnel"
	"github.com/xtaci/smux"
)

var (
	ErrNotFound = errors.New("device not found")
	ErrOffline  = errors.New("device offline")
	ErrEpoch    = errors.New("epoch rejected")
	ErrExpired  = errors.New("expired")
	ErrInvalid  = errors.New("invalid request")
	// ErrBusy:要恢复会话的手机之外,另有一台手机的控制通道正连着。恢复不抢座。
	ErrBusy = errors.New("controller busy")
)

// 中继关闭控制通道(手机 ↔ 中继的 WebSocket)的原因。手机端据此决定自动恢复还是停下来等人点:
// device-offline / expired 自动恢复;replaced / owner / key-revoked 不自动。
const (
	ReasonReplaced      = "replaced"
	ReasonOwner         = "owner"
	ReasonExpired       = "expired"
	ReasonDeviceOffline = "device-offline"
	ReasonKeyRevoked    = "key-revoked"
)

// maxRememberedPhones 是一台设备最多记住多少台手机(每扫一次访问钥匙多一台);超出丢最旧的。
const maxRememberedPhones = 8

// rememberCookieMaxAgeSeconds 是「记住这台手机」凭据的有效期;每次恢复会话时续期。
const rememberCookieMaxAgeSeconds = 180 * 24 * 60 * 60

type Config struct {
	PublicURL     string
	DataDir       string
	CookieKey     []byte
	AllowedOrigin string
	Heartbeat     time.Duration
	SessionTTL    time.Duration
	PairingTTL    time.Duration
	TunnelTTL     time.Duration
	// AuthUser + AuthPassword 开启账号登录(两者必须同时给);都为空则不启用。
	AuthUser     string
	AuthPassword string
	// AccountTokenTTL 是登录 token 的有效期;<= 0 用 AccountTokenTTL。
	AccountTokenTTL time.Duration
	// AccountKDFIterations 覆盖口令 PBKDF2 轮数(仅供测试提速);<= 0 用默认值。
	AccountKDFIterations int
	EventSink       func(deviceID string, epoch uint64, mode string)
	ICEProvider     func() []protocol.ICEServer
}

type controlConnection struct {
	mu    sync.Mutex
	send  func(context.Context, any) error
	close func()
	// closeWith 按原因关闭(手机端靠 WebSocket 关闭码区分原因);没提供就退回 close。
	closeWith func(reason string)
}

func (c *controlConnection) write(v any) error {
	if c == nil {
		return ErrOffline
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return c.send(ctx, v)
}
func (c *controlConnection) closeConn() { c.closeFor(ReasonReplaced) }

func (c *controlConnection) closeFor(reason string) {
	if c == nil {
		return
	}
	if c.closeWith != nil {
		c.closeWith(reason)
		return
	}
	if c.close != nil {
		c.close()
	}
}

// revokeController 先通知再关闭。conn 为 nil(租约还在、控制通道早已断开)时只做事后收尾。
func revokeController(c *controllerRecord, reason string) {
	if c == nil {
		return
	}
	_ = c.conn.write(protocol.ControlMessage{Type: "controller.revoked", Epoch: c.epoch, Reason: reason})
	c.conn.closeFor(reason)
}

type deviceRecord struct {
	DeviceID   string `json:"deviceId"`
	PublicKey  string `json:"publicKey"`
	CreatedAt  int64  `json:"createdAt"`
	AllowRelay *bool  `json:"allowRelay,omitempty"`
	// AccessKey 是这台设备的访问钥匙:只存码的散列与公开部分(主机公钥、签名),码本身不落盘。
	AccessKey *storedAccessKey `json:"accessKey,omitempty"`
	// Remembered 是凭钥匙配对过的手机的凭据令牌散列(每台手机一个);作废 / 换钥匙时整表清空。
	Remembered []string `json:"remembered,omitempty"`
}

type storedAccessKey struct {
	CodeHash  string `json:"codeHash"`
	HostKey   string `json:"hostKey"`
	Signature string `json:"signature"`
	CreatedAt int64  `json:"createdAt"`
}

type persistedDevices struct {
	Version int            `json:"version"`
	Devices []deviceRecord `json:"devices"`
}

type pairingRecord struct {
	payload  protocol.RemotePairingPayload
	codeHash [32]byte
	expires  time.Time
}

type controllerRecord struct {
	sessionID       string
	epoch           uint64
	viewerPublicKey string
	expires         time.Time
	conn            *controlConnection
	// viaKey:这一会话是凭访问钥匙建立的(作废钥匙时要把它断开)。
	viaKey bool
}

type deviceState struct {
	record     deviceRecord
	control    *controlConnection
	tunnel     *smux.Session
	epoch      uint64
	controller *controllerRecord
	pairing    *pairingRecord
}

type Relay struct {
	cfg            Config
	auth           *accountAuth
	mu             sync.RWMutex
	devices        map[string]*deviceState
	codeIndex      map[[32]byte]string
	keyIndex       map[[32]byte]string
	tickets        map[[32]byte]ticketRecord
	applies        map[[32]byte]*applyRecord
	persistPath    string
	visitorCount   map[string]int
	globalVisitors atomic.Int64
	closed         atomic.Bool
	stop           chan struct{}
	closeOnce      sync.Once
	log            *slog.Logger
}

type ticketRecord struct {
	deviceID string
	epoch    uint64
	hash     [32]byte
	expires  time.Time
}

func New(cfg Config) (*Relay, error) {
	if cfg.DataDir == "" {
		return nil, errors.New("data directory required")
	}
	if err := os.MkdirAll(cfg.DataDir, 0700); err != nil {
		return nil, err
	}
	if len(cfg.CookieKey) < 32 {
		cfg.CookieKey = make([]byte, 32)
		if _, err := rand.Read(cfg.CookieKey); err != nil {
			return nil, err
		}
	}
	if cfg.Heartbeat <= 0 {
		cfg.Heartbeat = 25 * time.Second
	}
	if cfg.SessionTTL <= 0 {
		cfg.SessionTTL = time.Duration(protocol.SessionTTL) * time.Second
	}
	if cfg.PairingTTL <= 0 {
		cfg.PairingTTL = time.Duration(protocol.PairingTTL) * time.Second
	}
	if cfg.TunnelTTL <= 0 {
		cfg.TunnelTTL = 30 * time.Second
	}
	if cfg.AllowedOrigin == "" && cfg.PublicURL != "" {
		cfg.AllowedOrigin = strings.TrimRight(cfg.PublicURL, "/")
	}
	var auth *accountAuth
	if cfg.AuthUser != "" || cfg.AuthPassword != "" {
		// 只填其一属于配置错误:宁可启动失败,也不能悄悄变成谁都能用的开放中继。
		var err error
		auth, err = newAccountAuth(cfg.AuthUser, cfg.AuthPassword, cfg.AccountTokenTTL, cfg.AccountKDFIterations)
		if err != nil {
			return nil, err
		}
	}
	// 口令只以 PBKDF2 派生键留在 accountAuth 里,Relay 自己不留明文。
	cfg.AuthPassword = ""
	r := &Relay{cfg: cfg, auth: auth, devices: map[string]*deviceState{}, codeIndex: map[[32]byte]string{}, keyIndex: map[[32]byte]string{}, tickets: map[[32]byte]ticketRecord{}, applies: map[[32]byte]*applyRecord{}, persistPath: filepath.Join(cfg.DataDir, "devices.json"), visitorCount: map[string]int{}, stop: make(chan struct{}), log: slog.Default()}
	if err := r.load(); err != nil {
		return nil, err
	}
	go r.janitor()
	return r, nil
}

func (r *Relay) Close() error {
	r.closeOnce.Do(func() {
		r.closed.Store(true)
		close(r.stop)
		r.mu.Lock()
		defer r.mu.Unlock()
		for _, d := range r.devices {
			if d.control != nil {
				d.control.closeConn()
			}
			if d.tunnel != nil {
				_ = d.tunnel.Close()
			}
			if d.controller != nil && d.controller.conn != nil {
				d.controller.conn.closeConn()
			}
		}
	})
	return nil
}

func (r *Relay) load() error {
	data, err := os.ReadFile(r.persistPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var p persistedDevices
	if err := json.Unmarshal(data, &p); err != nil {
		return errors.New("invalid device registry")
	}
	for _, rec := range p.Devices {
		id, err := protocol.DeviceID(rec.PublicKey)
		if err != nil || id != rec.DeviceID {
			return errors.New("invalid device registry identity")
		}
		if rec.AccessKey != nil {
			// 访问钥匙随设备登记一起落盘(只存散列与公开部分);记录损坏就按「没有钥匙」处理。
			hash, ok := decodeHash(rec.AccessKey.CodeHash)
			_, taken := r.keyIndex[hash]
			if !ok || taken {
				rec.AccessKey = nil
				rec.Remembered = nil
			} else {
				r.keyIndex[hash] = id
			}
		}
		r.devices[id] = &deviceState{record: rec}
	}
	return nil
}

// decodeHash 把落盘的散列(base64url 的 32 字节)读回定长数组;长度不对返回 ok=false。
func decodeHash(encoded string) ([32]byte, bool) {
	var hash [32]byte
	raw, err := protocol.DecodeBytes(encoded)
	if err != nil || len(raw) != len(hash) {
		return hash, false
	}
	copy(hash[:], raw)
	return hash, true
}

func (r *Relay) saveLocked() error {
	p := persistedDevices{Version: 1}
	for _, d := range r.devices {
		p.Devices = append(p.Devices, d.record)
	}
	p.Devices = sortedRecords(p.Devices)
	data, err := protocol.CanonicalJSON(p)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(r.persistPath), ".devices-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), r.persistPath)
}

func (r *Relay) janitor() {
	t := time.NewTicker(5 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-r.stop:
			return
		case now := <-t.C:
			r.expire(now)
		}
	}
}

func (r *Relay) expire(now time.Time) {
	r.mu.Lock()
	var expired []*controllerRecord
	var devices []string
	for id, d := range r.devices {
		if d.pairing != nil && !now.Before(d.pairing.expires) {
			delete(r.codeIndex, d.pairing.codeHash)
			d.pairing = nil
		}
		if d.controller != nil && !now.Before(d.controller.expires) {
			c := d.controller
			d.controller = nil
			d.epoch++
			expired = append(expired, c)
			devices = append(devices, id)
		}
	}
	for k, t := range r.tickets {
		if !now.Before(t.expires) {
			delete(r.tickets, k)
		}
	}
	for k, a := range r.applies {
		if !now.Before(a.expires) {
			delete(r.applies, k)
		}
	}
	r.mu.Unlock()
	for i, c := range expired {
		revokeController(c, ReasonExpired)
		r.emit(devices[i], c.epoch, "offline")
	}
}

func (r *Relay) emit(deviceID string, epoch uint64, mode string) {
	if r.cfg.EventSink != nil {
		r.cfg.EventSink(deviceID, epoch, mode)
	}
}

func hashToken(token string) [32]byte { return sha256.Sum256([]byte(token)) }
func hashCode(code string) [32]byte   { return sha256.Sum256([]byte("ea-remote-pair-v1\x00" + code)) }

// 访问钥匙的码与「记住的手机」令牌各有自己的散列前缀:一把码不可能被当成另一种凭据查到。
func hashKeyCode(code string) [32]byte {
	return sha256.Sum256([]byte("ea-remote-key-v1\x00" + code))
}
func hashRemember(token string) string {
	sum := sha256.Sum256([]byte("ea-remote-remember-v1\x00" + token))
	return protocol.EncodeBytes(sum[:])
}

// remembers 判断 token 是否在记住的手机之列(逐个定时比较,张数有上限)。
func remembers(hashes []string, token string) bool {
	if token == "" {
		return false
	}
	want := []byte(hashRemember(token))
	for _, candidate := range hashes {
		if subtle.ConstantTimeCompare([]byte(candidate), want) == 1 {
			return true
		}
	}
	return false
}

// Auth 返回账号登录校验器;未启用登录时为 nil(调用方按「不启用」处理)。
// New 之后不再变化,无需加锁。
func (r *Relay) Auth() *accountAuth { return r.auth }

func (r *Relay) Register(publicKey, proof, nonce, name string, allowRelay bool) (deviceRecord, string, error) {
	if len(name) > 128 {
		return deviceRecord{}, "", ErrInvalid
	}
	if _, err := protocol.ParsePublicKey(publicKey); err != nil {
		return deviceRecord{}, "", ErrInvalid
	}
	if _, err := protocol.DecodeBytes(nonce); err != nil || len(proof) > 512 {
		return deviceRecord{}, "", ErrInvalid
	}
	if err := protocol.VerifyHash(publicKey, mustNonceHash(nonce), proof); err != nil {
		return deviceRecord{}, "", errors.New("device proof rejected")
	}
	id, err := protocol.DeviceID(publicKey)
	if err != nil {
		return deviceRecord{}, "", ErrInvalid
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	d := r.devices[id]
	if d == nil {
		d = &deviceState{record: deviceRecord{DeviceID: id, PublicKey: publicKey, CreatedAt: time.Now().Unix(), AllowRelay: &allowRelay}}
		r.devices[id] = d
		if err := r.saveLocked(); err != nil {
			delete(r.devices, id)
			return deviceRecord{}, "", err
		}
	} else {
		d.record.AllowRelay = &allowRelay
		if err := r.saveLocked(); err != nil {
			return deviceRecord{}, "", err
		}
	}
	ticketBytes, err := protocol.RandomBytes(32)
	if err != nil {
		return deviceRecord{}, "", err
	}
	ticket := protocol.EncodeBytes(ticketBytes)
	r.tickets[hashToken(ticket)] = ticketRecord{deviceID: id, epoch: d.epoch, hash: hashToken(ticket), expires: time.Now().Add(r.cfg.TunnelTTL)}
	return d.record, ticket, nil
}

func mustNonceHash(nonce string) []byte {
	raw, _ := protocol.DecodeBytes(nonce)
	h := sha256.Sum256(raw)
	return h[:]
}

func (r *Relay) AttachControl(deviceID string, c *controlConnection) error {
	r.mu.Lock()
	d := r.devices[deviceID]
	if d == nil {
		r.mu.Unlock()
		return ErrNotFound
	}
	if d.control != nil && d.control != c {
		d.control.closeConn()
	}
	old := d.control
	d.control = c
	r.mu.Unlock()
	if old != nil && old != c {
		old.closeConn()
	}
	return nil
}

func (r *Relay) DetachControl(deviceID string, c *controlConnection) {
	r.mu.Lock()
	d := r.devices[deviceID]
	var ctrl *controllerRecord
	if d != nil {
		if d.control == c {
			d.control = nil
			if d.controller != nil {
				ctrl = d.controller
				d.controller = nil
				d.epoch++
			}
			if d.tunnel != nil {
				_ = d.tunnel.Close()
				d.tunnel = nil
			}
		}
	}
	r.mu.Unlock()
	// 电脑掉线使会话失效:手机端看到 device-offline,凭「记住的手机」自动恢复。
	revokeController(ctrl, ReasonDeviceOffline)
}

func (r *Relay) attachControlForTest(deviceID string, c *controlConnection) {
	_ = r.AttachControl(deviceID, c)
}

func (r *Relay) NewChallenge() (string, error) {
	b, err := protocol.RandomBytes(32)
	return protocol.EncodeBytes(b), err
}

func (r *Relay) CreatePairing(deviceID string, payload protocol.RemotePairingPayload, now time.Time) error {
	r.mu.RLock()
	d := r.devices[deviceID]
	if d == nil {
		r.mu.RUnlock()
		return ErrOffline
	}
	control := d.control
	record := d.record
	r.mu.RUnlock()
	if control == nil {
		return ErrOffline
	}
	if payload.V != protocol.Version || payload.Device != deviceID || payload.Pub != record.PublicKey {
		return ErrInvalid
	}
	if payload.Expires <= now.Unix() || payload.Expires > now.Add(r.cfg.PairingTTL+5*time.Second).Unix() {
		return ErrExpired
	}
	rawCode, err := protocol.DecodeBytes(payload.Code)
	if err != nil || len(rawCode) != 16 {
		return ErrInvalid
	}
	if _, err := protocol.ParsePublicKey(payload.Eph); err != nil {
		return ErrInvalid
	}
	if err := protocol.VerifyPayload(payload.Pub, payload); err != nil {
		return err
	}
	// Host private key never leaves the Agent; Relay only stores the public key.
	p := &pairingRecord{payload: payload, codeHash: hashCode(payload.Code), expires: time.Unix(payload.Expires, 0)}
	r.mu.Lock()
	d = r.devices[deviceID]
	if d == nil || d.control != control {
		r.mu.Unlock()
		return ErrOffline
	}
	if d.pairing != nil {
		delete(r.codeIndex, d.pairing.codeHash)
	}
	d.pairing = p
	r.codeIndex[p.codeHash] = deviceID
	r.mu.Unlock()
	return nil
}

type ClaimResult struct {
	Response  protocol.ClaimResponse
	SessionID string
	// RememberToken 只在凭访问钥匙配对时非空:中继据此给手机发「记住这台手机」的 Cookie。
	RememberToken string
	// superseded 是被这次配对挤掉的旧控制者,出锁后再通知、再关闭。
	superseded *controllerRecord
}

// Claim 是只认一次性二维码的旧入口(配对码用后即焚)。
func (r *Relay) Claim(code, viewerPublic string, now time.Time) (protocol.ClaimResponse, string, error) {
	out, err := r.ClaimWithKey(code, viewerPublic, now)
	return out.Response, out.SessionID, err
}

// ClaimWithKey 先按一次性配对码找,找不到再按访问钥匙的码找。两者都是「新的连接挤掉旧的」;
// 不抢座的恢复走 Resume。
func (r *Relay) ClaimWithKey(code, viewerPublic string, now time.Time) (ClaimResult, error) {
	var out ClaimResult
	if _, err := protocol.ParsePublicKey(viewerPublic); err != nil {
		return out, ErrInvalid
	}
	rawCode, err := protocol.DecodeBytes(code)
	if err != nil || len(rawCode) != 16 && len(rawCode) != protocol.AccessKeyBytes {
		return out, ErrInvalid
	}
	err = func() error {
		r.mu.Lock()
		defer r.mu.Unlock()
		if id, ok := r.codeIndex[hashCode(code)]; ok {
			d := r.devices[id]
			p := d.pairing
			if p == nil || !now.Before(p.expires) {
				delete(r.codeIndex, hashCode(code))
				d.pairing = nil
				return ErrExpired
			}
			if d.control == nil {
				return ErrOffline
			}
			// The hash lookup, expiry check and deletion happen under one lock: two
			// concurrent claims can never both consume the same 128-bit code.
			delete(r.codeIndex, p.codeHash)
			d.pairing = nil
			expires := now.Add(r.cfg.SessionTTL)
			epoch, sessionID, superseded, err := r.mintSessionLocked(d, viewerPublic, expires, false)
			if err != nil {
				return err
			}
			out = ClaimResult{SessionID: sessionID, superseded: superseded, Response: protocol.ClaimResponse{DeviceID: id, Epoch: epoch, DevicePublicKey: d.record.PublicKey, HostEphemeralPublicKey: p.payload.Eph, HostSignature: p.payload.Sig, PairingCode: code, ExpiresAt: expires.Unix(), ICEServers: r.iceServersLocked(), AllowRelay: r.allowRelayLocked(d)}}
			return nil
		}
		if id, ok := r.keyIndex[hashKeyCode(code)]; ok {
			var err error
			out, err = r.claimKeyLocked(id, code, viewerPublic, now)
			return err
		}
		return ErrInvalid
	}()
	if err != nil {
		return ClaimResult{}, err
	}
	// 被挤掉的旧控制者在出锁后再通知、再关闭。
	revokeController(out.superseded, ReasonReplaced)
	return out, nil
}

// claimKeyLocked 凭访问钥匙配对。钥匙不消耗;每次配对给这台手机发一个新的「记住」令牌。
func (r *Relay) claimKeyLocked(deviceID, code, viewerPublic string, now time.Time) (ClaimResult, error) {
	var out ClaimResult
	d := r.devices[deviceID]
	if d == nil || d.record.AccessKey == nil {
		delete(r.keyIndex, hashKeyCode(code))
		return out, ErrInvalid
	}
	if d.control == nil {
		return out, ErrOffline
	}
	tokenBytes, err := protocol.RandomBytes(32)
	if err != nil {
		return out, err
	}
	token := protocol.EncodeBytes(tokenBytes)
	remembered := append([]string(nil), d.record.Remembered...)
	if len(remembered) >= maxRememberedPhones {
		remembered = remembered[len(remembered)-maxRememberedPhones+1:]
	}
	remembered = append(remembered, hashRemember(token))
	previous := d.record.Remembered
	d.record.Remembered = remembered
	if err := r.saveLocked(); err != nil {
		d.record.Remembered = previous
		return out, err
	}
	expires := now.Add(r.cfg.SessionTTL)
	epoch, sessionID, superseded, err := r.mintSessionLocked(d, viewerPublic, expires, true)
	if err != nil {
		return out, err
	}
	out = ClaimResult{SessionID: sessionID, RememberToken: token, superseded: superseded, Response: r.keyClaimResponseLocked(d, epoch, expires)}
	out.Response.DeviceID = deviceID
	return out, nil
}

// keyClaimResponseLocked 是凭钥匙建立的会话给手机的应答。码不回给手机:它是长期有效的秘密,
// 只在扫码那一刻出现一次;会话密钥的派生材料用主机公钥(见 protocol.ClaimResponse.ViaKey)。
func (r *Relay) keyClaimResponseLocked(d *deviceState, epoch uint64, expires time.Time) protocol.ClaimResponse {
	return protocol.ClaimResponse{Epoch: epoch, DevicePublicKey: d.record.PublicKey, HostEphemeralPublicKey: d.record.AccessKey.HostKey, HostSignature: d.record.AccessKey.Signature, ExpiresAt: expires.Unix(), ICEServers: r.iceServersLocked(), AllowRelay: r.allowRelayLocked(d), ViaKey: true}
}

// Resume 给「记住的手机」重新建立会话。它不抢座:另一台手机的控制通道还连着就回 ErrBusy——
// 自动恢复永远不该把正在用的人挤下去。租约还在但控制通道早已断开的,直接接管。
func (r *Relay) Resume(deviceID, token, viewerPublic string, now time.Time) (protocol.ClaimResponse, string, error) {
	if _, err := protocol.ParsePublicKey(viewerPublic); err != nil {
		return protocol.ClaimResponse{}, "", ErrInvalid
	}
	var out protocol.ClaimResponse
	var sessionID string
	var superseded *controllerRecord
	err := func() error {
		r.mu.Lock()
		defer r.mu.Unlock()
		d := r.devices[deviceID]
		if d == nil {
			return ErrNotFound
		}
		// 作废钥匙时「记住的手机」一并清空,所以钥匙不在就等于没有记住的手机。
		if d.record.AccessKey == nil || !remembers(d.record.Remembered, token) {
			return ErrInvalid
		}
		if d.control == nil {
			return ErrOffline
		}
		if d.controller != nil && d.controller.conn != nil {
			return ErrBusy
		}
		expires := now.Add(r.cfg.SessionTTL)
		epoch, sid, old, err := r.mintSessionLocked(d, viewerPublic, expires, true)
		if err != nil {
			return err
		}
		out, sessionID, superseded = r.keyClaimResponseLocked(d, epoch, expires), sid, old
		out.DeviceID = deviceID
		return nil
	}()
	if err != nil {
		return protocol.ClaimResponse{}, "", err
	}
	revokeController(superseded, ReasonReplaced)
	return out, sessionID, nil
}

// Remembers 判断 req 带来的令牌是不是这台设备记住的手机(限流豁免用;真正的恢复在 Resume)。
func (r *Relay) Remembers(deviceID, token string) bool {
	if token == "" {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	d := r.devices[deviceID]
	return d != nil && d.record.AccessKey != nil && remembers(d.record.Remembered, token)
}

// mintSessionLocked 提升纪元并登记新的控制者租约;conn 由访客的 WebSocket 随后绑定。
func (r *Relay) mintSessionLocked(d *deviceState, viewerPublic string, expires time.Time, viaKey bool) (uint64, string, *controllerRecord, error) {
	old := d.controller
	d.epoch++
	sessionBytes, err := protocol.RandomBytes(24)
	if err != nil {
		return 0, "", nil, err
	}
	sessionID := protocol.EncodeBytes(sessionBytes)
	d.controller = &controllerRecord{sessionID: sessionID, epoch: d.epoch, viewerPublicKey: viewerPublic, expires: expires, viaKey: viaKey}
	return d.epoch, sessionID, old, nil
}

func (r *Relay) iceServersLocked() []protocol.ICEServer {
	ice := []protocol.ICEServer{}
	if r.cfg.ICEProvider != nil {
		ice = r.cfg.ICEProvider()
	}
	if ice == nil {
		ice = []protocol.ICEServer{}
	}
	return ice
}

func (r *Relay) allowRelayLocked(d *deviceState) bool {
	allowRelay := true
	if d.record.AllowRelay != nil {
		allowRelay = *d.record.AllowRelay
	}
	return allowRelay
}

// RegisterKey 登记访问钥匙。Agent 每次注册后都会重新登记一遍——中继重启后靠它恢复。
// 登记另一把不同的钥匙 = 换钥匙:旧钥匙与它记住的手机一并作废。
func (r *Relay) RegisterKey(deviceID string, payload protocol.RemotePairingPayload, now time.Time) error {
	if payload.V != protocol.Version || payload.Kind != protocol.AccessKeyKind || payload.Device != deviceID || payload.Expires != 0 {
		return ErrInvalid
	}
	rawCode, err := protocol.DecodeBytes(payload.Code)
	if err != nil || len(rawCode) != protocol.AccessKeyBytes {
		return ErrInvalid
	}
	if _, err := protocol.ParsePublicKey(payload.Eph); err != nil {
		return ErrInvalid
	}
	if err := protocol.VerifyPayload(payload.Pub, payload); err != nil {
		return err
	}
	hash := hashKeyCode(payload.Code)
	r.mu.Lock()
	defer r.mu.Unlock()
	d := r.devices[deviceID]
	if d == nil {
		return ErrNotFound
	}
	// 公钥必须就是这台设备登记的身份公钥:签得再对,也不能替别的设备登记钥匙。
	if payload.Pub != d.record.PublicKey {
		return ErrInvalid
	}
	encoded := protocol.EncodeBytes(hash[:])
	if current := d.record.AccessKey; current != nil && current.CodeHash == encoded {
		// 同一把钥匙重复登记:Agent 每次注册都会来一遍。签名可能因为 Agent 重启被重签过
		// (ECDSA 每次签名结果不同),以最新的一份为准——二维码上的、中继存的是同一份。
		if current.HostKey != payload.Eph || current.Signature != payload.Sig {
			previous := d.record
			updated := previous
			updated.AccessKey = &storedAccessKey{CodeHash: encoded, HostKey: payload.Eph, Signature: payload.Sig, CreatedAt: current.CreatedAt}
			d.record = updated
			if err := r.saveLocked(); err != nil {
				d.record = previous
			}
		}
		return nil
	}
	if current := d.record.AccessKey; current != nil {
		if previous, ok := decodeHash(current.CodeHash); ok {
			delete(r.keyIndex, previous)
		}
	}
	previous := d.record
	updated := previous
	updated.AccessKey = &storedAccessKey{CodeHash: encoded, HostKey: payload.Eph, Signature: payload.Sig, CreatedAt: now.Unix()}
	updated.Remembered = nil
	d.record = updated
	if err := r.saveLocked(); err != nil {
		d.record = previous
		if old := previous.AccessKey; old != nil {
			if previousHash, ok := decodeHash(old.CodeHash); ok {
				r.keyIndex[previousHash] = deviceID
			}
		}
		return err
	}
	r.keyIndex[hash] = deviceID
	return nil
}

// ClearKey 作废访问钥匙:删钥匙、忘掉所有记住的手机;凭这把钥匙连着的控制者以 key-revoked 断开。
// 没有钥匙时什么都不做。
func (r *Relay) ClearKey(deviceID string) {
	var kicked *controllerRecord
	r.mu.Lock()
	if d := r.devices[deviceID]; d != nil && d.record.AccessKey != nil {
		if hash, ok := decodeHash(d.record.AccessKey.CodeHash); ok {
			delete(r.keyIndex, hash)
		}
		d.record.AccessKey = nil
		d.record.Remembered = nil
		if err := r.saveLocked(); err != nil {
			r.log.Warn("access key registry write failed", "error", err)
		}
		if d.controller != nil && d.controller.viaKey {
			kicked = d.controller
			d.controller = nil
			d.epoch++
		}
	}
	r.mu.Unlock()
	revokeController(kicked, ReasonKeyRevoked)
}

func (r *Relay) BindController(deviceID string, epoch uint64, sessionID string, c *controlConnection) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	d := r.devices[deviceID]
	if d == nil || d.controller == nil || d.controller.epoch != epoch || d.controller.sessionID != sessionID {
		return ErrEpoch
	}
	d.controller.conn = c
	return nil
}

func (r *Relay) RouteSecure(deviceID string, epoch uint64, frame []byte, fromController bool) error {
	if len(frame) > protocol.MaxSecureFrameBytes {
		return ErrInvalid
	}
	var head protocol.SecureFrame
	if err := json.Unmarshal(frame, &head); err != nil || head.V != protocol.Version || head.Epoch != epoch || head.Dir == "" {
		return ErrEpoch
	}
	r.mu.RLock()
	d := r.devices[deviceID]
	ctrl := d.controller
	var agent *controlConnection
	if d != nil {
		agent = d.control
	}
	r.mu.RUnlock()
	if d == nil || ctrl == nil || ctrl.epoch != epoch {
		return ErrEpoch
	}
	var target *controlConnection
	if fromController {
		target = agent
		if head.Dir != protocol.C2D {
			return ErrInvalid
		}
	} else {
		target = ctrl.conn
		if head.Dir != protocol.D2C {
			return ErrInvalid
		}
	}
	if target == nil {
		return ErrOffline
	}
	if err := target.write(json.RawMessage(frame)); err != nil {
		return err
	}
	r.emit(deviceID, epoch, "relay")
	return nil
}

func (r *Relay) PairingEvent(deviceID string) {
	r.mu.RLock()
	d := r.devices[deviceID]
	var p protocol.RemotePairingPayload
	var exp int64
	var control *controlConnection
	if d != nil {
		control = d.control
		if d.pairing != nil {
			p = d.pairing.payload
			exp = d.pairing.expires.Unix()
		}
	}
	r.mu.RUnlock()
	if p.Code == "" || control == nil {
		return
	}
	_ = control.write(protocol.ControlMessage{Type: "pairing.created", Payload: mustJSON(p), ExpiresAt: exp})
}

func (r *Relay) ControllerClaimed(deviceID string) {
	r.mu.RLock()
	d := r.devices[deviceID]
	var msg protocol.ControlMessage
	var control *controlConnection
	if d != nil {
		control = d.control
		if d.controller != nil {
			msg = protocol.ControlMessage{Type: "controller.claimed", Epoch: d.controller.epoch, SessionID: d.controller.sessionID, ViewerPublicKey: d.controller.viewerPublicKey, ViaKey: d.controller.viaKey}
		}
	}
	r.mu.RUnlock()
	if msg.Type != "" && control != nil {
		_ = control.write(msg)
		if r.cfg.ICEProvider != nil {
			payload := mustJSON(map[string]any{"type": "iceServers", "servers": r.cfg.ICEProvider()})
			_ = control.write(protocol.ControlMessage{Type: "signal", Epoch: msg.Epoch, Payload: json.RawMessage(payload)})
		}
		r.emit(deviceID, msg.Epoch, "relay")
	}
}

func (r *Relay) ConsumeTicket(ticket string) (*smux.Session, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	t, ok := r.tickets[hashToken(ticket)]
	if !ok || !time.Now().Before(t.expires) {
		delete(r.tickets, hashToken(ticket))
		return nil, ErrInvalid
	}
	delete(r.tickets, hashToken(ticket))
	d := r.devices[t.deviceID]
	if d == nil || d.control == nil || d.epoch != t.epoch {
		return nil, ErrOffline
	}
	return d.tunnel, nil
}

func (r *Relay) ActiveTunnel(deviceID string) *smux.Session {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if d := r.devices[deviceID]; d != nil {
		return d.tunnel
	}
	return nil
}

// Caps on in-flight proxied requests. A single page load keeps dozens of requests in
// flight, and long-lived streams (/im/ events, the panel WebSocket) hold a slot for their
// whole lifetime, so the per-device cap has to sit well above browser request parallelism.
// Controller exclusivity is enforced separately by epoch; this only bounds resources.
const (
	maxVisitorsPerDevice = 128
	maxVisitorsGlobal    = 1024
)

func (r *Relay) AcquireVisitor(deviceID string) error {
	if r.globalVisitors.Add(1) > maxVisitorsGlobal {
		r.globalVisitors.Add(-1)
		return errors.New("visitor limit reached")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.visitorCount[deviceID] >= maxVisitorsPerDevice {
		r.globalVisitors.Add(-1)
		return errors.New("device visitor limit reached")
	}
	r.visitorCount[deviceID]++
	return nil
}
func (r *Relay) ReleaseVisitor(deviceID string) {
	r.mu.Lock()
	if r.visitorCount[deviceID] > 0 {
		r.visitorCount[deviceID]--
	}
	r.mu.Unlock()
	r.globalVisitors.Add(-1)
}

func (r *Relay) AppHandler(deviceID string) (http.Handler, error) {
	r.mu.RLock()
	d := r.devices[deviceID]
	r.mu.RUnlock()
	if d == nil {
		return nil, ErrNotFound
	}
	transport := &tunnel.Transport{Provider: providerFunc(func() (*smux.Stream, error) {
		s := r.ActiveTunnel(deviceID)
		if s == nil {
			return nil, ErrOffline
		}
		return s.OpenStream()
	}), Timeout: 30 * time.Second}
	return newAppProxy(transport, r.injectClientMetadata), nil
}

func (r *Relay) injectClientMetadata(req *http.Request) { req.Header.Set("X-EA-Remote", "remote-web") }

func (r *Relay) OriginAllowed(origin string) bool {
	if r.cfg.AllowedOrigin == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(origin), []byte(r.cfg.AllowedOrigin)) == 1
}

func (r *Relay) SessionCookie(deviceID string, epoch uint64, sessionID string) *http.Cookie {
	payload := protocol.EncodeBytes([]byte(deviceID + "\n" + fmt.Sprint(epoch) + "\n" + sessionID))
	mac := hmac.New(sha256.New, r.cfg.CookieKey)
	mac.Write([]byte(payload))
	value := payload + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	secure := r.cfg.PublicURL == "" || strings.HasPrefix(r.cfg.PublicURL, "https://")
	return &http.Cookie{Name: "ea-remote-session", Value: value, Path: "/app/" + deviceID + "/", HttpOnly: true, Secure: secure, SameSite: http.SameSiteStrictMode, MaxAge: int(r.cfg.SessionTTL.Seconds())}
}

func (r *Relay) ParseSessionCookie(deviceID string, cookie *http.Cookie) (uint64, string, error) {
	if cookie == nil || cookie.Name != "ea-remote-session" {
		return 0, "", ErrInvalid
	}
	parts := strings.Split(cookie.Value, ".")
	if len(parts) != 2 {
		return 0, "", ErrInvalid
	}
	mac := hmac.New(sha256.New, r.cfg.CookieKey)
	mac.Write([]byte(parts[0]))
	expected := mac.Sum(nil)
	got, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || !hmac.Equal(expected, got) {
		return 0, "", ErrInvalid
	}
	raw, err := protocol.DecodeBytes(parts[0])
	if err != nil {
		return 0, "", ErrInvalid
	}
	fields := strings.Split(string(raw), "\n")
	if len(fields) != 3 || fields[0] != deviceID {
		return 0, "", ErrInvalid
	}
	var epoch uint64
	if _, err := fmt.Sscan(fields[1], &epoch); err != nil {
		return 0, "", ErrInvalid
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	d := r.devices[deviceID]
	if d == nil || d.controller == nil || d.controller.epoch != epoch || d.controller.sessionID != fields[2] {
		return 0, "", ErrEpoch
	}
	return epoch, fields[2], nil
}

func (r *Relay) SessionBinding(deviceID string, cookie *http.Cookie) (uint64, string, error) {
	return r.ParseSessionCookie(deviceID, cookie)
}

func mustJSON(v any) json.RawMessage {
	b, err := protocol.CanonicalJSON(v)
	if err != nil {
		panic(err)
	}
	return b
}

type providerFunc func() (*smux.Stream, error)

func (f providerFunc) OpenStream() (*smux.Stream, error) { return f() }

func sortedRecords(in []deviceRecord) []deviceRecord {
	for i := 1; i < len(in); i++ {
		for j := i; j > 0 && in[j].DeviceID < in[j-1].DeviceID; j-- {
			in[j], in[j-1] = in[j-1], in[j]
		}
	}
	return in
}

func (r *Relay) UnbindController(deviceID string, epoch uint64, c *controlConnection) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if d := r.devices[deviceID]; d != nil && d.controller != nil && d.controller.epoch == epoch && d.controller.conn == c {
		// Keep the lease until expiry so HTTP page/file relay survives a
		// transient secure-channel reconnect. A new claim still bumps epoch.
		d.controller.conn = nil
	}
}

// Revoke 是电脑端主动断开(「一键断开当前控制者」 / 停止远程访问):清掉一次性二维码、
// 断开当前控制者。访问钥匙与记住的手机都保留——要它们也失效用 ClearKey。
func (r *Relay) Revoke(deviceID, reason string) {
	r.mu.Lock()
	d := r.devices[deviceID]
	if d == nil {
		r.mu.Unlock()
		return
	}
	var old *controllerRecord
	if d.controller != nil {
		old = d.controller
		d.controller = nil
	}
	d.epoch++
	if d.pairing != nil {
		delete(r.codeIndex, d.pairing.codeHash)
		d.pairing = nil
	}
	r.mu.Unlock()
	revokeController(old, reason)
}

// RememberCookie 是给「凭钥匙配对过的手机」发的长期凭据:HttpOnly(页面脚本读不到)、
// 只随这台设备的 /app/<deviceId>/ 路径发送。之后手机重新打开时凭它自动重新建立会话,
// 直到电脑端作废钥匙。
func (r *Relay) RememberCookie(deviceID, token string) *http.Cookie {
	secure := r.cfg.PublicURL == "" || strings.HasPrefix(r.cfg.PublicURL, "https://")
	return &http.Cookie{Name: "ea-remote-remember", Value: token, Path: "/app/" + deviceID + "/", HttpOnly: true, Secure: secure, SameSite: http.SameSiteStrictMode, MaxAge: rememberCookieMaxAgeSeconds}
}

func (r *Relay) BindTunnelTicket(ticket string, session *smux.Session) (string, error) {
	r.mu.Lock()
	key := hashToken(ticket)
	t, ok := r.tickets[key]
	if !ok || !time.Now().Before(t.expires) {
		delete(r.tickets, key)
		r.mu.Unlock()
		return "", ErrInvalid
	}
	delete(r.tickets, key)
	d := r.devices[t.deviceID]
	if d == nil || d.control == nil || d.epoch != t.epoch {
		r.mu.Unlock()
		return "", ErrOffline
	}
	old := d.tunnel
	d.tunnel = session
	r.mu.Unlock()
	if old != nil {
		_ = old.Close()
	}
	return t.deviceID, nil
}

func (r *Relay) DetachTunnel(deviceID string, session *smux.Session) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if d := r.devices[deviceID]; d != nil && d.tunnel == session {
		d.tunnel = nil
	}
}

func newSmuxServer(conn net.Conn) (*smux.Session, error) {
	return smux.Server(conn, tunnel.DefaultConfig())
}

type readWriteCloser struct {
	io.Reader
	io.Writer
	io.Closer
}

func (r *Relay) DevicePublicKey(deviceID string) (string, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	d := r.devices[deviceID]
	if d == nil {
		return "", false
	}
	return d.record.PublicKey, true
}
func (r *Relay) Epoch(deviceID string) uint64 {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if d := r.devices[deviceID]; d != nil {
		return d.epoch
	}
	return 0
}

// ControllerBound 报告某个纪元的控制通道是否已经登记上。握手完成到登记之间有个很短的窗口,
// 测试要在这个窗口之后才动中继的状态,否则连接会被按「会话已失效」关掉。
func (r *Relay) ControllerBound(deviceID string, epoch uint64) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	d := r.devices[deviceID]
	return d != nil && d.controller != nil && d.controller.conn != nil && d.controller.epoch == epoch
}
