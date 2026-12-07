// =============================================================
// ModelRow — 自定义模型的视觉能力开关
//
// DSH 的模型条目用 input 声明视觉；教师端自定义模型要能在编辑表单里
// 声明「接受图片」，否则自建网关的视觉模型进不了批改 / read_image。
// 约定同 tests/renderer/pages/models/*：真实 i18n（默认 zh 字典）。
// =============================================================

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo } from '../../../../src/shared/types'
import { CustomModelRow } from '../../../../src/renderer/pages/Models/components/CustomModelRow'
import { ModelRow } from '../../../../src/renderer/pages/Models/components/ModelRow'

const CUSTOM: ModelInfo = {
  id: 'vl-model',
  name: 'VL Model',
  providerId: 'my-gateway',
  api: 'openai-completions',
  contextWindow: 32768,
  maxOutputTokens: 4096,
  costPerInputToken: 0,
  costPerOutputToken: 0,
  costCacheRead: 0,
  costCacheWrite: 0,
  supportsReasoning: false,
  supportsImage: false,
  baseUrl: '',
  isCustom: true,
}

function mountEdit(editForm: Record<string, string>) {
  const onChange = vi.fn()
  render(
    <table>
      <tbody>
        <CustomModelRow
          model={CUSTOM}
          editForm={editForm}
          onChange={onChange}
          onCancel={() => {}}
          onSave={() => {}}
        />
      </tbody>
    </table>,
  )
  return onChange
}

afterEach(() => {
  cleanup()
})

describe('ModelRow 视觉能力编辑', () => {
  it('编辑表单里有「接受图片」开关，切换时写回 supportsImage', () => {
    const onChange = mountEdit({ supportsReasoning: 'false', supportsImage: 'false' })
    const toggle = screen.getByLabelText('接受图片输入')
    fireEvent.click(toggle)
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ supportsImage: 'true' }))
  })

  it('「支持推理」下拉切换时写回 supportsReasoning（桌面与紧凑布局是同一个下拉）', () => {
    const onChange = mountEdit({ supportsReasoning: 'false' })
    fireEvent.change(screen.getByLabelText('支持推理'), { target: { value: 'true' } })
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ supportsReasoning: 'true' }))
    cleanup()

    const compactChange = vi.fn()
    render(
      <ul>
        <CustomModelRow
          model={CUSTOM}
          editForm={{ supportsReasoning: 'true' }}
          onChange={compactChange}
          onCancel={() => {}}
          onSave={() => {}}
          compact
        />
      </ul>,
    )
    fireEvent.change(screen.getByLabelText('支持推理'), { target: { value: 'false' } })
    expect(compactChange).toHaveBeenCalledWith(expect.objectContaining({ supportsReasoning: 'false' }))
  })

  it('显示模式对声明了视觉的自定义模型给出标记', () => {
    render(
      <table>
        <tbody>
          <ModelRow
            model={{ ...CUSTOM, supportsImage: true }}
            isCurrent={false}
            onStartEdit={() => {}}
            onDelete={() => {}}
          />
        </tbody>
      </table>,
    )
    expect(screen.getByTitle('接受图片输入')).toBeTruthy()
  })

  // 紧凑布局:表格在手机上放不下,显示与编辑都改成卡片(ADR 0015)
  it('紧凑布局下编辑表单是一张带标签的卡片,不是表格', () => {
    render(
      <ul>
        <CustomModelRow
          model={CUSTOM}
          editForm={{ supportsImage: 'false' }}
          onChange={() => {}}
          onCancel={() => {}}
          onSave={() => {}}
          compact
        />
      </ul>,
    )
    const card = screen.getByLabelText('接受图片输入').closest('li')
    expect(card).toBeTruthy()
    expect(card?.querySelector('table')).toBeNull()
    expect(card?.textContent).toContain('Base URL')
    expect(card?.textContent).toContain('上下文')
    // 手机上字段是竖排的，勾选框写全称（桌面有「推理」表头，才只写一个 V）
    expect(card?.textContent).toContain('接受图片输入')
  })
})