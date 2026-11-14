// =============================================================
// Student Profile IPC 处理器
// =============================================================

import * as IPC from '@shared/ipc-channels'
import { validateProfileFieldTypes } from '@shared/profile-validate'
import { fieldsToProfilePatch } from '@shared/roster-profile'
import type { StudentProfileData } from '@shared/types'
import { registerRosterPrivacy } from '../services/profile-import'
import { profileService } from '../services/profile-service'
import { stripInvisibleUnicode } from '../utils/sanitize'
import { handleIpc } from './handle'

/**
 * 有意保留的本地变体,不与 utils/sanitize.ts 的统一 sanitizeName 合并:
 * 本函数面向**文件名安全**(name 会被 profileService 拼接为 profiles/<name>.json),
 * 与统一版(CLI 参数安全)语义不同 —
 *   - 本版拒绝文件系统保留字符 : * ? " < > | (统一版不拒绝,Windows 文件名不允许)
 *   - 本版仅拒绝 NUL 字节(统一版拒绝全部控制字符)
 *   - 本版不拒绝 -- 前缀(文件名场景无害;统一版用于防 CLI flag 注入)
 *   - 本版拒绝裸 "." / "..";统一版拒绝任何包含 ".." 的子串
 * 替换为统一版会放过 Windows 保留字符导致路径拼接失败,故保留并注明差异。
 */
function sanitizeName(name: string): string {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error('name must be a non-empty string')
  }
  if (name.length > 64) {
    throw new Error('name too long (max 64 chars)')
  }
  // 剥离不可见 Unicode 字符，保留常见姓名符号(M17a: 复用统一原语)
  const cleaned = stripInvisibleUnicode(name)
  if (cleaned.length === 0) {
    throw new Error('name is empty after cleaning')
  }
  // 仅拒绝 NUL 字节和危险 shell 字符（允许 ' ( ) 等姓名常见字符）
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional NUL-byte guard against shell injection
  if (/\x00/.test(cleaned)) {
    throw new Error('name contains null bytes')
  }
  if (/[`$;|&<>{}\\]/.test(cleaned)) {
    throw new Error('name contains illegal characters')
  }
  // R87 BUG-2 修复：拒绝路径穿越字符（/ \ : * ? " < > |），
  // 与 skill-service.ts saveSkill/deleteSkill 保持一致。
  // 之前依赖 profile-service.profilePath 的 sanitize 把 / 替换为 _，
  // 但这会静默产生 ___evil.json 文件名，与 skill-service 拒绝策略不一致。
  if (/[/\\:*?"<>|]/.test(cleaned)) {
    throw new Error('name contains path separator or reserved characters')
  }
  // 拒绝 . 和 .. 作为名字（避免歧义 + 防御性编程）
  if (cleaned === '.' || cleaned === '..') {
    throw new Error('name cannot be "." or ".."')
  }
  return cleaned
}

export function registerProfileHandlers() {
  // 读取学生扩展档案
  // H-7 修复: 加 try-catch,校验/service 调用失败返回结构化错误
  handleIpc(
    IPC.IPC_PROFILE_GET,
    async (_e, name: string) => {
      const safeName = sanitizeName(name)
      const data = await profileService.get(safeName)
      return { success: true, data }
    },
    {
      onError: (msg) => ({ success: false, error: msg, data: null }),
      label: (name: string) => `profile:get failed for "${name}"`,
    },
  )

  // 写入学生扩展档案
  // H-7 修复: 加 try-catch,校验失败返回结构化错误而非抛出
  handleIpc(
    IPC.IPC_PROFILE_SET,
    async (_e, name: string, data: StudentProfileData) => {
      const safeName = sanitizeName(name)
      if (!data || typeof data !== 'object') {
        return { success: false, error: 'data must be a non-null object' }
      }
      // 防呆: 错误类型的已知字段(如 number 电话)不得入库 —
      // 否则打印报告掩码 .replace 直接 TypeError
      const typeError = validateProfileFieldTypes(data)
      if (typeError) {
        return { success: false, error: typeError }
      }
      const result = await profileService.update(safeName, data)
      if (result.success) {
        try {
          await registerRosterPrivacy([
            {
              name: safeName,
              patch: fieldsToProfilePatch({
                studentNumber:
                  typeof data.studentNumber === 'string' ? data.studentNumber : undefined,
                classId: typeof data.classId === 'string' ? data.classId : undefined,
                idCard: data.idCard,
                gender: data.gender,
                birthDate: data.birthDate,
                phone: data.phone,
                address: data.address,
                email: typeof data.email === 'string' ? data.email : undefined,
                fatherName: typeof data.fatherName === 'string' ? data.fatherName : undefined,
                fatherPhone: typeof data.fatherPhone === 'string' ? data.fatherPhone : undefined,
                motherName: typeof data.motherName === 'string' ? data.motherName : undefined,
                motherPhone: typeof data.motherPhone === 'string' ? data.motherPhone : undefined,
                enrollmentDate: data.enrollmentDate,
                dormNumber: typeof data.dormNumber === 'string' ? data.dormNumber : undefined,
              }),
            },
          ])
        } catch {
          /* 档案已保存，隐私登记失败不阻断 */
        }
      }
      return result
    },
    {
      label: (name: string) => `profile:set failed for "${name}"`,
    },
  )

  console.log('[IPC] Profile handlers registered')
}
