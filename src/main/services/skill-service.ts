// =============================================================
// Skill Service — 技能发现与加载
// 技术方向：SKILL.md 标准，兼容 Pi 和 EAA 的技能目录
//
// 错误回退策略 (P2-15):
// - 单个 skill 文件损坏/读取失败 → 跳过该文件 + 记录日志,不影响整体
// - 单个目录扫描失败 → 返回空数组 + 记录日志,不影响其他目录
// - save/delete 失败 → 返回 { success: false, error },不抛异常
// - 加载时输出进度日志,便于排查
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import type { Skill } from '@shared/types'
import { atomicWriteSync } from '../utils/atomic-write'
import { errText } from '../utils/err-text'
import { getAppPaths, resolveResourceDir } from './paths'

/**
 * 技能名校验(save/delete 共用)。非法返回错误串,合法返回 null。
 * 防呆(路径穿越): 全点名称会拼出目录外文件 — '..' → '..md'(父目录)、
 * '...' → '...md'。保留字符正则不拦点号,必须额外拒绝纯点名称。
 */
function validateSkillName(name: string): string | null {
  if (!name || typeof name !== 'string' || /[/\\:*?"<>|]/.test(name)) {
    return 'Invalid skill name (contains reserved characters)'
  }
  if (/^\.+$/.test(name)) {
    return 'Invalid skill name (dot-only names escape the skills directory)'
  }
  // batch117: Windows 保留设备名 — writeFileSync('NUL.md') 写入设备被丢弃,
  // 返回 success:true 但目录无文件(假成功)。与 safeFileName(batch108)同口径,
  // 精确匹配 CONAN/COM10 等非保留名不受影响。
  if (/^(CON|PRN|AUX|NUL|COM\d|LPT\d)$/i.test(name)) {
    return 'Invalid skill name (Windows reserved device name)'
  }
  return null
}

class SkillService {
  private userSkillsDir: string
  private projectSkillsDir: string
  // R2-11: 目录 mtime 缓存 — listSkills 被每次 agent 运行调用,
  // 此前每次全量读盘扫两目录;技能增删改都是低频操作(用户级走 saveSkill/deleteSkill)
  private cachedSignature: string | null = null
  private cachedSkills: Skill[] = []

  constructor() {
    // 用户级技能(R2-17 起统一经 path-resolver,dev 落 .app-data/skills,
    // 打包落 userData/skills;此前在构造函数里自行判定 dev/prod)
    this.userSkillsDir = getAppPaths().userSkillsDir
    // 项目级: resources/skills/ (打包后) 或项目根目录 skills/ (开发)
    // app.isPackaged 在 `electron .` 启动时不可靠，优先检查 dev 路径
    this.projectSkillsDir = resolveResourceDir('skills')

    console.log(`[SkillService] Initialized`)
    console.log(`[SkillService]   user dir:   ${this.userSkillsDir}`)
    console.log(`[SkillService]   project dir: ${this.projectSkillsDir}`)
  }

  /** 扫描并列出所有技能(R2-11: 目录 mtime 未变时直接返回缓存) */
  listSkills(): Skill[] {
    const sig = this.dirSignature()
    if (this.cachedSignature === sig) return this.cachedSkills

    const skills: Skill[] = []

    // 扫描用户级技能 (单个目录失败不影响另一个)
    try {
      const userSkills = this.scanDir(this.userSkillsDir, 'user')
      skills.push(...userSkills)
      console.log(
        `[SkillService] Loaded ${userSkills.length} user skills from ${this.userSkillsDir}`,
      )
    } catch (err) {
      console.error(`[SkillService] Failed to scan user skills dir ${this.userSkillsDir}:`, err)
    }

    // 扫描项目级技能
    try {
      const projectSkills = this.scanDir(this.projectSkillsDir, 'project')
      skills.push(...projectSkills)
      console.log(
        `[SkillService] Loaded ${projectSkills.length} project skills from ${this.projectSkillsDir}`,
      )
    } catch (err) {
      console.error(
        `[SkillService] Failed to scan project skills dir ${this.projectSkillsDir}:`,
        err,
      )
    }

    console.log(`[SkillService] Total: ${skills.length} skills`)
    this.cachedSignature = sig
    this.cachedSkills = skills
    return skills
  }

  /** 两个技能目录的 mtime 签名;目录缺失时以占位值参与计算 */
  private dirSignature(): string {
    const sigOf = (dir: string): string => {
      try {
        const st = fs.statSync(dir)
        if (!st.isDirectory()) return `missing:${dir}`
        // batch99: 掺入每个技能文件自身的 mtime+size — 顶层目录 mtime 只看
        // 直接子项增删,外部编辑(编辑器/git 同步)顶层 .md 内容或子目录
        // SKILL.md 都不改变它,原签名恒同 → agent 持续用旧技能。
        // saveSkill/deleteSkill 的显式失效仍保留(写入与 stat 竞态兜底)。
        const parts: string[] = [`${st.mtimeMs}:${dir}`]
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          try {
            if (entry.isFile() && entry.name.endsWith('.md')) {
              const f = fs.statSync(path.join(dir, entry.name))
              parts.push(`${entry.name}:${f.mtimeMs}:${f.size}`)
            } else if (entry.isDirectory()) {
              const f = fs.statSync(path.join(dir, entry.name, 'SKILL.md'))
              parts.push(`${entry.name}/:${f.mtimeMs}:${f.size}`)
            }
          } catch {
            // 子目录无 SKILL.md / 读取瞬间被删 → 跳过
          }
        }
        return parts.join('|')
      } catch {
        return `missing:${dir}`
      }
    }
    return `${sigOf(this.userSkillsDir)}#${sigOf(this.projectSkillsDir)}`
  }

  /** 写/删技能后失效缓存(下次 listSkills 重扫) */
  private invalidateCache(): void {
    this.cachedSignature = null
    this.cachedSkills = []
  }

  /** 读取指定技能内容 */
  getSkill(name: string): Skill | null {
    try {
      const skills = this.listSkills()
      return skills.find((s) => s.name === name) ?? null
    } catch (err) {
      console.error(`[SkillService] Failed to get skill ${name}:`, err)
      return null
    }
  }

  /** 保存技能（写入用户级目录） */
  saveSkill(name: string, content: string): { success: boolean; error?: string } {
    try {
      const nameError = validateSkillName(name)
      if (nameError) {
        return { success: false, error: nameError }
      }
      if (typeof content !== 'string') {
        return { success: false, error: 'Invalid content (must be a string)' }
      }
      fs.mkdirSync(this.userSkillsDir, { recursive: true })
      const filePath = path.join(this.userSkillsDir, `${name}.md`)
      // batch188: 原子写 —— 保存技能是覆盖教师自己写的 .md,writeFileSync 先截断
      // 再写:写到一半失败/崩溃会把技能内容毁成半份(技能列表仍显示有文件)。
      atomicWriteSync(filePath, content)
      this.invalidateCache()
      console.log(`[SkillService] Saved skill: ${name}`)
      return { success: true }
    } catch (err) {
      const msg = errText(err)
      console.error(`[SkillService] Failed to save skill ${name}:`, err)
      return { success: false, error: msg }
    }
  }

  /** 删除技能（仅允许删除用户级） */
  deleteSkill(name: string): { success: boolean; error?: string } {
    try {
      const nameError = validateSkillName(name)
      if (nameError) {
        return { success: false, error: nameError }
      }
      const filePath = path.join(this.userSkillsDir, `${name}.md`)
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath)
        this.invalidateCache()
        console.log(`[SkillService] Deleted skill: ${name}`)
        return { success: true }
      }
      return { success: false, error: 'Skill not found or is project-level (read-only)' }
    } catch (err) {
      const msg = errText(err)
      console.error(`[SkillService] Failed to delete skill ${name}:`, err)
      return { success: false, error: msg }
    }
  }

  /** 扫描目录中的 .md 技能文件 — 单个文件失败不影响其他 */
  private scanDir(dir: string, source: 'user' | 'project'): Skill[] {
    let entries: fs.Dirent[]
    try {
      if (!fs.existsSync(dir)) return []
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      console.error(`[SkillService] Failed to readdir ${dir}:`, err)
      return []
    }

    const skills: Skill[] = []
    let skipped = 0

    for (const entry of entries) {
      try {
        if (entry.isFile() && entry.name.endsWith('.md')) {
          const filePath = path.join(dir, entry.name)
          const content = this.safeReadFile(filePath)
          if (content === null) {
            skipped++
            continue
          }
          const name = entry.name.replace(/\.md$/, '')

          // 尝试解析 YAML frontmatter 获取 description / tools
          const description = this.extractDescription(content)
          const tools = this.extractTools(content)

          skills.push({ name, description, content, source, filePath, tools })
        }

        // 子目录中有 SKILL.md 的也算一个技能
        if (entry.isDirectory()) {
          const skillMd = path.join(dir, entry.name, 'SKILL.md')
          if (fs.existsSync(skillMd)) {
            const content = this.safeReadFile(skillMd)
            if (content === null) {
              skipped++
              continue
            }
            skills.push({
              name: entry.name,
              description: this.extractDescription(content),
              content,
              source,
              filePath: skillMd,
              tools: this.extractTools(content),
            })
          }
        }
      } catch (err) {
        // 单个 entry 失败不影响其他 entry
        console.error(`[SkillService] Failed to process ${entry.name} in ${dir}:`, err)
        skipped++
      }
    }

    if (skipped > 0) {
      console.warn(`[SkillService] Skipped ${skipped} invalid entries in ${dir}`)
    }

    return skills
  }

  /** 安全读取文件 — 失败返回 null 而不是抛异常 */
  private safeReadFile(filePath: string): string | null {
    try {
      return fs.readFileSync(filePath, 'utf-8')
    } catch (err) {
      console.error(`[SkillService] Failed to read ${filePath}:`, err)
      return null
    }
  }

  /** 从 Markdown 内容中提取描述（YAML frontmatter 或首段文字） */
  private extractDescription(content: string): string {
    if (typeof content !== 'string' || content.length === 0) {
      return 'No description'
    }

    // 尝试 YAML frontmatter(兼容 CRLF — Windows 编辑器保存的 SKILL.md)
    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (fmMatch) {
      const descMatch = fmMatch[1].match(/description:[ \t]*(.+)/)
      // 限长: 技能描述原样注入 system prompt,不限长时一行恶意/超长描述就是注入点
      if (descMatch) {
        const inline = descMatch[1].trim()
        // batch117: 块标量指示符(> / | / >- / |- 等)— 原只取行内值,
        // 标准 SKILL.md 折叠写法被解析成 '>'/'|' 垃圾字符注入提示词。
        // 收集后续缩进行拼接(折叠空格/literal 换行统一空格)。
        if (/^[>|][+-]?$/.test(inline)) {
          const fmLines = fmMatch[1].split(/\r?\n/)
          const descIdx = fmLines.findIndex((l) => /^\s*description:/.test(l))
          const block: string[] = []
          for (let i = descIdx + 1; i < fmLines.length; i++) {
            const line = fmLines[i]
            if (/^\s*$/.test(line)) continue
            if (!/^[ \t]+\S/.test(line)) break // 回到顶格键即块结束
            block.push(line.trim())
          }
          if (block.length > 0) return block.join(' ').slice(0, 200)
        } else {
          return inline.slice(0, 200)
        }
      }
    }

    // 回退：取第一行非空非标题文字
    const lines = content.split('\n')
    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('---')) {
        return trimmed.slice(0, 200)
      }
    }

    return 'No description'
  }

  /** 从 frontmatter 解析 tools 字段(技能讲授的工具名,用于按 agent 工具集过滤注入)。
   *  支持两种写法: tools: [eaa_add_event, eaa_revert_event] 或
   *  tools:\n  - eaa_add_event\n  - eaa_revert_event */
  private extractTools(content: string): string[] | undefined {
    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!fmMatch) return undefined

    const fm = fmMatch[1] ?? ''
    const inline = fm.match(/tools:\s*\[([^\]]*)\]/)
    if (inline) {
      const items = inline[1]?.split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      const list = (items ?? []).filter(Boolean)
      return list.length > 0 ? list : undefined
    }
    const blockMatch = fm.match(/tools:\s*\n((?:\s+-\s+.+\n?)+)/)
    if (blockMatch) {
      const list = (blockMatch[1] ?? '')
        .split('\n')
        .map((l) =>
          l
            .trim()
            .replace(/^-\s+/, '')
            .trim()
            .replace(/^['"]|['"]$/g, ''),
        )
        .filter(Boolean)
      return list.length > 0 ? list : undefined
    }
    return undefined
  }
}

export const skillService = new SkillService()
