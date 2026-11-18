// =============================================================
// Student Profile Service — 学生扩展档案存储
// 存储于 eaa-data/profiles/{name}.json
// H-11 修复: get/set/update 改为异步,避免同步 fs 阻塞主进程事件循环
// =============================================================

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseChineseIdCard } from '@shared/id-card'
import { validateProfileFieldTypes } from '@shared/profile-validate'
import type { StudentProfileData } from '@shared/types'
import { atomicWrite } from '../utils/atomic-write'
import { errText } from '../utils/err-text'
import { readJsonOr, safeFileName } from '../utils/json-file'
import { getAppPaths } from './paths'

function enrichFromIdCard(data: StudentProfileData): StudentProfileData {
  const raw = data.idCard
  if (typeof raw !== 'string' || !raw.trim()) return data
  const parsed = parseChineseIdCard(raw)
  if (!parsed) return data
  return {
    ...data,
    idCard: parsed.idCard,
    gender: parsed.gender,
    birthDate: parsed.birthDate,
  }
}

class ProfileService {
  private profilesDir: string
  /**
   * batch87: 按学生串行化 update 的读-改-写。
   * 原 update 先异步 get 再 set 无锁,两个并发 update 均读到旧档,
   * 后写者覆盖先写者补丁 → 字段静默丢失。锁键用清洗名(与文件同口径)。
   */
  private updateQueues: Map<string, Promise<unknown>> = new Map()

  constructor() {
    // R2-17: 统一经 path-resolver(此前硬编码 userData/eaa-data/profiles,dev 分叉)
    this.profilesDir = getAppPaths().profilesDir
    // 确保目录存在 (同步,仅启动时执行一次)
    if (!existsSync(this.profilesDir)) {
      mkdirSync(this.profilesDir, { recursive: true })
    }
  }

  private profilePath(name: string): string {
    // 防止路径遍历攻击(共享实现见 utils/json-file)
    return path.join(this.profilesDir, `${safeFileName(name)}.json`)
  }

  /** 读取学生扩展档案 */
  // H-11 修复: 改为异步,避免阻塞主进程
  async get(name: string): Promise<StudentProfileData> {
    // 文件不存在(ENOENT)或 JSON 解析失败时返回空对象
    return readJsonOr(this.profilePath(name), {} as StudentProfileData)
  }

  /** 写入学生扩展档案（全量覆盖） */
  // H-11 修复: 改为异步,避免阻塞主进程
  // 原手写 fd+fsync+rename 序列已换 atomicWrite(唯一权威实现):
  // 同样的唯一临时名+落盘后 rename 语义,额外获得 EPERM/EACCES/EBUSY 重试
  async set(name: string, data: StudentProfileData): Promise<{ success: boolean; error?: string }> {
    try {
      // 防呆: 数值字段类型校验(档案表单把 attendanceRate 按字符串写入,
      // 数字字符串归一为 number;非数字文本/非法成绩映射拒绝入库)
      const typeError = validateProfileFieldTypes(data)
      if (typeError) return { success: false, error: typeError }
      // batch117: 校验放行千分位(DECIMAL_TEXT_RE),归一须先去逗号 —
      // Number('1,000')=NaN 落盘 null 教师录入静默丢失,与 grade-sheet
      // parseScoreCell 的 Number(t.replace(/,/g,'')) 同口径。
      const rate: unknown = data.attendanceRate
      const normalized: StudentProfileData =
        typeof rate === 'string'
          ? { ...data, attendanceRate: Number(rate.replace(/,/g, '')) }
          : data
      const filePath = this.profilePath(name)
      await atomicWrite(filePath, JSON.stringify(enrichFromIdCard(normalized), null, 2))
      return { success: true }
    } catch (err) {
      const msg = errText(err)
      return { success: false, error: msg }
    }
  }

  /** 部分更新学生扩展档案（合并） */
  // H-11 修复: 改为异步
  async update(
    name: string,
    patch: Partial<StudentProfileData>,
  ): Promise<{ success: boolean; error?: string }> {
    // batch87: 读-改-写按学生串行(锁键=safeFileName,与档案文件同口径),
    // 并发 update 不再互相覆盖补丁。不同学生互不阻塞。
    const key = safeFileName(name)
    const prev = this.updateQueues.get(key) ?? Promise.resolve()
    const run = prev.then(
      () => this.updateUnlocked(name, patch),
      () => this.updateUnlocked(name, patch),
    )
    this.updateQueues.set(
      key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    )
    return run
  }

  private async updateUnlocked(
    name: string,
    patch: Partial<StudentProfileData>,
  ): Promise<{ success: boolean; error?: string }> {
    // 防呆: 档案文件存在但 JSON 损坏时,get 经 readJsonOr 返回 {},
    // 合并 patch 全量覆写会静默丢失除补丁外全部字段。先验完整性的拒绝。
    const filePath = this.profilePath(name)
    if (existsSync(filePath)) {
      try {
        JSON.parse(readFileSync(filePath, 'utf-8'))
      } catch {
        return { success: false, error: '学生档案文件已损坏,为避免丢失数据已拒绝更新,请检查文件' }
      }
    }
    const existing = await this.get(name)
    const merged = { ...existing, ...patch }
    return this.set(name, merged)
  }
}

export const profileService = new ProfileService()
