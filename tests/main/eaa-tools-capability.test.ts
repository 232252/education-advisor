// =============================================================
// eaa-tools — getToolsByCapability 单元测试
// 验证 capability → tool 映射: all/* 通配、read/write 组合、单项、大小写、去重
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

// mock electron: eaa-tools → eaa-bridge 构造时调用 app.getPath('userData')
vi.mock('electron', () => ({
  app: {
    getPath: () => path.join(fileTmpDir(), 'eaa-tools-cap-test'),
    isPackaged: false,
  },
}))

import {
  allEAATools,
  dangerousEAATools,
  getToolsByCapability,
  addEventTool,
  addStudentTool,
  queryScoreTool,
  historyTool,
  searchEventsTool,
  listStudentsTool,
  rankingTool,
  statsTool,
  codesTool,
  summaryTool,
  rangeTool,
  setStudentMetaTool,
  revertEventTool,
  tagTool,
  deleteStudentTool,
  createClassTool,
  updateClassTool,
  archiveClassTool,
  restoreClassTool,
  importStudentsTool,
  importGradesTool,
  setGradeTool,
  deleteExamTool,
  listClassesTool,
  gradingFromFilesTool,
  gradingSetStrategyTool,
  gradingPublishTool,
  gradingManageTools,
  labCheckExperimentTool,
  labFillGapsTool,
  labGetUnitTool,
  labImportSourceTool,
  labListRoomsTool,
  labSearchItemsTool,
  labUpsertItemTool,
  labDecideApplicationTool,
  labListApplicationsTool,
} from '../../src/main/services/eaa-tools'
import {
  EAA_GRADING_TOOLS,
  pluginForToolName,
} from '../../src/main/services/dsh/eaa-tools-contract'

const GRADING_MANAGE_NAMES = [
  'eaa_grading_update_task',
  'eaa_grading_update_rubric',
  'eaa_grading_assign_paper',
  'eaa_grading_merge_papers',
  'eaa_grading_start',
  'eaa_grading_regrade',
  'eaa_grading_abort',
  'eaa_grading_export',
  'eaa_grading_delete_task',
]

describe('getToolsByCapability — 通配符', () => {
  it('"all" 返回全部安全工具(14个,不含删除)', () => {
    const tools = getToolsByCapability(['all'])
    expect(tools.length).toBe(allEAATools.length)
    expect(new Set(tools).size).toBe(allEAATools.length)
    // GAP-1: 'all' 不应包含危险删除工具
    expect(tools).not.toContain(deleteStudentTool)
  })

  it('"*" 同样返回全部安全工具', () => {
    const tools = getToolsByCapability(['*'])
    expect(tools.length).toBe(allEAATools.length)
    expect(tools).not.toContain(deleteStudentTool)
  })

  it('大小写不敏感: ALL / All 也匹配', () => {
    expect(getToolsByCapability(['ALL']).length).toBe(allEAATools.length)
    expect(getToolsByCapability(['All']).length).toBe(allEAATools.length)
  })

  it('GAP-1 安全: 即使 all + delete 同时声明,删除工具仍需显式 delete 才出现', () => {
    // all 单独不含删除
    expect(getToolsByCapability(['all'])).not.toContain(deleteStudentTool)
    // 显式 delete 才获得
    const withDelete = getToolsByCapability(['all', 'delete'])
    expect(withDelete).toContain(deleteStudentTool)
    expect(withDelete.filter((t) => t === deleteStudentTool)).toHaveLength(1)
  })
})

describe('getToolsByCapability — 单项 capability', () => {
  it('score → [queryScoreTool]', () => {
    expect(getToolsByCapability(['score'])).toEqual([queryScoreTool])
  })
  it('add_event → [addEventTool]', () => {
    expect(getToolsByCapability(['add_event'])).toEqual([addEventTool])
  })
  it('history → [historyTool]', () => {
    expect(getToolsByCapability(['history'])).toEqual([historyTool])
  })
  it('search → [searchEventsTool]', () => {
    expect(getToolsByCapability(['search'])).toEqual([searchEventsTool])
  })
  it('list → [listStudentsTool, listClassesTool]', () => {
    expect(getToolsByCapability(['list'])).toEqual([listStudentsTool, listClassesTool])
  })
  it('ranking → [rankingTool]', () => {
    expect(getToolsByCapability(['ranking'])).toEqual([rankingTool])
  })
  it('stats → [statsTool]', () => {
    expect(getToolsByCapability(['stats'])).toEqual([statsTool])
  })
  it('codes → [codesTool]', () => {
    expect(getToolsByCapability(['codes'])).toEqual([codesTool])
  })
  it('summary → [summaryTool]', () => {
    expect(getToolsByCapability(['summary'])).toEqual([summaryTool])
  })
  it('add_student → [addStudentTool, importStudentsTool]', () => {
    expect(getToolsByCapability(['add_student'])).toEqual([addStudentTool, importStudentsTool])
  })
  it('range → [rangeTool]', () => {
    expect(getToolsByCapability(['range'])).toEqual([rangeTool])
  })
  it('set_student_meta → [setStudentMetaTool]', () => {
    expect(getToolsByCapability(['set_student_meta'])).toEqual([setStudentMetaTool])
  })
  it('revert → [revertEventTool]', () => {
    expect(getToolsByCapability(['revert'])).toEqual([revertEventTool])
  })
  it('tag → [tagTool]', () => {
    expect(getToolsByCapability(['tag'])).toEqual([tagTool])
  })
  it('delete → [deleteStudentTool]', () => {
    expect(getToolsByCapability(['delete'])).toEqual([deleteStudentTool])
  })
  it('class → 列班 + 建班 + 改班 + 存档 + 恢复', () => {
    expect(getToolsByCapability(['class'])).toEqual([
      listClassesTool,
      createClassTool,
      updateClassTool,
      archiveClassTool,
      restoreClassTool,
    ])
  })
  it('import_grades → 导入 + 改分 + 删考试', () => {
    expect(getToolsByCapability(['import_grades'])).toEqual([
      importGradesTool,
      setGradeTool,
      deleteExamTool,
    ])
  })
})

describe('getToolsByCapability — read / write 分组', () => {
  it('read 返回所有只读工具(含 tag,不含写操作)', () => {
    const tools = getToolsByCapability(['read'])
    const names = tools.map((t) => t.name)
    expect(names).toContain('eaa_score')
    expect(names).toContain('eaa_history')
    expect(names).toContain('eaa_search')
    expect(names).toContain('eaa_list_students')
    expect(names).toContain('eaa_ranking')
    expect(names).toContain('eaa_stats')
    expect(names).toContain('eaa_codes')
    expect(names).toContain('eaa_summary')
    expect(names).toContain('eaa_range')
    expect(names).toContain('eaa_tag') // GAP-1: tag 归入只读
    expect(names).not.toContain('eaa_add_event')
    expect(names).not.toContain('eaa_add_student')
    expect(names).not.toContain('eaa_set_student_meta')
    expect(names).not.toContain('eaa_revert_event')
    // R2+: read 还包含 3 个考试成绩工具(exams/exam_grades/student_grades)
    expect(names).toContain('eaa_exams')
    expect(names).toContain('eaa_exam_grades')
    expect(names).toContain('eaa_student_grades')
    // P5: read 一并可见 2 个 AI 批改工具(与考试成绩同级敏感度)
    expect(names).toContain('eaa_grading_overview')
    expect(names).toContain('eaa_grading_student')
    expect(names).toContain('eaa_list_classes')
    expect(tools.length).toBe(16)
  })

  it('write 返回 add_event + add_student + set_student_meta + revert + 建班/改班/存档/批量导入', () => {
    const tools = getToolsByCapability(['write'])
    expect(tools).toEqual([
      addEventTool,
      addStudentTool,
      setStudentMetaTool,
      revertEventTool,
      createClassTool,
      updateClassTool,
      archiveClassTool,
      restoreClassTool,
      importStudentsTool,
      importGradesTool,
      setGradeTool,
      deleteExamTool,
      gradingFromFilesTool,
      gradingSetStrategyTool,
      gradingPublishTool,
    ])
    expect(tools).not.toContain(deleteStudentTool)
  })

  it('read + write 应去重并合并', () => {
    const tools = getToolsByCapability(['read', 'write'])
    // read 16 个与 write 不重叠；write 含恢复班级、改分、删考试、改批改策略
    expect(tools.length).toBe(31)
    expect(tools).not.toContain(deleteStudentTool)
  })
})

describe('getToolsByCapability — 实验室独立授权', () => {
  it('lab_read 只含查询工具(台账四个 + 实验申请列表)，不隐含写入或学生 read', () => {
    expect(getToolsByCapability(['lab_read'])).toEqual([
      labListRoomsTool,
      labGetUnitTool,
      labSearchItemsTool,
      labCheckExperimentTool,
      labListApplicationsTool,
    ])
    expect(getToolsByCapability(['read'])).not.toContain(labListRoomsTool)
    expect(getToolsByCapability(['read'])).not.toContain(labListApplicationsTool)
  })

  it('lab_write 只含需教师确认的写入工具(台账三个 + 审批实验申请)', () => {
    expect(getToolsByCapability(['lab_write'])).toEqual([
      labImportSourceTool,
      labFillGapsTool,
      labUpsertItemTool,
      labDecideApplicationTool,
    ])
    expect(getToolsByCapability(['lab_read'])).not.toContain(labUpsertItemTool)
    expect(getToolsByCapability(['lab_read'])).not.toContain(labDecideApplicationTool)
    expect(getToolsByCapability(['lab_write'])).not.toContain(labListApplicationsTool)
  })

  it('all/* 不隐式授权实验室工具', () => {
    expect(getToolsByCapability(['all'])).not.toContain(labListRoomsTool)
    expect(getToolsByCapability(['all'])).not.toContain(labUpsertItemTool)
    expect(getToolsByCapability(['all'])).not.toContain(labDecideApplicationTool)
  })
})

describe('getToolsByCapability — 应用管理独立授权 (ADR 0016)', () => {
  const names = (capabilities: string[]) => getToolsByCapability(capabilities).map((t) => t.name)

  it('app_read 只含 app_status', () => {
    expect(names(['app_read'])).toEqual(['app_status'])
  })

  it('app_manage 只含七个写操作,不隐含 app_status', () => {
    expect(names(['app_manage'])).toEqual([
      'app_set_setting',
      'remote_start',
      'remote_stop',
      'remote_disconnect',
      'remote_pair',
      'remote_key_create',
      'remote_key_revoke',
    ])
    expect(names(['app_read'])).not.toContain('app_set_setting')
  })

  it('read / write / all / delete 都不隐式授予应用管理', () => {
    for (const capability of ['read', 'write', 'all', '*', 'delete', 'host-admin']) {
      for (const name of names([capability])) {
        expect(name === 'app_status' || name.startsWith('remote_') || name === 'app_set_setting').toBe(false)
      }
    }
  })

  it('config/agents.yaml: 只有 main 声明了 app_read / app_manage', () => {
    const raw = readFileSync(path.join(process.cwd(), 'config', 'agents.yaml'), 'utf8')
    const agents = raw.split(/\n  - id: /).slice(1)
    const holders = agents.filter((block) => /^ +- app_(read|manage)\b/m.test(block))
    expect(holders).toHaveLength(1)
    expect(holders[0]?.split('\n')[0]).toBe('main')
  })
})

describe('getToolsByCapability — 批改管理独立授权 (ADR 0023)', () => {
  const names = (capabilities: string[]) => getToolsByCapability(capabilities).map((t) => t.name)
  const isManage = (name: string) => GRADING_MANAGE_NAMES.includes(name)

  it('grading_write 只含九个批改管理工具,不隐含批改的读工具与建任务', () => {
    expect(names(['grading_write'])).toEqual([...gradingManageTools].map((t) => t.name))
    expect(names(['grading_write'])).toEqual(GRADING_MANAGE_NAMES)
    expect(names(['grading_write'])).not.toContain('eaa_grading_overview')
    expect(names(['grading_write'])).not.toContain('eaa_grading_from_files')
  })

  it('read / write / all / delete / grading 都不隐式授予批改管理', () => {
    for (const capability of ['read', 'write', 'all', '*', 'delete', 'grading']) {
      for (const name of names([capability])) {
        expect(isManage(name), `${capability} → ${name}`).toBe(false)
      }
    }
    for (const tool of gradingManageTools) {
      expect(allEAATools).not.toContain(tool)
      expect(dangerousEAATools).not.toContain(tool)
    }
  })

  it('config/agents.yaml: 只有 main 声明了 grading_write', () => {
    const raw = readFileSync(path.join(process.cwd(), 'config', 'agents.yaml'), 'utf8')
    const agents = raw.split(/\n  - id: /).slice(1)
    const holders = agents.filter((block) => /^ +- grading_write\b/m.test(block))
    expect(holders).toHaveLength(1)
    expect(holders[0]?.split('\n')[0]).toBe('main')
  })

  it('九个工具都归批改插件那条连接(与批改读写同一个 MCP server)', () => {
    for (const name of GRADING_MANAGE_NAMES) {
      expect(EAA_GRADING_TOOLS).toContain(name)
      expect(pluginForToolName(name).serverName, name).toBe('grading')
    }
  })

  it('main 拿得到批改管理工具,拿不到删除学生', () => {
    const toolNames = getToolsByCapability([
      'read',
      'grading',
      'grading_write',
      'lab_read',
      'lab_write',
    ]).map((t) => t.name)
    for (const name of GRADING_MANAGE_NAMES) expect(toolNames).toContain(name)
    expect(toolNames).not.toContain('eaa_delete_student')
  })
})

describe('getToolsByCapability — 组合 / 边界', () => {
  it('多项 capability 合并去重', () => {
    const tools = getToolsByCapability(['score', 'score', 'history'])
    expect(tools.length).toBe(2)
  })

  it('read + 单项 → 去重(单项已在 read 中)', () => {
    const tools = getToolsByCapability(['read', 'ranking'])
    expect(tools.length).toBe(16) // ranking 已在 read 中,read 共 16 个(含列班)
  })

  it('未知 capability → 空数组', () => {
    expect(getToolsByCapability(['unknown'])).toEqual([])
  })

  it('空数组 → 空结果', () => {
    expect(getToolsByCapability([])).toEqual([])
  })

  it('未知 + 已知混合: 只返回已知对应的', () => {
    const tools = getToolsByCapability(['unknown', 'score', 'another_unknown'])
    expect(tools).toEqual([queryScoreTool])
  })

  it('大小写: RANKING 与 ranking 等价', () => {
    expect(getToolsByCapability(['RANKING'])).toEqual([rankingTool])
    expect(getToolsByCapability(['Ranking'])).toEqual([rankingTool])
  })
})

describe('allEAATools — 集合完整性', () => {
  it('应包含全部 31 个安全工具(含恢复班级、改分、删考试、批改策略),且 name 唯一', () => {
    expect(allEAATools.length).toBe(31)
    const names = allEAATools.map((t) => t.name)
    expect(new Set(names).size).toBe(31)
    expect(names).toContain('eaa_update_class')
    expect(names).toContain('eaa_archive_class')
    expect(names).toContain('eaa_restore_class')
    expect(names).toContain('eaa_import_grades')
    expect(names).toContain('eaa_set_grade')
    expect(names).toContain('eaa_delete_exam')
    expect(names).toContain('eaa_grading_from_files')
    expect(names).toContain('eaa_grading_set_strategy')
    expect(names).toContain('eaa_grading_publish')
  })

  it('academics capability → 考试成绩 + AI 批改共 5 个只读工具', () => {
    const tools = getToolsByCapability(['academics'])
    const names = tools.map((t) => t.name).sort()
    expect(names).toEqual([
      'eaa_exam_grades',
      'eaa_exams',
      'eaa_grading_overview',
      'eaa_grading_student',
      'eaa_student_grades',
    ])
  })

  it('dangerousEAATools 仅含删除工具', () => {
    expect(dangerousEAATools).toEqual([deleteStudentTool])
    expect(allEAATools).not.toContain(deleteStudentTool)
  })

  it('grading capability → 读写 5 个批改工具', () => {
    const names = getToolsByCapability(['grading'])
      .map((t) => t.name)
      .sort()
    expect(names).toEqual([
      'eaa_grading_from_files',
      'eaa_grading_overview',
      'eaa_grading_publish',
      'eaa_grading_set_strategy',
      'eaa_grading_student',
    ])
  })

  it('main 的能力不含删除学生，但含改分、删考试、恢复班级和批改策略', () => {
    const names = getToolsByCapability([
      'read',
      'summary',
      'add_event',
      'add_student',
      'history',
      'search',
      'list',
      'ranking',
      'stats',
      'codes',
      'range',
      'revert',
      'class',
      'set_student_meta',
      'import_students',
      'import_grades',
      'grading',
      'lab_read',
      'lab_write',
    ]).map((t) => t.name)
    expect(names).not.toContain('eaa_delete_student')
    expect(names).toContain('eaa_restore_class')
    expect(names).toContain('eaa_set_grade')
    expect(names).toContain('eaa_delete_exam')
    expect(names).toContain('eaa_grading_set_strategy')
    expect(names).toContain('eaa_grading_from_files')
    expect(names).toContain('lab_list_rooms')
    expect(names).toContain('lab_upsert_item')
  })
})
