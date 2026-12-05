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
}

export interface RemoteAgentEvent {
  type: 'status' | 'pairing' | 'log' | 'auth' | 'apply'
  status?: Partial<RemoteAccessStatus>
  pairing?: RemotePairingPayload
  message?: string
  /** type === 'apply':中继签发的实验申请链接载荷 */
  apply?: RemoteApplyPayload
  /** type === 'apply':对应的请求号 */
  requestId?: string
}

export type RemoteAgentCommand =
  | { type: 'pair.create'; requestId: string }
  | { type: 'apply.create'; requestId: string }
  | { type: 'revoke' }
  | { type: 'shutdown' }
