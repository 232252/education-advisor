export interface RemoteRelayValidationOptions {
  /** Only local development may opt in to plaintext HTTP relays. */
  allowInsecureHttp?: boolean
}

export interface NormalizedRemoteRelay {
  url: string
  origin: string
}

export function allowsInsecureRemoteRelay(
  env: NodeJS.ProcessEnv = process.env,
  isPackaged = false,
): boolean {
  return !isPackaged && env.EA_REMOTE_ALLOW_INSECURE_RELAY === '1'
}

/**
 * Relay URLs are persisted settings and later sent to the Agent. Reject credentials,
 * fragments and query strings so a settings value cannot smuggle a second endpoint.
 */
export function normalizeRemoteRelayUrl(
  value: unknown,
  options: RemoteRelayValidationOptions = {},
): NormalizedRemoteRelay | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && options.allowInsecureHttp)) {
    return null
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
  const url = parsed.toString().replace(/\/+$/, '')
  return { url, origin: parsed.origin }
}

export function validateRemoteRelayUrl(
  value: unknown,
  options: RemoteRelayValidationOptions = {},
): string | null {
  return normalizeRemoteRelayUrl(value, options) === null
    ? 'remoteRelayUrl must be an absolute HTTPS URL without credentials, query or fragment'
    : null
}
