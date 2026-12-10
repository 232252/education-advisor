// =============================================================
// 应用管理工具 — 对话里的 AI 读写「应用自己的开关」:实验室总开关、远程访问
// 只授予 main(config/agents.yaml 的 app_read / app_manage)。
// 三条硬线(ADR 0016):
//   1. app_set_setting 只认 AGENT_WRITABLE_SETTING_PATHS 里的键,并与设置界面走同一条
//      校验与联动(writeAgentSetting);
//   2. 每个写操作都先 requireTeacherConfirm,取消时什么都不做;
//   3. 配对码、访问钥匙、密码、设备私钥不进工具返回值 —— 触发配对 / 生成钥匙时只通知
//      电脑端弹出「远程控制」面板出示二维码,返回给模型的只有一句话。
// 中继账号登录不在这里:密码不该出现在对话里。
// =============================================================

import type { AgentTool } from '@main/services/llm-contracts'
import * as IPC from '@shared/ipc-channels'
import type { RemoteAccessStatus } from '@shared/remote-protocol'
import { Type } from 'typebox'
import { fanoutWebUi } from '../../ipc/broadcast'
import { jsonResult } from '../eaa/tools/shared'
import { isLabEnabled } from '../lab/lab-switch'
import { remoteAccessService } from '../remote-access'
import { settingsService } from '../settings-service'
import { requireTeacherConfirm } from '../teacher-confirm'
import {
  AGENT_WRITABLE_SETTING_PATHS,
  AGENT_WRITABLE_SETTING_LABELS as SETTING_LABELS,
} from './agent-setting-allowlist'

const settingPathParam = Type.Union(
  AGENT_WRITABLE_SETTING_PATHS.map((path) => Type.Literal(path)),
  { description: `可修改的设置项,仅限:${AGENT_WRITABLE_SETTING_PATHS.join(' | ')}` },
)

/**
 * 设置的校验与写入在 ipc/settings-handlers 里。用到时再取:那个模块会拉起托盘、渠道、
 * 定时任务那一串,静态引进来会和工具注册表形成循环依赖;工具被调用时它们早已就绪。
 */
const loadSettingWrite = () => import('../../ipc/settings-handlers')

export const appStatusParams = Type.Object({})

export const appSetSettingParams = Type.Object({
  path: settingPathParam,
  value: Type.Union([Type.Boolean(), Type.String()], {
    description: '开关类填 true / false;中继地址填完整的 https 地址',
  }),
})

export const remoteActionParams = Type.Object({})

/** 对话里这五个键的当前值(不含任何凭据) */
function agentSettingValues(): Record<string, unknown> {
  const general = settingsService.getSettings().general as Record<string, unknown>
  return Object.fromEntries(
    AGENT_WRITABLE_SETTING_PATHS.map((path) => [path, general[path.split('.')[1] ?? '']]),
  )
}

/**
 * 给模型看的远程访问状态:逐字段挑判断要用的。
 * status.pairing 里是配对码、访问钥匙的材料只在 keystore —— 都不在这里。
 */
export function remoteAccessSummary(status: RemoteAccessStatus): Record<string, unknown> {
  return {
    enabled: status.enabled,
    state: status.state,
    relayUrl: status.relayUrl,
    connectionMode: status.connectionMode,
    pairingActive: status.pairing !== null,
    pairingExpiresAt: status.pairingExpiresAt,
    accessKey: {
      present: status.accessKey.present,
      relaySupported: status.accessKey.relaySupported,
      createdAt: status.accessKey.createdAt,
      lastUsedAt: status.accessKey.lastUsedAt,
    },
    controllerConnected: status.state === 'controlled',
    controllerViaKey: status.controllerViaKey,
    error: status.error,
    authIssue: status.authIssue,
  }
}

export const appStatusTool: AgentTool<typeof appStatusParams> = {
  name: 'app_status',
  label: '查看应用开关与远程访问状态',
  description:
    '只读:实验室是否开启、远程访问的开 / 关与连接方式、是否正在配对、是否已有访问钥匙,以及对话可修改的几个设置的当前值。不返回配对码、钥匙或密码。',
  parameters: appStatusParams,
  execute: async (_toolCallId, _params, signal) => {
    signal?.throwIfAborted()
    return jsonResult(
      {
        lab: { enabled: isLabEnabled() },
        settings: agentSettingValues(),
        remoteAccess: remoteAccessSummary(remoteAccessService.getStatus()),
      },
      '已读取应用状态',
    )
  },
}

export const appSetSettingTool: AgentTool<typeof appSetSettingParams> = {
  name: 'app_set_setting',
  label: '修改应用设置',
  description:
    '修改一项应用设置,仅限实验室总开关与远程访问的三个开关、中继地址。应用弹出教师确认,只有点击确认才保存(与设置界面同一条校验与联动);其余设置项一律拒绝。',
  parameters: appSetSettingParams,
  execute: async (_toolCallId, params, signal) => {
    signal?.throwIfAborted()
    const { validateSettingValue, writeAgentSetting } = await loadSettingWrite()
    // 先校验再弹确认:值不合法时不该让教师白点一次
    const rejection = validateSettingValue(params.path, params.value)
    if (rejection) throw new Error(rejection.error)
    const shown =
      typeof params.value === 'boolean' ? (params.value ? '开' : '关') : String(params.value)
    await requireTeacherConfirm(
      { kind: 'settings-write', detail: `${SETTING_LABELS[params.path]} → ${shown}` },
      signal,
    )
    const written = await writeAgentSetting(params.path, params.value)
    if (written) throw new Error(written.error)
    return jsonResult(
      { path: params.path, value: params.value },
      `已保存设置:${SETTING_LABELS[params.path]}`,
    )
  },
}

/**
 * 写操作共用的两步:教师确认 → 执行。取消时 requireTeacherConfirm 抛错,后面的动作不会发生。
 * alwaysAsk: 作废访问钥匙这类删除类的子操作,教师点过「这次剩下的也交给你」也照样每次问(ADR 0023)。
 */
async function remoteAction(
  signal: AbortSignal | undefined,
  detail: string,
  run: () => Promise<unknown>,
  opts?: { alwaysAsk?: boolean },
): Promise<RemoteAccessStatus> {
  await requireTeacherConfirm(
    opts?.alwaysAsk === true
      ? { kind: 'remote-control' as const, detail, alwaysAsk: true }
      : { kind: 'remote-control' as const, detail },
    signal,
  )
  await run()
  return remoteAccessService.getStatus()
}

function showRemotePanelOnDesktop(reason: 'pair' | 'key'): void {
  fanoutWebUi(IPC.IPC_REMOTE_ACCESS_SHOW_PANEL, { reason })
}

export const remoteStartTool: AgentTool<typeof remoteActionParams> = {
  name: 'remote_start',
  label: '开启远程访问',
  description: '开启远程访问(与设置里的开关等效)。应用弹出教师确认;取消则保持原状。',
  parameters: remoteActionParams,
  execute: async (_toolCallId, _params, signal) => {
    const status = await remoteAction(signal, '开启远程访问', () => remoteAccessService.start())
    return jsonResult(remoteAccessSummary(status), '已确认开启远程访问')
  },
}

export const remoteStopTool: AgentTool<typeof remoteActionParams> = {
  name: 'remote_stop',
  label: '关闭远程访问',
  description: '关闭远程访问并断开当前连接的手机。应用弹出教师确认;取消则保持原状。',
  parameters: remoteActionParams,
  execute: async (_toolCallId, _params, signal) => {
    const status = await remoteAction(signal, '关闭远程访问', () => remoteAccessService.stop())
    return jsonResult(remoteAccessSummary(status), '已确认关闭远程访问')
  },
}

export const remoteDisconnectTool: AgentTool<typeof remoteActionParams> = {
  name: 'remote_disconnect',
  label: '断开当前控制者',
  description:
    '断开正在控制这台电脑的手机并作废本次配对(远程访问保持开启)。应用弹出教师确认;取消则保持原状。',
  parameters: remoteActionParams,
  execute: async (_toolCallId, _params, signal) => {
    const status = await remoteAction(signal, '断开当前控制者并作废配对', () =>
      remoteAccessService.revoke(),
    )
    return jsonResult(remoteAccessSummary(status), '已确认断开当前控制者')
  },
}

export const remotePairTool: AgentTool<typeof remoteActionParams> = {
  name: 'remote_pair',
  label: '出示配对二维码',
  description:
    '生成一次性配对并在电脑端弹出「远程控制」面板出示二维码。应用先弹出教师确认。配对码只显示在电脑屏幕上,不会出现在对话里;请教师在电脑上用手机扫码。',
  parameters: remoteActionParams,
  execute: async (_toolCallId, _params, signal) => {
    const status = await remoteAction(signal, '生成配对二维码(在电脑端显示)', async () => {
      await remoteAccessService.pair()
      showRemotePanelOnDesktop('pair')
    })
    return jsonResult(
      {
        shownOn: 'desktop',
        pairingActive: status.pairing !== null,
        pairingExpiresAt: status.pairingExpiresAt,
      },
      '配对二维码已在电脑端的「远程控制」面板显示,请教师在电脑上用手机扫码',
    )
  },
}

export const remoteKeyCreateTool: AgentTool<typeof remoteActionParams> = {
  name: 'remote_key_create',
  label: '生成访问钥匙',
  description:
    '生成访问钥匙(已有则不换)并在电脑端弹出「远程控制」面板出示钥匙二维码。应用先弹出教师确认。钥匙只显示在电脑屏幕上,不会出现在对话里。',
  parameters: remoteActionParams,
  execute: async (_toolCallId, _params, signal) => {
    const status = await remoteAction(signal, '生成访问钥匙(二维码在电脑端显示)', async () => {
      await remoteAccessService.keyCreate()
      showRemotePanelOnDesktop('key')
    })
    return jsonResult(
      { shownOn: 'desktop', accessKeyPresent: status.accessKey.present },
      '访问钥匙二维码已在电脑端的「远程控制」面板显示,请只扫给自己的手机',
    )
  },
}

export const remoteKeyRevokeTool: AgentTool<typeof remoteActionParams> = {
  name: 'remote_key_revoke',
  label: '作废访问钥匙',
  description:
    '作废访问钥匙:扫过这把钥匙的手机立即断开、再也连不上。应用弹出教师确认;取消则钥匙保持有效。' +
    '这是删除类的操作,即使教师在本次对话里点过「这次剩下的也交给你」,也照样每次确认。',
  parameters: remoteActionParams,
  execute: async (_toolCallId, _params, signal) => {
    const status = await remoteAction(
      signal,
      '作废访问钥匙',
      () => remoteAccessService.keyRevoke(),
      {
        alwaysAsk: true,
      },
    )
    return jsonResult({ accessKeyPresent: status.accessKey.present }, '已确认作废访问钥匙')
  },
}

export const appReadTools = [appStatusTool] as const
export const appManageTools = [
  appSetSettingTool,
  remoteStartTool,
  remoteStopTool,
  remoteDisconnectTool,
  remotePairTool,
  remoteKeyCreateTool,
  remoteKeyRevokeTool,
] as const
