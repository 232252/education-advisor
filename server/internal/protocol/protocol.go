// Package protocol contains the education-advisor remote-access wire contract.
package protocol

import "encoding/json"

const (
	Version             = 1
	PairingTTL          = 120
	SessionTTL          = 12 * 60 * 60
	ApplyTTLSeconds     = 10 * 60
	MaxSecureFrameBytes = 1 << 20
	MaxControlBytes     = 64 << 10
	DataChannelLabel    = "ea-remote-v1"
)

// RemotePairingPayload is deliberately field-ordered: it is also the signed
// representation defined by docs/REMOTE_ACCESS.md.
type RemotePairingPayload struct {
	V       int    `json:"v"`
	Relay   string `json:"relay"`
	Device  string `json:"deviceId"`
	Pub     string `json:"pub"`
	Eph     string `json:"eph"`
	Sig     string `json:"sig"`
	Code    string `json:"code"`
	Expires int64  `json:"exp"`
}

// RemoteApplyPayload 是实验申请一次性链接的内容,字段顺序即二维码里的 JSON 顺序。
// 由中继签发(申请码只存散列),不涉及密钥协商,所以没有签名与临时公钥。
type RemoteApplyPayload struct {
	V       int    `json:"v"`
	Relay   string `json:"relay"`
	Device  string `json:"deviceId"`
	Code    string `json:"code"`
	Expires int64  `json:"exp"`
}

// LoginRequest / LoginResponse 是电脑端的账号登录(POST /auth/login)。
type LoginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type LoginResponse struct {
	Token     string `json:"token"`
	ExpiresAt int64  `json:"expiresAt"`
}

type ClaimRequest struct {
	Code string `json:"code"`
	Eph  string `json:"eph"`
}

type ICEServer struct {
	URLs       json.RawMessage `json:"urls"`
	Username   string          `json:"username,omitempty"`
	Credential string          `json:"credential,omitempty"`
}

type ClaimResponse struct {
	DeviceID               string      `json:"deviceId"`
	Epoch                  uint64      `json:"epoch"`
	DevicePublicKey        string      `json:"devicePublicKey"`
	HostEphemeralPublicKey string      `json:"hostEphemeralPublicKey"`
	HostSignature          string      `json:"hostSignature"`
	PairingCode            string      `json:"pairingCode"`
	ExpiresAt              int64       `json:"expiresAt"`
	ICEServers             []ICEServer `json:"iceServers"`
	AllowRelay             bool        `json:"allowRelay"`
}

type BrowserSession struct {
	Claim  ClaimResponse   `json:"claim"`
	Viewer json.RawMessage `json:"viewerPrivateKey"`
}

type ControlMessage struct {
	Type            string          `json:"type"`
	Nonce           string          `json:"nonce,omitempty"`
	PublicKey       string          `json:"publicKey,omitempty"`
	Proof           string          `json:"proof,omitempty"`
	DeviceName      string          `json:"deviceName,omitempty"`
	AllowRelay      *bool           `json:"allowRelay,omitempty"`
	DeviceID        string          `json:"deviceId,omitempty"`
	TunnelTicket    string          `json:"tunnelTicket,omitempty"`
	HeartbeatMS     int             `json:"heartbeatMs,omitempty"`
	RequestID       string          `json:"requestId,omitempty"`
	Payload         json.RawMessage `json:"payload,omitempty"`
	ExpiresAt       int64           `json:"expiresAt,omitempty"`
	Epoch           uint64          `json:"epoch,omitempty"`
	SessionID       string          `json:"sessionId,omitempty"`
	ViewerPublicKey string          `json:"viewerPublicKey,omitempty"`
	Reason          string          `json:"reason,omitempty"`
	Code            string          `json:"code,omitempty"`
	Message         string          `json:"message,omitempty"`
	At              int64           `json:"at,omitempty"`
}

type SecureDirection string

const (
	C2D SecureDirection = "c2d"
	D2C SecureDirection = "d2c"
)

type SecureFrame struct {
	V     int             `json:"v"`
	Epoch uint64          `json:"epoch"`
	Seq   uint64          `json:"seq"`
	Dir   SecureDirection `json:"dir"`
	IV    string          `json:"iv"`
	Data  string          `json:"data"`
}

type InnerMessage struct {
	Kind    string          `json:"kind"`
	Payload json.RawMessage `json:"payload"`
}

type AgentConfig struct {
	RelayURL         string `json:"relayUrl"`
	GatewayURL       string `json:"gatewayUrl"`
	BridgeToken      string `json:"bridgeToken"`
	DevicePrivateKey string `json:"devicePrivateKey"`
	DeviceName       string `json:"deviceName"`
	AllowRelay       *bool  `json:"allowRelay,omitempty"`
	// AccountToken 是电脑端登录中继拿到的 token;中继未开启登录时为空。
	AccountToken string `json:"accountToken,omitempty"`
}

type AgentEvent struct {
	Type    string          `json:"type"`
	Status  json.RawMessage `json:"status,omitempty"`
	Pairing json.RawMessage `json:"pairing,omitempty"`
	// Apply 是中继签发的实验申请一次性链接载荷(apply.create 的应答)。
	Apply     json.RawMessage `json:"apply,omitempty"`
	RequestID string          `json:"requestId,omitempty"`
	Message   string          `json:"message,omitempty"`
}

type AgentCommand struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId,omitempty"`
}

type AccessStatus struct {
	Enabled          bool                  `json:"enabled"`
	State            string                `json:"state"`
	RelayURL         string                `json:"relayUrl"`
	DeviceID         string                `json:"deviceId,omitempty"`
	Pairing          *RemotePairingPayload `json:"pairing,omitempty"`
	PairingExpiresAt int64                 `json:"pairingExpiresAt,omitempty"`
	ControllerEpoch  uint64                `json:"controllerEpoch,omitempty"`
	ConnectionMode   string                `json:"connectionMode"`
	Error            string                `json:"error,omitempty"`
}
