// =============================================================
// 班级编号生成 — 渲染端表单与 Agent 建班工具共用
//
// 规则：年级数字-班号，如 七年级 + 3班 → G7-3；高一 + 4班 → G10-4。
// 高中/初中别名必须先于「一/二/三」匹配，否则「高一」「初一」会被当成一年级。
// =============================================================

/** 年级文本 → 年级数字（七年级 → 7，高一 → 10），无法识别返回 null */
export function gradeToNumber(grade: string): string | null {
  if (!grade) return null
  // batch142: 学段前缀+入学年份先排除 — 「高2024级5班」被 /高\s*2/ 抢先
  // 判成高二(11),G11-5 与真实高二5班撞唯一键;「初2024级3班」同理判初二。
  // batch118 的年份守卫排在别名之后永不可达,须前置于全部别名。
  if (/(?:高|初)\s*中?\s*\d{2,}\s*[级届]/.test(grade)) return null
  // 高中先匹配：高一/高二/高三 含「一/二/三」，不能走下面的小学/初中表
  if (grade.includes('高三') || /高\s*3/.test(grade)) return '12'
  if (grade.includes('高二') || /高\s*2/.test(grade)) return '11'
  if (grade.includes('高一') || /高\s*1/.test(grade)) return '10'
  // batch125: 高四(复读班)无标准年级映射 — 原落 cnMap 命中「四」→4,
  // G4-3 与真实四年级3班撞唯一键(batch90/98 同型)。返回 null 交人工。
  // batch128: 「高中四年级/高中4年级」同口径 — 简写守卫拦不住全称,
  // 原落汉字锚定/数字兜底→4 撞键。
  if (/高\s*(?:中\s*)?[四4]/.test(grade)) return null
  // batch98: 高中全称「高中一年级/高中1年级」— 简写别名拦不住,落入下方
  // 汉字锚定会判成小学 1/2/3,G1-3 与真实一年级3班撞 class_id 唯一键。
  const seniorFull = grade.match(/高\s*中\s*([一二三123])/)
  if (seniorFull) {
    const ch = seniorFull[1] as string
    return String(10 + ('一二三'.indexOf(ch) >= 0 ? '一二三'.indexOf(ch) : Number(ch) - 1))
  }
  // 初中别名同理先匹配：初一/初二/初三（含「初中二年级」「初 2」）不能掉进小学表，
  // 否则「初一」会被当成一年级，班级编号与小学撞车（G1-3）
  // batch71: 五四学制初四=九年级(先于 cnMap,否则「四」→4 撞小学 G4)
  if (/初\s*中?\s*[四4]/.test(grade)) return '9'
  if (/初\s*中?\s*[三3]/.test(grade)) return '9'
  if (/初\s*中?\s*[二2]/.test(grade)) return '8'
  if (/初\s*中?\s*[一1]/.test(grade)) return '7'
  const cnMap = ['一', '二', '三', '四', '五', '六', '七', '八', '九']
  // batch90: 汉字年级锚定 — 下面的 cnMap 全串 includes 按「一→九」顺序扫描,
  // 会被班号里的汉字抢先命中: "五年级三班" 先中「三」→ G3-3(应 G5-3),
  // 与真实"三年级3班"(G3-3)撞唯一键(class_id 是班级主键),建班冲突或
  // 两班学生/成绩/名单互相串显。含「X年级」字样时以年级为准。
  // batch133: 锚定支持复合汉字数字 — 原单字捕获 '十二年级' 命中内部
  // 「二年级」→2,G2-3 与真实二年级3班撞唯一键(batch90 撞键族)。
  const cnGrade = grade.match(/([一二三四五六七八九十]+)\s*年\s*级/)
  if (cnGrade) {
    const token = cnGrade[1] as string
    if (token === '十') return '10'
    const tenIdx = token.indexOf('十')
    if (tenIdx >= 0) {
      const before = token.slice(0, tenIdx)
      const after = token.slice(tenIdx + 1)
      const tens = before.length === 0 ? 1 : cnMap.indexOf(before) + 1
      const ones = after.length === 0 ? 0 : cnMap.indexOf(after) + 1
      if (tens > 0 && ones >= 0 && after.length <= 1) return String(tens * 10 + ones)
      return null // 无法可靠解析交人工
    }
    const idx = cnMap.indexOf(token)
    if (idx >= 0) return String(idx + 1)
  }
  // batch122: 纯班号标签先排除 — 「十二班」「三班」整体是班号不是年级,
  // 原 cnMap 扫描命中「二」→2 产出 G2-12 撞真实低年级唯一键。
  // 带年级前缀(高一十二班/四年级三班)不受影响,走上方锚定/别名。
  if (/^[一二三四五六七八九十\d]+\s*班$/.test(grade.trim())) return null
  // batch134: 学段前缀+纯班号 — 「高中十二班/初中三班」无年级信息,
  // 原落 cnMap 命中「二/三」→G2-12/G3-3 撞真实低年级唯一键
  // (batch78 确认大校 11-20 班真实存在)。带年级词的已在上方匹配。
  if (/^(?:高中|初中|小学)\s*[一二三四五六七八九十\d]+\s*班$/.test(grade.trim())) return null
  for (let i = 0; i < cnMap.length; i++) {
    if (grade.includes(cnMap[i])) return String(i + 1)
  }
  // 「3班」是班号不是年级；纯数字或「7年级」/「Grade 8」才当年级
  if (/^\d+\s*班/.test(grade.trim())) return null
  // 防呆: 「2024级3班」的 2024 是入学年份不是年级,含「级」的年份标签
  // 不得取首个 \d+ 当年级(否则产出 G2024-2024)。无法可靠推断 → null 交人工。
  // batch118: 「届」同「级」— 2024届3班原落 \d+ 兜底取 2024 → G2024-3 撞唯一键
  if (/\d+\s*[级届]/.test(grade)) return null
  const m = grade.match(/\d+/)
  return m ? m[0] : null
}

/** 全角数字→半角;汉字数字→阿拉伯仅限括号内或紧邻「班」(防误伤年级「高一」) */
function normalizeClassNoChars(s: string): string {
  const fullwidth = s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  const cnDigits: Record<string, string> = {
    一: '1',
    二: '2',
    三: '3',
    四: '4',
    五: '5',
    六: '6',
    七: '7',
    八: '8',
    九: '9',
    十: '10',
  }
  const cnToNum = (c: string) => cnDigits[c] ?? c
  // batch78: 复合汉字数字按位值解析 — 原逐字映射(十→'10',二→'2')使
  // "十二班"→"102班"、"二十班"→"210",大校 11–20 班错标且撞唯一键。
  // 规则: 十X=10+X、X十=X*10、X十Y=X*10+Y、单字=X;非汉字数字原样保留。
  const cnCompoundToNum = (inner: string): string => {
    const chars = [...inner]
    if (!chars.every((c) => cnDigits[c] !== undefined)) {
      return chars.map(cnToNum).join('')
    }
    const shiIdx = chars.indexOf('十')
    if (shiIdx === -1) {
      // 无「十」: 单字直接取值;多字无十(如「二三」)非合法数,逐字保留原行为
      if (chars.length === 1) return cnDigits[chars[0]] ?? chars[0]
      return chars.map(cnToNum).join('')
    }
    const before = chars.slice(0, shiIdx)
    const after = chars.slice(shiIdx + 1)
    const tens = before.length === 0 ? 1 : Number(cnDigits[before[0]] ?? 0)
    const ones = after.length === 0 ? 0 : Number(cnDigits[after[0]] ?? 0)
    if (!Number.isFinite(tens) || !Number.isFinite(ones)) {
      return chars.map(cnToNum).join('')
    }
    return String(tens * 10 + ones)
  }
  // 括号内汉字数字:高一（二）班 → 高一（2）班、高一（十二）班 → 高一（12）班
  let out = fullwidth.replace(/[（(]([一二三四五六七八九十]+)[)）]/g, (_m, inner: string) => {
    return `(${cnCompoundToNum(inner)})`
  })
  // 紧邻「班」的汉字数字:高二班 → 高2班、十二班 → 12班(年级「高一」不紧邻班,不受影响)
  out = out.replace(/([一二三四五六七八九十]+)\s*班/g, (_m, inner: string) => {
    return `${cnCompoundToNum(inner)}班`
  })
  return out
}

/** 从班级名称里提取班号（如 "3班" / "高一4班" → "4"），无数字返回 null */
export function classNoFromName(name: string): string | null {
  // batch71: 括号/全角/汉字班号归一 — 高一(2)班/高一（２）班/高一（二）班
  // 原 (\d+)\s*班 被 ) 阻断或全角不匹配 → fallback 取年级/年份数字。
  const normalized = normalizeClassNoChars(name)
  // 防呆: 优先取「班」前的数字(允许闭合括号) — 「2024级3班」取 3 而非 2024。
  const beforeBan = normalized.match(/(\d+)\s*[)）]?\s*班/)
  if (beforeBan) return beforeBan[1]
  const m = normalized.match(/\d+/)
  return m ? m[0] : null
}

/**
 * 自动计算班级编号：年级数字-班号。
 * 年级为空时也会从 name 里推断（如 name="高一4班" → G10-4）。
 */
export function computeAutoClassId(grade: string, name: string): string | null {
  const g = gradeToNumber(grade) || gradeToNumber(name)
  const n = classNoFromName(name)
  if (g && n) return `G${g}-${n}`
  return null
}

export interface InferredClass {
  /** 显示名，如 高一4班 */
  name: string
  /** 年级，如 高一 */
  grade: string
  /** 班级编号，如 G10-4 */
  class_id: string
}

/**
 * 从花名册标题/班级名推断班级。
 * 支持「高一4班」「九年级3班」「九龙高级中学高一4班」。
 */
export function inferClassFromLabel(text: string): InferredClass | null {
  const t = String(text ?? '').trim()
  if (!t) return null

  const senior = t.match(/高([一二三])\s*[（(]?\s*(\d+)\s*[)）]?\s*班/)
  if (senior) {
    const grade = `高${senior[1]}`
    const name = `高${senior[1]}${senior[2]}班`
    const class_id = computeAutoClassId(grade, `${senior[2]}班`)
    return class_id ? { name, grade, class_id } : null
  }

  const junior = t.match(/([七八九])年级\s*[（(]?\s*(\d+)\s*[)）]?\s*班/)
  if (junior) {
    const grade = `${junior[1]}年级`
    const name = `${grade}${junior[2]}班`
    const class_id = computeAutoClassId(grade, `${junior[2]}班`)
    return class_id ? { name, grade, class_id } : null
  }

  const class_id = computeAutoClassId('', t)
  if (!class_id) return null
  return { name: t, grade: '', class_id }
}
