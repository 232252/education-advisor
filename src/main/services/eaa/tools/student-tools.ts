// =============================================================
// EAA Tools — 学生管理类工具(add_student / set_student_meta / delete_student)
// 从 eaa-tools.ts 拆分(纯重构,逻辑逐字搬移)
// =============================================================

import type { AgentTool } from '@main/services/llm-contracts'
import { Type } from 'typebox'
import { sanitizeClassId } from '../../../utils/sanitize'
import { classService } from '../../class-service'
import { safeExecute, sanitizeArg } from './sanitize'
import { assertEaaSuccess, textResult } from './shared'

const addStudentParams = Type.Object({
  name: Type.String({ description: '学生姓名' }),
  classId: Type.Optional(
    Type.String({ description: '班级编号（如 G10-4）。提供则添加后立即分入该班' }),
  ),
})

// =============================================================
// GAP-1 补全：以下工具让 Agent 覆盖渲染端已有的数据操作能力
// 12. 设置学生属性 (班级/组别/角色) — 对应 eaa:set-student-meta
// 15. 删除学生 — 对应 eaa:delete-student (危险操作,归入独立 delete capability)
// =============================================================

const setStudentMetaParams = Type.Object({
  name: Type.String({ description: '学生姓名' }),
  classId: Type.Optional(Type.String({ description: '班级 ID（如 7-3）。设置后学生会归属该班级' })),
  clearClassId: Type.Optional(
    Type.Boolean({ description: '设为 true 清除班级归属（优先级高于 classId）' }),
  ),
  group: Type.Optional(Type.String({ description: '组别（如 第1组）' })),
  role: Type.Optional(Type.String({ description: '角色（如 班长、学习委员）' })),
})

const deleteStudentParams = Type.Object({
  name: Type.String({ description: '要删除的学生姓名（危险操作，不可恢复）' }),
  confirm: Type.Boolean({
    description: '必须为 true 才会执行删除。用于防止 Agent 误删',
  }),
})

// =============================================================
// 10. 添加新学生
// =============================================================
export const addStudentTool: AgentTool<typeof addStudentParams> = {
  name: 'eaa_add_student',
  label: '添加学生',
  description:
    '在操行系统中注册一名新学生。可选 classId 立即分班。多名学生请用 eaa_import_students，不要逐人调用。',
  parameters: addStudentParams,
  execute: async (_toolCallId, params, signal) => {
    const result = await safeExecute('add-student', [params.name], [], signal)
    assertEaaSuccess(result, '添加学生失败')
    if (params.classId) {
      const classId = sanitizeClassId(params.classId)
      const exists = classService.list().some((c) => c.class_id === classId)
      if (!exists) {
        throw new Error(`学生已添加，但班级 "${classId}" 不存在。请先 eaa_create_class`)
      }
      const meta = await safeExecute(
        'set-student-meta',
        [params.name],
        ['--class-id', classId],
        signal,
      )
      assertEaaSuccess(meta, '学生已添加但分班失败')
      return textResult(`学生已添加并分入 ${classId}: ${params.name}`)
    }
    return textResult(`学生已添加: ${params.name}`)
  },
}

// =============================================================
// 12. 设置学生属性 (班级/组别/角色) — 对应 eaa:set-student-meta
// =============================================================
export const setStudentMetaTool: AgentTool<typeof setStudentMetaParams> = {
  name: 'eaa_set_student_meta',
  label: '设置学生属性',
  description: '修改学生属性：班级归属、组别、角色。用于学生分班、调组、任命班干部等场景',
  parameters: setStudentMetaParams,
  execute: async (_toolCallId, params, signal) => {
    const values: string[] = [params.name]
    const flags: string[] = []
    if (params.clearClassId) {
      flags.push('--clear-class-id')
    } else if (params.classId) {
      // flags 约定免消毒(程序硬编码);用户值必须先消毒,
      // 否则 --clear-class-id 等会被 CLI 当选项解析(参数注入)
      const classId = sanitizeClassId(params.classId)
      sanitizeArg(classId)
      flags.push('--class-id', classId)
    }
    if (params.group) {
      sanitizeArg(params.group)
      flags.push('--group', params.group)
    }
    if (params.role) {
      sanitizeArg(params.role)
      flags.push('--role', params.role)
    }
    // 若除姓名外未提供任何字段,视为无操作,避免无意义调用
    if (flags.length === 0) {
      return textResult(`未提供任何待修改属性 (${params.name}),已跳过`)
    }
    const result = await safeExecute('set-student-meta', values, flags, signal)
    assertEaaSuccess(result, '设置学生属性失败')
    return textResult(`学生属性已更新: ${params.name}`)
  },
}

// =============================================================
// 15. 删除学生 — 对应 eaa:delete-student (危险操作,归入独立 delete capability)
// =============================================================
export const deleteStudentTool: AgentTool<typeof deleteStudentParams> = {
  name: 'eaa_delete_student',
  label: '删除学生',
  description:
    '从操行系统中永久删除一名学生及其所有事件记录。不可恢复。confirm:true 只是调用参数，不是教师在界面上的点击。默认对话角色没有本工具。',
  parameters: deleteStudentParams,
  execute: async (_toolCallId, params, signal) => {
    if (!params.confirm) {
      throw new Error('删除学生需要把 confirm 设为 true。这不是教师点击确认。')
    }
    const result = await safeExecute('delete-student', [params.name], [], signal)
    assertEaaSuccess(result, '删除学生失败')
    return textResult(`学生已删除: ${params.name}`)
  },
}
