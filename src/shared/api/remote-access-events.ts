// =============================================================
// 远程访问 — 主 → 桌面端事件
// 远程访问的调用域(start / pair / …)没有聚合进 preload,在渲染层边界补齐
// (renderer/lib/remote-api.ts);这里只放纯事件的那一条,契约检查要求事件通道在 preload 侧有订阅。
// =============================================================

/** 主进程请电脑端弹出「远程控制」面板出示二维码的原因 */
export interface RemoteAccessShowPanelPayload {
  /** pair=一次性配对码;key=访问钥匙 */
  reason: 'pair' | 'key'
}

export interface RemoteAccessEventsAPI {
  /**
   * 对话工具触发了配对 / 生成访问钥匙,请弹出面板。只发给桌面端(native-device):
   * 配对码与钥匙只在电脑屏幕上出示,不进对话。
   */
  onShowPanel(callback: (payload: RemoteAccessShowPanelPayload) => void): () => void
}
