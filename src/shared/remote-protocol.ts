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
}

export interface RemoteAgentConfig {
  relayUrl: string
  gatewayUrl: string
  bridgeToken: string
  devicePrivateKey: string
  deviceName: string
  allowRelay: boolean
}

export interface RemoteAgentEvent {
  type: 'status' | 'pairing' | 'log'
  status?: Partial<RemoteAccessStatus>
  pairing?: RemotePairingPayload
  message?: string
}

export type RemoteAgentCommand =
  | { type: 'pair.create'; requestId: string }
  | { type: 'revoke' }
  | { type: 'shutdown' }
