package relay

import (
	"context"
	"crypto/ecdh"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
)

type fakeConnection struct {
	messages chan any
	closed   atomic.Bool
	reasonMu sync.Mutex
	reason   string
}

func newFakeConnection() *fakeConnection { return &fakeConnection{messages: make(chan any, 64)} }
func (f *fakeConnection) control() *controlConnection {
	return &controlConnection{send: func(_ context.Context, v any) error {
		select {
		case f.messages <- v:
			return nil
		default:
			return errors.New("queue full")
		}
	}, close: func() { f.closed.Store(true) }, closeWith: func(reason string) {
		f.reasonMu.Lock()
		f.reason = reason
		f.reasonMu.Unlock()
		f.closed.Store(true)
	}}
}

// lastReason 是最近一次被中继关闭时给出的原因(没带原因的关闭记为 "")。
func (f *fakeConnection) lastReason() string {
	f.reasonMu.Lock()
	defer f.reasonMu.Unlock()
	return f.reason
}

type testDevice struct {
	id      string
	key     *ecdhKey
	agent   *fakeConnection
	control *controlConnection
	ticket  string
}
type ecdhKey = ecdh.PrivateKey

func newTestRelay(t *testing.T) *Relay {
	t.Helper()
	r, err := New(Config{DataDir: t.TempDir(), PublicURL: "https://relay.example", AllowedOrigin: "https://relay.example"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close() })
	return r
}
func registerTestDevice(t *testing.T, r *Relay, allow bool) testDevice {
	t.Helper()
	key, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	nonce, err := protocol.RandomBytes(32)
	if err != nil {
		t.Fatal(err)
	}
	proof, err := protocol.SignNonce(key, protocol.EncodeBytes(nonce))
	if err != nil {
		t.Fatal(err)
	}
	rec, ticket, err := r.Register(protocol.PublicKey(key), proof, protocol.EncodeBytes(nonce), "test", allow)
	if err != nil {
		t.Fatal(err)
	}
	agent := newFakeConnection()
	control := agent.control()
	if err := r.AttachControl(rec.DeviceID, control); err != nil {
		t.Fatal(err)
	}
	return testDevice{id: rec.DeviceID, key: key, agent: agent, control: control, ticket: ticket}
}
func createTestPairing(t *testing.T, r *Relay, d testDevice) protocol.RemotePairingPayload {
	t.Helper()
	host, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	code, err := protocol.RandomBytes(16)
	if err != nil {
		t.Fatal(err)
	}
	p := protocol.RemotePairingPayload{V: 1, Relay: "https://relay.example", Device: d.id, Pub: protocol.PublicKey(d.key), Eph: protocol.PublicKey(host), Code: protocol.EncodeBytes(code), Expires: time.Now().Add(110 * time.Second).Unix()}
	p.Sig, err = protocol.SignPayload(d.key, p)
	if err != nil {
		t.Fatal(err)
	}
	if err := r.CreatePairing(d.id, p, time.Now()); err != nil {
		t.Fatal(err)
	}
	return p
}
func viewerKey(t *testing.T) string {
	t.Helper()
	k, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	return protocol.PublicKey(k)
}
func fakeFrame(t *testing.T, epoch uint64, dir protocol.SecureDirection) []byte {
	t.Helper()
	b, err := protocol.CanonicalJSON(protocol.SecureFrame{V: 1, Epoch: epoch, Seq: 1, Dir: dir, IV: "AA", Data: "AA"})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestConcurrentClaimConsumesOnce(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	p := createTestPairing(t, r, d)
	const n = 32
	var successes atomic.Int32
	var wg sync.WaitGroup
	start := make(chan struct{})
	errs := make(chan error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, _, err := r.Claim(p.Code, viewerKey(t), time.Now())
			if err == nil {
				successes.Add(1)
			} else {
				errs <- err
			}
		}()
	}
	close(start)
	wg.Wait()
	close(errs)
	if successes.Load() != 1 {
		t.Fatalf("got %d successful claims", successes.Load())
	}
	for err := range errs {
		if !errors.Is(err, ErrInvalid) {
			t.Fatalf("unexpected claim error: %v", err)
		}
	}
	if r.Epoch(d.id) != 1 {
		t.Fatalf("epoch=%d", r.Epoch(d.id))
	}
	data, err := os.ReadFile(filepath.Join(r.cfg.DataDir, "devices.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), p.Code) || strings.Contains(string(data), "private") {
		t.Fatal("registry leaked secret")
	}
}

func TestSecondControllerReplacesAndOldEpochRejected(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	p1 := createTestPairing(t, r, d)
	first, sid, err := r.Claim(p1.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	old := newFakeConnection()
	if err := r.BindController(d.id, first.Epoch, sid, old.control()); err != nil {
		t.Fatal(err)
	}
	r.ControllerClaimed(d.id)
	p2 := createTestPairing(t, r, d)
	second, sid2, err := r.Claim(p2.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if second.Epoch != first.Epoch+1 {
		t.Fatalf("epoch did not increase: %d -> %d", first.Epoch, second.Epoch)
	}
	if !old.closed.Load() {
		t.Fatal("old controller was not closed")
	}
	select {
	case msg := <-old.messages:
		if m, ok := msg.(protocol.ControlMessage); !ok || m.Type != "controller.revoked" || m.Reason != "replaced" {
			t.Fatalf("unexpected old message %#v", msg)
		}
	default:
		t.Fatal("missing replaced notification")
	}
	cookie := r.SessionCookie(d.id, first.Epoch, sid)
	if _, _, err := r.ParseSessionCookie(d.id, cookie); !errors.Is(err, ErrEpoch) {
		t.Fatalf("old cookie accepted: %v", err)
	}
	current := newFakeConnection()
	if err := r.BindController(d.id, second.Epoch, sid2, current.control()); err != nil {
		t.Fatal(err)
	}
	if err := r.RouteSecure(d.id, first.Epoch, fakeFrame(t, first.Epoch, protocol.C2D), true); !errors.Is(err, ErrEpoch) {
		t.Fatalf("old epoch routed: %v", err)
	}
	before := len(d.agent.messages)
	frame := fakeFrame(t, second.Epoch, protocol.C2D)
	if err := r.RouteSecure(d.id, second.Epoch, frame, true); err != nil {
		t.Fatal(err)
	}
	if len(d.agent.messages) != before+1 {
		t.Fatal("secure frame not routed to agent")
	}
	response := fakeFrame(t, second.Epoch, protocol.D2C)
	if err := r.RouteSecure(d.id, second.Epoch, response, false); err != nil {
		t.Fatal(err)
	}
	select {
	case msg := <-current.messages:
		if raw, ok := msg.(json.RawMessage); !ok || string(raw) != string(response) {
			t.Fatalf("wrong visitor frame: %#v", msg)
		}
	default:
		t.Fatal("missing visitor frame")
	}
}

func TestDeviceIsolationAndSignatureFailures(t *testing.T) {
	r := newTestRelay(t)
	a := registerTestDevice(t, r, true)
	b := registerTestDevice(t, r, false)
	pa := createTestPairing(t, r, a)
	pb := createTestPairing(t, r, b)
	ca, sa, err := r.Claim(pa.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	cb, sb, err := r.Claim(pb.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if cb.AllowRelay {
		t.Fatal("allowRelay=false was not returned")
	}
	va, vb := newFakeConnection(), newFakeConnection()
	if err := r.BindController(a.id, ca.Epoch, sa, va.control()); err != nil {
		t.Fatal(err)
	}
	if err := r.BindController(b.id, cb.Epoch, sb, vb.control()); err != nil {
		t.Fatal(err)
	}
	frame := fakeFrame(t, ca.Epoch, protocol.D2C)
	if err := r.RouteSecure(a.id, ca.Epoch, frame, false); err != nil {
		t.Fatal(err)
	}
	if len(va.messages) != 1 || len(vb.messages) != 0 {
		t.Fatal("device routing leaked")
	}
	bad := pa
	bad.Code = pb.Code
	bad.Sig = "AA"
	if err := r.CreatePairing(a.id, bad, time.Now()); err == nil {
		t.Fatal("bad pairing signature accepted")
	}
	key, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	correctNonce, err := protocol.RandomBytes(32)
	if err != nil {
		t.Fatal(err)
	}
	proof, err := protocol.SignNonce(key, protocol.EncodeBytes(correctNonce))
	if err != nil {
		t.Fatal(err)
	}
	wrongNonce, err := protocol.RandomBytes(32)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.Register(protocol.PublicKey(key), proof, protocol.EncodeBytes(wrongNonce), "bad", true); err == nil {
		t.Fatal("bad device proof accepted")
	}
}

func TestExpiryAndRevoke(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	p := createTestPairing(t, r, d)
	if _, _, err := r.Claim(p.Code, viewerKey(t), time.Now().Add(3*time.Minute)); !errors.Is(err, ErrExpired) {
		t.Fatalf("expired claim: %v", err)
	}
	p = createTestPairing(t, r, d)
	claim, _, err := r.Claim(p.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	r.Revoke(d.id, "owner")
	if _, _, err := r.ParseSessionCookie(d.id, r.SessionCookie(d.id, claim.Epoch, "anything")); !errors.Is(err, ErrEpoch) {
		t.Fatalf("revoked session accepted: %v", err)
	}
}

func TestClaimWithoutICEServersEncodesEmptyArray(t *testing.T) {
	r := newTestRelay(t)
	r.cfg.ICEProvider = func() []protocol.ICEServer { return nil }
	d := registerTestDevice(t, r, true)
	p := createTestPairing(t, r, d)
	claim, _, err := r.Claim(p.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(claim)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"iceServers":[]`) {
		t.Fatalf("iceServers is not an empty array: %s", data)
	}
}

func TestCookieAttributesAndPersistence(t *testing.T) {
	r := newTestRelay(t)
	cookie := r.SessionCookie("device", 2, "session")
	if !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode {
		t.Fatalf("unsafe cookie: %#v", cookie)
	}
	d := registerTestDevice(t, r, false)
	p := createTestPairing(t, r, d)
	claim, _, err := r.Claim(p.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if claim.AllowRelay {
		t.Fatal("allowRelay lost")
	}
	r2, err := New(Config{DataDir: r.cfg.DataDir, PublicURL: "http://127.0.0.1:8080"})
	if err != nil {
		t.Fatal(err)
	}
	defer r2.Close()
	if got := r2.SessionCookie("device", 1, "s").Secure; got {
		t.Fatal("dev HTTP cookie should not be Secure")
	}
	if _, ok := r2.DevicePublicKey(d.id); !ok {
		t.Fatal("device not persisted")
	}
}

func TestVisitorLimitAllowsAPageBurst(t *testing.T) {
	r := newTestRelay(t)
	const device = "burst-device"
	// One page load keeps dozens of requests in flight: a burst of 64 must be admitted in full.
	// The per-device cap (maxVisitorsPerDevice, 128) must still be enforced.
	const cap = 128
	for i := 0; i < cap; i++ {
		if err := r.AcquireVisitor(device); err != nil {
			t.Fatalf("acquire %d: %v", i, err)
		}
	}
	if err := r.AcquireVisitor(device); err == nil {
		t.Fatal("device visitor limit not enforced")
	}
	r.ReleaseVisitor(device)
	if err := r.AcquireVisitor(device); err != nil {
		t.Fatalf("acquire after release: %v", err)
	}
}
