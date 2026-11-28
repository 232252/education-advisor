// =============================================================
// Academic Service — 学业数据存储 (科目/考试/成绩)
// 存储于 eaa-data/academics/
//   - config.json         科目定义 + 考试类型
//   - exams.json          考试定义 (ExamDef[])
//   - grades/{name}.json  按学生分文件的成绩记录
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_EXAM_TYPES, DEFAULT_SUBJECTS } from '@shared/academic-defaults'
import { applyAutoClassRanks } from '@shared/class-rank'
import type { AcademicConfig, ExamDef, GradeRecord } from '@shared/types'
import { atomicWrite } from '../utils/atomic-write'
import { log } from '../utils/logger'
import { emitAcademicGradesSynced } from './academic-events'
import { getAppPaths } from './paths'

const DEFAULT_CONFIG: AcademicConfig = {
  subjects: DEFAULT_SUBJECTS,
  defaultExamTypes: DEFAULT_EXAM_TYPES,
}

class AcademicService {
  private baseDir: string
  private configPath: string
  private examsPath: string
  private gradesDir: string
  /**
   * 按学生串行化的写操作队列(防止并发 setGrade lost update)。
   * 同一学生的读-改-写串行执行;不同学生不互斥(各自独立队列)。
   */
  private gradeWriteQueues: Map<string, Promise<unknown>> = new Map()
  /**
   * 考试文件(exams.json)读-改-写串行队列:并发 createExam/deleteExam
   * 读到同一数组后写整体覆盖会丢考试,atomicWrite 仅保单次写原子无互斥。
   */
  private examWriteQueue: Promise<unknown> = Promise.resolve()

  constructor() {
    // R2-17: 统一经 path-resolver(此前硬编码 userData/eaa-data/academics,
    // 与 EAA 桥的 dev 重定向分叉 → 数据双份、备份打包旧副本)
    this.baseDir = getAppPaths().academicsDir
    this.configPath = path.join(this.baseDir, 'config.json')
    this.examsPath = path.join(this.baseDir, 'exams.json')
    this.gradesDir = path.join(this.baseDir, 'grades')
    // 不在构造函数中创建目录,延迟到首次写入
  }

  /** 防止路径遍历攻击 + 非法字符 */
  private safeName(name: string): string {
    return name.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_')
  }

  /** 延迟创建目录(仅在写入前调用) */
  private async ensureDir(): Promise<void> {
    try {
      await fsp.mkdir(this.baseDir, { recursive: true })
      await fsp.mkdir(this.gradesDir, { recursive: true })
    } catch {
      /* ignore */
    }
  }

  private gradePath(studentName: string): string {
    return path.join(this.gradesDir, `${this.safeName(studentName)}.json`)
  }

  // ===== Config =====

  /** 读取学业配置(文件不存在时返回默认配置) */
  async getConfig(): Promise<AcademicConfig> {
    let content: string
    try {
      content = await fsp.readFile(this.configPath, 'utf-8')
    } catch (err) {
      // batch105: 缺文件=合法初始态回退默认;其他读错误不得静默回退 —
      // 自定义满分损坏后按默认 150 校验会放行越界分(与 listExams 同口径)。
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return DEFAULT_CONFIG
      throw new Error(`读取学业配置失败,已中止以防按默认满分误校验: ${this.configPath}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(content)
    } catch {
      throw new Error(`学业配置损坏(非合法 JSON),已中止: ${this.configPath}`)
    }
    // batch105: 合法 JSON 但缺 subjects 数组 → 下游 subjects.map 崩 TypeError
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray((parsed as AcademicConfig).subjects)
    ) {
      throw new Error(`学业配置结构异常(缺 subjects 数组),已中止: ${this.configPath}`)
    }
    return parsed as AcademicConfig
  }

  // ===== Exams =====

  /** 列出考试(可选按学期过滤) */
  async listExams(semester?: string): Promise<ExamDef[]> {
    let content: string
    try {
      content = await fsp.readFile(this.examsPath, 'utf-8')
    } catch (err) {
      // 文件不存在=空列表(合法);其他读错误(占用/权限)不得当空数据,
      // 否则后续 createExam/deleteExam 会按空数组整体覆写清空既有考试
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error(`读取考试文件失败,已中止以防数据丢失: ${this.examsPath}`)
    }
    let exams: ExamDef[]
    try {
      exams = JSON.parse(content) as ExamDef[]
    } catch {
      throw new Error(`考试文件损坏(非合法 JSON),已中止以防覆写清空: ${this.examsPath}`)
    }
    if (!Array.isArray(exams)) {
      throw new Error(`考试文件结构异常(应为数组),已中止以防覆写清空: ${this.examsPath}`)
    }
    if (semester) {
      return exams.filter((e) => e.semester === semester)
    }
    return exams
  }

  /** 新建考试 */
  async createExam(exam: Omit<ExamDef, 'id' | 'createdAt'>): Promise<ExamDef> {
    return this.withExamLock(async () => {
      await this.ensureDir()
      const exams = await this.listExams()
      const id = `exam-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const createdAt = new Date().toISOString()
      const record: ExamDef = {
        id,
        name: exam.name,
        type: exam.type,
        date: exam.date,
        semester: exam.semester,
        scope: exam.scope,
        classId: exam.classId,
        className: exam.className,
        subjects: Array.isArray(exam.subjects) ? exam.subjects : [],
        createdAt,
      }
      exams.push(record)
      await atomicWrite(this.examsPath, JSON.stringify(exams, null, 2))
      log('info', 'academic', `exam created: ${id} (${record.name})`)
      return record
    })
  }

  /** 删除考试 — 同时级联删除该考试的所有成绩记录 */
  async deleteExam(examId: string): Promise<void> {
    // 考试文件读-改-写串行;级联成绩按学生纳入 withGradeLock,
    // 避免与 batchSetGrades 交错(级联绕过锁会复活已删成绩/抹掉新成绩)。
    return this.withExamLock(async () => {
      await this.ensureDir()
      // 1. 从 exams.json 移除考试
      const exams = await this.listExams()
      const next = exams.filter((e) => e.id !== examId)
      await atomicWrite(this.examsPath, JSON.stringify(next, null, 2))

      // 2. 级联删除所有学生文件中该考试的成绩
      let removedGrades = 0
      try {
        const files = await fsp.readdir(this.gradesDir)
        for (const file of files) {
          if (!file.endsWith('.json')) continue
          const studentName = file.replace(/\.json$/, '')
          const filePath = path.join(this.gradesDir, file)
          try {
            await this.withGradeLock(studentName, async () => {
              const content = await fsp.readFile(filePath, 'utf-8')
              const grades = JSON.parse(content) as GradeRecord[]
              const filtered = grades.filter((g) => g.examId !== examId)
              if (filtered.length !== grades.length) {
                removedGrades += grades.length - filtered.length
                if (filtered.length === 0) {
                  await fsp.unlink(filePath)
                } else {
                  await atomicWrite(filePath, JSON.stringify(filtered, null, 2))
                }
              }
            })
          } catch {
            // 跳过无法解析的文件
          }
        }
      } catch {
        // grades 目录不存在或读取失败,忽略
      }

      log('info', 'academic', `exam deleted: ${examId} (cascade removed ${removedGrades} grades)`)
    })
  }

  // ===== Grades =====

  /** 读取学生全部成绩记录 */
  async getGrades(studentName: string): Promise<GradeRecord[]> {
    const filePath = this.gradePath(studentName)
    let content: string
    try {
      content = await fsp.readFile(filePath, 'utf-8')
    } catch (err) {
      // 文件不存在=空成绩(合法);其他读错误不得当空数据,
      // 否则 batchSetGrades 会按空数组整体覆写丢掉其他科成绩
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error(`读取成绩文件失败,已中止以防数据丢失: ${filePath}`)
    }
    let grades: GradeRecord[]
    try {
      grades = JSON.parse(content) as GradeRecord[]
    } catch {
      throw new Error(`成绩文件损坏(非合法 JSON),已中止以防覆写清空: ${filePath}`)
    }
    if (!Array.isArray(grades)) {
      throw new Error(`成绩文件结构异常(应为数组),已中止以防覆写清空: ${filePath}`)
    }
    return grades
  }

  /** 写入学生全部成绩记录(内部) */
  private async writeGrades(studentName: string, grades: GradeRecord[]): Promise<void> {
    await this.ensureDir()
    await atomicWrite(this.gradePath(studentName), JSON.stringify(grades, null, 2))
  }

  /**
   * 按学生串行化执行"读-改-写"操作,防止并发 setGrade/batchSetGrades 的 lost update。
   * 不同学生不互斥(各自独立队列),同一学生串行(避免读-改-写竞态)。
   */
  private async withGradeLock<T>(studentName: string, fn: () => Promise<T>): Promise<T> {
    // batch66: 锁键用清洗名(与 gradePath 的文件名同口径) — 原用原始名,
    // "张/三"与"张\三"同落 张_三.json 却进两条独立队列,并发读改写互相覆盖。
    // deleteExam 级联已用文件名(清洗后)作键,此处统一后两侧真正互斥。
    const key = this.safeName(studentName)
    const prev = this.gradeWriteQueues.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    this.gradeWriteQueues.set(
      key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    )
    return run
  }

  /** 考试文件读-改-写全局串行(防并发 createExam/deleteExam 互相覆盖) */
  private withExamLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.examWriteQueue.then(fn, fn)
    this.examWriteQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** 批量设置成绩(按学生分组,每个学生文件只读写一次) */
  async batchSetGrades(records: Omit<GradeRecord, 'updatedAt'>[]): Promise<number> {
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error('batchSetGrades: records 必须是非空数组')
    }
    const exams = await this.listExams()
    const examMap = new Map(exams.map((e) => [e.id, e]))
    // 分数范围校验用: 科目 → fullMark 映射(调用方通常不传 fullMark)
    const config = await this.getConfig()
    const fullMarkBySubject = new Map(config.subjects.map((s) => [s.id, s.fullMark] as const))
    for (const [i, r] of records.entries()) {
      if (!r.examId || typeof r.examId !== 'string') {
        throw new Error(`batchSetGrades: records[${i}].examId 必须是非空字符串`)
      }
      if (!r.studentName || typeof r.studentName !== 'string') {
        throw new Error(`batchSetGrades: records[${i}].studentName 必须是非空字符串`)
      }
      // batch100: subjectId 必填 — subjects=[] 的考试跳过下方成员校验,
      // 直调方传 undefined 时记录丢科目字段落盘,统计/筛选/打印静默错乱。
      if (!r.subjectId || typeof r.subjectId !== 'string') {
        throw new Error(`batchSetGrades: records[${i}].subjectId 必须是非空字符串`)
      }
      if (r.score !== null && (typeof r.score !== 'number' || !Number.isFinite(r.score))) {
        throw new Error(`batchSetGrades: records[${i}].score 必须是有限数字或 null`)
      }
      // 显式 fullMark 必须是有限正数 — NaN 会让下方两道范围守卫
      // (fullMark>0 / fullMark<=0)全部跳过,负分得以入库
      if (
        r.fullMark !== undefined &&
        (typeof r.fullMark !== 'number' || !Number.isFinite(r.fullMark) || r.fullMark <= 0)
      ) {
        throw new Error(`batchSetGrades: records[${i}].fullMark 必须是有限正数`)
      }
      // classRank 非 undefined 时必须是正整数 — 单学生组保留手工排名,
      // NaN/负数/字符串会经 IPC(含 WebUI 网关)直达落盘污染排名统计
      if (
        r.classRank !== undefined &&
        (typeof r.classRank !== 'number' || !Number.isInteger(r.classRank) || r.classRank < 1)
      ) {
        throw new Error(`batchSetGrades: records[${i}].classRank 必须是正整数`)
      }
      // 同 setGrade: fullMark 缺失时从科目配置推导, 越界分数(如 9999)必须被拒
      if (r.score !== null) {
        const fullMark = r.fullMark ?? fullMarkBySubject.get(r.subjectId) ?? 0
        if (fullMark > 0 && (r.score < 0 || r.score > fullMark)) {
          throw new Error(
            `batchSetGrades: records[${i}].score ${r.score} 超出范围 [0, ${fullMark}]`,
          )
        }
        // 未知科目(满分推导为 0)跳过上限校验, 但负分在任何口径下都不合法
        if (fullMark <= 0 && r.score < 0) {
          throw new Error(`batchSetGrades: records[${i}].score ${r.score} 不能为负`)
        }
      }
      const exam = examMap.get(r.examId)
      if (!exam) {
        throw new Error(`batchSetGrades: records[${i}] 考试不存在: ${r.examId}`)
      }
      if (exam.subjects.length > 0 && !exam.subjects.includes(r.subjectId)) {
        throw new Error(`batchSetGrades: records[${i}] 科目 ${r.subjectId} 不属于考试 ${r.examId}`)
      }
    }

    // 落盘前回填推导的 fullMark: 调用方通常不传,校验虽用 config 推导,
    // 但写盘若不带 fullMark,读取端 meanPct 会把真实分数当缺考。
    // 同时按 (学生,考试,科目) 去重(末条生效): 重复行会让 count 虚高、
    // applyAutoClassRanks 把同一学生当多人致名次虚增。
    const deduped = new Map<string, Omit<GradeRecord, 'updatedAt'>>()
    for (const r of records) {
      const fullMark = r.fullMark ?? fullMarkBySubject.get(r.subjectId)
      const normalized = fullMark !== undefined ? { ...r, fullMark } : r
      deduped.set(`${r.studentName}\0${r.examId}\0${r.subjectId}`, normalized)
    }
    // batch86: 排名按「库内已有 + 本批覆盖」全集重算 —
    // 原 applyAutoClassRanks 只看本批:单生改分(本批 1 人)不重算,
    // 该生与全班排名全部陈旧;两人子集批按子集排 1/2 覆盖全班口径。
    // 排名规则单一来源仍是 shared/class-rank(competition 口径/缺考清排名/
    // 全集仅 1 人保留手工排名),此处只负责把库内记录并进同一口径。
    const incoming = [...deduped.values()]
    const byStudent = new Map<string, Omit<GradeRecord, 'updatedAt'>[]>()
    for (const r of incoming) {
      const arr = byStudent.get(r.studentName)
      if (arr) arr.push(r)
      else byStudent.set(r.studentName, [r])
    }
    const affectedGroups = new Set(incoming.map((r) => `${r.examId}\0${r.subjectId}`))
    // 组内其他学生(本批未提交但排名可能变化)的排名同步清单
    const rankSyncOnly = new Map<string, GradeRecord[]>()
    for (const key of affectedGroups) {
      const [examId, subjectId] = key.split('\0')
      const groupIncoming = incoming.filter((r) => r.examId === examId && r.subjectId === subjectId)
      const incomingNames = new Set(groupIncoming.map((r) => r.studentName))
      // 排名参考读取容错: getExamGrades 内部逐文件容错,但目录级读错误
      // 不应阻断写分(排名尽力而为;本批学生自身文件的损坏校验仍在锁内)。
      let stored: Record<string, GradeRecord[]>
      try {
        stored = await this.getExamGrades(examId, subjectId)
      } catch {
        stored = {}
      }
      const merged: Array<Omit<GradeRecord, 'updatedAt'>> = []
      for (const [name, recs] of Object.entries(stored)) {
        if (incomingNames.has(name)) continue // 本批记录以提交值为准
        for (const g of recs) {
          // 撞名清洗同落一文件:只取本人记录(batch66 口径)
          if (g.studentName === name) merged.push(g)
        }
      }
      merged.push(...groupIncoming)
      const ranked = applyAutoClassRanks(merged)
      for (const r of ranked) {
        if (incomingNames.has(r.studentName)) {
          // 回填重算后的排名到本批记录(缺考时 classRank 已被规则清除)
          const target = byStudent
            .get(r.studentName)
            ?.find((x) => x.examId === examId && x.subjectId === subjectId)
          if (target) {
            if (r.classRank === undefined) delete target.classRank
            else target.classRank = r.classRank
          }
        } else {
          const prev = stored[r.studentName]?.find(
            (g) => g.examId === examId && g.subjectId === subjectId,
          )
          if (prev && prev.classRank !== r.classRank) {
            const synced = { ...prev }
            if (r.classRank === undefined) delete synced.classRank
            else synced.classRank = r.classRank
            const arr = rankSyncOnly.get(r.studentName)
            if (arr) arr.push(synced)
            else rankSyncOnly.set(r.studentName, [synced])
          }
        }
      }
    }
    // 排名同步涉及的学生也纳入写盘集合(锁内合并,不动其他考试/科目)
    for (const name of rankSyncOnly.keys()) {
      if (!byStudent.has(name)) byStudent.set(name, [])
    }

    const now = new Date().toISOString()
    const counts = await Promise.all(
      Array.from(byStudent.entries()).map(([studentName, recs]) =>
        this.withGradeLock(studentName, async () => {
          const existing = await this.getGrades(studentName)
          let n = 0
          for (const r of recs) {
            // batch81: 匹配键含 studentName — safeName 把「阿依·古丽」「阿依 古丽」
            // 同洗落一文件,仅按 examId+subjectId 会让同科写入覆盖他人分数。
            const idx = existing.findIndex(
              (g) =>
                g.studentName === r.studentName &&
                g.examId === r.examId &&
                g.subjectId === r.subjectId,
            )
            const full: GradeRecord = { ...r, updatedAt: now }
            if (idx >= 0) {
              existing[idx] = full
            } else {
              existing.push(full)
            }
            n++
          }
          // batch86: 组内其他学生的排名同步 — 只改 classRank(+updatedAt),
          // 分数与其他字段保持原值;记录已不存在(并发删除)则跳过。
          let synced = false
          for (const s of rankSyncOnly.get(studentName) ?? []) {
            const idx = existing.findIndex(
              (g) =>
                g.studentName === s.studentName &&
                g.examId === s.examId &&
                g.subjectId === s.subjectId,
            )
            if (idx < 0) continue
            const next = { ...existing[idx], updatedAt: now }
            if (s.classRank === undefined) delete next.classRank
            else next.classRank = s.classRank
            existing[idx] = next
            synced = true
          }
          if (n > 0 || synced) {
            await this.writeGrades(studentName, existing)
          }
          return n
        }),
      ),
    )
    const count = counts.reduce((a, b) => a + b, 0)
    // 排名同步涉及但不在本批提交名单里的学生 → 通知缓存层失效
    emitAcademicGradesSynced([...rankSyncOnly.keys()])
    log('info', 'academic', `batch set grades: ${count} records across ${byStudent.size} students`)
    return count
  }

  /**
   * 删除一个学生在某场考试的成绩记录(清"幽灵成绩"用):
   * 幂等 — 无匹配记录返回 0 不报错;走与 batchSetGrades 相同的按生串行锁。
   * 记录清空后文件删除,与 deleteExam 级联口径一致。
   * batch84: opts.note 提供时只删该溯源(note)的记录 — 重发布对账不得
   * 连带删除教师同考试手工录入(手工 upsert 后 note 已被抹掉)。
   */
  async removeGrades(
    studentName: string,
    examId: string,
    opts?: { note?: string },
  ): Promise<number> {
    if (!studentName || typeof studentName !== 'string') {
      throw new Error('removeGrades: studentName 必须是非空字符串')
    }
    if (!examId || typeof examId !== 'string') {
      throw new Error('removeGrades: examId 必须是非空字符串')
    }
    if (opts?.note !== undefined && typeof opts.note !== 'string') {
      throw new Error('removeGrades: opts.note 必须是字符串')
    }
    return this.withGradeLock(studentName, async () => {
      const existing = await this.getGrades(studentName)
      // batch81: 过滤含 studentName — 清洗撞名同落一文件,仅按 examId 删
      // 会连带删掉撞名另一人的同考试记录。只删本人本次考试。
      const filtered = existing.filter(
        (g) =>
          !(
            g.studentName === studentName &&
            g.examId === examId &&
            (opts?.note === undefined || g.note === opts.note)
          ),
      )
      if (filtered.length === existing.length) return 0
      if (filtered.length === 0) {
        await fsp.rm(this.gradePath(studentName), { force: true })
      } else {
        await this.writeGrades(studentName, filtered)
      }
      const removed = existing.length - filtered.length
      log('info', 'academic', `grades removed: ${studentName} × ${examId} (${removed} records)`)
      // batch105: 删除后重算受影响组的排名(batch86 写分侧同型漏网) —
      // 删第1名后其余学生 classRank 仍 2/3,学业页/周报名次错。
      // 锁外按组重算:被删学生记录已不在库,getExamGrades 即删后全集。
      const affected = new Set(
        existing
          .filter(
            (g) =>
              g.studentName === studentName &&
              g.examId === examId &&
              (opts?.note === undefined || g.note === opts.note),
          )
          .map((g) => g.subjectId),
      )
      const syncedNames = new Set<string>()
      for (const subjectId of affected) {
        let stored: Record<string, GradeRecord[]>
        try {
          stored = await this.getExamGrades(examId, subjectId)
        } catch {
          continue // 排名尽力而为,不阻断删除
        }
        const merged: Array<Omit<GradeRecord, 'updatedAt'>> = []
        for (const [name, recs] of Object.entries(stored)) {
          for (const g of recs) {
            if (g.studentName === name) merged.push(g)
          }
        }
        const ranked = applyAutoClassRanks(merged)
        // batch142: 删至组内仅剩 1 名有分学生时,共享纯函数的单人组保留
        // 规则(保护单生保存的手工排名)会让幸存者带着陈旧名次(全班唯一
        // 有分学生显示第 2 名)。删除重算上下文里该名次是上一轮自动算出
        // 的,>1 必为陈旧 → 归位第 1;手工第 1 名不动。
        const scoredStudents = new Set(
          merged
            .filter((g) => g.score != null && Number.isFinite(g.score))
            .map((g) => g.studentName),
        )
        const soleSurvivor = scoredStudents.size === 1 ? [...scoredStudents][0] : null
        const now = new Date().toISOString()
        for (const r of ranked) {
          let nextRank = r.classRank
          if (
            soleSurvivor !== null &&
            r.studentName === soleSurvivor &&
            r.score != null &&
            Number.isFinite(r.score) &&
            nextRank !== undefined &&
            nextRank > 1
          ) {
            nextRank = 1
          }
          const prev = stored[r.studentName]?.find(
            (g) => g.examId === examId && g.subjectId === subjectId,
          )
          if (!prev || prev.classRank === nextRank) continue
          await this.withGradeLock(r.studentName, async () => {
            const recs = await this.getGrades(r.studentName)
            const idx = recs.findIndex(
              (g) =>
                g.studentName === r.studentName && g.examId === examId && g.subjectId === subjectId,
            )
            if (idx < 0) return
            const next = { ...recs[idx], updatedAt: now }
            if (nextRank === undefined) delete next.classRank
            else next.classRank = nextRank
            recs[idx] = next
            await this.writeGrades(r.studentName, recs)
          })
          syncedNames.add(r.studentName)
        }
      }
      if (syncedNames.size > 0) emitAcademicGradesSynced([...syncedNames])
      return removed
    })
  }

  /**
   * 读取一个班级(学生列表)在某场考试的成绩。
   * studentNames 由调用方(EAA CLI)解析 classId → 学生列表后传入。
   * examId 传空串表示不过滤考试(全部考试),供仪表盘「全部考试」口径使用。
   * 返回 Record<studentName, GradeRecord[]>。
   */
  async getClassGrades(
    studentNames: string[],
    examId: string,
    subjectId?: string,
  ): Promise<Record<string, GradeRecord[]>> {
    const result: Record<string, GradeRecord[]> = {}
    for (const name of studentNames) {
      let grades = await this.getGrades(name)
      // batch66: 按学生名过滤 — 清洗撞名(阿依·古丽/阿依 古丽)同落一文件,
      // 不过滤会把他人分数串显给查询者。
      grades = grades.filter((g) => g.studentName === name)
      if (examId) {
        grades = grades.filter((g) => g.examId === examId)
      }
      if (subjectId) {
        grades = grades.filter((g) => g.subjectId === subjectId)
      }
      result[name] = grades
    }
    return result
  }

  /**
   * 扫描 grades 目录,返回某场考试的全部已录入成绩(按学生分组)。
   * 与 getClassGrades 的区别:无需预知学生名单,有成绩记录的学生自然出现;
   * 供 eaa_exam_grades(AI 工具)全班查询使用。
   */
  async getExamGrades(examId: string, subjectId?: string): Promise<Record<string, GradeRecord[]>> {
    const result: Record<string, GradeRecord[]> = {}
    let files: string[]
    try {
      files = await fsp.readdir(this.gradesDir)
    } catch {
      return result
    }
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      try {
        const content = await fsp.readFile(path.join(this.gradesDir, file), 'utf-8')
        const grades = JSON.parse(content) as GradeRecord[]
        const matched = grades
          .filter((g) => g.examId === examId)
          .filter((g) => !subjectId || g.subjectId === subjectId)
        // batch66: 按学生名分组 — 清洗撞名同落一文件时,原把整文件记到
        // 首条学生名下,他人分数串显。逐条按各自 studentName 归组。
        for (const g of matched) {
          if (!g.studentName) continue
          const arr = result[g.studentName]
          if (arr) arr.push(g)
          else result[g.studentName] = [g]
        }
      } catch {
        // 跳过无法解析的文件(与 deleteExam 的容错口径一致)
      }
    }
    return result
  }
}

export const academicService = new AcademicService()
