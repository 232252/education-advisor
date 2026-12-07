// =============================================================
// 服务商报错说人话 — 模型页「测试连接」失败时,厂商原样抛回的往往是一大段:
//   dsh turn error: 400 {"type":"error","error":{"message":"… (2013)"},"request_id":"…"}
// 这里把它拆成状态码、错误码和厂商自己的说明,再归成一类;一句话中文由界面按类给。
// 纯函数、不依赖 i18n,主进程与渲染进程都能用。
// =============================================================

export type ProviderErrorKind =
  /** 密钥无效或已过期 */
  | 'auth'
  /** 还没有填写密钥 */
  | 'noKey'
  /** 服务商不支持当前所在地区 */
  | 'region'
  /** 当前套餐没有开放这个模型 */
  | 'plan'
  /** 账户额度不足或已欠费 */
  | 'quota'
  /** 请求太快被限流 */
  | 'rateLimit'
  /** 服务商找不到这个模型或地址 */
  | 'notFound'
  /** 这个模型必须开启思考,不能按「关闭」发送 */
  | 'thinking'
  /** 服务商因为参数不合法拒绝了请求 */
  | 'badRequest'
  /** 服务商那边出了故障 */
  | 'server'
  /** 连不上服务商(网络、代理、证书) */
  | 'network'
  /** 这个服务商没有可以测试的模型 */
  | 'noModel'
  /** dsh 里没有这条路由 */
  | 'noRoute'
  /** 测试被中断 */
  | 'aborted'
  /** 归不出来 */
  | 'unknown'

export interface ProviderErrorFacts {
  kind: ProviderErrorKind
  /** HTTP 状态码;厂商没给就没有 */
  status?: number
  /** 厂商的错误码(Z.AI 的 2013、OpenAI 的 model_not_found 这类);没有就不给 */
  code?: string
  /** 厂商自己的说明:JSON 里的 message;没有 JSON 就是去掉前缀后的原文 */
  message: string
  /** 原文,原样留给「详情」 */
  raw: string
}

/** 各家把通用类别名放在 code 里(invalid_request_error 这类),对教师没有信息量 */
const GENERIC_CODES: ReadonlySet<string> = new Set([
  'invalid_request_error',
  'authentication_error',
  'permission_error',
  'permission_denied',
  'not_found_error',
  'rate_limit_error',
  'api_error',
  'server_error',
  'overloaded_error',
  'service_unavailable',
])

const THINKING_PATTERN =
  /requires? (?:adaptive )?thinking|thinking\.type|(?:不支持|不能)关闭|cannot (?:be )?(?:disabled|turned off)|reasoning\.effort\s*=\s*none/i

const REGION_PATTERN =
  /country,? region,? or territory not supported|not supported in (?:your )?(?:country|region)|unsupported_country_region_territory|(?:地区|地域).{0,12}(?:不支持|不可用)|不支持.{0,12}(?:地区|地域)/i

const QUOTA_PATTERN =
  /insufficient[ _-]?(?:quota|balance|credits?|user_quota)|(?:exceeded|exhausted|reached).{0,20}quota|quota (?:exceeded|exhausted)|credit balance|out of credits|余额|额度|积分|欠费|用量上限|billing/i

const PLAN_PATTERN =
  /暂未开放|无权访问该模型|(?:plan|subscription|套餐).{0,30}(?:does not|doesn't|未开放|无权限|没有权限)|(?:does not|doesn't) have access to (?:this|the) model|not available.{0,20}(?:plan|subscription)/i

const NOT_FOUND_PATTERN =
  /model[ _-]?not[ _-]?found|no such model|(?:model|模型).{0,40}(?:not found|does not exist|no exist|不存在)|not found|does not exist/i

const RATE_LIMIT_PATTERN =
  /rate[ _-]?limit|too many requests|请求过于频繁|频率|并发|throttl|(?:rpm|tpm) limit/i

const AUTH_PATTERNS: readonly RegExp[] = [
  /api[ _-]?key/i,
  /token.{0,30}(?:invalid|incorrect|expired|非法|无效|过期)|(?:invalid|incorrect|expired|非法|无效|过期).{0,30}token/i,
  /unauthori[sz]ed|authentication_error|authentication (?:fails|failed|failure|error)|invalid_api_key|permission[ _-]?denied|access denied/i,
  /鉴权|认证(?:失败|错误|未通过)|密钥(?:无效|错误|过期|不正确|非法)|令牌(?:非法|无效|过期)/,
]

const NETWORK_PATTERN =
  /timed?\s*out|timeout|\bETIMEDOUT\b|\bECONNRESET\b|\bECONNREFUSED\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bEHOSTUNREACH\b|\bENETUNREACH\b|fetch failed|network (?:error|request failed)|socket hang up|getaddrinfo|certificate|self[- ]signed|altname|err_(?:connection|name_not_resolved|address|proxy|tunnel|ssl|cert)|connection (?:was )?(?:closed|refused|reset)/i

const SERVER_PATTERN =
  /internal server error|系统繁忙|service unavailable|bad gateway|overloaded|upstream connect error/i

interface BodyFacts {
  message?: string
  code?: string
  status?: number
}

function firstText(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

/** HTTP 状态码只认 100–599 的整数 */
function asStatus(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : undefined
}

/** 3–6 位纯数字,当厂商的业务错误码用 */
function asDigits(value: unknown): string | undefined {
  const text =
    typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  return /^\d{3,6}$/.test(text) ? text : undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 从厂商的应答正文里取说明、错误码、状态码。认不出(不是 JSON)返回 undefined。
 * 各家放的位置不同:Anthropic / Z.AI / OpenAI 兼容在 error.message,Gemini 把 HTTP 状态
 * 放在 error.code,MiniMax 在 base_resp.status_code / status_msg。
 */
export function parseProviderErrorBody(body: string): BodyFacts | undefined {
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(body.slice(start, end + 1))
  } catch {
    return undefined
  }
  const root = record(parsed)
  const error = record(root.error)
  const nested = record(error.error)
  const baseResp = record(root.base_resp)
  const message = firstText(
    error.message,
    error.msg,
    error.status_msg,
    nested.message,
    baseResp.status_msg,
    root.message,
    root.msg,
  )
  const rawCode =
    firstText(error.code, root.code) ??
    asDigits(error.status_code) ??
    asDigits(baseResp.status_code)
  return {
    message,
    code: rawCode && !GENERIC_CODES.has(rawCode) ? rawCode : undefined,
    status: asStatus(error.code) ?? asStatus(root.code),
  }
}

/** 说明末尾括号里的数字是 Z.AI 的错误码:`… is not allowed (2013)` */
function trailingCode(message: string): string | undefined {
  return /\((\d{3,6})\)\s*$/.exec(message)?.[1]
}

/**
 * 把「测试连接」拿到的报错原文拆开并归类。
 * 同一个状态码在不同家意思不同(429 既可能是限流,也可能是套餐或额度),所以先看厂商的说明,再看状态码。
 */
export function explainProviderError(raw: string): ProviderErrorFacts {
  const text = typeof raw === 'string' ? raw.trim() : ''
  const bare = text.replace(/^dsh turn error:\s*/i, '')
  const body = parseProviderErrorBody(bare)
  // 状态码只认正文之前的那个(`400 {...}` / `503 Service Unavailable`),不进 JSON 里找
  const braceAt = bare.indexOf('{')
  const head = braceAt < 0 ? bare : bare.slice(0, braceAt)
  const headStatus = /\b([45]\d{2})\b/.exec(head)
  const status = headStatus ? Number(headStatus[1]) : body?.status
  // 没有 JSON 时说明就是原文,把开头那个状态码去掉(`503 Service Unavailable` → `Service Unavailable`)
  const headMessage = head.replace(/^\d{3}\b[:\s]*/, '').trim()
  const message = body?.message ?? (headMessage || bare)
  const code = body?.code ?? trailingCode(message)

  let kind: ProviderErrorKind = 'unknown'
  if (/^no models available for provider/i.test(bare)) {
    kind = 'noModel'
  } else if (/^no api key for provider/i.test(bare)) {
    kind = 'noKey'
  } else if (bare === 'aborted' || text === 'dsh turn aborted') {
    kind = 'aborted'
  } else if (/no adapter registered/i.test(bare)) {
    kind = 'noRoute'
  } else if (code === '2013' || THINKING_PATTERN.test(message)) {
    kind = 'thinking'
  } else if (REGION_PATTERN.test(message)) {
    kind = 'region'
  } else if (QUOTA_PATTERN.test(message) || status === 402) {
    kind = 'quota'
  } else if (code === '1311' || PLAN_PATTERN.test(message)) {
    kind = 'plan'
  } else if (
    AUTH_PATTERNS.some((pattern) => pattern.test(message)) ||
    status === 401 ||
    status === 403
  ) {
    kind = 'auth'
  } else if (NOT_FOUND_PATTERN.test(message) || status === 404) {
    kind = 'notFound'
  } else if (NETWORK_PATTERN.test(message)) {
    kind = 'network'
  } else if (RATE_LIMIT_PATTERN.test(message) || status === 429) {
    kind = 'rateLimit'
  } else if (SERVER_PATTERN.test(message) || (status !== undefined && status >= 500)) {
    kind = 'server'
  } else if (status !== undefined && status >= 400) {
    kind = 'badRequest'
  }

  return { kind, status, code, message, raw: text }
}
