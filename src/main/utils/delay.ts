// =============================================================
// delay — 全仓唯一延时实现(收口轮)
// 此前 atomic-write / eaa/execution-policy / weixin/connection /
// dingtalk/api 四处逐字重复 `new Promise(r => setTimeout(r, ms))`。
// 通用工具不应反向依赖业务域(execution-policy 属 EAA 域),统一收口于此。
// =============================================================

/** 等待指定毫秒后 resolve。用于重试退避/轮询间隔等需要真实等待的场景。 */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
