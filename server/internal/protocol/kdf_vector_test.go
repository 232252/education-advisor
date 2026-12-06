package protocol

import (
	"crypto/ecdh"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

type keyKdfFixture struct {
	Note                   string            `json:"note"`
	DeviceID               string            `json:"deviceId"`
	Epoch                  uint64            `json:"epoch"`
	ViewerPrivateKey       map[string]string `json:"viewerPrivateKey"`
	HostEphemeralPublicKey string            `json:"hostEphemeralPublicKey"`
	OneTimeCode            string            `json:"oneTimeCode"`
	OneTimeKey             string            `json:"oneTimeKey"`
	ViaKeyKey              string            `json:"viaKeyKey"`
}

// keyKdfVector 用固定的两把私钥(字节 1..32、33..64)算出两种会话密钥:
// 一次性二维码(派生材料是配对码)与访问钥匙(派生材料是主机公钥)。
func keyKdfVector(t *testing.T) keyKdfFixture {
	t.Helper()
	viewerRaw := make([]byte, 32)
	hostRaw := make([]byte, 32)
	for i := range viewerRaw {
		viewerRaw[i] = byte(i + 1)
		hostRaw[i] = byte(i + 33)
	}
	viewer, err := ecdh.P256().NewPrivateKey(viewerRaw)
	if err != nil {
		t.Fatal(err)
	}
	host, err := ecdh.P256().NewPrivateKey(hostRaw)
	if err != nil {
		t.Fatal(err)
	}
	const deviceID = "device-vector"
	const epoch = 5
	oneTime, err := DeriveKey(host, PublicKey(viewer), deviceID, epoch, "one-time-code")
	if err != nil {
		t.Fatal(err)
	}
	viaKey, err := DeriveKey(host, PublicKey(viewer), deviceID, epoch, PublicKey(host))
	if err != nil {
		t.Fatal(err)
	}
	pub := viewer.PublicKey().Bytes()
	return keyKdfFixture{
		DeviceID:               deviceID,
		Epoch:                  epoch,
		ViewerPrivateKey:       map[string]string{"kty": "EC", "crv": "P-256", "d": EncodeBytes(viewerRaw), "x": EncodeBytes(pub[1:33]), "y": EncodeBytes(pub[33:65])},
		HostEphemeralPublicKey: PublicKey(host),
		OneTimeCode:            "one-time-code",
		OneTimeKey:             EncodeBytes(oneTime),
		ViaKeyKey:              EncodeBytes(viaKey),
	}
}

// 手机端(TS,tests/renderer/lib/remote-transport.test.ts)与 Agent(Go,protocol.DeriveKey)共用
// 同一套会话密钥派生,两边读同一份夹具。这里核对夹具仍然等于 Go 现在算出的结果:
// 任何一端改了算法,总有一边的用例会红。要重新生成夹具,把 keyKdfVector 的输出写回那个文件。
func TestKeyKdfVectorFixture(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "renderer", "lib", "fixtures", "remote-key-kdf.json"))
	if err != nil {
		t.Fatal(err)
	}
	var stored keyKdfFixture
	if err := json.Unmarshal(data, &stored); err != nil {
		t.Fatal(err)
	}
	want := keyKdfVector(t)
	want.Note = stored.Note
	if !reflect.DeepEqual(stored, want) {
		t.Fatalf("key KDF fixture drifted from protocol.DeriveKey\n stored %+v\n    want %+v", stored, want)
	}
}
