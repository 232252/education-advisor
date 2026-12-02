package relay

import (
	"bytes"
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
