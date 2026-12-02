package protocol

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"strings"
)

const deviceIDPrefix = "ea-remote-device-v1\x00"

func RandomBytes(n int) ([]byte, error) {
	if n <= 0 {
		return nil, errors.New("invalid random length")
	}
	b := make([]byte, n)
	_, err := rand.Read(b)
	return b, err
}

func EncodeBytes(b []byte) string          { return base64.RawURLEncoding.EncodeToString(b) }
func DecodeBytes(s string) ([]byte, error) { return base64.RawURLEncoding.DecodeString(s) }

func GenerateKey() (*ecdh.PrivateKey, error) { return ecdh.P256().GenerateKey(rand.Reader) }

func PublicKey(key *ecdh.PrivateKey) string {
	b, err := x509.MarshalPKIXPublicKey(key.PublicKey())
	if err != nil {
		panic(err)
	}
	return EncodeBytes(b)
}

func PublicKeyFromPrivate(key *ecdh.PrivateKey) string { return PublicKey(key) }

// ParsePrivateKey accepts base64url PKCS#8, base64url SEC1, or PEM of either.
func ParsePrivateKey(s string) (*ecdh.PrivateKey, error) {
	raw, err := DecodeBytes(strings.TrimSpace(s))
	if err != nil {
		raw = []byte(strings.TrimSpace(s))
	}
	if block, _ := pem.Decode(raw); block != nil {
		raw = block.Bytes
	}
	if key, err := x509.ParsePKCS8PrivateKey(raw); err == nil {
		if k, ok := key.(*ecdsa.PrivateKey); ok {
			if k.Curve != elliptic.P256() {
				return nil, errors.New("device key must be P-256")
			}
			return k.ECDH()
		}
		return nil, errors.New("device key is not ECDSA")
	}
	if key, err := x509.ParseECPrivateKey(raw); err == nil {
		if key.Curve != elliptic.P256() {
			return nil, errors.New("device key must be P-256")
		}
		return key.ECDH()
	}
	return nil, errors.New("invalid device private key")
}

func ParsePublicKey(s string) (*ecdh.PublicKey, error) {
	raw, err := DecodeBytes(s)
	if err != nil {
		return nil, errors.New("invalid public key encoding")
	}
	key, err := x509.ParsePKIXPublicKey(raw)
	if err != nil {
		return nil, errors.New("invalid public key")
	}
	pub, ok := key.(*ecdsa.PublicKey)
	if !ok || pub.Curve != elliptic.P256() {
		return nil, errors.New("public key must be P-256")
	}
	return pub.ECDH()
}

func DeviceID(publicKey string) (string, error) {
	raw, err := DecodeBytes(publicKey)
	if err != nil {
		return "", err
	}
	if _, err := ParsePublicKey(publicKey); err != nil {
		return "", err
	}
	h := sha256.New()
	h.Write([]byte(deviceIDPrefix))
	h.Write(raw)
	return EncodeBytes(h.Sum(nil)[:32]), nil
}

// CanonicalJSON follows Go struct field order without HTML escaping, matching
// JSON.stringify in the browser for the QR fields.
func CanonicalJSON(v any) ([]byte, error) {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	if err := e.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(b.Bytes(), []byte("\n")), nil
}

type signedPairingPayload struct {
	V       int    `json:"v"`
	Relay   string `json:"relay"`
	Device  string `json:"deviceId"`
	Pub     string `json:"pub"`
	Eph     string `json:"eph"`
	Code    string `json:"code"`
	Expires int64  `json:"exp"`
}

func signedPayload(payload RemotePairingPayload) signedPairingPayload {
	return signedPairingPayload{V: payload.V, Relay: payload.Relay, Device: payload.Device, Pub: payload.Pub, Eph: payload.Eph, Code: payload.Code, Expires: payload.Expires}
}

func SignPayload(key *ecdh.PrivateKey, payload RemotePairingPayload) (string, error) {
	canonical, err := CanonicalJSON(signedPayload(payload))
	if err != nil {
		return "", err
	}
	ecdsaKey, err := keyToECDSA(key)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(canonical)
	sig, err := ecdsa.SignASN1(rand.Reader, ecdsaKey, hash[:])
	if err != nil {
		return "", err
	}
	return EncodeBytes(sig), nil
}

func VerifyPayload(publicKey string, payload RemotePairingPayload) error {
	canonical, err := CanonicalJSON(signedPayload(payload))
	if err != nil {
		return err
	}
	hash := sha256.Sum256(canonical)
	return VerifyHash(publicKey, hash[:], payload.Sig)
}

func SignNonce(key *ecdh.PrivateKey, nonce string) (string, error) {
	raw, err := DecodeBytes(nonce)
	if err != nil {
		return "", errors.New("invalid challenge")
	}
	hash := sha256.Sum256(raw)
	ecdsaKey, err := keyToECDSA(key)
	if err != nil {
		return "", err
	}
	sig, err := ecdsa.SignASN1(rand.Reader, ecdsaKey, hash[:])
	if err != nil {
		return "", err
	}
	return EncodeBytes(sig), nil
}

func VerifyHash(publicKey string, hash []byte, signature string) error {
	pub, err := ParsePublicKey(publicKey)
	if err != nil {
		return errors.New("invalid device public key")
	}
	sig, err := DecodeBytes(signature)
	if err != nil {
		return errors.New("invalid signature encoding")
	}
	raw, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return err
	}
	parsed, err := x509.ParsePKIXPublicKey(raw)
	if err != nil {
		return err
	}
	if !ecdsa.VerifyASN1(parsed.(*ecdsa.PublicKey), hash, sig) {
		return errors.New("invalid signature")
	}
	return nil
}

func keyToECDSA(key *ecdh.PrivateKey) (*ecdsa.PrivateKey, error) {
	raw, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, err
	}
	parsed, err := x509.ParsePKCS8PrivateKey(raw)
	if err != nil {
		return nil, err
	}
	k, ok := parsed.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("key is not ECDSA")
	}
	return k, nil
}

func SharedSecret(privateKey *ecdh.PrivateKey, publicKey string) ([]byte, error) {
	pub, err := ParsePublicKey(publicKey)
	if err != nil {
		return nil, err
	}
	secret, err := privateKey.ECDH(pub)
	if err != nil {
		return nil, errors.New("ECDH failed")
	}
	return secret, nil
}

func SessionSalt(deviceID string, epoch uint64, code string) []byte {
	h := sha256.New()
	h.Write([]byte("ea-remote-v1\x00"))
	h.Write([]byte(deviceID))
	h.Write([]byte("\x00"))
	h.Write([]byte(strconv.FormatUint(epoch, 10)))
	h.Write([]byte("\x00"))
	h.Write([]byte(code))
	return h.Sum(nil)
}

func DeriveKey(privateKey *ecdh.PrivateKey, peerPublic, deviceID string, epoch uint64, code string) ([]byte, error) {
	secret, err := SharedSecret(privateKey, peerPublic)
	if err != nil {
		return nil, err
	}
	return HKDF(sha256.New, secret, SessionSalt(deviceID, epoch, code), []byte("ea-remote-control-v1"), 32)
}

// SignBigInt is useful for test vectors and mirrors JSON number serialization.
func SignBigInt(key *ecdh.PrivateKey, n *big.Int) (string, error) {
	hash := sha256.Sum256([]byte(n.String()))
	k, err := keyToECDSA(key)
	if err != nil {
		return "", err
	}
	sig, err := ecdsa.SignASN1(rand.Reader, k, hash[:])
	if err != nil {
		return "", err
	}
	return EncodeBytes(sig), nil
}

func NormalizeRelayURL(s string) (string, error) {
	if strings.TrimSpace(s) == "" {
		return "", fmt.Errorf("relay URL is required")
	}
	s = strings.TrimRight(strings.TrimSpace(s), "/")
	if !strings.HasPrefix(s, "https://") && !strings.HasPrefix(s, "http://") {
		return "", errors.New("relay URL must be http(s)")
	}
	return s, nil
}
