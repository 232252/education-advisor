// =============================================================
// batch 222 — 连接中心宿主停用官方界面行的补丁
//
// 打包时官方界面包只留宿主例外(scripts/lib/install-layout.mjs),归档里没有的那些,
// web profile 里对应的行记在运行时清单的 uiRowsDisabled 里;宿主启动时据此生成 --patch。
// 这一层只做三件事:读清单(坏清单当没有)、拼行、落盘(内容不变不重写)。
// =============================================================

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { tempDir } from '../../../../../tests/main/helpers/temp-dir'
import {
  buildEaaHostUiPatch,
  EAA_HOST_UI_PATCH_FILE,
  eaaHostUiPatchRows,
  ensureEaaHostUiPatch,
  readUiRowsDisabled,
} from '../im-host-ui'

describe('im-host-ui', () => {
  it('每一行都是 { id, disabled: true };没有行就没有补丁文本', () => {
    expect(eaaHostUiPatchRows(['ui-chat', 'ui-plan'])).toEqual([
      { id: 'ui-chat', disabled: true },
      { id: 'ui-plan', disabled: true },
    ])
    expect(eaaHostUiPatchRows([])).toEqual([])
    const text = buildEaaHostUiPatch(['ui-chat'])
    expect(parse(text)).toEqual([{ id: 'ui-chat', disabled: true }])
    expect(text).toBe(buildEaaHostUiPatch(['ui-chat'])) // 同样的行,文本稳定(落盘时不反复重写)
  })

  it('readUiRowsDisabled: 只认字符串数组;没有路径 / 文件不在 / 不是 JSON / 没有这个字段 → 当没有', () => {
    expect(readUiRowsDisabled(undefined)).toEqual([])
    const dir = tempDir('ea-host-ui-')
    expect(readUiRowsDisabled(join(dir, 'nope.json'))).toEqual([])
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, '{ not json')
    expect(readUiRowsDisabled(bad)).toEqual([])
    const none = join(dir, 'none.json')
    writeFileSync(none, JSON.stringify({ asset: 'dsh-runtime.zip', sha256: 'x', bytes: 1 }))
    expect(readUiRowsDisabled(none)).toEqual([])
    const mixed = join(dir, 'mixed.json')
    writeFileSync(mixed, JSON.stringify({ uiRowsDisabled: ['ui-chat', 42, null, 'ui-plan', ''] }))
    expect(readUiRowsDisabled(mixed)).toEqual(['ui-chat', 'ui-plan'])
  })

  it('ensureEaaHostUiPatch: 有行才落盘并返回路径;没有行返回 null、不建文件;内容不变不重写', () => {
    const patchDir = join(tempDir('ea-host-ui-'), 'patches')
    mkdirSync(patchDir, { recursive: true })
    expect(ensureEaaHostUiPatch(patchDir, [])).toBeNull()
    expect(() => readFileSync(join(patchDir, EAA_HOST_UI_PATCH_FILE))).toThrow()

    const path = ensureEaaHostUiPatch(patchDir, ['ui-chat', 'ui-plan'])
    if (!path) throw new Error('有行却没有生成补丁')
    expect(path).toBe(join(patchDir, EAA_HOST_UI_PATCH_FILE))
    expect(parse(readFileSync(path, 'utf8'))).toEqual([
      { id: 'ui-chat', disabled: true },
      { id: 'ui-plan', disabled: true },
    ])
    const before = statSync(path).mtimeMs
    // 同样的行再生成一次:不碰盘
    expect(ensureEaaHostUiPatch(patchDir, ['ui-chat', 'ui-plan'])).toBe(path)
    expect(statSync(path).mtimeMs).toBe(before)
    // 行变了才重写
    ensureEaaHostUiPatch(patchDir, ['ui-chat'])
    expect(parse(readFileSync(path, 'utf8'))).toEqual([{ id: 'ui-chat', disabled: true }])
  })
})
