package protocol

import (
	"bytes"
	"crypto/sha256"
	"testing"
)

func TestPairingCanonicalVectorAndSignature(t *testing.T) {
	device, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	host, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	p := RemotePairingPayload{V: 1, Relay: "https://remote.example/a?x=1&y=2", Device: "device-1", Pub: PublicKey(device), Eph: PublicKey(host), Code: "AAECAwQFBgcICQoLDA0ODw", Expires: 1760000000}
	canonical, err := CanonicalJSON(signedPayload(p))
	if err != nil {
		t.Fatal(err)
	}
	want := `{"v":1,"relay":"https://remote.example/a?x=1&y=2","deviceId":"device-1","pub":"` + p.Pub + `","eph":"` + p.Eph + `","code":"AAECAwQFBgcICQoLDA0ODw","exp":1760000000}`
	if string(canonical) != want {
		t.Fatalf("canonical vector mismatch\n got %s\nwant %s", canonical, want)
	}
	p.Sig, err = SignPayload(device, p)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyPayload(p.Pub, p); err != nil {
		t.Fatalf("signature failed: %v", err)
	}
	p.Code = "AAECAwQFBgcICQoLDA0ODx"
	if err := VerifyPayload(p.Pub, p); err == nil {
		t.Fatal("tampered payload accepted")
	}
}

func TestDeviceIDAndProof(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	pub := PublicKey(key)
	id, err := DeviceID(pub)
	if err != nil {
		t.Fatal(err)
	}
	if len(id) != 43 {
		t.Fatalf("unexpected device id length %d", len(id))
	}
	nonce, err := RandomBytes(32)
	if err != nil {
		t.Fatal(err)
	}
	encoded := EncodeBytes(nonce)
	proof, err := SignNonce(key, encoded)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyHash(pub, mustHashForTest(nonce), proof); err != nil {
		t.Fatal(err)
	}
	if err := VerifyHash(pub, mustHashForTest([]byte("wrong")), proof); err == nil {
		t.Fatal("bad proof accepted")
	}
	if id2, _ := DeviceID(pub); id2 != id {
		t.Fatal("device id not stable")
	}
}

func mustHashForTest(b []byte) []byte { h := sha256.Sum256(b); return h[:] }

func TestSecureRoundTripReplayEpochAndAAD(t *testing.T) {
	host, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	viewer, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	hostKey, err := DeriveKey(host, PublicKey(viewer), "device", 7, "code")
	if err != nil {
		t.Fatal(err)
	}
	viewerKey, err := DeriveKey(viewer, PublicKey(host), "device", 7, "code")
	if err != nil {
		t.Fatal(err)
	}
	c2d, err := NewSecureCipher(hostKey, 7, C2D, 4096)
	if err != nil {
		t.Fatal(err)
	}
	d2c, err := NewSecureCipher(viewerKey, 7, D2C, 4096)
	if err != nil {
		t.Fatal(err)
	}
	frame, err := c2d.Seal([]byte(`{"kind":"rpc","payload":"hello"}`))
	if err != nil {
		t.Fatal(err)
	}
	plain, err := d2c.Open(frame)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(plain, []byte("hello")) {
		t.Fatalf("unexpected plaintext %s", plain)
	}
	if _, err := d2c.Open(frame); err == nil {
		t.Fatal("replay accepted")
	}
	second, err := c2d.Seal([]byte("second"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d2c.Open(second); err != nil {
		t.Fatal(err)
	}
	var head SecureFrame
	if err := jsonUnmarshalExact(second, &head); err != nil {
		t.Fatal(err)
	}
	head.Dir = D2C
	tampered, _ := CanonicalJSON(head)
	if _, err := d2c.Open(tampered); err == nil {
		t.Fatal("direction relabel accepted")
	}
	oldEpoch, err := NewSecureCipher(hostKey, 6, D2C, 4096)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := oldEpoch.Open(second); err == nil {
		t.Fatal("old epoch accepted")
	}
}
