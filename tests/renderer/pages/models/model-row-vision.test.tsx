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
import { MODEL_TABLE_COLUMNS, ModelRow } from '../../../../src/renderer/pages/Models/components/ModelRow'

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
    // 字段是竖排的、各自带标签，勾选框写全称（两种布局都不靠表头说明这一格是什么）
    expect(card?.textContent).toContain('接受图片输入')
  })

  // 桌面:编辑表单不再跟着表格的列宽摆格子。列宽由展示行决定(「操作」列只放得下「编辑 删除」),
  // 编辑时 API / 推理两个下拉被截字、「保存」「取消」折成两行(2026-12-07 真实窗口截图看到的)。
  describe('自定义模型编辑表单(桌面)— 占满一整行、自带标签', () => {
    const EDIT: Record<string, string> = {
      name: 'VL Model',
      api: 'openai-completions',
      contextWindow: '32768',
      maxOutputTokens: '4096',
      supportsReasoning: 'false',
      supportsImage: 'false',
      baseUrl: '',
    }
    function mountDesktop(): HTMLElement {
      const { container } = render(
        <table>
          <tbody>
            <CustomModelRow
              model={CUSTOM}
              editForm={EDIT}
              onChange={() => {}}
              onCancel={() => {}}
              onSave={() => {}}
            />
          </tbody>
        </table>,
      )
      return container.querySelector('tbody') as HTMLElement
    }

    it('只有一行、一个跨全部列的单元格(不按列摆格子)', () => {
      const body = mountDesktop()
      const rows = body.querySelectorAll('tr')
      expect(rows.length).toBe(1)
      const cells = rows[0].querySelectorAll('td')
      expect(cells.length).toBe(1)
      expect(cells[0].getAttribute('colspan')).toBe(String(MODEL_TABLE_COLUMNS))
    })

    it('每个字段都有看得见的标签(不靠表头)', () => {
      const text = mountDesktop().textContent ?? ''
      for (const label of [
        'API',
        '上下文',
        '最大输出',
        '输入成本',
        '输出成本',
        '推理',
        '接受图片输入',
        'Base URL',
      ]) {
        expect(text).toContain(label)
      }
    })

    it('「保存」「取消」走统一按钮样式、不折行', () => {
      mountDesktop()
      for (const name of ['保存', '取消']) {
        const button = screen.getByRole('button', { name })
        expect(button.className).toContain('ea-btn')
        expect(button.className).toContain('whitespace-nowrap')
      }
    })
  })
})