// =============================================================
// 全目录扫描：思考档位在「pi 目录 → app → dsh」三处的意思必须一致
//
// 缺陷形态（2026-12-07，MiniMax 2013）：目录里 off: null 的意思是「不能关闭思考」，
// app 把它原样写进 dsh 的 reasoningEfforts，而 dsh 那头 off: null 的意思是「可以关闭」。
// 于是不能关闭思考的模型被发了 thinking: {type:"disabled"}——「测试连接」和选了
// 「关」的对话全部 400，波及目录里四百多条模型。
//
// 单个夹具守不住这种翻译错误：这里对真实目录里的每个模型，按 dsh 自己的还原规则
// （@deepseek-ai/dsh-llm-pi-ai/lib/index.js 的 resolveModelReasoning 与
// getSupportedThinkingLevels）回推一遍，两边的结论必须相同。
// =============================================================

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { supportedThinkingLevels, THINKING_LEVELS } from '@shared/thinking-levels'
import { describe, expect, it } from 'vitest'
import { type DshRouteModelEntry, dshRouteModelEntry } from '../profile-overrides'

const DATA_DIR = fileURLToPath(
  new URL('../../../../../vendor/pi-ai/dist/providers/data', import.meta.url),
)

type LevelMap = Record<string, string | null>

interface CatalogModel {
  /** `provider/model`，断言失败时用来点名 */
  key: string
  id: string
  reasoning: boolean
  map?: LevelMap
}

function loadCatalog(): CatalogModel[] {
  const out: CatalogModel[] = []
  for (const file of readdirSync(DATA_DIR).filter((f) => f.endsWith('.json'))) {
    const data = JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8')) as Record<
      string,
      Record<
        string,
        { id: string; provider: string; reasoning?: boolean; thinkingLevelMap?: LevelMap }
      >
    >
    for (const models of Object.values(data)) {
      for (const m of Object.values(models)) {
        out.push({
          key: `${m.provider}/${m.id}`,
          id: m.id,
          reasoning: m.reasoning === true,
          map: m.thinkingLevelMap,
        })
      }
    }
  }
  return out
}

/** dsh 把 reasoningEfforts 还原成 pi-ai 的 thinkingLevelMap（resolveModelReasoning）。 */
function dshThinkingLevelMap(efforts: Record<string, string | null>): LevelMap {
  const map: LevelMap = {}
  for (const level of THINKING_LEVELS) {
    const wire = efforts[level]
    if (wire === undefined) map[level] = null
    else if (wire !== null) map[level] = wire
    // off: null 是唯一的例外：不进表，pi-ai 读作「可以关闭，发送时不带参数」
  }
  return map
}

/** dsh 认为这个推理模型可选哪些档（getSupportedThinkingLevels）。 */
function dshSupportedLevels(map: LevelMap | undefined): string[] {
  return THINKING_LEVELS.filter((level) => {
    const mapped = map?.[level]
    if (mapped === null) return false
    if (level === 'xhigh' || level === 'max') return mapped !== undefined
    return true
  })
}

const catalog = loadCatalog()
/** pi-ai 目录里没写 minimal 时，app 有意不列（各协议对缺键的 minimal 译法不一），比较时剔除 */
const exceptMinimal = (levels: readonly string[]) => levels.filter((level) => level !== 'minimal')

function toEntry(m: CatalogModel): DshRouteModelEntry | undefined {
  return dshRouteModelEntry({
    id: m.id,
    reasoning: m.reasoning,
    thinkingLevelMap: m.map,
  })
}

describe('全目录扫描：思考档位的含义在 app 与 dsh 两边一致', () => {
  it('目录确实读到了：30+ 个服务商文件，不能关闭思考的条目 300+', () => {
    expect(catalog.length).toBeGreaterThan(1000)
    const cannotTurnOff = catalog.filter((m) => m.map?.off === null)
    expect(cannotTurnOff.length).toBeGreaterThan(300)
  })

  it('目录说「不能关闭思考」⇔ dsh 那头也不能关闭', () => {
    const offenders: string[] = []
    for (const m of catalog) {
      // 只比推理模型：pi-ai 对不推理的模型一个思考参数都不发，off 是什么意思都不上线。
      // （目录里有两条 reasoning: false 却带 off: null 的 gpt-5-chat-latest，是上游目录自己的矛盾。）
      if (!m.reasoning) continue
      const entry = toEntry(m)
      const dshMap = entry?.reasoningEfforts
        ? dshThinkingLevelMap(entry.reasoningEfforts)
        : undefined
      // 没有档位表 = pi-ai 的缺省：可以关闭
      const dshCanTurnOff = dshMap ? dshMap.off !== null : true
      const catalogCanTurnOff = m.map?.off !== null
      if (dshCanTurnOff !== catalogCanTurnOff) {
        offenders.push(
          `${m.key}: 目录${catalogCanTurnOff ? '可以' : '不能'}关闭，dsh 读成${dshCanTurnOff ? '可以' : '不能'}（${JSON.stringify(entry?.reasoningEfforts)}）`,
        )
      }
    }
    expect(offenders).toEqual([])
  })

  it('app 列给教师的档位 = dsh 认的档位', () => {
    const offenders: string[] = []
    for (const m of catalog) {
      if (!m.reasoning) continue
      const entry = toEntry(m)
      const dshLevels = dshSupportedLevels(
        entry?.reasoningEfforts ? dshThinkingLevelMap(entry.reasoningEfforts) : undefined,
      )
      const appLevels = supportedThinkingLevels(m.map)
      if (exceptMinimal(appLevels).join() !== exceptMinimal(dshLevels).join()) {
        offenders.push(`${m.key}: app [${appLevels}] ≠ dsh [${dshLevels}]`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('声明了档位表就至少带一个非 off 的档，否则 dsh 会整条拒掉路由', () => {
    const offenders: string[] = []
    for (const m of catalog) {
      const efforts = toEntry(m)?.reasoningEfforts
      if (!efforts) continue
      const beyondOff = Object.keys(efforts).filter((level) => level !== 'off')
      if (beyondOff.length === 0) offenders.push(`${m.key}: ${JSON.stringify(efforts)}`)
    }
    expect(offenders).toEqual([])
  })

  it('目录说它不推理的模型不被一份档位表变成推理模型', () => {
    const offenders = catalog
      .filter((m) => !m.reasoning && toEntry(m)?.reasoningEfforts)
      .map((m) => m.key)
    expect(offenders).toEqual([])
  })

  it('回归：MiniMax（中国）的 MiniMax-M3.1-Flash 不再宣称可以关闭思考', () => {
    const flash = catalog.find((m) => m.key === 'minimax-cn/MiniMax-M3.1-Flash')
    expect(flash?.map?.off).toBeNull()
    const efforts = toEntry(flash as CatalogModel)?.reasoningEfforts
    expect(efforts).not.toHaveProperty('off')
    expect(dshThinkingLevelMap(efforts as Record<string, string | null>).off).toBeNull()
    expect(supportedThinkingLevels(flash?.map)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('回归：Azure 的 gpt-5 只有 off: null 一档，以前写出的条目会被 dsh 以「没有 off 以外的档」拒掉', () => {
    const gpt5 = catalog.find((m) => m.key === 'azure/gpt-5')
    expect(gpt5?.map).toEqual({ off: null })
    expect(toEntry(gpt5 as CatalogModel)?.reasoningEfforts).toEqual({
      low: 'low',
      medium: 'medium',
      high: 'high',
    })
  })
})
