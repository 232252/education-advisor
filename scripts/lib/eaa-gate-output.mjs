/** EAA 门禁只信任 stdout；stderr 仅用于失败诊断，不能替代 JSON 输出。 */
export function parseJsonStdout(result) {
  try {
    return { data: JSON.parse(result.stdout) }
  } catch {
    return { raw: result.stdout }
  }
}
