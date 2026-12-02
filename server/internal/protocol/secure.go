package protocol

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash"
	"io"
	"sync"
)

// HKDF implements RFC 5869 with a caller-selected hash.
func HKDF(h func() hash.Hash, secret, salt, info []byte, length int) ([]byte, error) {
	if length < 0 || length > 255*h().Size() {
		return nil, errors.New("invalid HKDF length")
	}
	if salt == nil {
		salt = make([]byte, h().Size())
	}
	extract := hmac.New(h, salt)
	extract.Write(secret)
	prk := extract.Sum(nil)
	var out, previous []byte
	for counter := byte(1); len(out) < length; counter++ {
		if counter == 0 {
			return nil, errors.New("HKDF counter overflow")
		}
		expand := hmac.New(h, prk)
		expand.Write(previous)
		expand.Write(info)
		expand.Write([]byte{counter})
		previous = expand.Sum(nil)
		out = append(out, previous...)
	}
	return out[:length], nil
}

type SecureCipher struct {
	mu            sync.Mutex
	aead          cipher.AEAD
	epoch         uint64
	sendDirection SecureDirection
	recvDirection SecureDirection
	sendSeq       uint64
	recvSeq       uint64
	maxInbound    int
}

func NewSecureCipher(key []byte, epoch uint64, sendDirection SecureDirection, maxInbound int) (*SecureCipher, error) {
	if len(key) != 32 {
		return nil, errors.New("AES-256 key required")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if maxInbound <= 0 {
		maxInbound = MaxSecureFrameBytes
	}
	recv := D2C
	if sendDirection == D2C {
		recv = C2D
	}
	return &SecureCipher{aead: aead, epoch: epoch, sendDirection: sendDirection, recvDirection: recv, maxInbound: maxInbound}, nil
}

func (c *SecureCipher) Seal(plaintext []byte) ([]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(plaintext)+c.aead.Overhead() > c.maxInbound {
		return nil, errors.New("secure frame too large")
	}
	if c.sendSeq == ^uint64(0) {
		return nil, errors.New("sequence exhausted")
	}
	c.sendSeq++
	iv, err := RandomBytes(12)
	if err != nil {
		return nil, err
	}
	frame := SecureFrame{V: Version, Epoch: c.epoch, Seq: c.sendSeq, Dir: c.sendDirection, IV: EncodeBytes(iv)}
	frame.Data = EncodeBytes(c.aead.Seal(nil, iv, plaintext, frameAssociatedData(&frame)))
	out, err := CanonicalJSON(frame)
	if err != nil {
		return nil, err
	}
	if len(out) > c.maxInbound {
		return nil, errors.New("secure frame too large")
	}
	return out, nil
}

func frameAssociatedData(frame *SecureFrame) []byte {
	// The complete unencrypted header authenticates epoch/direction/sequence,
	// preventing an attacker from relabeling a valid ciphertext.
	b := make([]byte, 0, 96)
	b = append(b, byte(frame.V), 0, 0, 0)
	var n [8]byte
	binary.BigEndian.PutUint64(n[:], frame.Epoch)
	b = append(b, n[:]...)
	binary.BigEndian.PutUint64(n[:], frame.Seq)
	b = append(b, n[:]...)
	b = append(b, frame.Dir...)
	return b
}

func (c *SecureCipher) Open(encoded []byte) ([]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(encoded) > c.maxInbound {
		return nil, errors.New("secure frame too large")
	}
	var frame SecureFrame
	if err := jsonUnmarshalExact(encoded, &frame); err != nil {
		return nil, errors.New("invalid secure frame")
	}
	if frame.V != Version || frame.Epoch != c.epoch || frame.Dir != c.recvDirection {
		return nil, errors.New("secure frame binding rejected")
	}
	if frame.Seq == 0 || frame.Seq <= c.recvSeq {
		return nil, errors.New("secure sequence replay rejected")
	}
	iv, err := DecodeBytes(frame.IV)
	if err != nil || len(iv) != 12 {
		return nil, errors.New("invalid secure IV")
	}
	data, err := DecodeBytes(frame.Data)
	if err != nil || len(data) < c.aead.Overhead() {
		return nil, errors.New("invalid secure payload")
	}
	plaintext, err := c.aead.Open(nil, iv, data, frameAssociatedData(&frame))
	if err != nil {
		return nil, errors.New("secure authentication failed")
	}
	c.recvSeq = frame.Seq
	return plaintext, nil
}

func (c *SecureCipher) SendSequence() uint64    { c.mu.Lock(); defer c.mu.Unlock(); return c.sendSeq }
func (c *SecureCipher) ReceiveSequence() uint64 { c.mu.Lock(); defer c.mu.Unlock(); return c.recvSeq }

func jsonUnmarshalExact(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return errors.New("trailing JSON")
	}
	return nil
}
