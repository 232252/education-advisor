// =============================================================
// 对话工具可修改的设置 — 白名单
// 放在没有任何依赖的叶子模块里:设置写处理器(ipc)与对话工具(services)都读它,
// 两边不必互相 import(静态引进去会和工具注册表形成循环依赖)。
// 改这张表就是改「AI 能动哪些开关」,ADR 0016。
// =============================================================

export const AGENT_WRITABLE_SETTING_PATHS = [
  'general.labEnabled',
  'general.remoteAccessEnabled',
  'general.remoteRelaySelfHosted',
  'general.remoteRelayUrl',
  'general.remoteAccessAllowRelay',
] as const

export type AgentWritableSettingPath = (typeof AGENT_WRITABLE_SETTING_PATHS)[number]

/** 确认框与工具说明里的叫法 */
export const AGENT_WRITABLE_SETTING_LABELS: Record<AgentWritableSettingPath, string> = {
  'general.labEnabled': '启用实验室管理',
  'general.remoteAccessEnabled': '远程访问',
  'general.remoteRelaySelfHosted': '使用自部署中继',
  'general.remoteRelayUrl': '中继地址',
  'general.remoteAccessAllowRelay': '允许经中继连接',
}

export function isAgentWritableSettingPath(path: string): path is AgentWritableSettingPath {
  return (AGENT_WRITABLE_SETTING_PATHS as readonly string[]).includes(path)
}
