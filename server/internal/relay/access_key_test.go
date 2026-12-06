package relay

import (
	"crypto/x509"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
)

// 测试里的访问钥匙:与 Agent 同样的方式生成(32 字节的码 + 一对主机密钥),签好载荷后登记。
func registerTestKey(t *testing.T, r *Relay, d testDevice) (protocol.RemotePairingPayload, protocol.AccessKeyConfig) {
	t.Helper()
	key, payload := newTestKey(t, d)
	if err := r.RegisterKey(d.id, payload, time.Now()); err != nil {
		t.Fatal(err)
	}
	return payload, key
}

func newTestKey(t *testing.T, d testDevice) (protocol.AccessKeyConfig, protocol.RemotePairingPayload) {
	t.Helper()
	host, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(host)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := protocol.RandomBytes(protocol.AccessKeyBytes)
	if err != nil {
		t.Fatal(err)
	}
	key := protocol.AccessKeyConfig{Code: protocol.EncodeBytes(raw), HostPrivateKey: protocol.EncodeBytes(pkcs8)}
	payload, err := protocol.NewAccessKeyPayload(d.key, "https://relay.example", d.id, key)
	if err != nil {
		t.Fatal(err)
	}
	return key, payload
}

// claimByKey 走中继的入口,返回会话号与「记住这台手机」的令牌。
func claimByKey(t *testing.T, r *Relay, payload protocol.RemotePairingPayload) (protocol.ClaimResponse, string, string) {
	t.Helper()
	out, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if !out.Response.ViaKey || out.Response.PairingCode != "" {
		t.Fatalf("key claim must be marked viaKey and must not echo the code: %+v", out.Response)
	}
	if out.RememberToken == "" {
		t.Fatal("key claim must issue a remember token")
	}
	return out.Response, out.SessionID, out.RememberToken
}

// 访问钥匙可以反复配对;钥匙散列与「记住的手机」都落盘,中继重启后照常可用。
func TestAccessKeyIsReusableAndSurvivesRelayRestart(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	payload, _ := registerTestKey(t, r, d)
	first, sid1, token1 := claimByKey(t, r, payload)
	second, sid2, token2 := claimByKey(t, r, payload)
	if second.Epoch != first.Epoch+1 || sid1 == sid2 || token1 == token2 {
		t.Fatalf("second key claim did not create a fresh session: %+v %+v", first, second)
	}
	if second.HostEphemeralPublicKey != payload.Eph || second.HostSignature != payload.Sig || second.DevicePublicKey != payload.Pub {
		t.Fatalf("key claim must return the key's public half: %+v", second)
	}
	// 一次性二维码照旧:用一次就没了,也不会给手机发「记住」的令牌。
	p := createTestPairing(t, r, d)
	oneTime, err := r.ClaimWithKey(p.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if oneTime.RememberToken != "" || oneTime.Response.ViaKey {
		t.Fatal("one-time claim must not be treated as a key claim")
	}
	if _, err := r.ClaimWithKey(p.Code, viewerKey(t), time.Now()); err == nil {
		t.Fatal("one-time code accepted twice")
	}
	data, err := os.ReadFile(filepath.Join(r.cfg.DataDir, "devices.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), payload.Code) || strings.Contains(string(data), "Private") {
		t.Fatal("registry leaked the access key or private material")
	}
	// 中继重启:钥匙与记住的手机都从盘上恢复。
	restarted, err := New(Config{DataDir: r.cfg.DataDir, PublicURL: "https://relay.example", AllowedOrigin: "https://relay.example"})
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	d2 := testDevice{id: d.id, key: d.key, agent: newFakeConnection()}
	d2.control = d2.agent.control()
	if err := restarted.AttachControl(d.id, d2.control); err != nil {
		t.Fatal(err)
	}
	if _, err := restarted.ClaimWithKey(payload.Code, viewerKey(t), time.Now()); err != nil {
		t.Fatalf("key lost after relay restart: %v", err)
	}
	if _, _, err := restarted.Resume(d.id, token1, viewerKey(t), time.Now()); err != nil {
		t.Fatalf("remembered phone lost after relay restart: %v", err)
	}
}

// 凭「记住的手机」恢复会话不抢座:另一台手机的控制通道还连着就回 ErrBusy;
// 那台手机的通道已经断了(租约还在)则接管;电脑离线回 ErrOffline。
func TestResumeNeverPreemptsALiveController(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	payload, _ := registerTestKey(t, r, d)
	if _, _, err := r.Resume(d.id, "", viewerKey(t), time.Now()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("resume without a remember token: %v", err)
	}
	if _, _, err := r.Resume(d.id, "forged-token", viewerKey(t), time.Now()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("forged remember token accepted: %v", err)
	}
	_, sid, token := claimByKey(t, r, payload)
	phone := newFakeConnection()
	phoneControl := phone.control()
	if err := r.BindController(d.id, r.Epoch(d.id), sid, phoneControl); err != nil {
		t.Fatal(err)
	}
	before := r.Epoch(d.id)
	if _, _, err := r.Resume(d.id, token, viewerKey(t), time.Now()); !errors.Is(err, ErrBusy) {
		t.Fatalf("resume must not preempt a bound controller: %v", err)
	}
	if r.Epoch(d.id) != before || phone.closed.Load() {
		t.Fatal("refused resume changed the live session")
	}
	// 手机的控制通道断了,租约还留着:这时恢复是接管旧租约,旧会话随之作废。
	r.UnbindController(d.id, before, phoneControl)
	resumed, sid2, err := r.Resume(d.id, token, viewerKey(t), time.Now())
	if err != nil {
		t.Fatalf("resume over an unbound lease: %v", err)
	}
	if !resumed.ViaKey || resumed.Epoch != before+1 || sid2 == "" || resumed.HostEphemeralPublicKey != payload.Eph {
		t.Fatalf("unexpected resumed session: %+v", resumed)
	}
	if _, _, err := r.ParseSessionCookie(d.id, r.SessionCookie(d.id, before, sid)); !errors.Is(err, ErrEpoch) {
		t.Fatalf("stale session survived a resume: %v", err)
	}
	// 电脑离线:钥匙还在,只是连不上——手机据此继续等,而不是被当成「钥匙作废」。
	r.DetachControl(d.id, d.control)
	if _, _, err := r.Resume(d.id, token, viewerKey(t), time.Now()); !errors.Is(err, ErrOffline) {
		t.Fatalf("resume while the device is offline: %v", err)
	}
	if _, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now()); !errors.Is(err, ErrOffline) {
		t.Fatalf("key claim while the device is offline: %v", err)
	}
}

// 作废访问钥匙:钥匙删掉、记住的手机全部忘记、凭钥匙连着的控制者以 key-revoked 断开;
// 凭一次性二维码连着的控制者不受影响。
func TestClearKeyForgetsKeyPhonesAndKicksKeyController(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	payload, _ := registerTestKey(t, r, d)
	claim, sid, token := claimByKey(t, r, payload)
	phone := newFakeConnection()
	if err := r.BindController(d.id, claim.Epoch, sid, phone.control()); err != nil {
		t.Fatal(err)
	}
	r.ClearKey(d.id)
	if !phone.closed.Load() || phone.lastReason() != ReasonKeyRevoked {
		t.Fatalf("key controller not closed with key-revoked: closed=%v reason=%q", phone.closed.Load(), phone.lastReason())
	}
	if _, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("revoked key still claims: %v", err)
	}
	if _, _, err := r.Resume(d.id, token, viewerKey(t), time.Now()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("revoked key still resumes: %v", err)
	}
	// 一次性二维码的控制者:ClearKey 不动它。
	p := createTestPairing(t, r, d)
	oneTime, sid2, err := r.Claim(p.Code, viewerKey(t), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	other := newFakeConnection()
	if err := r.BindController(d.id, oneTime.Epoch, sid2, other.control()); err != nil {
		t.Fatal(err)
	}
	r.ClearKey(d.id)
	if other.closed.Load() {
		t.Fatal("ClearKey closed a one-time controller")
	}
	// 没有钥匙时作废是空操作。
	r.ClearKey(d.id)
}

// 「一键断开」只断当前这一条连接:钥匙与记住的手机都保留,同一台手机凭钥匙能再连上。
func TestOwnerRevokeKeepsAccessKey(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	payload, _ := registerTestKey(t, r, d)
	claim, sid, token := claimByKey(t, r, payload)
	phone := newFakeConnection()
	if err := r.BindController(d.id, claim.Epoch, sid, phone.control()); err != nil {
		t.Fatal(err)
	}
	r.Revoke(d.id, ReasonOwner)
	if !phone.closed.Load() || phone.lastReason() != ReasonOwner {
		t.Fatalf("owner revoke: closed=%v reason=%q", phone.closed.Load(), phone.lastReason())
	}
	if _, _, err := r.Resume(d.id, token, viewerKey(t), time.Now()); err != nil {
		t.Fatalf("remembered phone must survive an owner revoke: %v", err)
	}
	if _, err := r.ClaimWithKey(payload.Code, viewerKey(t), time.Now()); err != nil {
		t.Fatalf("key must survive an owner revoke: %v", err)
	}
}

// 钥匙绑定设备身份:别的设备签的载荷、签名对但身份公钥不是这台设备的、长度不对的码一律拒绝。
func TestRegisterKeyBindsTheDeviceIdentity(t *testing.T) {
	r := newTestRelay(t)
	a := registerTestDevice(t, r, true)
	b := registerTestDevice(t, r, true)
	bKey, foreign := newTestKey(t, b)
	foreign.Device = a.id
	if err := r.RegisterKey(a.id, foreign, time.Now()); err == nil {
		t.Fatal("key signed by another device accepted")
	}
	// 签名是真的(B 自己签的、设备号写的是 A),只是身份公钥不是 A 的:
	// 签得再对,也不能替别的设备登记钥匙。
	ownSigned, err := protocol.NewAccessKeyPayload(b.key, "https://relay.example", a.id, bKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := r.RegisterKey(a.id, ownSigned, time.Now()); err == nil {
		t.Fatal("key whose identity key is not the device's own accepted")
	}
	if _, ok := r.keyIndex[hashKeyCode(ownSigned.Code)]; ok {
		t.Fatal("a rejected key was still indexed")
	}
	_, payload := newTestKey(t, a)
	short := payload
	short.Code = protocol.EncodeBytes([]byte("0123456789abcdef"))
	if err := r.RegisterKey(a.id, short, time.Now()); err == nil {
		t.Fatal("short key code accepted")
	}
	if err := r.RegisterKey(a.id, payload, time.Now()); err != nil {
		t.Fatal(err)
	}
	// 重复登记同一把钥匙是幂等的。
	if err := r.RegisterKey(a.id, payload, time.Now()); err != nil {
		t.Fatalf("re-registering the same key: %v", err)
	}
}

// Agent 重启后会把同一把钥匙重签一遍(ECDSA 每次签名结果不同)。重复登记时中继以最新的签名为准:
// 二维码上的、中继回给手机的是同一份;记住的手机不受影响。
func TestReRegisterKeyRefreshesTheSignature(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	key, payload := newTestKey(t, d)
	if err := r.RegisterKey(d.id, payload, time.Now()); err != nil {
		t.Fatal(err)
	}
	first, _, token := claimByKey(t, r, payload)
	if first.HostSignature != payload.Sig {
		t.Fatalf("claim returned %q, want the registered signature", first.HostSignature)
	}
	resigned, err := protocol.NewAccessKeyPayload(d.key, "https://relay.example", d.id, key)
	if err != nil {
		t.Fatal(err)
	}
	if resigned.Sig == payload.Sig {
		t.Fatal("expected a fresh ECDSA signature for the same key material")
	}
	if err := r.RegisterKey(d.id, resigned, time.Now()); err != nil {
		t.Fatal(err)
	}
	second, _, _ := claimByKey(t, r, payload)
	if second.HostSignature != resigned.Sig || second.HostEphemeralPublicKey != payload.Eph {
		t.Fatalf("claim after re-registration: %+v", second)
	}
	if _, _, err := r.Resume(d.id, token, viewerKey(t), time.Now()); err != nil {
		t.Fatalf("a remembered phone must survive re-registration of the same key: %v", err)
	}
}

// 换钥匙(登记一把不同的)= 旧钥匙与它记住的手机一起作废。
func TestRegisterNewKeyInvalidatesTheOldKeyAndItsPhones(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	old, _ := registerTestKey(t, r, d)
	_, _, token := claimByKey(t, r, old)
	_, next := newTestKey(t, d)
	if err := r.RegisterKey(d.id, next, time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := r.ClaimWithKey(old.Code, viewerKey(t), time.Now()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("old key still claims after rotation: %v", err)
	}
	if _, _, err := r.Resume(d.id, token, viewerKey(t), time.Now()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("phones remembered by the old key still resume: %v", err)
	}
	claimByKey(t, r, next)
}

// 中继关闭控制通道时带上原因,手机端据此决定自动恢复还是停下来等人点。
func TestControllerCloseReasons(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	payload, _ := registerTestKey(t, r, d)
	first, sid, _ := claimByKey(t, r, payload)
	phone := newFakeConnection()
	if err := r.BindController(d.id, first.Epoch, sid, phone.control()); err != nil {
		t.Fatal(err)
	}
	claimByKey(t, r, payload)
	if phone.lastReason() != ReasonReplaced {
		t.Fatalf("replacement reason: %q", phone.lastReason())
	}
	// 凭钥匙的会话在 controller.claimed 里带 viaKey,Agent 据此选会话密钥的派生材料。
	phone2 := newFakeConnection()
	second, sid2, _ := claimByKey(t, r, payload)
	if err := r.BindController(d.id, second.Epoch, sid2, phone2.control()); err != nil {
		t.Fatal(err)
	}
	for len(d.agent.messages) > 0 {
		<-d.agent.messages
	}
	r.ControllerClaimed(d.id)
	select {
	case msg := <-d.agent.messages:
		m, ok := msg.(protocol.ControlMessage)
		if !ok || m.Type != "controller.claimed" || !m.ViaKey || m.Epoch != second.Epoch {
			t.Fatalf("controller.claimed must carry viaKey: %#v", msg)
		}
	default:
		t.Fatal("missing controller.claimed")
	}
	r.DetachControl(d.id, d.control)
	if phone2.lastReason() != ReasonDeviceOffline {
		t.Fatalf("device offline reason: %q", phone2.lastReason())
	}
}

// 「记住的手机」有上限:同一把钥匙扫很多次也不会无限增长。
func TestRememberedPhonesAreCapped(t *testing.T) {
	r := newTestRelay(t)
	d := registerTestDevice(t, r, true)
	payload, _ := registerTestKey(t, r, d)
	var tokens []string
	for i := 0; i < maxRememberedPhones+3; i++ {
		_, _, token := claimByKey(t, r, payload)
		tokens = append(tokens, token)
	}
	r.mu.RLock()
	count := len(r.devices[d.id].record.Remembered)
	r.mu.RUnlock()
	if count != maxRememberedPhones {
		t.Fatalf("remembered phones = %d, want %d", count, maxRememberedPhones)
	}
	// 最新登记的令牌有效。
	last := tokens[len(tokens)-1]
	if _, _, err := r.Resume(d.id, last, viewerKey(t), time.Now()); err != nil {
		t.Fatalf("newest token must stay valid: %v", err)
	}
}
