// =============================================================
// Ollama 模型下载(pull) — 流式进度
//
// M-1 修复: 使用 AbortController 控制下载请求。
// =============================================================

import { errText } from '../../utils/err-text'
import { OLLAMA_BASE_URL } from './constants'
import { invalidateModelsCache } from './models'
import type { OllamaPullProgress } from './types'
import { normalizeOllamaModelName } from './validation'

/** 当前 pull 操作状态 */
export interface PullState {
  /** 当前 pull 的 AbortController,null 表示没有正在进行的 pull 操作 */
  abortController: AbortController | null
}

/**
 * 下载(pull)一个模型,流式返回进度。
 * M-1 修复: 使用 AbortController 支持取消下载(通过 cancelPull())。
 * @param modelName 模型名,如 "qwen3:1.7b"
 * @param onProgress 进度回调
 */
export async function pullModel(
  state: PullState,
  modelName: string,
  onProgress: (p: OllamaPullProgress) => void,
): Promise<{ success: boolean; error?: string }> {
  // batch153: 先校验模型名再入队 — 原零校验直写 HTTP body:
  // undefined 会让 name 字段整个消失(变成"无名字"的 pull),对象/空白名
  // 同样只在 4xx 后暴露,教师看到的是泛化失败。非法名不占用 pull 槽。
  let model: string
  try {
    model = normalizeOllamaModelName(modelName)
  } catch (err) {
    return { success: false, error: errText(err) }
  }
  // 防呆: 已有 pull 在途 → 拒绝第二次,不覆盖 abortController 槽
  // (原直接覆盖致前者失控;先完成者 finally 置 null 误清后者槽)。
  if (state.abortController) {
    return { success: false, error: '已有下载任务在进行中' }
  }
  // M-1 修复: 创建 AbortController,fetch + reader.read() 都受其控制
  const controller = new AbortController()
  state.abortController = controller
  const { signal } = controller
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: model, stream: true }),
      signal,
    })
    if (!res.ok || !res.body) {
      return { success: false, error: `HTTP ${res.status}` }
    }
    // 逐行读取流式 JSON
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let success = false
    let errorMsg: string | undefined
    // batch77: 单行解析收口 — 捕获 error 事件文案(磁盘满/模型名错可归因)
    const handleLine = (line: string): void => {
      if (!line.trim()) return
      try {
        const evt = JSON.parse(line) as OllamaPullProgress & { error?: string }
        onProgress(evt)
        if (evt.status === 'success') success = true
        if (typeof evt.error === 'string' && evt.error) errorMsg = evt.error
      } catch {
        // 忽略解析失败的行
      }
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) handleLine(line)
    }
    // batch77: flush 解码器残留 + 处理无换行尾行 — 原末行 success 无 \n
    // 即被丢,下载完成报失败诱发重复 pull。
    buffer += decoder.decode()
    if (buffer.trim()) handleLine(buffer)
    if (errorMsg) return { success: false, error: errorMsg }
    // batch81: 拉取成功清模型列表缓存 — 否则负缓存内非 fresh 列表仍 [] 报无可用模型
    if (success) invalidateModelsCache()
    return { success }
  } catch (err) {
    // M-1 修复: abort 触发的 AbortError 视为用户取消,返回特定消息
    if (signal.aborted) {
      return { success: false, error: 'cancelled' }
    }
    const msg = errText(err)
    return { success: false, error: msg }
  } finally {
    // 防呆: 仅清自己的控制器,不误清其他在途 pull 的槽
    if (state.abortController === controller) state.abortController = null
  }
}
