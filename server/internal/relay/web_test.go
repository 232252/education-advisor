package relay

import (
	"bytes"
	"crypto/x509"
	"encoding/json"
	"os/exec"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
)

func TestPairSignatureWebCryptoVector(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is required for the WebCrypto interoperability vector")
	}
	device, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	host, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	code, err := protocol.RandomBytes(16)
	if err != nil {
		t.Fatal(err)
	}
	payload := protocol.RemotePairingPayload{
		V: protocol.Version, Relay: "https://relay.example", Device: "device-1",
		Pub: protocol.PublicKey(device), Eph: protocol.PublicKey(host),
		Code: protocol.EncodeBytes(code), Expires: time.Now().Add(time.Minute).Unix(),
	}
	payload.Sig, err = protocol.SignPayload(device, payload)
	if err != nil {
		t.Fatal(err)
	}
	signed := struct {
		V       int    `json:"v"`
		Relay   string `json:"relay"`
		Device  string `json:"deviceId"`
		Pub     string `json:"pub"`
		Eph     string `json:"eph"`
		Code    string `json:"code"`
		Expires int64  `json:"exp"`
	}{payload.V, payload.Relay, payload.Device, payload.Pub, payload.Eph, payload.Code, payload.Expires}
	message, err := protocol.CanonicalJSON(signed)
	if err != nil {
		t.Fatal(err)
	}
	vector, err := json.Marshal(map[string]string{"publicKey": payload.Pub, "signature": payload.Sig, "message": string(message)})
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, "web/pair-signature.test.cjs")
	cmd.Stdin = bytes.NewReader(vector)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Node WebCrypto vector failed: %v\n%s", err, output)
	}
}

// 访问钥匙的签名范围(只含公开字段)在恢复页用 WebCrypto 验证:Go 签、Node 验,字段序必须一致。
func TestAccessKeySignatureWebCryptoVector(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is required for the WebCrypto interoperability vector")
	}
	device, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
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
	payload, err := protocol.NewAccessKeyPayload(device, "https://relay.example", "device-1", protocol.AccessKeyConfig{Code: protocol.EncodeBytes(raw), HostPrivateKey: protocol.EncodeBytes(pkcs8)})
	if err != nil {
		t.Fatal(err)
	}
	vector, err := json.Marshal(map[string]string{"publicKey": payload.Pub, "relay": payload.Relay, "deviceId": payload.Device, "hostKey": payload.Eph, "signature": payload.Sig})
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, "web/key-signature.test.cjs")
	cmd.Stdin = bytes.NewReader(vector)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Node WebCrypto key vector failed: %v\n%s", err, output)
	}
}

// 恢复页的页面流程在 Node 里真的跑一遍(假 DOM):自动恢复、验不过不连、不抢回、离线等待、作废清公钥。
// 主机公钥的签名由 Go 签,页面按 WebCrypto 验——与线上同一个方向。
func TestResumePageFlow(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is required for the resume page flow")
	}
	device, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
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
	// 设备号用真实形状(32 字节散列的 base64url):页面只认这个形状,测试向量不能拿占位字符串蒙混过去。
	deviceID, err := protocol.DeviceID(protocol.PublicKey(device))
	if err != nil {
		t.Fatal(err)
	}
	payload, err := protocol.NewAccessKeyPayload(device, "https://relay.example", deviceID, protocol.AccessKeyConfig{Code: protocol.EncodeBytes(raw), HostPrivateKey: protocol.EncodeBytes(pkcs8)})
	if err != nil {
		t.Fatal(err)
	}
	other, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	vector, err := json.Marshal(map[string]string{
		"relay": payload.Relay, "deviceId": payload.Device, "publicKey": payload.Pub,
		"hostKey": payload.Eph, "signature": payload.Sig, "otherHostKey": protocol.PublicKey(other),
	})
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, "web/resume.test.cjs")
	cmd.Stdin = bytes.NewReader(vector)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Node resume page flow failed: %v\n%s", err, output)
	}
}
