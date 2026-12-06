// Remote access wire contract. Keep field names/order aligned with docs/REMOTE_ACCESS.md and server/.

export const REMOTE_PROTOCOL_VERSION = 1 as const
export const REMOTE_DEFAULT_RELAY = 'https://ea.qdzwwqd.top'
export const REMOTE_PAIRING_TTL_SECONDS = 120
export const REMOTE_SESSION_TTL_SECONDS = 12 * 60 * 60

export interface RemotePairingPayload {
  v: typeof REMOTE_PROTOCOL_VERSION
  relay: string
  deviceId: string
  pub: string
  eph: string
  sig: string
  code: string
  exp: number
}

export interface RemoteClaimRequest {
  code: string
  eph: string
}

export interface RemoteClaimResponse {
  deviceId: string
  epoch: number
  devicePublicKey: string
  hostEphemeralPublicKey: string
  hostSignature: string
  pairingCode: string
  expiresAt: number
  iceServers: RTCIceServer[]
  allowRelay: boolean
  /**
   * 这一会话是凭访问钥匙建立的:会话密钥的派生材料用 hostEphemeralPublicKey(钥匙的主机公钥),
   * 不用 pairingCode——钥匙的码不回给手机,长期有效的秘密只在扫码那一刻出现一次。
   */
  viaKey?: boolean
}

/**
 * 访问钥匙的载荷:二维码里装的就是它。长期有效(没有 exp),直到电脑端作废或重新生成。
 * 签名只覆盖公开字段(v / relay / deviceId / pub / eph / kind):手机以后重新连接时手里没有码,
 * 要凭固定下来的设备身份公钥验证主机公钥。与中继 protocol.signedKeyPayload 的字段序一致。
 */
export interface RemoteAccessKeyPayload {
  v: typeof REMOTE_PROTOCOL_VERSION
  relay: string
  deviceId: string
  pub: string
  eph: string
  sig: string
  code: string
  kind: 'key'
}

export interface RemoteBrowserSession {
  claim: RemoteClaimResponse
  viewerPrivateKey: JsonWebKey
}

export interface RemoteDeviceRegistered {
  type: 'registered'
  deviceId: string
  tunnelTicket: string
  heartbeatMs: number
}

export interface RemotePairingCreated {
  type: 'pairing.created'
  requestId: string
  payload: RemotePairingPayload
  expiresAt: number
}

export interface RemoteControllerClaimed {
  type: 'controller.claimed'
  epoch: number
  sessionId: string
  viewerPublicKey: string
  /** 这一控制者是凭访问钥匙连上的 */
  viaKey?: boolean
}

export interface RemoteControllerRevoked {
  type: 'controller.revoked'
  epoch: number
  reason: 'replaced' | 'owner' | 'expired' | 'device-offline'
}

export type RemoteControlMessage =
  | { type: 'challenge'; nonce: string }
  | ({ type: 'register'; publicKey: string; proof: string; deviceName?: string } & Record<
      string,
      unknown
    >)
  | RemoteDeviceRegistered
  | ({ type: 'pairing.create'; requestId: string } & Record<string, unknown>)
  | RemotePairingCreated
  | RemoteControllerClaimed
  | RemoteControllerRevoked
  | ({ type: 'signal'; epoch: number; payload: string } & Record<string, unknown>)
  | { type: 'pong'; at: number }
  | ({ type: 'error'; code: string; message: string } & Record<string, unknown>)

export type RemoteSecureDirection = 'c2d' | 'd2c'

export interface RemoteSecureFrame {
  v: typeof REMOTE_PROTOCOL_VERSION
  epoch: number
  seq: number
  dir: RemoteSecureDirection
  iv: string
  data: string
}

export type RemoteInnerMessage =
  | { kind: 'rpc'; payload: string }
  | { kind: 'signal'; payload: unknown }

export type RemoteConnectionMode = 'p2p' | 'turn' | 'relay' | 'offline'

/** 实验申请一次性链接的有效期(秒),与中继 protocol.ApplyTTLSeconds 一致。 */
export const REMOTE_APPLY_TTL_SECONDS = 10 * 60

/**
 * 实验申请链接的载荷:放在 `<中继>/apply#<base64url(JSON)>` 里。
 * 申请码与配对码同规格(128 位随机,中继只存散列、绑定设备),一次成功提交即作废。
 */
export interface RemoteApplyPayload {
  v: typeof REMOTE_PROTOCOL_VERSION
  relay: string
  deviceId: string
  code: string
  exp: number // Unix seconds
}

/** 当前中继是否要求账号登录;主进程探测过 /health 才有结论,没探测过是 unknown。 */
export type RemoteRelayAuth = 'unknown' | 'off' | 'required'

/** 账号登录环节的问题码;渲染层据此给出可操作的提示,不解析错误文本。 */
export type RemoteAuthIssue =
  | 'login-required'
  | 'invalid-credentials'
  | 'login-locked'
  | 'relay-unreachable'
  | null

/** 访问钥匙在电脑上的状态。载荷(含码)不在这里:二维码按需经 remote:key-show 另取。 */
export interface RemoteAccessKeyStatus {
  /** 本机是否已生成访问钥匙 */
  present: boolean
  /** 中继是否支持访问钥匙;没探测过是 null(旧中继上钥匙不可用) */
  relaySupported: boolean | null
  /** 生成时间(Unix 毫秒);没有钥匙为 null */
  createdAt: number | null
  /** 最近一次凭钥匙连接的时间(Unix 毫秒);没用过为 null */
  lastUsedAt: number | null
}

export interface RemoteAccessStatus {
  enabled: boolean
  state: 'disabled' | 'starting' | 'online' | 'pairing' | 'controlled' | 'error'
  relayUrl: string
  deviceId: string | null
  pairing: RemotePairingPayload | null
  pairingExpiresAt: number | null // Unix milliseconds
  controllerEpoch: number | null
  connectionMode: RemoteConnectionMode
  error: string | null
  relayAuth: RemoteRelayAuth
  /** 已保存的中继账号名(密码不出主进程);没保存为 null */
  account: string | null
  authIssue: RemoteAuthIssue
  accessKey: RemoteAccessKeyStatus
  /** 当前控制者是凭访问钥匙连上的 */
  controllerViaKey: boolean
}

/** 电脑端交给 Agent 的访问钥匙材料;明细只在 keystore(加密)与 Agent 内存里,不进日志。 */
export interface RemoteAccessKeyMaterial {
  /** 256 位随机码(base64url) */
  code: string
  /** 钥匙的主机私钥(PKCS#8,base64url) */
  hostPrivateKey: string
  /** 生成时间(Unix 秒) */
  createdAt?: number
}

export interface RemoteAgentConfig {
  relayUrl: string
  gatewayUrl: string
  bridgeToken: string
  devicePrivateKey: string
  deviceName: string
  allowRelay: boolean
  /** 中继开启登录时由电脑端登录换得;设备注册(/device)必须带上 */
  accountToken?: string
  /** 已生成访问钥匙时带上;Agent 每次注册后向中继登记 */
  accessKey?: RemoteAccessKeyMaterial
}

export interface RemoteAgentEvent {
  type: 'status' | 'pairing' | 'log' | 'auth' | 'apply' | 'key'
  status?: Partial<RemoteAccessStatus>
  pairing?: RemotePairingPayload
  message?: string
  /** type === 'apply':中继签发的实验申请链接载荷 */
  apply?: RemoteApplyPayload
  /** type === 'key':访问钥匙载荷(二维码内容);作废后为 null */
  key?: RemoteAccessKeyPayload | null
  /** type === 'apply' / 'key':对应的请求号 */
  requestId?: string
}

export type RemoteAgentCommand =
  | { type: 'pair.create'; requestId: string }
  | { type: 'apply.create'; requestId: string }
  | { type: 'revoke' }
  | { type: 'key.set'; requestId: string; accessKey: RemoteAccessKeyMaterial }
  | { type: 'key.revoke'; requestId: string }
  | { type: 'shutdown' }
