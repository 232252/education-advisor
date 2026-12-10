// =============================================================
// WebUI IPC 集中访问策略 — 新通道必须分类，未分类默认拒绝远程
//
// public-read   : host / web-admin / teacher / readonly
// business-write: host / web-admin / teacher
// host-admin    : host / web-admin
// native-device : 仅内部宿主 host，且不能来自 remote-web
//
// 这张表同时约束 invoke / send / event。参数、资源归属和允许根目录
// 仍由各 handler 校验；网关拒绝不等于业务层可以省略校验。
// =============================================================

import * as IPC from '@shared/ipc-channels'

/** admin 保留为内部 host 的兼容别名；新代码使用 host。 */
export type WebUiPrincipal = 'host' | 'admin' | 'web-admin' | 'teacher' | 'readonly'
export type WebUiSurface = 'internal-host' | 'desktop-shell' | 'remote-web'
export type ChannelAccessClass = 'public-read' | 'business-write' | 'host-admin' | 'native-device'

type IpcChannel = (typeof IPC)[keyof typeof IPC]

/** satisfies 让新增共享常量而漏分类在 typecheck 时直接失败。 */
export const CHANNEL_ACCESS_POLICY = {
  // AI / LLM
  [IPC.IPC_AI_LIST_PROVIDERS]: 'public-read',
  [IPC.IPC_AI_LIST_MODELS]: 'public-read',
  [IPC.IPC_AI_GET_DSH_ROUTE]: 'public-read',
  [IPC.IPC_AI_SELECT_DSH_ROUTE]: 'host-admin',
  [IPC.IPC_AI_TEST_CONNECTION]: 'host-admin',
  [IPC.IPC_AI_SET_API_KEY]: 'host-admin',
  [IPC.IPC_AI_DELETE_API_KEY]: 'host-admin',
  [IPC.IPC_AI_CHAT]: 'business-write',
  [IPC.IPC_AI_CHAT_STREAM]: 'business-write',
  [IPC.IPC_AI_OAUTH_LOGIN]: 'host-admin',
  [IPC.IPC_AI_ADD_CUSTOM_MODEL]: 'host-admin',
  [IPC.IPC_AI_DEL_CUSTOM_MODEL]: 'host-admin',
  [IPC.IPC_AI_UPDATE_CUSTOM_MODEL]: 'host-admin',

  // 本地模型
  [IPC.IPC_OLLAMA_DETECT]: 'public-read',
  [IPC.IPC_OLLAMA_START_SERVE]: 'host-admin',
  [IPC.IPC_OLLAMA_STOP_SERVE]: 'host-admin',
  [IPC.IPC_OLLAMA_LIST_MODELS]: 'public-read',
  [IPC.IPC_OLLAMA_PULL_MODEL]: 'host-admin',
  [IPC.IPC_OLLAMA_DELETE_MODEL]: 'host-admin',
  [IPC.IPC_OLLAMA_PULL_PROGRESS]: 'host-admin',

  // Agent
  [IPC.IPC_AGENT_LIST]: 'public-read',
  [IPC.IPC_AGENT_GET]: 'public-read',
  [IPC.IPC_AGENT_UPDATE]: 'host-admin',
  [IPC.IPC_AGENT_TOGGLE]: 'host-admin',
  [IPC.IPC_AGENT_SET_SOUL]: 'host-admin',
  [IPC.IPC_AGENT_SET_RULES]: 'host-admin',
  [IPC.IPC_AGENT_RUN_MANUAL]: 'business-write',
  [IPC.IPC_AGENT_STATUS_UPDATE]: 'public-read',
  [IPC.IPC_AGENT_ABORT]: 'business-write',

  // EAA
  [IPC.IPC_EAA_INFO]: 'public-read',
  [IPC.IPC_EAA_SCORE]: 'public-read',
  [IPC.IPC_EAA_RANKING]: 'public-read',
  [IPC.IPC_EAA_REPLAY]: 'public-read',
  [IPC.IPC_EAA_ADD_EVENT]: 'business-write',
  [IPC.IPC_EAA_REVERT_EVENT]: 'business-write',
  [IPC.IPC_EAA_HISTORY]: 'public-read',
  [IPC.IPC_EAA_SEARCH]: 'public-read',
  [IPC.IPC_EAA_RANGE]: 'public-read',
  [IPC.IPC_EAA_TAG]: 'business-write',
  [IPC.IPC_EAA_STATS]: 'public-read',
  [IPC.IPC_EAA_VALIDATE]: 'public-read',
  [IPC.IPC_EAA_EXPORT]: 'business-write',
  [IPC.IPC_EAA_LIST_STUDENTS]: 'public-read',
  [IPC.IPC_EAA_ADD_STUDENT]: 'business-write',
  [IPC.IPC_EAA_DELETE_STUDENT]: 'business-write',
  [IPC.IPC_EAA_SET_STUDENT_META]: 'business-write',
  [IPC.IPC_EAA_IMPORT]: 'business-write',
  [IPC.IPC_EAA_CODES]: 'public-read',
  [IPC.IPC_EAA_DOCTOR]: 'host-admin',
  [IPC.IPC_EAA_SUMMARY]: 'public-read',
  [IPC.IPC_EAA_DASHBOARD]: 'business-write',
  [IPC.IPC_EAA_EXPORT_FORMATS]: 'public-read',
  [IPC.IPC_EAA_INVALIDATE_CACHE]: 'public-read',

  // 实验室台账
  [IPC.IPC_LAB_GET]: 'public-read',
  [IPC.IPC_LAB_INIT]: 'business-write',
  [IPC.IPC_LAB_UPSERT_ITEM]: 'business-write',
  [IPC.IPC_LAB_ITEM_DELETE]: 'business-write',
  [IPC.IPC_LAB_CHECK_EXPERIMENT]: 'public-read',
  [IPC.IPC_LAB_IMPORT_PREVIEW]: 'business-write',
  [IPC.IPC_LAB_IMPORT_APPLY]: 'business-write',
  [IPC.IPC_LAB_CHANGES]: 'public-read',
  [IPC.IPC_LAB_UNDO]: 'business-write',
  [IPC.IPC_LAB_EXPORT]: 'business-write',
  // 申请审批对远程面的教师开放(与台账读写同级);签发链接属于远程访问管理,仅桌面端。
  [IPC.IPC_LAB_APPLICATIONS]: 'public-read',
  [IPC.IPC_LAB_APPLICATION_DECIDE]: 'business-write',
  [IPC.IPC_LAB_APPLICATION_DELETE]: 'business-write',
  [IPC.IPC_LAB_APPLY_SHARE]: 'native-device',
  [IPC.IPC_LAB_APPLICATIONS_CHANGED]: 'public-read',

  // 隐私引擎
  [IPC.IPC_PRIVACY_INIT]: 'host-admin',
  [IPC.IPC_PRIVACY_LOAD]: 'host-admin',
  [IPC.IPC_PRIVACY_LIST]: 'public-read',
  [IPC.IPC_PRIVACY_ADD]: 'host-admin',
  [IPC.IPC_PRIVACY_DRYRUN]: 'public-read',
  [IPC.IPC_PRIVACY_BACKUP]: 'host-admin',
  [IPC.IPC_PRIVACY_LOCK]: 'host-admin',
  [IPC.IPC_PRIVACY_STATUS]: 'public-read',

  // 定时任务
  [IPC.IPC_CRON_LIST]: 'public-read',
  [IPC.IPC_CRON_ADD]: 'host-admin',
  [IPC.IPC_CRON_UPDATE]: 'host-admin',
  [IPC.IPC_CRON_REMOVE]: 'host-admin',
  [IPC.IPC_CRON_TOGGLE]: 'host-admin',
  [IPC.IPC_CRON_RUN_NOW]: 'host-admin',
  [IPC.IPC_CRON_GET_LOGS]: 'public-read',
  [IPC.IPC_CRON_STATUS_UPDATE]: 'public-read',

  // 技能 / MCP
  [IPC.IPC_SKILL_LIST]: 'public-read',
  [IPC.IPC_SKILL_GET]: 'public-read',
  [IPC.IPC_SKILL_SAVE]: 'host-admin',
  [IPC.IPC_SKILL_DELETE]: 'host-admin',
  [IPC.IPC_MCP_LIST]: 'public-read',
  [IPC.IPC_MCP_CONNECT]: 'host-admin',
  [IPC.IPC_MCP_DISCONNECT]: 'host-admin',
  [IPC.IPC_MCP_LIST_TOOLS]: 'public-read',
  [IPC.IPC_MCP_TEST]: 'host-admin',
  [IPC.IPC_MCP_ADD]: 'host-admin',
  [IPC.IPC_MCP_UPDATE]: 'host-admin',
  [IPC.IPC_MCP_REMOVE]: 'host-admin',

  // 设置
  [IPC.IPC_SETTINGS_GET]: 'public-read',
  [IPC.IPC_SETTINGS_SET]: 'host-admin',
  [IPC.IPC_SETTINGS_RESET]: 'host-admin',

  // 记忆 / 报告
  [IPC.IPC_MEMORY_LIST]: 'public-read',
  [IPC.IPC_MEMORY_DELETE_ENTRY]: 'host-admin',
  [IPC.IPC_MEMORY_CLEAR]: 'host-admin',
  [IPC.IPC_REPORTS_LIST]: 'public-read',
  [IPC.IPC_REPORTS_READ]: 'public-read',
  [IPC.IPC_REPORTS_DOWNLOAD]: 'public-read',

  // 系统 / 更新
  [IPC.IPC_SYS_OPEN_DIALOG]: 'native-device',
  [IPC.IPC_SYS_SAVE_DIALOG]: 'business-write',
  [IPC.IPC_SYS_GET_PATH]: 'host-admin',
  [IPC.IPC_SYS_GET_VERSION]: 'public-read',
  [IPC.IPC_SYS_GET_RUNTIME_VERSIONS]: 'public-read',
  [IPC.IPC_SYS_CHECK_UPDATE]: 'host-admin',
  [IPC.IPC_SYS_READ_FILE]: 'business-write',
  [IPC.IPC_SYS_RESTART_APP]: 'host-admin',
  [IPC.IPC_SYS_FACTORY_RESET]: 'host-admin',
  [IPC.IPC_SYS_DOWNLOAD_UPDATE]: 'host-admin',
  [IPC.IPC_SYS_INSTALL_UPDATE]: 'host-admin',
  [IPC.IPC_SYS_UPDATE_PROGRESS]: 'host-admin',

  // 备份 / 恢复
  [IPC.IPC_BACKUP_CREATE_DIALOG]: 'host-admin',
  [IPC.IPC_BACKUP_RESTORE_DIALOG]: 'host-admin',
  [IPC.IPC_BACKUP_LIST_AUTO]: 'host-admin',
  [IPC.IPC_BACKUP_DELETE_AUTO]: 'host-admin',

  // 学生档案 / 学业
  [IPC.IPC_PROFILE_GET]: 'public-read',
  [IPC.IPC_PROFILE_SET]: 'business-write',
  [IPC.IPC_ACADEMIC_GET_CONFIG]: 'public-read',
  [IPC.IPC_ACADEMIC_LIST_EXAMS]: 'public-read',
  [IPC.IPC_ACADEMIC_CREATE_EXAM]: 'business-write',
  [IPC.IPC_ACADEMIC_DELETE_EXAM]: 'business-write',
  [IPC.IPC_ACADEMIC_GET_GRADES]: 'public-read',
  [IPC.IPC_ACADEMIC_REMOVE_GRADES]: 'business-write',
  [IPC.IPC_ACADEMIC_BATCH_SET_GRADES]: 'business-write',
  [IPC.IPC_ACADEMIC_GET_CLASS_GRADES]: 'public-read',

  // 学生 Excel 导入
  [IPC.IPC_STUDENTS_PARSE_EXCEL]: 'business-write',
  [IPC.IPC_STUDENTS_IMPORT_EXCEL]: 'business-write',
  [IPC.IPC_STUDENTS_IMPORT_PROGRESS]: 'business-write',
  [IPC.IPC_STUDENTS_IMPORT_TEMPLATE]: 'public-read',

  // AI 批改
  [IPC.IPC_GRADING_LIST]: 'public-read',
  [IPC.IPC_GRADING_GET]: 'public-read',
  [IPC.IPC_GRADING_CREATE]: 'business-write',
  [IPC.IPC_GRADING_UPDATE]: 'business-write',
  [IPC.IPC_GRADING_DELETE]: 'business-write',
  [IPC.IPC_GRADING_IMPORT_PAPERS]: 'business-write',
  [IPC.IPC_GRADING_ASSIGN_PAPER]: 'business-write',
  [IPC.IPC_GRADING_REMOVE_PAPER]: 'business-write',
  [IPC.IPC_GRADING_MERGE_PAPERS]: 'business-write',
  [IPC.IPC_GRADING_SAVE_REVIEW]: 'business-write',
  [IPC.IPC_GRADING_SET_STATUS]: 'business-write',
  [IPC.IPC_GRADING_RUN]: 'business-write',
  [IPC.IPC_GRADING_REGRADE]: 'business-write',
  [IPC.IPC_GRADING_ABORT]: 'business-write',
  [IPC.IPC_GRADING_PROGRESS]: 'business-write',
  [IPC.IPC_GRADING_COMPLETED]: 'business-write',
  [IPC.IPC_GRADING_AUTOPILOT]: 'business-write',
  [IPC.IPC_GRADING_READ_FILE]: 'business-write',
  [IPC.IPC_GRADING_PUBLISH]: 'business-write',
  [IPC.IPC_GRADING_EXTRACT_RUBRIC]: 'business-write',
  [IPC.IPC_GRADING_REFINE_RUBRIC]: 'business-write',
  [IPC.IPC_GRADING_REPLACE_RUBRIC]: 'business-write',
  [IPC.IPC_GRADING_IDENTIFY_PAPERS]: 'business-write',
  [IPC.IPC_GRADING_DETECT_QUADS]: 'business-write',
  [IPC.IPC_GRADING_SAVE_QUADS]: 'business-write',
  [IPC.IPC_GRADING_SAVE_OVERLAY_PRINT]: 'business-write',
  [IPC.IPC_GRADING_OVERLAY_SILENT_PRINT]: 'native-device',
  [IPC.IPC_GRADING_CALIBRATE_TEMPLATE]: 'business-write',
  [IPC.IPC_GRADING_EXPORT_SUMMARY_CSV]: 'business-write',
  [IPC.IPC_GRADING_EXPORT_ANNOTATED_PDF]: 'business-write',

  // 班级 / 对话
  [IPC.IPC_CLASS_LIST]: 'public-read',
  [IPC.IPC_CLASS_CREATE]: 'business-write',
  [IPC.IPC_CLASS_UPDATE]: 'business-write',
  [IPC.IPC_CLASS_ARCHIVE]: 'business-write',
  [IPC.IPC_CLASS_RESTORE]: 'business-write',
  [IPC.IPC_CLASS_DELETE]: 'business-write',
  [IPC.IPC_CLASS_ASSIGN]: 'business-write',
  [IPC.IPC_CLASS_ASSIGN_PROGRESS]: 'business-write',
  [IPC.IPC_CHAT_SAVE_MESSAGE]: 'business-write',
  [IPC.IPC_CHAT_LOAD_MESSAGES]: 'public-read',
  [IPC.IPC_CHAT_DELETE_SESSION]: 'business-write',
  [IPC.IPC_CHAT_LIST_SESSIONS]: 'public-read',
  [IPC.IPC_CHAT_RENAME_SESSION]: 'business-write',

  // 飞书 / 消息频道
  [IPC.IPC_FEISHU_TEST]: 'host-admin',
  [IPC.IPC_FEISHU_BITABLE]: 'business-write',
  [IPC.IPC_FEISHU_STATUS]: 'public-read',
  [IPC.IPC_FEISHU_DIAGNOSE]: 'host-admin',
  [IPC.IPC_CHANNELS_LIST]: 'public-read',
  [IPC.IPC_CHANNELS_START]: 'host-admin',
  [IPC.IPC_CHANNELS_STOP]: 'host-admin',
  [IPC.IPC_CHANNELS_TEST]: 'host-admin',
  [IPC.IPC_CHANNELS_STATUS_UPDATE]: 'public-read',
  [IPC.IPC_CHANNELS_BEGIN_LOGIN]: 'host-admin',
  [IPC.IPC_CHANNELS_POLL_LOGIN]: 'host-admin',
  [IPC.IPC_CHANNELS_CANCEL_LOGIN]: 'host-admin',

  // dsh-im / office-kit
  [IPC.IPC_DSH_IM_OPEN]: 'business-write',
  [IPC.IPC_DSH_IM_STATUS]: 'public-read',
  [IPC.IPC_DSH_IM_STOP]: 'business-write',
  [IPC.IPC_DSH_IM_SHOW]: 'native-device',
  [IPC.IPC_DSH_IM_HIDE]: 'native-device',
  [IPC.IPC_DSH_IM_CLOSED]: 'public-read',
  [IPC.IPC_DSH_IM_PLUGIN_INSTALL]: 'native-device',
  [IPC.IPC_DSH_IM_INSTALL]: 'host-admin',
  [IPC.IPC_DSH_IM_PROGRESS]: 'public-read',
  [IPC.IPC_OFFICE_KIT_STATUS]: 'public-read',
  [IPC.IPC_OFFICE_KIT_INSTALL]: 'host-admin',

  // 日志
  [IPC.IPC_LOG_LIST]: 'host-admin',
  [IPC.IPC_LOG_READ]: 'host-admin',
  [IPC.IPC_LOG_CLEAR]: 'host-admin',
  [IPC.IPC_LOG_FILTER]: 'host-admin',
  [IPC.IPC_LOG_SEARCH]: 'host-admin',
  [IPC.IPC_LOG_EXPORT_DIALOG]: 'business-write',
  [IPC.IPC_LOG_WRITE_RENDERER]: 'host-admin',

  // 更新对话框 / WebUI 管理
  [IPC.IPC_SYS_SHOW_UPDATE_DIALOG]: 'native-device',
  [IPC.IPC_SYS_LIST_PRINTERS]: 'native-device',
  [IPC.IPC_SYS_WEBUI_STATUS]: 'host-admin',
  [IPC.IPC_SYS_WEBUI_OPEN]: 'host-admin',
  [IPC.IPC_SYS_WEBUI_REGEN_TOKEN]: 'host-admin',

  // 远程访问管理仅桌面壳 host；remote-web 即使为 admin/web-admin 也拒绝
  [IPC.IPC_REMOTE_ACCESS_STATUS]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_START]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_STOP]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_PAIR]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_REVOKE]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_LOGIN]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_LOGOUT]: 'native-device',
  // 访问钥匙是长期有效的凭据:只能在桌面壳上生成、查看、作废。
  [IPC.IPC_REMOTE_ACCESS_KEY_CREATE]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_KEY_SHOW]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_KEY_REVOKE]: 'native-device',
  [IPC.IPC_REMOTE_ACCESS_SHOW_PANEL]: 'native-device',

  // 教师确认 / Agent 提问
  [IPC.IPC_TEACHER_CONFIRM_REQUEST]: 'business-write',
  [IPC.IPC_TEACHER_CONFIRM_RESPOND]: 'business-write',
  [IPC.IPC_TEACHER_CONFIRM_LIST_DELEGATIONS]: 'business-write',
  [IPC.IPC_TEACHER_CONFIRM_REVOKE]: 'business-write',
  [IPC.IPC_AGENT_QUESTION_REQUEST]: 'business-write',
  [IPC.IPC_AGENT_QUESTION_RESPOND]: 'business-write',

  // 会话产出文件
  [IPC.IPC_WORKSPACE_LIST]: 'business-write',
  [IPC.IPC_WORKSPACE_SAVE_AS]: 'business-write',
} satisfies Record<IpcChannel, ChannelAccessClass>

const PRINCIPAL_ACCESS: Record<WebUiPrincipal, ReadonlySet<ChannelAccessClass>> = {
  host: new Set(['public-read', 'business-write', 'host-admin', 'native-device']),
  // 兼容旧内部 Host 装配；语义等同 host。
  admin: new Set(['public-read', 'business-write', 'host-admin', 'native-device']),
  'web-admin': new Set(['public-read', 'business-write', 'host-admin']),
  teacher: new Set(['public-read', 'business-write']),
  readonly: new Set(['public-read']),
}

export function isWebUiPrincipal(value: unknown): value is WebUiPrincipal {
  return (
    value === 'host' ||
    value === 'admin' ||
    value === 'web-admin' ||
    value === 'teacher' ||
    value === 'readonly'
  )
}

export function channelAccessClass(channel: string): ChannelAccessClass | undefined {
  return (CHANNEL_ACCESS_POLICY as Record<string, ChannelAccessClass | undefined>)[channel]
}

export function capabilitiesFor(
  principal: WebUiPrincipal,
  surface: WebUiSurface,
): ReadonlySet<ChannelAccessClass> {
  const allowed = PRINCIPAL_ACCESS[principal] ?? new Set<ChannelAccessClass>()
  if (surface === 'remote-web' && allowed.has('native-device')) {
    return new Set([...allowed].filter((capability) => capability !== 'native-device'))
  }
  return allowed
}

/** 未分类通道一律拒绝；admin/host 也不能绕过分类。 */
export function canAccessChannel(
  principal: WebUiPrincipal,
  channel: string,
  surface: WebUiSurface = 'remote-web',
):
  | { allowed: true; accessClass: ChannelAccessClass }
  | { allowed: false; reason: string; code: string; capability?: string; recoverAction?: string } {
  const accessClass = channelAccessClass(channel)
  if (!accessClass) {
    return {
      allowed: false,
      reason: `RPC channel is not classified: ${channel}`,
      code: 'CAPABILITY_NOT_CLASSIFIED',
      capability: channel,
      recoverAction: 'contact-admin',
    }
  }
  if (!capabilitiesFor(principal, surface).has(accessClass)) {
    return {
      allowed: false,
      reason: `Principal ${principal} on ${surface} cannot access ${accessClass} channel: ${channel}`,
      code: accessClass === 'native-device' ? 'NATIVE_CAPABILITY_DENIED' : 'CAPABILITY_DENIED',
      capability: accessClass,
      recoverAction:
        accessClass === 'native-device' ? 'use-web-alternative' : 'login-with-required-role',
    }
  }
  return { allowed: true, accessClass }
}
