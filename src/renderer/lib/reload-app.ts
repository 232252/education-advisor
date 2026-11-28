// =============================================================
// lib/reload-app — 渲染进程整页重载(带受限环境兜底)
//
// batch170: App 级 ErrorBoundary 出错时整个 Router 都被替换,教师没有导航手段;
// "重试"对确定性错误无效(点了又回到错误页)。这里提供"重新加载应用"出口:
// 重载渲染进程会带上当前 hash 重建界面,清掉坏状态。
// 受限环境(某些 webview/测试沙箱)里 location.reload 可能不可用或抛错 ——
// 此时退回调用方给的兜底(清错误态),绝不让按钮点击变成未捕获异常。
// =============================================================

/**
 * 尝试重载渲染进程;reload 不可用/抛错时执行 onFallback。
 * @param onFallback 兜底动作(如清 ErrorBoundary 的错误态)
 * @param reload 可注入的重载实现(测试用,默认 window.location.reload)
 */
export function reloadRendererApp(onFallback: () => void, reload?: () => void): void {
  const doReload = reload ?? (() => window.location.reload())
  try {
    doReload()
  } catch {
    onFallback()
  }
}
