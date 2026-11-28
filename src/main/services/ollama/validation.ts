// =============================================================
// ollama/validation — Ollama 模型名归一与校验(纯函数)
//
// 背景(batch153): `ollama:pull-model` / `ollama:delete-model` 的 modelName
// 由渲染端传入,原实现零校验直写 HTTP body:
//   - `undefined` → JSON.stringify 丢掉 name 字段 → 请求变成"无名字"的
//     pull/delete,Ollama 回 4xx,教师只看到泛化的“失败”；
//   - `{}` / 数字 → body 里塞进非字符串,同样 4xx,错误信息与界面操作对不上;
//   - 空白名 / 带空格 / 控制字符 → 请求前就该拒,不必白跑一次网络。
// 统一在这里做"字面合法 + 归一",让 IPC 边界与网络层共用同一套规则。
//
// 合法形态(官方 Ollama 模型命名):
//   qwen3:1.7b        —— 名字:标签
//   llama3.2:latest
//   hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M   —— 注册源路径 + 量化标签
//   library/mistral
// 允许字符:字母 数字 . _ : / @ - +(标签里偶见 +)
// =============================================================

/** 模型名字符上限(官方命名远短于此,这里防超长 body 撑爆日志/请求) */
export const MAX_OLLAMA_MODEL_NAME = 200

const ALLOWED_NAME_RE = /^[A-Za-z0-9._:/@+-]+$/

/**
 * 归一并校验 Ollama 模型名。
 * @throws Error 空/非字符串/超长/含空白或非法字符/以 - 开头时抛出(文案直接给教师看)
 */
export function normalizeOllamaModelName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('模型名必须是字符串')
  }
  const name = raw.trim()
  if (name.length === 0) {
    throw new Error('模型名不能为空')
  }
  if (name.length > MAX_OLLAMA_MODEL_NAME) {
    throw new Error(`模型名过长(最多 ${MAX_OLLAMA_MODEL_NAME} 字符)`)
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control-char guard
  if (/[\x00-\x1F\x7F]/.test(name)) {
    throw new Error('模型名包含控制字符')
  }
  if (!ALLOWED_NAME_RE.test(name)) {
    throw new Error(
      `模型名含非法字符: ${name}。只允许字母/数字/._:/@+- (如 qwen3:1.7b、hf.co/user/repo:Q4_K_M)`,
    )
  }
  // HTTP JSON body 不接受以 - 开头的名字(也没有这种官方模型),提前拒掉防误传
  if (name.startsWith('-')) {
    throw new Error(`模型名不能以 - 开头: ${name}`)
  }
  return name
}
