// =============================================================
// feishu/bitable — bitable 表列表 / 记录写入 / 手动同步(T4)
// 从 feishu-service.ts 拆出(纯重构,行为不变)
// =============================================================

import { errText } from '../../utils/err-text'
import type { FeishuDomain } from './config'
import { feishuApiRequest } from './request'

interface BitableTable {
  table_id: string
  name: string
}

interface BitableListResponse {
  code: number
  msg: string
  data?: { items?: BitableTable[]; has_more?: boolean; page_token?: string }
}

/** MEDIUM 修复: 校验 token 格式,防止 URL 路径注入(如 ../ 或 / 等) */
function validateToken(token: unknown, name: string): void {
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > 256 ||
    !/^[A-Za-z0-9_-]+$/.test(token)
  ) {
    throw new Error(`Invalid ${name}: expected non-empty alphanumeric string (max 256 chars)`)
  }
}

/** 列出某 bitable app 下的所有表 */
export async function listBitableTables(
  appId: string,
  appSecret: string,
  appToken: string,
  domain: FeishuDomain,
): Promise<{ success: boolean; tables?: BitableTable[]; error?: string }> {
  try {
    // MEDIUM 修复: 校验 appToken,防止 URL 路径注入
    validateToken(appToken, 'appToken')
    // batch114: 飞书默认每页 20 — 原只取首页 items,多表 app 第 21 张起
    // 静默缺失教师选不到目标表。循环追 page_token 聚合,上限 50 页防失控。
    const tables: BitableTable[] = []
    let pageToken: string | undefined
    let exhausted = true
    for (let page = 0; page < 50; page++) {
      const query = pageToken ? `?page_token=${encodeURIComponent(pageToken)}` : ''
      const data = await feishuApiRequest<BitableListResponse>({
        appId,
        appSecret,
        domain,
        path: `/bitable/v1/apps/${appToken}/tables${query}`,
      })
      tables.push(...(data.data?.items ?? []))
      if (!data.data?.has_more) {
        exhausted = false
        break
      }
      // batch123: has_more=true 缺 page_token 不得静默截断 — 原直接 break
      // 返回部分列表假成功,教师选不到目标表且无提示。
      if (!data.data?.page_token) {
        return { success: false, error: '飞书分页响应缺少 page_token,表列表可能不完整,请重试' }
      }
      pageToken = data.data.page_token
    }
    // batch124: 50 页上限耗尽仍 has_more — 与缺 token 同型,部分列表
    // 不得假成功(原 for 自然退出返回 success:true)。
    if (exhausted) {
      return { success: false, error: '表数量超过分页上限(50页),表列表不完整,请检查应用配置' }
    }
    return { success: true, tables }
  } catch (err) {
    return { success: false, error: errText(err) }
  }
}

/** T4: 往 bitable 写一条记录 */
export async function addBitableRecord(
  appId: string,
  appSecret: string,
  appToken: string,
  tableId: string,
  fields: Record<string, unknown>,
  domain: FeishuDomain,
): Promise<{ success: boolean; recordId?: string; error?: string }> {
  try {
    // MEDIUM 修复: 校验 appToken 和 tableId,防止 URL 路径注入
    validateToken(appToken, 'appToken')
    validateToken(tableId, 'tableId')
    const data = await feishuApiRequest<{
      code: number
      msg: string
      data?: { record?: { record_id?: string } }
    }>({
      appId,
      appSecret,
      domain,
      path: `/bitable/v1/apps/${appToken}/tables/${tableId}/records`,
      body: { fields },
    })
    // batch126: code=0 缺 record_id 不得假成功 — 原 undefined 仍 success:true,
    // 同步执行记 success 重置熔断,记录实际未写入(list 侧同型契约)。
    const recordId = data.data?.record?.record_id
    if (!recordId) {
      return { success: false, error: '飞书写入响应缺少 record_id,记录可能未写入,请重试' }
    }
    return { success: true, recordId }
  } catch (err) {
    return { success: false, error: errText(err) }
  }
}

/** T4: 手动触发一次 bitable 同步(graceful 降级) */
export async function syncBitableNow(
  appId: string,
  appSecret: string,
  appToken: string,
  tableId: string,
  fields: Record<string, unknown>,
  domain: FeishuDomain,
): Promise<{ success: boolean; skipped?: string; recordId?: string; error?: string }> {
  if (!appId || !appSecret) {
    return { success: false, skipped: 'feishu credentials not configured' }
  }
  if (!appToken || !tableId) {
    return { success: false, skipped: 'bitable app_token/table_id not configured' }
  }
  return addBitableRecord(appId, appSecret, appToken, tableId, fields, domain)
}
