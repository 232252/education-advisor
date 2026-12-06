package protocol

import (
	"crypto/x509"
	"encoding/json"
	"strings"
	"testing"
)

// 访问钥匙的签名只覆盖公开字段。码是交给中继核对的一次性输入:手机之后重新连接时手里
// 已经没有它,却还要凭设备的身份公钥验证主机公钥——所以码与有效期都不进签名。
func TestAccessKeySignatureCoversPublicFieldsOnly(t *testing.T) {
	device, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	host, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := RandomBytes(32)
	if err != nil {
		t.Fatal(err)
	}
	p := RemotePairingPayload{V: Version, Kind: "key", Relay: "https://relay.example", Device: "device-1", Pub: PublicKey(device), Eph: PublicKey(host), Code: EncodeBytes(raw)}
	p.Sig, err = SignPayload(device, p)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyPayload(p.Pub, p); err != nil {
		t.Fatalf("key payload signature failed: %v", err)
	}
	canonical, err := CanonicalJSON(signedMessage(p))
	if err != nil {
		t.Fatal(err)
	}
	want := `{"v":1,"relay":"https://relay.example","deviceId":"device-1","pub":"` + p.Pub + `","eph":"` + p.Eph + `","kind":"key"}`
	if string(canonical) != want {
		t.Fatalf("key canonical vector mismatch\n got %s\nwant %s", canonical, want)
	}
	if strings.Contains(string(canonical), p.Code) {
		t.Fatal("key code must not be part of the signed message")
	}
	// 码换了照样验得过:签名认证的是「这台设备的主机公钥」,不是码本身。
	relabelled := p
	relabelled.Code = EncodeBytes([]byte("0123456789abcdef0123456789abcdef"))
	if err := VerifyPayload(p.Pub, relabelled); err != nil {
		t.Fatalf("signature must not depend on the code: %v", err)
	}
	for name, mutate := range map[string]func(*RemotePairingPayload){
		"eph":      func(p *RemotePairingPayload) { p.Eph = PublicKey(device) },
		"kind":     func(p *RemotePairingPayload) { p.Kind = "" },
		"relay":    func(p *RemotePairingPayload) { p.Relay = "https://evil.example" },
		"deviceId": func(p *RemotePairingPayload) { p.Device = "device-2" },
	} {
		tampered := p
		mutate(&tampered)
		if err := VerifyPayload(p.Pub, tampered); err == nil {
			t.Fatalf("tampered %s accepted", name)
		}
	}
}

// 二维码里的钥匙载荷:带 kind、没有有效期(长期有效)。一次性配对载荷的形状不变(不带 kind)。
func TestAccessKeyPayloadJSONShape(t *testing.T) {
	key := RemotePairingPayload{V: Version, Kind: "key", Relay: "https://relay.example", Device: "d", Pub: "pub", Eph: "eph", Sig: "sig", Code: "code"}
	encoded, err := json.Marshal(key)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"v":1,"relay":"https://relay.example","deviceId":"d","pub":"pub","eph":"eph","sig":"sig","code":"code","kind":"key"}`
	if string(encoded) != want {
		t.Fatalf("key payload JSON\n got %s\nwant %s", encoded, want)
	}
	var decoded RemotePairingPayload
	if err := json.Unmarshal(encoded, &decoded); err != nil || decoded.Kind != "key" || decoded.Expires != 0 {
		t.Fatalf("key payload did not round-trip: %+v %v", decoded, err)
	}
	oneTime := RemotePairingPayload{V: Version, Relay: "https://relay.example", Device: "d", Pub: "pub", Eph: "eph", Sig: "sig", Code: "code", Expires: 1760000000}
	encoded, err = json.Marshal(oneTime)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "kind") {
		t.Fatalf("one-time payload must not carry kind: %s", encoded)
	}
}

// 一次性载荷的签名范围与 2026-12 之前逐字节一致:加 kind 字段不能让旧二维码验不过。
func TestOneTimeSignatureUnchangedByKindField(t *testing.T) {
	device, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	host, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	p := RemotePairingPayload{V: 1, Relay: "https://remote.example/a?x=1&y=2", Device: "device-1", Pub: PublicKey(device), Eph: PublicKey(host), Code: "AAECAwQFBgcICQoLDA0ODw", Expires: 1760000000}
	canonical, err := CanonicalJSON(signedMessage(p))
	if err != nil {
		t.Fatal(err)
	}
	want := `{"v":1,"relay":"https://remote.example/a?x=1&y=2","deviceId":"device-1","pub":"` + p.Pub + `","eph":"` + p.Eph + `","code":"AAECAwQFBgcICQoLDA0ODw","exp":1760000000}`
	if string(canonical) != want {
		t.Fatalf("one-time canonical changed\n got %s\nwant %s", canonical, want)
	}
}

func TestNewAccessKeyPayload(t *testing.T) {
	device, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	host, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	hostECDSA, err := keyToECDSA(host)
	if err != nil {
		t.Fatal(err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(hostECDSA)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := RandomBytes(AccessKeyBytes)
	if err != nil {
		t.Fatal(err)
	}
	key := AccessKeyConfig{Code: EncodeBytes(raw), HostPrivateKey: EncodeBytes(pkcs8)}
	p, err := NewAccessKeyPayload(device, "https://relay.example", "device-1", key)
	if err != nil {
		t.Fatal(err)
	}
	if p.Kind != AccessKeyKind || p.Expires != 0 || p.Eph != PublicKey(host) || p.Pub != PublicKey(device) {
		t.Fatalf("unexpected key payload: %+v", p)
	}
	if err := VerifyPayload(p.Pub, p); err != nil {
		t.Fatalf("relay-side verification failed: %v", err)
	}
	for name, bad := range map[string]AccessKeyConfig{
		"short code":   {Code: EncodeBytes(raw[:16]), HostPrivateKey: key.HostPrivateKey},
		"bad host key": {Code: key.Code, HostPrivateKey: "not-a-key"},
	} {
		if _, err := NewAccessKeyPayload(device, "https://relay.example", "device-1", bad); err == nil {
			t.Fatalf("%s accepted", name)
		}
	}
}
