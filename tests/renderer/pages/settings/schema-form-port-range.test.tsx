// =============================================================
// batch 104 — SchemaForm number 字段无范围守卫(batch66 只挡空串)
// imapPort 可写 -1/0.5/99999: validation 不拒且 manager 判"已配置",
// 连接必败无从排查。端口类字段须整数 1-65535。
// 契约: 越界/小数端口不回调;合法端口照常;非端口数字字段不受影响。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ConfigField } from '../../../../src/shared/types'

vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, f?: string) => f ?? _k }),
  tr: (_k: string, _p: unknown, f: string) => f,
}))

const { SchemaForm } = await import(
  '../../../../src/renderer/pages/Settings/channels/SchemaForm'
)

const portField: ConfigField = {
  name: 'imapPort',
  label: 'IMAP 端口',
  type: 'number',
  default: 993,
  required: true,
}

function renderForm(field: ConfigField, onSave = vi.fn()) {
  render(
    <SchemaForm
      basePath="channels.email"
      fields={[field]}
      values={{ [field.name]: field.default }}
      onSave={onSave}
    />,
  )
  return onSave
}

describe('SchemaForm — 端口范围守卫', () => {
  it.each(['-1', '0', '0.5', '99999', '65536'])('端口 %s 不写入', (bad) => {
    const onSave = renderForm(portField)
    const input = screen.getByDisplayValue('993')
    fireEvent.change(input, { target: { value: bad } })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('合法端口照常写入(回归锚)', () => {
    const onSave = renderForm(portField)
    fireEvent.change(screen.getByDisplayValue('993'), { target: { value: '995' } })
    expect(onSave).toHaveBeenCalledWith('channels.email.imapPort', 995)
  })

  it('空串不写入(batch66 回归锚)', () => {
    const onSave = renderForm(portField)
    fireEvent.change(screen.getByDisplayValue('993'), { target: { value: '' } })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('非端口数字字段不受端口范围限制(回归锚)', () => {
    const onSave = renderForm({
      name: 'pollIntervalSec',
      label: '轮询间隔',
      type: 'number',
      default: 60,
    })
    fireEvent.change(screen.getByDisplayValue('60'), { target: { value: '120' } })
    expect(onSave).toHaveBeenCalledWith('channels.email.pollIntervalSec', 120)
  })
})

