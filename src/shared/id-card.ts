// =============================================================
// 中国居民身份证号解析（15/18 位）
// 档案导入与档案页共用：校验 → 规范化 → 出生日期 / 性别
// =============================================================

export interface ParsedChineseIdCard {
  /** 18 位大写校验码；15 位旧证保留原 15 位 */
  idCard: string
  /** YYYY-MM-DD */
  birthDate: string
  gender: '男' | '女'
}

const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2] as const
const CHECK = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'] as const

/** 全角数字 → 半角；去空白、引号、尾部 X 统一大写 */
export function normalizeIdCard(raw: string): string {
  const half = raw.replace(/[\uFF10-\uFF19]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 0x30),
  )
  // batch118: 全角字母 Ｘ/ｘ 同样转半角 — 输入法全角尾码不转则合法 18 位证
  // 被校验拒绝,档案性别/生日静默不回填。
  const asciiX = half.replace(/[\uFF38\uFF58]/g, 'X')
  return asciiX.replace(/[\s'"‘’“”]/g, '').replace(/x$/i, 'X')
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}

function checksum18(body17: string): string {
  let sum = 0
  for (let i = 0; i < 17; i++) {
    sum += Number(body17[i]) * WEIGHTS[i]
  }
  return CHECK[sum % 11]
}

function centuryForTwoDigitYear(yy: number): number {
  const nowYy = new Date().getFullYear() % 100
  return yy > nowYy ? 1900 + yy : 2000 + yy
}

/** Excel 把 18 位身份证存成数字时会变成科学计数法，精度已丢失，不能当身份证用 */
export function isCorruptedIdCardCell(raw: string): boolean {
  return /^[+-]?\d+(\.\d+)?e[+-]?\d+$/i.test(raw.trim())
}

/**
 * 解析中国居民身份证。非法 / 校验失败 / 科学计数法单元格返回 null。
 * 18 位必须通过 GB 11643 校验码；15 位旧证只校验日期与性别位。
 */
export function parseChineseIdCard(raw: unknown): ParsedChineseIdCard | null {
  if (raw === null || raw === undefined) return null
  // 防呆: 18 位身份证超出 Number.MAX_SAFE_INTEGER,Excel 存成数字精度已丢失,
  // String() 后可能恰好凑出"合法"校验码(如虚构证 990000200801011232 → …1200)。
  // 非安全整数 number 输入一律拒绝;字符串形式不受影响。
  if (typeof raw === 'number' && !Number.isSafeInteger(raw)) return null
  const text = String(raw)
  if (!text.trim() || isCorruptedIdCardCell(text)) return null
  const id = normalizeIdCard(text)
  if (id.length === 18) {
    if (!/^\d{17}[\dX]$/.test(id)) return null
    if (checksum18(id.slice(0, 17)) !== id[17]) return null
    const year = Number(id.slice(6, 10))
    const month = Number(id.slice(10, 12))
    const day = Number(id.slice(12, 14))
    if (!isValidYmd(year, month, day)) return null
    const gender: '男' | '女' = Number(id[16]) % 2 === 1 ? '男' : '女'
    return {
      idCard: id,
      birthDate: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      gender,
    }
  }
  if (id.length === 15) {
    if (!/^\d{15}$/.test(id)) return null
    const year = centuryForTwoDigitYear(Number(id.slice(6, 8)))
    const month = Number(id.slice(8, 10))
    const day = Number(id.slice(10, 12))
    if (!isValidYmd(year, month, day)) return null
    const gender: '男' | '女' = Number(id[14]) % 2 === 1 ? '男' : '女'
    return {
      idCard: id,
      birthDate: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      gender,
    }
  }
  return null
}

/** 身份证脱敏：标准 15/18 位保留前 4 后 3;短值按比例收敛(batch101) */
export function maskIdCard(id?: string): string {
  if (!id) return ''
  const n = normalizeIdCard(id)
  // 极短值(≤4)无法有意义脱敏,原样返回优于伪掩码(与 maskPhone 同口径)
  if (n.length <= 4) return n
  // batch101: 非标准长度按长度比例收敛可见位 — 原固定前4后3对 8 位值
  // 仅 1 星暴露 7/8(profile 可存任意字符串证件号,打印/预览泄露)。
  // 15/18 位标准口径不变(前4后3);更短值可见位 ≤ floor(len/3)。
  if (n.length !== 15 && n.length !== 18) {
    const visible = Math.max(1, Math.floor(n.length / 3))
    const head = Math.ceil(visible / 2)
    const tail = visible - head
    const stars = n.length - visible
    return `${n.slice(0, head)}${'*'.repeat(stars)}${tail > 0 ? n.slice(-tail) : ''}`
  }
  return `${n.slice(0, 4)}${'*'.repeat(n.length - 7)}${n.slice(-3)}`
}

/** 手机号脱敏：保留前 3 后 4 */
export function maskPhone(phone?: string): string {
  if (!phone) return ''
  const digits = phone.replace(/\D/g, '')
  // 防呆: 无数字(如「暂无」)原样返回,不产出伪掩码
  if (digits.length === 0) return phone
  // 极短号(≤4 位分机号)无法有意义脱敏,原样返回优于伪掩码
  if (digits.length <= 4) return phone
  // batch90: 11 位及以上保持既有「前3后4」;更短号码按长度比例收敛可见位。
  // 原实现对 7–10 位号码固定前3后4 → 7 位座机 8765432 变 876****5432,
  // 实际暴露全部 7 位;带区号 010-8765432(10 位)暴露 7/10 位。
  // 消费点是打印报告家长电话与导入预览,纸质件流转范围不可控,脱敏形同虚设。
  const head = digits.length >= 11 ? 3 : Math.floor(digits.length / 3)
  const tail = digits.length >= 11 ? 4 : Math.max(1, Math.floor(digits.length / 4))
  // 首尾相接(极短号)时掩码无意义,原样返回不伪造脱敏假象
  if (head + tail >= digits.length) return phone
  return `${digits.slice(0, head)}****${digits.slice(digits.length - tail)}`
}
