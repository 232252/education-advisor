// =============================================================
// remote-pairing — 远程配对二维码的编码
//
// 二维码必须是手机相机能直接打开的链接:配对页 pair.js 从地址 fragment 里读
// base64url(JSON)。以前二维码里只有裸的 base64url JSON,手机相机扫出来
// 只是一串文本,打不开配对页。
// =============================================================

/** 与旧实现逐字节一致:UTF-8 JSON → base64 → URL 安全字母表,去掉填充。 */
export function base64UrlJson(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 配对载荷的中继地址:必须是干净的 http(s) 地址(不带凭据 / 查询 / fragment)。 */
function relayBase(relay: unknown): string | null {
  if (typeof relay !== 'string' || relay.trim() === '') return null
  let parsed: URL
  try {
    parsed = new URL(relay.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
  return parsed.toString().replace(/\/+$/, '')
}

/**
 * 二维码内容:<中继>/pair#<base64url(JSON)>。
 * 域名取载荷里的 relay 而不是设置里的地址——配对页会校验
 * location.origin === payload.relay,对不上时手机只会看到「配对码不属于此中继」。
 * 载荷不可用时返回 null(调用方不展示二维码)。
 */
export function pairingPageUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const base = relayBase((payload as { relay?: unknown }).relay)
  if (!base) return null
  return `${base}/pair#${base64UrlJson(payload)}`
}

function expiryMillis(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  // exp 可能是秒也可能是毫秒;1e11 秒已是公元 5138 年,足以区分。
  return value < 1e11 ? value * 1000 : value
}

/**
 * 当前该展示的二维码链接;没有配对载荷或已过期时为 null。
 * 服务端给的 pairingExpiresAt(毫秒)优先,载荷里的 exp 兜底。
 */
export function pairingQrValue(status: unknown, now: number = Date.now()): string | null {
  if (!status || typeof status !== 'object') return null
  const record = status as {
    pairing?: unknown
    pairingExpiresAt?: unknown
  }
  if (!record.pairing) return null
  const expiresAt =
    expiryMillis(record.pairingExpiresAt) ?? expiryMillis((record.pairing as { exp?: unknown }).exp)
  if (expiresAt !== null && expiresAt <= now) return null
  return pairingPageUrl(record.pairing)
}

/** 二维码剩余有效秒数(向上取整,最小 0);没有有效期信息时为 null。 */
export function pairingSecondsLeft(status: unknown, now: number = Date.now()): number | null {
  if (!status || typeof status !== 'object') return null
  const expiresAt = expiryMillis((status as { pairingExpiresAt?: unknown }).pairingExpiresAt)
  if (expiresAt === null) return null
  return Math.max(0, Math.ceil((expiresAt - now) / 1000))
}

/**
 * 实验申请链接:<中继>/apply#<base64url(JSON)>。申请页与配对页同一模型,
 * 也会校验 location.origin === payload.relay,所以域名取载荷里的 relay。
 */
export function applyPageUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const base = relayBase((payload as { relay?: unknown }).relay)
  if (!base) return null
  return `${base}/apply#${base64UrlJson(payload)}`
}

/** 申请链接剩余有效秒数(向上取整,最小 0);载荷里的 exp 是 Unix 秒。 */
export function applySecondsLeft(payload: unknown, now: number = Date.now()): number | null {
  const exp = payload ? (payload as { exp?: unknown }).exp : undefined
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return null
  return Math.max(0, Math.ceil((exp * 1000 - now) / 1000))
}
