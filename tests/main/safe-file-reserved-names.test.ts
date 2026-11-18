// =============================================================
// batch 108 — safeFileName 放行 Windows 保留设备名
// sanitizeName 拒路径符但放行 CON/NUL/COM1;safeFileName 保留字母
// → profiles/CON.json 在 Windows 是设备路径,写入失败/异常,档案
// 建不出也无从排障。契约: 保留设备名(含带扩展名形式)拒绝;正常名照常。
// =============================================================

import { describe, expect, it } from 'vitest'
import { safeFileName } from '../../src/main/utils/json-file'

describe('safeFileName — Windows 保留设备名', () => {
  it.each(['CON', 'NUL', 'PRN', 'AUX', 'COM1', 'LPT9', 'con', 'Com3'])(
    '保留名 %s 拒绝(缺陷形态: 拼出设备路径写入失败)',
    (name) => {
      expect(() => safeFileName(name)).toThrow(/保留|reserved/i)
    },
  )

  it('正常姓名照常(回归锚)', () => {
    expect(safeFileName('张三')).toBe('张三')
    expect(safeFileName('阿依·古丽')).toBe('阿依_古丽')
    expect(safeFileName('CONAN')).toBe('CONAN') // 非精确保留名不拒
    expect(safeFileName('COM10')).toBe('COM10') // COM1-9 才是保留
  })

  it('空串仍拒(回归锚)', () => {
    expect(() => safeFileName('')).toThrow()
    expect(() => safeFileName('   ')).toThrow()
  })
})
