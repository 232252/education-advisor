// =============================================================
// Cron 表达式校验纯函数
// 从 cron-service.ts 抽出,逻辑零修改(逐行对照搬迁)
// =============================================================

import { CRON_MACROS, validateCronExpression } from '@shared/cron-validate'
import cron from 'node-cron'
import { log } from '../../utils/logger'

/**
 * 判断 5 字段 cron 表达式是否"过于激进"(触发间隔 < minMinutes 分钟)。
 * 用于防止 bitable 同步等系统任务被配置成每秒/每分钟执行,导致 LLM/API 成本失控。
 *
 * 策略: 解析分钟字段,若为星号(每分钟)或"星号斜杠 N"步进(N < minMinutes)则判定为激进。
 * 仅做保守下限判断,不覆盖所有边界情况——足够拦截最常见的危险配置。
 */
export function isTooAggressiveCron(expr: string, minMinutes = 5): boolean {
  const fields = expr.trim().split(/\s+/)
  if (fields.length < 5) return false
  // batch114: 6 字段首段是秒 — 原恒取 fields[0] 当分钟,`0 * * * * *`(每秒)
  // 被读成分钟='0' 判安全原样注册。秒段非固定单值即亚分钟级触发,直接判激进;
  // 固定秒值再按真正的分钟段(fields[1])判定。
  let minuteField = fields[0]
  if (fields.length === 6) {
    const secondField = fields[0]
    if (!/^\d+$/.test(secondField)) return true
    minuteField = fields[1]
  }
  // batch132: 归一数字段前导零 — '00-59' 精确比较失配且单项无 / 不进
  // 展开分支,而 validateCronExpression(parseInt)/node-cron 均接受前导零,
  // 每分钟跑绕过成本护栏。仅剥数字 token 前导零,*/范围/步进结构不变。
  minuteField = minuteField.replace(/\d+/g, (d) => String(Number(d)))
  // `*` = 每分钟
  if (minuteField === '*') return true
  // `*/N` = 每 N 分钟;`0-59/N`(全范围步进)语义等价,同样拦截 —
  // 否则 `0-59/1` 绕过护栏每分钟跑,bitable 同步+LLM 成本失控。
  const stepMatch = minuteField.match(/^(?:\*|0-59)\/(\d+)$/)
  if (stepMatch) {
    const step = Number(stepMatch[1])
    if (!Number.isFinite(step) || step <= 0) return false
    if (step < minMinutes) return true
    // batch115: 跨小时回绕间隔 — */19 触发 0,19,38,57,57→次小时 0 仅 3 分钟,
    // 原只判 step 放行;60 的因子(5/10/15/30)回绕间隔=step 不受影响。
    const lastFire = Math.floor(59 / step) * step
    const wrapGap = 60 - lastFire
    return wrapGap < minMinutes
  }
  // batch48: 裸全范围 `0-59` 语义等价 `*`(每分钟),同样拦截
  if (minuteField === '0-59') return true
  // batch48: 纯数字列表按最小相邻间隔判定 — `0,1,2,…` 密集列表同样每分钟级
  // 触发,原护栏放行致成本失控;稀疏列表(如 0,15,30,45)不误伤。
  // batch78: 逐逗号项展开(范围/步进)统一判定 — 原要求每项纯数字,
  // `*/1,30`(含步进)与 `0,1-59`(含范围)混合列表绕过护栏每分钟跑。
  // 注意: 单项纯范围(0-30/5-59)放行为既定口径,不在此推翻(仅多项列表展开)。
  // batch114: 单项「范围+步进」(0-30/1)也展开判定 — 原两条路都不命中,
  // 每小时 0–30 分每分钟触发成本失控;含 '/' 的单项才展开,裸范围口径不变。
  const parts = minuteField.split(',')
  if (parts.length >= 2 || (parts.length === 1 && minuteField.includes('/'))) {
    const minutes = expandMinuteParts(parts)
    if (minutes !== null) {
      const sorted = [...minutes].sort((a, b) => a - b)
      for (let i = 1; i < sorted.length; i++) {
        const cur = sorted[i]
        const prev = sorted[i - 1]
        if (cur === undefined || prev === undefined) continue
        if (cur - prev < minMinutes) return true
      }
      // batch119: 跨小时回绕间隔 — '0,56' 相邻差 56 但 56→次小时 0 仅 4 分钟,
      // 与单项 */N(batch115)同口径补判。
      const first = sorted[0]
      const last = sorted[sorted.length - 1]
      if (first !== undefined && last !== undefined && sorted.length >= 2) {
        if (60 - last + first < minMinutes) return true
      }
    }
  }
  return false
}

/**
 * 把分钟字段的逗号项展开为触发分钟集合(用于最小相邻间隔判定)。
 * 支持: 纯数字、范围 a-b、步进 *\/N 与 a-b/N。任一项无法解析返回 null
 * (交回 node-cron 校验,护栏不误判)。集合上限 60(分钟值域),防膨胀。
 */
function expandMinuteParts(parts: string[]): Set<number> | null {
  const out = new Set<number>()
  for (const raw of parts) {
    const p = raw.trim()
    // 步进: */N 或 a-b/N
    const stepMatch = p.match(/^(\*|(\d+)-(\d+))\/(\d+)$/)
    if (stepMatch) {
      const step = Number(stepMatch[4])
      if (!Number.isFinite(step) || step <= 0) return null
      const lo = stepMatch[1] === '*' ? 0 : Number(stepMatch[2])
      const hi = stepMatch[1] === '*' ? 59 : Number(stepMatch[3])
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return null
      for (let m = lo; m <= hi; m += step) out.add(m)
      continue
    }
    // 范围: a-b
    const rangeMatch = p.match(/^(\d+)-(\d+)$/)
    if (rangeMatch) {
      const lo = Number(rangeMatch[1])
      const hi = Number(rangeMatch[2])
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return null
      for (let m = lo; m <= hi; m++) out.add(m)
      continue
    }
    // 纯数字
    if (/^\d+$/.test(p)) {
      out.add(Number(p))
      continue
    }
    // 裸星号在多项列表里(如 "*,30")语义即每分钟
    if (p === '*') {
      for (let m = 0; m <= 59; m++) out.add(m)
      continue
    }
    return null
  }
  return out
}

/**
 * 根据 settings.feishu.bitableSync.syncInterval 解析出安全合法的 cron 表达式。
 * 从 CronService.registerBitableSync 抽出,逻辑逐行对照搬迁。
 * syncInterval 可能是 cron 表达式(包含空格)或分钟数。
 */
export function resolveBitableSyncExpression(intervalRaw: string | number): string {
  let expr: string
  // batch127: 宏先展开 — 原 '@daily' split 后 1 段<5 走分钟分支,
  // Number('@daily')||360 → 每 6 小时,比设定频繁 4 倍(@weekly 28 倍),
  // 违反不降频契约(batch91 已定宏为合法 cron)。
  // batch128: 大小写不敏感 — 共享契约宏 '@DAILY' 合法,原查表敏感未展开。
  if (typeof intervalRaw === 'string' && intervalRaw.trim().toLowerCase() in CRON_MACROS) {
    intervalRaw = CRON_MACROS[intervalRaw.trim().toLowerCase()]
  }
  if (typeof intervalRaw === 'string' && intervalRaw.trim().split(/\s+/).length >= 5) {
    // 已经是完整的 cron 表达式（5 字段）。B6-2 修复: 必须通过 node-cron 校验,
    // 否则任意 "a b c d e" 或 "* * * * *" 都会被当作合法 cron,导致无限/错误调度。
    const candidate = intervalRaw.trim()
    // batch123: shared 结构闸先行(5/6 字段+倒序区间) — node-cron.validate
    // 对 7+ 字段误返 true(R151),isTooAggressiveCron 只处理 5/6 字段,
    // '0 */1 * * * * *' 原判安全原样注册。
    const structureError = validateCronExpression(candidate)
    if (structureError || !cron.validate(candidate)) {
      log(
        'warn',
        'cron',
        `bitableSync.syncInterval='${candidate}' 不是合法 cron 表达式,回退到默认 6 小时`,
      )
      expr = '0 */6 * * *'
    } else if (isTooAggressiveCron(candidate)) {
      // B6-2 修复: 拒绝过于激进的调度(如每秒/每分钟),防止 bitable 同步+LLM 成本失控
      log(
        'warn',
        'cron',
        `bitableSync.syncInterval='${candidate}' 过于激进(< 5 分钟),已放宽到每 5 分钟以控制成本`,
      )
      expr = '*/5 * * * *'
    } else {
      expr = candidate
    }
  } else {
    // 视为分钟数，转换为 cron 表达式
    const rawMinutes = typeof intervalRaw === 'number' ? intervalRaw : Number(intervalRaw) || 360
    // batch132: 非有限输入回退默认 — Infinity 原产出 '0 0 */Infinity * *'
    // 被调度绑定静默拒绝,同步永久停摆。
    const minutes = Number.isFinite(rawMinutes) && rawMinutes > 0 ? rawMinutes : 360
    if (minutes < 60) {
      // B6-2: 分钟数模式下也强制不低于 5 分钟
      const safeMinutes = Math.max(5, Math.round(minutes))
      // batch115: 非 60 因子的步进跨小时回绕间隔可能 <5 分钟(*/19 回绕 3 分钟),
      // 上调到最近的 60 因子,兑现"不低于5分钟"承诺。
      // batch120: 45/50/55 无 ≥ 因子 — 原 ?? 30 反而比设定更频繁,
      // 落每小时(60 分钟)才是不降频方向。
      const divisors = [5, 6, 10, 12, 15, 20, 30]
      const bumped = divisors.includes(safeMinutes)
        ? safeMinutes
        : divisors.find((d) => d >= safeMinutes)
      expr = bumped === undefined ? '0 * * * *' : `*/${bumped} * * * *`
    } else {
      // batch125: ceil 而非 round — 80 分钟原 round(1.33)=1 → 每小时,
      // 实际 60<设定 80 违反不降频契约(batch120 锁定)。
      const hours = Math.max(1, Math.ceil(minutes / 60))
      // batch116: 非 24 因子的小时步进跨午夜回绕间隔可能远小于设定
      // (*/23 触发 0/23 点,回绕仅 1 小时),收敛到 24 因子。
      // batch120: 13–23h 无 ≤ 因子可用且回绕危险 — 原下调 */12 比设定
      // 更频繁,落每日(24h)才是不降频方向;≤12h 仍取最近因子。
      const hourDivisors = [1, 2, 3, 4, 6, 8, 12]
      const fitted = hourDivisors.includes(hours)
        ? hours
        : [...hourDivisors].reverse().find((d) => d <= hours)
      if (hours > 24) {
        // batch130: >24h 设定落每 N 日 — 原一律每日,48h 设定被降频 2 倍
        // 违反不降频契约(batch120)。N=ceil(hours/24) 保证间隔 ≥ 设定。
        // batch132: 日字段值域 1-31 — */70 非法实际仅每月 1 日触发(≈30天)
        // 反而降频。超 28 天钳到每月 1 日并告警(月步进无法表达更长间隔)。
        const days = Math.ceil(hours / 24)
        if (days > 28) {
          log(
            'warn',
            'cron',
            `bitableSync.syncInterval=${minutes} 分钟(≈${days}天)超出日步进值域,已钳到每月 1 日(最长可表达间隔)`,
          )
          expr = '0 0 1 * *'
        } else {
          expr = `0 0 */${days} * *`
        }
      } else {
        expr = fitted === undefined || hours > 12 ? '0 0 * * *' : `0 */${fitted} * * *`
      }
    }
  }
  return expr
}
