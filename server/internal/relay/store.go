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
)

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
func (c *controlConnection) closeConn() {
	if c != nil && c.close != nil {
		c.close()
	}
}

type deviceRecord struct {
	DeviceID   string `json:"deviceId"`
	PublicKey  string `json:"publicKey"`
	CreatedAt  int64  `json:"createdAt"`
	AllowRelay *bool  `json:"allowRelay,omitempty"`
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
	r := &Relay{cfg: cfg, auth: auth, devices: map[string]*deviceState{}, codeIndex: map[[32]byte]string{}, tickets: map[[32]byte]ticketRecord{}, applies: map[[32]byte]*applyRecord{}, persistPath: filepath.Join(cfg.DataDir, "devices.json"), visitorCount: map[string]int{}, stop: make(chan struct{}), log: slog.Default()}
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
		r.devices[id] = &deviceState{record: rec}
	}
	return nil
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
		_ = c.conn.write(protocol.ControlMessage{Type: "controller.revoked", Epoch: c.epoch, Reason: "expired"})
		c.conn.closeConn()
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
	if ctrl != nil {
		ctrl.conn.closeConn()
		_ = ctrl.conn.write(protocol.ControlMessage{Type: "controller.revoked", Epoch: ctrl.epoch, Reason: "device-offline"})
	}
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

func (r *Relay) Claim(code, viewerPublic string, now time.Time) (protocol.ClaimResponse, string, error) {
	var out protocol.ClaimResponse
	if _, err := protocol.ParsePublicKey(viewerPublic); err != nil {
		return out, "", ErrInvalid
	}
	rawCode, err := protocol.DecodeBytes(code)
	if err != nil || len(rawCode) != 16 {
		return out, "", ErrInvalid
	}
	r.mu.Lock()
	id, ok := r.codeIndex[hashCode(code)]
	if !ok {
		r.mu.Unlock()
		return out, "", ErrInvalid
	}
	d := r.devices[id]
	p := d.pairing
	if p == nil || !now.Before(p.expires) {
		delete(r.codeIndex, hashCode(code))
		d.pairing = nil
		r.mu.Unlock()
		return out, "", ErrExpired
	}
	if d.control == nil {
		r.mu.Unlock()
		return out, "", ErrOffline
	}
	// The hash lookup, expiry check and deletion happen under one lock: two
	// concurrent claims can never both consume the same 128-bit code.
	delete(r.codeIndex, p.codeHash)
	d.pairing = nil
	old := d.controller
	d.epoch++
	sessionBytes, err := protocol.RandomBytes(24)
	if err != nil {
		r.mu.Unlock()
		return out, "", err
	}
	sessionID := protocol.EncodeBytes(sessionBytes)
	expires := now.Add(r.cfg.SessionTTL)
	// conn is bound by the visitor WSS immediately after Claim.
	ctrl := &controllerRecord{sessionID: sessionID, epoch: d.epoch, viewerPublicKey: viewerPublic, expires: expires}
	d.controller = ctrl
	ice := []protocol.ICEServer{}
	if r.cfg.ICEProvider != nil {
		ice = r.cfg.ICEProvider()
	}
	if ice == nil {
		ice = []protocol.ICEServer{}
	}
	allowRelay := true
	if d.record.AllowRelay != nil {
		allowRelay = *d.record.AllowRelay
	}
	out = protocol.ClaimResponse{DeviceID: id, Epoch: d.epoch, DevicePublicKey: d.record.PublicKey, HostEphemeralPublicKey: p.payload.Eph, HostSignature: p.payload.Sig, PairingCode: code, ExpiresAt: expires.Unix(), ICEServers: ice, AllowRelay: allowRelay}
	r.mu.Unlock()
	if old != nil {
		_ = old.conn.write(protocol.ControlMessage{Type: "controller.revoked", Epoch: old.epoch, Reason: "replaced"})
		old.conn.closeConn()
	}
	return out, sessionID, nil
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
			msg = protocol.ControlMessage{Type: "controller.claimed", Epoch: d.controller.epoch, SessionID: d.controller.sessionID, ViewerPublicKey: d.controller.viewerPublicKey}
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
	if old != nil {
		_ = old.conn.write(protocol.ControlMessage{Type: "controller.revoked", Epoch: old.epoch, Reason: reason})
		old.conn.closeConn()
	}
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
