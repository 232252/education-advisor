// =============================================================
// batch 66 — SchemaForm 数字字段无空值/范围守卫
// onChange 直接 onSave(path, Number(e.target.value)):清空 IMAP 端口
// 输入即写 0,settings validation 不拒,manager 仍判"已配置"连接必败。
// 同目录 NumberSettingRow 已修同类(batch39),此组件漏网。
// 契约: 空串/非有限值不回调;合法数字正常回调。
// =============================================================

import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ConfigField } from '@shared/types'
import { SchemaForm } from '../../../../src/renderer/pages/Settings/channels/SchemaForm'

const numberField: ConfigField = {
  name: 'imapPort',
  label: 'IMAP 端口',
  type: 'number',
  default: 993,
}

function setup(onSave = vi.fn()) {
  render(
    <SchemaForm
      basePath="channels.email"
      fields={[numberField]}
      values={{ imapPort: 993 }}
      onSave={onSave}
    />,
  )
  const input = document.querySelector('input[type="number"]') as HTMLInputElement
  return { input, onSave }
}

describe('SchemaForm 数字字段守卫', () => {
  it('清空输入不写 0(不回调 onSave)', () => {
    const { input, onSave } = setup()
    fireEvent.change(input, { target: { value: '' } })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('合法端口正常写入', () => {
    const { input, onSave } = setup()
    fireEvent.change(input, { target: { value: '143' } })
    expect(onSave).toHaveBeenCalledWith('channels.email.imapPort', 143)
  })

  it('非数字文本不写入', () => {
    const { input, onSave } = setup()
    fireEvent.change(input, { target: { value: 'abc' } })
    expect(onSave).not.toHaveBeenCalled()
  })
})