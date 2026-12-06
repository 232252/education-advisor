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
//
// Kind 为空是「一次性二维码」(120 秒、用后即焚),Kind == "key" 是「访问钥匙」:长期有效,
// 直到电脑端作废或重新生成。签名范围见 crypto.go 的 signedMessage。
type RemotePairingPayload struct {
	V       int    `json:"v"`
	Relay   string `json:"relay"`
	Device  string `json:"deviceId"`
	Pub     string `json:"pub"`
	Eph     string `json:"eph"`
	Sig     string `json:"sig"`
	Code    string `json:"code"`
	Expires int64  `json:"exp,omitempty"`
	Kind    string `json:"kind,omitempty"`
}

// AccessKeyKind 标记访问钥匙载荷。
const AccessKeyKind = "key"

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
	// ViaKey 表示这一会话是凭访问钥匙建立的:会话密钥的派生材料用 HostEphemeralPublicKey,
	// 不用 PairingCode(钥匙的码不回给手机——长期有效的秘密只在扫码那一刻出现一次)。
	ViaKey bool `json:"viaKey,omitempty"`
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
	// Features 是 Agent 在 register 里申报的能力;目前只有 FeatureAccessKey。
	Features []string `json:"features,omitempty"`
	// ViaKey 只在 key.registered 里出现:中继确认已登记访问钥匙。
	ViaKey bool `json:"viaKey,omitempty"`
}

// FeatureAccessKey:Agent 申报「支持访问钥匙」。不申报的 Agent(旧版桌面端)一注册,
// 中继就清掉这台设备的钥匙——中继上的钥匙状态始终跟得上电脑端的能力。
const FeatureAccessKey = "access-key"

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
	// AccessKey 是访问钥匙材料;没生成过钥匙时为 nil。
	AccessKey *AccessKeyConfig `json:"accessKey,omitempty"`
}

// AccessKeyConfig 是电脑端交给 Agent 的访问钥匙材料:256 位的码与一对长期的主机密钥,
// 明细只在 Electron 的 keystore(加密)与 Agent 的内存里,不落日志。
type AccessKeyConfig struct {
	Code           string `json:"code"`
	HostPrivateKey string `json:"hostPrivateKey"`
	// CreatedAt 是电脑端记下的生成时间(Unix 秒);Agent 据此在状态里如实报告。
	CreatedAt int64 `json:"createdAt,omitempty"`
}

type AgentEvent struct {
	Type    string          `json:"type"`
	Status  json.RawMessage `json:"status,omitempty"`
	Pairing json.RawMessage `json:"pairing,omitempty"`
	// Apply 是中继签发的实验申请一次性链接载荷(apply.create 的应答)。
	Apply json.RawMessage `json:"apply,omitempty"`
	// Key 是访问钥匙的载荷(二维码内容;key.set 的应答),作废后为 JSON null。
	Key       json.RawMessage `json:"key,omitempty"`
	RequestID string          `json:"requestId,omitempty"`
	Message   string          `json:"message,omitempty"`
}

type AgentCommand struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId,omitempty"`
	// AccessKey 只在 key.set 里出现:Electron 交来的钥匙材料。
	AccessKey *AccessKeyConfig `json:"accessKey,omitempty"`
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
	// AccessKey 只报「有没有、何时用过」;载荷(含码)不进状态,二维码按需另取。
	AccessKey *AccessKeyStatus `json:"accessKey,omitempty"`
	// ControllerViaKey 表示当前控制者是凭访问钥匙连上的。
	ControllerViaKey bool `json:"controllerViaKey,omitempty"`
}

type AccessKeyStatus struct {
	CreatedAt  int64 `json:"createdAt"`
	LastUsedAt int64 `json:"lastUsedAt,omitempty"`
}
