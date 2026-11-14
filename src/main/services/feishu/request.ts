// =============================================================
// feishu/request — 飞书开放平台 API 请求公共骨架
// tenant token 获取 → Bearer 鉴权请求 → code!==0 抛错;
// messages / bitable 共用,网络与超时异常原样上抛,由调用方 catch 转失败信封
// =============================================================

import { FEISHU_FETCH_TIMEOUT_MS, type FeishuDomain, getApiBase } from './config'
import { getTenantToken } from './token'

export async function feishuApiRequest<T>(opts: {
  appId: string
  appSecret: string
  domain: FeishuDomain
  /** 以 / 开头的 API 路径(如 /im/v1/messages) */
  path: string
  /** 传入即按 POST + JSON body 发送;省略则 GET */
  body?: unknown
}): Promise<T> {
  const { token } = await getTenantToken(opts.appId, opts.appSecret, opts.domain)
  const res = await fetch(`${getApiBase(opts.domain)}${opts.path}`, {
    method: opts.body !== undefined ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(opts.body !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
    signal: AbortSignal.timeout(FEISHU_FETCH_TIMEOUT_MS),
  })
  // 错误可诊断性: 旧实现不查 res.ok,HTML 错误页(网关 502/限流页)res.json()
  // 抛裸 SyntaxError;code 缺失时报 "code=undefined"。统一带上 HTTP 状态与 path。
  let data: T & { code?: number; msg?: string }
  try {
    data = (await res.json()) as T & { code?: number; msg?: string }
  } catch {
    throw new Error(`Feishu API ${opts.path} returned non-JSON (HTTP ${res.status})`)
  }
  if (!res.ok) {
    throw new Error(
      `Feishu API ${opts.path} HTTP ${res.status}: code=${data.code ?? 'n/a'} msg=${data.msg ?? 'n/a'}`,
    )
  }
  if (data.code !== 0) {
    throw new Error(`Feishu API ${opts.path} code=${data.code} msg=${data.msg}`)
  }
  return data
}
