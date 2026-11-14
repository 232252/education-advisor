// =============================================================
// 学生档案字段类型校验 — IPC 写入边界的防呆守卫
// 消费方: profile-handlers(profile:set)。错误类型的已知字段必须
// 在写入前被拒: number 电话入库后,打印报告 maskPhone 调 .replace
// 直接 TypeError(历史脏数据仍可能存在,显示层另有兜底)。
// 未知扩展字段([key: string]: unknown)不校验,保持向后兼容。
// =============================================================

import type { StudentProfileData } from './types/academics'

/** 类型声明为 string 的已知字段(含表单实际写入的扩展字段) */
const STRING_FIELDS = [
  'idCard',
  'birthDate',
  'phone',
  'address',
  'parentName',
  'parentPhone',
  'enrollmentDate',
  'comments',
  'studentNumber',
  'examNumber',
  'classId',
  'email',
  'fatherName',
  'fatherPhone',
  'motherName',
  'motherPhone',
  'dormNumber',
  'bedNumber',
  'bloodType',
  'allergy',
  'specialNeeds',
  'honors',
  'punishments',
] as const

/** 返回第一个类型错误描述;全部合法返回 null */
export function validateProfileFieldTypes(data: StudentProfileData): string | null {
  for (const key of STRING_FIELDS) {
    const v = data[key]
    if (v !== undefined && typeof v !== 'string') {
      return `field "${key}" must be a string`
    }
  }
  if (data.gender !== undefined && data.gender !== '男' && data.gender !== '女') {
    return 'field "gender" must be 男 or 女'
  }
  for (const key of ['midtermGrades', 'finalGrades'] as const) {
    const v = data[key]
    if (v === undefined) continue
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      return `field "${key}" must be a subject→score object`
    }
    for (const [subject, score] of Object.entries(v)) {
      if (typeof score !== 'number' || !Number.isFinite(score)) {
        return `field "${key}.${subject}" must be a finite number`
      }
    }
  }
  const rate: unknown = data.attendanceRate
  if (rate !== undefined) {
    const ok =
      (typeof rate === 'number' && Number.isFinite(rate)) ||
      (typeof rate === 'string' && rate.trim() !== '' && Number.isFinite(Number(rate)))
    if (!ok) return 'field "attendanceRate" must be a number or numeric string'
  }
  if (
    data.awards !== undefined &&
    (!Array.isArray(data.awards) || data.awards.some((a) => typeof a !== 'string'))
  ) {
    return 'field "awards" must be an array of strings'
  }
  return null
}
