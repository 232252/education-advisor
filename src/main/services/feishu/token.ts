// =============================================================
// feishu/token — tenant_access_token 获取与缓存(M-3/M-6 修复)
// 从 feishu-service.ts 拆出(纯重构,行为不变)
// =============================================================

import { FEISHU_FETCH_TIMEOUT_MS, type FeishuDomain, getApiBase } from './config'

interface TenantTokenResponse {
  code: number
  msg: string
  tenant_access_token?: string
  expire?: number
}

// M-3 修复: cachedToken 加入 appId,防止切换凭证后返回旧 app 的 token(跨凭证污染)
// 同时加入 domain,防止切换国内/国际版后返回旧域名的 token(跨域名污染)
let cachedToken: { token: string; expireAt: number; appId: string; domain: FeishuDomain } | null =
  null

/**
 * M-6 修复: 正在进行中的 token 获取 Promise + 对应的 appId。
 * 多个并发 getTenantToken 调用同一 appId 时复用同一个 in-flight Promise,
 * 避免竞态:多个调用同时发现 cachedToken 为 null 并各自发起 fetch。
 * 不同 appId 的调用不共享 in-flight Promise。
 */
// batch118: 单槽位改 Map — 异 appId 并发时 B 创建覆盖 A 的槽,
// A 的后续并发调用不复用、重复 fetch(注释承诺"同 appId 并发复用")。
const tokenFetchInFlight = new Map<string, Promise<{ token: string; expireSec: number }>>()
const inflightKey = (appId: string, domain: FeishuDomain) => `${appId}\0${domain}`

// batch134: 缓存代际 — clearTokenCache 递增作废所有在途 fetch 的写回资格。
// 原 A 在途→换密钥 clear→B 新 fetch 先回→A 慢回无条件写回旧密钥 token,
// 后续命中缓存用已失效凭证直到过期。
let tokenEpoch = 0

/** 内部:获取 tenant_access_token,自动缓存到过期前 5 分钟 */
export async function getTenantToken(
  appId: string,
  appSecret: string,
  domain: FeishuDomain,
): Promise<{ token: string; expireSec: number }> {
  // 凭据去首尾空白: 粘贴带入的空格/换行会让飞书返回 10003/10014 鉴权失败
  appId = appId.trim()
  appSecret = appSecret.trim()
  // 命中缓存: 必须同时满足 appId 一致 + domain 一致 + 未过期(距过期 >5 分钟)
  if (
    cachedToken &&
    cachedToken.appId === appId &&
    cachedToken.domain === domain &&
    cachedToken.expireAt > Date.now() + 5 * 60 * 1000
  ) {
    return {
      token: cachedToken.token,
      expireSec: Math.floor((cachedToken.expireAt - Date.now()) / 1000),
    }
  }
  // M-6 修复: 如果同一 appId + domain 已有 in-flight Promise,复用它(避免并发重复获取 token)
  const key = inflightKey(appId, domain)
  const existing = tokenFetchInFlight.get(key)
  if (existing) {
    console.log('[Feishu] Reusing in-flight token fetch')
    // batch118: 直接返回在途承诺的结果 — 原 await 后读单槽 cachedToken,
    // 异 appId 并发时缓存被后者覆盖,读不到又走 fetch 路径重复获取。
    return existing
  }
  // M-6 修复: 创建新的 in-flight Promise,仅对同一 appId+domain 去重。
  // batch118: 登记必须在首个 await 之前同步完成 — async IIFE 立即执行,
  // 原「IIFE 后再 set」在 fetch 挂起时槽尚空,后续并发调用各自再发 fetch。
  const fetchEpoch = tokenEpoch
  const doFetch = async (): Promise<{ token: string; expireSec: number }> => {
    const apiBase = getApiBase(domain)
    const res = await fetch(`${apiBase}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal: AbortSignal.timeout(FEISHU_FETCH_TIMEOUT_MS),
    })
    // batch121: 与 request.ts 同口径 — 非 2xx/非 JSON 响应带诊断信息,
    // 原裸 res.json() 网关 502 HTML 页抛裸 SyntaxError 无法定位。
    if (!res.ok) {
      throw new Error(`Feishu token HTTP ${res.status} (tenant_access_token)`)
    }
    let data: TenantTokenResponse
    try {
      data = (await res.json()) as TenantTokenResponse
    } catch {
      throw new Error(`Feishu token 响应非 JSON (HTTP ${res.status}, tenant_access_token)`)
    }
    if (data.code !== 0 || !data.tenant_access_token) {
      throw new Error(`Feishu auth failed: code=${data.code} msg=${data.msg}`)
    }
    // batch134: 仅当代际未变(期间无 clearTokenCache)才写回缓存 —
    // 旧密钥的在途结果不得覆盖新密钥已缓存的 token。
    if (fetchEpoch === tokenEpoch) {
      cachedToken = {
        token: data.tenant_access_token,
        expireAt: Date.now() + (data.expire ?? 7200) * 1000,
        appId,
        domain,
      }
    }
    return { token: data.tenant_access_token, expireSec: data.expire ?? 7200 }
  }
  const promise = doFetch().finally(() => {
    // 防呆: 只清理属于自己的槽 — 异 appId 并发时先完成者
    // 无条件清除会误清后者的 in-flight,引发重复 fetch。
    if (tokenFetchInFlight.get(key) === promise) {
      tokenFetchInFlight.delete(key)
    }
  })
  tokenFetchInFlight.set(key, promise)
  return promise
}

/** M-6 修复: 强制刷新时同时清除缓存和 in-flight 引用,确保拿全新 token */
export function clearTokenCache(): void {
  cachedToken = null
  tokenFetchInFlight.clear()
  // batch134: 递增代际 — 在途 fetch 慢回时写回资格作废,不得覆盖新缓存
  tokenEpoch += 1
}

/** 内部诊断日志 */
export function feishuInfo(): string {
  return cachedToken
    ? `token cached, expires in ${Math.floor((cachedToken.expireAt - Date.now()) / 1000)}s`
    : 'no cached token'
}

export type { TenantTokenResponse }
