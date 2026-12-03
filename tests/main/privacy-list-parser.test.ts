import { describe, expect, it } from 'vitest'
import {
  parsePrivacyListJson,
  parsePrivacyListOutput,
} from '../../src/main/ipc/privacy/list-parser'

const HEADER = '类型     化名           真名'
const SEPARATOR = '-'.repeat(40)

describe('parsePrivacyListOutput', () => {
  it('解析 CLI 文本表并保留含空格的真名', () => {
    const output = [
      HEADER,
      SEPARATOR,
      'person person_001   冒烟学生',
      'person person_002   张 三',
      'student_id student_id_001 SMOKE-002',
      'person person_001   ABC_123',
      '共 4 个',
    ].join('\n')
    expect(parsePrivacyListOutput(output)).toEqual([
      { entityType: 'person', pseudonym: 'person_001', realName: '冒烟学生', createdAt: 0 },
      { entityType: 'person', pseudonym: 'person_002', realName: '张 三', createdAt: 0 },
      { entityType: 'student_id', pseudonym: 'student_id_001', realName: 'SMOKE-002', createdAt: 0 },
      { entityType: 'person', pseudonym: 'person_001', realName: 'ABC_123', createdAt: 0 },
    ])
  })

  it('合法空映射只接受 CLI 的“（无映射）”', () => {
    expect(parsePrivacyListOutput('（无映射）')).toEqual([])
    expect(() => parsePrivacyListOutput([HEADER, SEPARATOR, '共 0 个'].join('\n'))).toThrow(
      '隐私映射列表输出格式异常',
    )
  })

  it.each([
    '',
    '   ',
    'warning something happened',
    [HEADER, SEPARATOR, 'person person_001 张三'].join('\n'),
    ['警告：类型 化名 真名', SEPARATOR, '共 0 个'].join('\n'),
    ['真名 化名 类型', SEPARATOR, '共 0 个'].join('\n'),
    [HEADER, '--------', 'person person_001 张三', '共 1 个'].join('\n'),
  ])('拒绝空输出或截断/畸形输出：%j', (output) => {
    expect(() => parsePrivacyListOutput(output)).toThrow(/隐私映射列表输出/)
  })

  it('统计条数与解析行数不一致时拒绝', () => {
    expect(() =>
      parsePrivacyListOutput([HEADER, SEPARATOR, 'person person_001 张三', '共 2 个'].join('\n')),
    ).toThrow('隐私映射列表输出格式异常')
  })

  it('内置类型映射正确，未知/原型名称安全回落 custom', () => {
    const output = [
      HEADER,
      SEPARATOR,
      'C      C_001        一班',
      'toString toString_001 正常文本',
      '__proto__ __proto___001 正常文本',
      '共 3 个',
    ].join('\n')
    expect(parsePrivacyListOutput(output)).toEqual([
      { entityType: 'org', pseudonym: 'C_001', realName: '一班', createdAt: 0 },
      { entityType: 'custom', pseudonym: 'toString_001', realName: '正常文本', createdAt: 0 },
      { entityType: 'custom', pseudonym: '__proto___001', realName: '正常文本', createdAt: 0 },
    ])
  })

  it.each([
    'custom type custom type_001 张三',
    'custom S_001   custom S_001_001   张三',
  ])('带空格的自定义类型不静默误解析，而是拒绝：%s', (row) => {
    expect(() => parsePrivacyListOutput([HEADER, SEPARATOR, row, '共 1 个'].join('\n'))).toThrow(
      '隐私映射列表输出格式异常',
    )
  })

  it('多行真名不会被静默截断或跳过，而是拒绝', () => {
    expect(() =>
      parsePrivacyListOutput(
        [HEADER, SEPARATOR, 'person person_001 张三', '---', '共 1 个'].join('\n'),
      ),
    ).toThrow('隐私映射列表输出格式异常')
  })

  it.each([
    'person person_001 person person_001_001 张三',
    'person person_001    ',
  ])('歧义列偏移或空白真名被拒绝：%s', (row) => {
    expect(() => parsePrivacyListOutput([HEADER, SEPARATOR, row, '共 1 个'].join('\n'))).toThrow(
      '隐私映射列表输出格式异常',
    )
  })
})

describe('parsePrivacyListJson', () => {
  it('解析结构化 JSON，支持多行真名和带空格类型', () => {
    expect(
      parsePrivacyListJson({
        mappings: [
          { entityType: 'person', pseudonym: 'person_001', realName: '张三\n李四' },
          { entityType: 'custom type', pseudonym: 'custom type_001', realName: '某机构' },
          { entityType: 'S', pseudonym: 'S_1000', realName: '王五' },
        ],
      }),
    ).toEqual([
      { entityType: 'person', pseudonym: 'person_001', realName: '张三\n李四', createdAt: 0 },
      { entityType: 'custom', pseudonym: 'custom type_001', realName: '某机构', createdAt: 0 },
      { entityType: 'person', pseudonym: 'S_1000', realName: '王五', createdAt: 0 },
    ])
  })

  it('合法空列表返回空数组', () => {
    expect(parsePrivacyListJson({ mappings: [] })).toEqual([])
  })

  it.each([
    null,
    {},
    { mappings: {} },
    { mappings: [null] },
    { mappings: [{ entityType: 'person', pseudonym: 'person_001', realName: '   ' }] },
    { mappings: [{ entityType: 'person', pseudonym: 'other_001', realName: '张三' }] },
  ])('拒绝畸形 JSON：%j', (value) => {
    expect(() => parsePrivacyListJson(value)).toThrow('隐私映射列表 JSON 格式异常')
  })
})
