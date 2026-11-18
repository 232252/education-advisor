// =============================================================
// 成绩表解析 + 与花名册对号（纯函数，主进程 / 测试共用）
// 考号经常不等于学号：姓名唯一命中即可录入；对不上的行进 unmatched，禁止编学生。
// =============================================================

import { DEFAULT_SUBJECTS } from './academic-defaults'
import { DECIMAL_TEXT_RE } from './decimal-text'
import { ROSTER_HEADER_SCAN_ROWS, ROSTER_IDENTITY_ALIASES } from './roster-profile'
import { cellText, normalizeHeader } from './sheet-utils'

const NAME_ALIASES = new Set(ROSTER_IDENTITY_ALIASES.name.map(normalizeHeader))
const STUDENT_ID_ALIASES = new Set(ROSTER_IDENTITY_ALIASES.studentId.map(normalizeHeader))
const EXAM_NO_ALIASES = new Set(ROSTER_IDENTITY_ALIASES.examNumber.map(normalizeHeader))

const SKIP_SCORE_HEADERS =
  /^(总分|合计|总分成绩|总成绩|排名|班级排名|年级排名|名次|备注|说明|序号|编号|缺考)$/

const GENERIC_SCORE_HEADERS = new Set(
  ['分数', '成绩', '得分', 'score', 'grade'].map(normalizeHeader),
)

const SUBJECT_INDEX = new Map<string, string>()
for (const s of DEFAULT_SUBJECTS) {
  SUBJECT_INDEX.set(normalizeHeader(s.id), s.id)
  SUBJECT_INDEX.set(normalizeHeader(s.name), s.id)
  SUBJECT_INDEX.set(normalizeHeader(`${s.name}成绩`), s.id)
  SUBJECT_INDEX.set(normalizeHeader(`${s.name}分数`), s.id)
  SUBJECT_INDEX.set(normalizeHeader(`${s.name}得分`), s.id)
}
SUBJECT_INDEX.set(normalizeHeader('外语'), 'english')
SUBJECT_INDEX.set(normalizeHeader('外语成绩'), 'english')

export interface GradeSheetHeader {
  rowIndex: number
  nameCol: number
  studentIdCol: number
  examNumberCol: number
  /** 科目列：subjectId → 列下标。genericScoreCol 单科分数列另存 */
  subjectCols: Record<string, number>
  genericScoreCol: number
}

export interface GradeSheetRow {
  row: number
  name: string
  studentNumber: string
  examNumber: string
  scores: Record<string, number | null>
}

export interface GradeRosterStudent {
  name: string
  studentNumber?: string
  examNumber?: string
}

export interface GradeMatchResult {
  row: number
  name: string
  examNumber: string
  studentNumber: string
  matchedName: string | null
  matchedBy: 'name' | 'student_number' | 'exam_number' | null
  scores: Record<string, number | null>
  warnings: string[]
  unmatchedReason?: string
}

function isNameHeader(n: string): boolean {
  if (NAME_ALIASES.has(n)) return true
  return (n.endsWith('姓名') || n === '名字') && !/家长|父亲|母亲|监护人|妈妈|爸爸/.test(n)
}

function isStudentIdHeader(n: string): boolean {
  if (STUDENT_ID_ALIASES.has(n)) return true
  return (n.includes('学号') || n.includes('学籍')) && !n.includes('考号')
}

function isExamNoHeader(n: string): boolean {
  if (EXAM_NO_ALIASES.has(n)) return true
  return n.includes('考号') || n.includes('准考证')
}

function subjectIdForHeader(raw: unknown): string | null {
  const n = normalizeHeader(raw)
  if (!n || SKIP_SCORE_HEADERS.test(n)) return null
  return SUBJECT_INDEX.get(n) ?? null
}

function isGenericScoreHeader(raw: unknown): boolean {
  return GENERIC_SCORE_HEADERS.has(normalizeHeader(raw))
}

/** 该行是否像成绩表头：有姓名列，且有科目列或「分数/成绩」列 */
export function resolveGradeSheetHeaders(
  headerRow: unknown[],
): Omit<GradeSheetHeader, 'rowIndex'> | null {
  let nameCol = -1
  let studentIdCol = -1
  let examNumberCol = -1
  let genericScoreCol = -1
  const subjectCols: Record<string, number> = {}

  headerRow.forEach((cell, col) => {
    const n = normalizeHeader(cell)
    if (!n) return
    if (nameCol === -1 && isNameHeader(n)) {
      nameCol = col
      return
    }
    if (studentIdCol === -1 && isStudentIdHeader(n)) {
      studentIdCol = col
      return
    }
    if (examNumberCol === -1 && isExamNoHeader(n)) {
      examNumberCol = col
      return
    }
    const sid = subjectIdForHeader(cell)
    if (sid && subjectCols[sid] === undefined) {
      subjectCols[sid] = col
      return
    }
    if (genericScoreCol === -1 && isGenericScoreHeader(cell)) {
      genericScoreCol = col
    }
  })

  if (nameCol === -1) return null
  if (Object.keys(subjectCols).length === 0 && genericScoreCol === -1) return null
  return { nameCol, studentIdCol, examNumberCol, subjectCols, genericScoreCol }
}

export function findGradeSheetHeaderRow(
  matrix: unknown[][],
  scanRows = ROSTER_HEADER_SCAN_ROWS,
): GradeSheetHeader | null {
  const limit = Math.min(matrix.length, scanRows)
  for (let i = 0; i < limit; i++) {
    const resolved = resolveGradeSheetHeaders(matrix[i] ?? [])
    if (resolved) return { rowIndex: i, ...resolved }
  }
  return null
}

/** 十进制分数文本（可带正负号/小数/千分位）；0x10、1e3 等不是分数。
 * batch113: 收口 shared/decimal-text 单一来源(与出勤率校验同口径)。 */
const DECIMAL_SCORE_RE = DECIMAL_TEXT_RE

function parseScoreCell(raw: unknown): number | null | undefined {
  if (raw === null || raw === undefined) return null
  const t = String(raw).trim()
  if (!t || t === '-' || t === '/' || t === '—' || /^(缺|缺考|请假|免考)$/.test(t)) return null
  // Number() 会把 '0x10'→16、'1e3'→1000 静默当分数入库；只认十进制文本
  if (!DECIMAL_SCORE_RE.test(t)) return undefined
  const n = Number(t.replace(/,/g, ''))
  if (!Number.isFinite(n)) return undefined
  return n
}

export interface ParseGradeSheetOptions {
  /** 表头只有「分数」没有科目名时，用这个科目 ID */
  genericSubjectId?: string
}

export function parseGradeSheetMatrix(
  matrix: unknown[][],
  options: ParseGradeSheetOptions = {},
): { header: GradeSheetHeader; rows: GradeSheetRow[]; errors: string[] } {
  const header = findGradeSheetHeaderRow(matrix)
  if (!header) {
    throw new Error(
      '未找到成绩表头（需要「姓名」列，以及语文/数学等科目列或「分数/成绩」列）。' +
        '禁止把成绩表当花名册导入，也禁止从对话抄姓名编成绩。',
    )
  }
  const errors: string[] = []
  const subjectEntries = Object.entries(header.subjectCols)
  if (subjectEntries.length === 0) {
    if (!options.genericSubjectId) {
      throw new Error(
        '成绩表只有「分数/成绩」列、没有语文/数学等科目名。请在 eaa_import_grades 传入 subject_id（如 math）。',
      )
    }
  }

  const rows: GradeSheetRow[] = []
  for (let i = header.rowIndex + 1; i < matrix.length; i++) {
    const cells = matrix[i] ?? []
    const excelRow = i + 1
    const name = cellText(cells, header.nameCol)
    const studentNumber = cellText(cells, header.studentIdCol)
    const examNumber = cellText(cells, header.examNumberCol)
    const allEmpty = cells.every((c) => c === null || c === undefined || String(c).trim() === '')
    if (allEmpty) continue
    if (!name && !studentNumber && !examNumber) {
      errors.push(`第${excelRow}行：缺姓名且无学号/考号，已跳过`)
      continue
    }
    if (!name) {
      errors.push(`第${excelRow}行：无姓名，将尝试用学号/考号对花名册（对不上则跳过，不新建学生）`)
    }
    const scores: Record<string, number | null> = {}
    for (const [sid, col] of subjectEntries) {
      const parsed = parseScoreCell(cells[col])
      if (parsed === undefined) {
        errors.push(`第${excelRow}行 ${name}：科目 ${sid} 不是数字，已跳过该科`)
        continue
      }
      scores[sid] = parsed
    }
    if (subjectEntries.length === 0 && header.genericScoreCol >= 0 && options.genericSubjectId) {
      const parsed = parseScoreCell(cells[header.genericScoreCol])
      if (parsed === undefined) {
        errors.push(`第${excelRow}行 ${name}：分数不是数字，已跳过`)
        continue
      }
      scores[options.genericSubjectId] = parsed
    }
    if (Object.keys(scores).length === 0) {
      errors.push(`第${excelRow}行 ${name}：没有可导入的分数`)
      continue
    }
    rows.push({ row: excelRow, name, studentNumber, examNumber, scores })
  }
  return { header, rows, errors }
}

function compactId(raw: string): string {
  // batch119: Excel 数字单元格/CSV 把考号 7 格式化成 '7.0' — 剥「整数+.0+」
  // 尾缀还原整数(全局去点会把 7.0 拼成 70 误命中他人,小数考号非整数形态
  // 不剥,保持原样交 unmatched 人工核对)。
  const trimmed = raw.trim().replace(/\.0+$/, '')
  const t = trimmed.replace(/\s+/g, '').toLowerCase()
  // batch69: 纯数字编号去前导零(01≡1) — 与 grading-helpers
  // normalizeNumberForMatch 同口径(2026-09-13 实测事故确立)。
  // Excel 数字单元格考号 1 对档案学号 '01' 原先 unmatched。
  // 非纯数字别名(如 entity_id)不去零,防 ent_xxx01 误命中。
  if (/^\d+$/.test(t)) return t.replace(/^0+(?=\d)/, '')
  return t
}

/**
 * 成绩行对花名册：姓名唯一命中优先（即使考号≠学号）；
 * 否则学号、再否则考号（对花名册学号或考号）。对不上 → unmatched，不编学生。
 */
export function matchGradeRowsToRoster(
  rows: GradeSheetRow[],
  roster: GradeRosterStudent[],
): { matched: GradeMatchResult[]; unmatched: GradeMatchResult[] } {
  const byName = new Map<string, GradeRosterStudent[]>()
  const byStudentNo = new Map<string, GradeRosterStudent[]>()
  const byExamNo = new Map<string, GradeRosterStudent[]>()
  for (const s of roster) {
    const nameKey = s.name.trim()
    if (nameKey) {
      const list = byName.get(nameKey) ?? []
      list.push(s)
      byName.set(nameKey, list)
    }
    const sn = compactId(s.studentNumber ?? '')
    if (sn) {
      const list = byStudentNo.get(sn) ?? []
      list.push(s)
      byStudentNo.set(sn, list)
    }
    const en = compactId(s.examNumber ?? '')
    if (en) {
      const list = byExamNo.get(en) ?? []
      list.push(s)
      byExamNo.set(en, list)
    }
  }

  const unique = (list: GradeRosterStudent[] | undefined): GradeRosterStudent | null =>
    list && list.length === 1 ? (list[0] ?? null) : null

  const matched: GradeMatchResult[] = []
  const unmatched: GradeMatchResult[] = []

  for (const row of rows) {
    const warnings: string[] = []
    let hit: GradeRosterStudent | null = unique(byName.get(row.name.trim()))
    let matchedBy: GradeMatchResult['matchedBy'] = hit ? 'name' : null

    // batch124: 学号列非空即终止 — 歧义(≥2候选)时不得再跨列回退考号,
    // 否则考号唯一命中另一学生即把分数静默记给第三人(batch76 考号列
    // 对称问题的学号侧漏网)。仅学号列空/无候选才继续考号列。
    let studentNoAmbiguous = false
    if (!hit && row.studentNumber) {
      const snCandidates = byStudentNo.get(compactId(row.studentNumber))
      if (snCandidates && snCandidates.length > 0) {
        hit = unique(snCandidates)
        if (!hit) studentNoAmbiguous = true
      }
      if (hit) matchedBy = 'student_number'
    }
    if (!hit && !studentNoAmbiguous && row.examNumber) {
      const examKey = compactId(row.examNumber)
      // batch76: 考号列非空即终止 — 歧义(≥2候选)时 unique 返回 null,
      // 不得再 ?? 回退学号列把分数静默记给第三人;仅考号列空才跨列回退。
      const examCandidates = byExamNo.get(examKey)
      if (examCandidates && examCandidates.length > 0) {
        hit = unique(examCandidates)
      } else {
        hit = unique(byStudentNo.get(examKey))
      }
      if (hit) matchedBy = 'exam_number'
    }

    if (hit && row.examNumber) {
      const examKey = compactId(row.examNumber)
      const rosterNos = [
        compactId(hit.studentNumber ?? ''),
        compactId(hit.examNumber ?? ''),
      ].filter((x) => x.length > 0)
      if (rosterNos.length > 0 && !rosterNos.includes(examKey)) {
        warnings.push(
          `考号 ${row.examNumber} 与档案学号/考号不一致（已按${matchedBy === 'name' ? '姓名' : '编号'}匹配，未新建学生）`,
        )
      }
    }
    // batch84: 学号冲突对称告警 — 粘贴错位常见「姓名=甲、学号=乙的学号」,
    // 原零告警按姓名写入,分数可能记错人且教师无提示。学号指向他人或
    // 与档案不一致时告警(仍按既有匹配结果,不改变对号行为)。
    if (hit && row.studentNumber && matchedBy !== 'student_number') {
      const snKey = compactId(row.studentNumber)
      const rosterNos = [
        compactId(hit.studentNumber ?? ''),
        compactId(hit.examNumber ?? ''),
      ].filter((x) => x.length > 0)
      if (rosterNos.length > 0 && !rosterNos.includes(snKey)) {
        const owner = unique(byStudentNo.get(snKey))
        const ownerHint = owner && owner.name !== hit.name ? `（属于 ${owner.name}）` : ''
        warnings.push(
          `学号 ${row.studentNumber} 与档案不一致${ownerHint}（已按${matchedBy === 'name' ? '姓名' : '编号'}匹配，请核对是否记错学生）`,
        )
      }
    }

    const result: GradeMatchResult = {
      row: row.row,
      name: row.name,
      examNumber: row.examNumber,
      studentNumber: row.studentNumber,
      matchedName: hit?.name ?? null,
      matchedBy,
      scores: row.scores,
      warnings,
      unmatchedReason: hit
        ? undefined
        : row.name
          ? '花名册无此姓名，且学号/考号对不上。禁止新建学生，请教师核对该行。'
          : '缺姓名且编号对不上',
    }
    if (hit) matched.push(result)
    else unmatched.push(result)
  }
  return { matched, unmatched }
}
