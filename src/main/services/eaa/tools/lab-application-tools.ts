// =============================================================
// EAA Lab — 实验申请工具
// 申请单存在应用自己的数据目录(labApplicationsService),不走 Rust CLI,也不含学生数据。
// 列表只读;审批必须经过教师点击确认。
// 联系方式的用途是线下联络,审批用不上,不进模型上下文。
// =============================================================

import type { AgentTool } from '@main/services/llm-contracts'
import type { LabApplication, LabApplicationStatus } from '@shared/api/lab-applications'
import { Type } from 'typebox'
import { labApplicationsService } from '../../lab/applications-service'
import { requireLabEnabled } from '../../lab/lab-switch'
import { requireTeacherConfirm } from '../../teacher-confirm'
import { sanitizeArg } from './sanitize'
import { clampToolLimit, jsonResult } from './shared'

export const labListApplicationsParams = Type.Object({
  status: Type.Optional(
    Type.Union([Type.Literal('pending'), Type.Literal('approved'), Type.Literal('rejected')], {
      description: '按审批状态过滤；不传则返回全部',
    }),
  ),
  limit: Type.Optional(Type.Number({ description: '最多返回条数，默认 50，范围 1..500' })),
})

export const labDecideApplicationParams = Type.Object({
  id: Type.String({ description: '申请单 ID，先用 lab_list_applications 查到真实 ID' }),
  decision: Type.Union([Type.Literal('approved'), Type.Literal('rejected')], {
    description: 'approved=通过；rejected=驳回',
  }),
  note: Type.Optional(Type.String({ description: '审批说明；没有就省略' })),
})

/** 给模型看的申请单:逐字段列出,联系方式不在这里 */
function toModelRow(app: LabApplication) {
  return {
    id: app.id,
    applicantName: app.applicantName,
    className: app.className,
    useTime: app.useTime,
    experimentNames: app.experimentNames,
    extraExperiments: app.extraExperiments,
    notes: app.notes,
    status: app.status,
    createdAt: app.createdAt,
    decidedAt: app.decidedAt,
    decideNote: app.decideNote,
  }
}

export const labListApplicationsTool: AgentTool<typeof labListApplicationsParams> = {
  name: 'lab_list_applications',
  label: '列出实验申请',
  description:
    '只读列出实验申请(申请人、班级、使用时间、实验、备注、审批状态)。可用于统计待审批数量;不返回联系方式,不写入数据。',
  parameters: labListApplicationsParams,
  execute: async (_toolCallId, params, signal) => {
    requireLabEnabled()
    signal?.throwIfAborted()
    const status = params.status as LabApplicationStatus | undefined
    const all = await labApplicationsService.list()
    const matches = status ? all.filter((app) => app.status === status) : all
    const limit = Number(clampToolLimit(params.limit, 50))
    return jsonResult(
      {
        status: status ?? 'all',
        total: matches.length,
        pending: all.filter((app) => app.status === 'pending').length,
        showing: Math.min(limit, matches.length),
        applications: matches.slice(0, limit).map(toModelRow),
      },
      `找到 ${matches.length} 条实验申请`,
    )
  },
}

export const labDecideApplicationTool: AgentTool<typeof labDecideApplicationParams> = {
  name: 'lab_decide_application',
  label: '审批实验申请',
  description:
    '通过或驳回一条实验申请。应用弹出教师确认,只有点击确认才写入;取消则申请状态保持不变。先用 lab_list_applications 核对申请内容。',
  parameters: labDecideApplicationParams,
  execute: async (_toolCallId, params, signal) => {
    requireLabEnabled()
    if (!params.id.trim()) throw new Error('id 不能为空')
    sanitizeArg(params.id)
    const existing = (await labApplicationsService.list()).find((app) => app.id === params.id)
    if (!existing) throw new Error(`没有找到实验申请 ${params.id}`)
    if (existing.status !== 'pending') {
      throw new Error(`实验申请 ${params.id} 已处理过(当前状态 ${existing.status}),不能再次审批`)
    }
    const decisionLabel = params.decision === 'approved' ? '通过' : '驳回'
    await requireTeacherConfirm(
      {
        kind: 'lab-write',
        detail: `${decisionLabel}实验申请:${existing.applicantName} · ${existing.className} · ${existing.useTime} · ${existing.experimentNames.join('、') || '未选实验'}`,
      },
      signal,
    )
    const decided = await labApplicationsService.decide(params.id, params.decision, params.note)
    return jsonResult(toModelRow(decided), `已确认${decisionLabel}实验申请 ${decided.id}`)
  },
}
