// =============================================================
// 主从页面的紧凑分支 (ADR 0015) — 智能体 / 技能 / MCP / 报告 / 批改
// 数据钩子换成替身, 只看版面: 紧凑布局下「一次只显示一栏」, 详情带返回;
// 桌面布局下列表与详情 (或空状态) 左右并存, 不传返回
// =============================================================

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  compact: true,
  agents: {} as Record<string, unknown>,
  skills: {} as Record<string, unknown>,
  mcp: {} as Record<string, unknown>,
  reports: {} as Record<string, unknown>,
  grading: {} as Record<string, unknown>,
  calls: { selectAgent: vi.fn(), closeEditor: vi.fn(), setSelectedId: vi.fn(), closePreview: vi.fn(), selectTask: vi.fn() },
}))

vi.mock('../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => state.compact,
}))

// ── 智能体 ──
vi.mock('../../../src/renderer/pages/Agents/hooks/useAgentsData', () => ({ useAgentsData: () => state.agents }))
vi.mock('../../../src/renderer/pages/Agents/components/AgentListSidebar', () => ({
  AgentListSidebar: () => <div data-testid="agent-list-stub" />,
}))
vi.mock('../../../src/renderer/pages/Agents/components/AgentDetailPanel', () => ({
  AgentDetailPanel: (props: { onBack?: () => void }) => (
    <div data-testid="agent-detail-stub" data-has-back={String(typeof props.onBack === 'function')}>
      {props.onBack && (
        <button type="button" data-testid="agent-stub-back" onClick={props.onBack}>
          back
        </button>
      )}
    </div>
  ),
}))

// ── 技能 ──
vi.mock('../../../src/renderer/pages/Skills/hooks/useSkillsData', () => ({ useSkillsData: () => state.skills }))
vi.mock('../../../src/renderer/pages/Skills/components/SkillListItem', () => ({
  SkillListItem: () => <div data-testid="skill-item-stub" />,
}))
vi.mock('../../../src/renderer/pages/Skills/components/SkillEditor', () => ({
  SkillEditor: (props: { onBack?: () => void }) => (
    <div data-testid="skill-editor-stub" data-has-back={String(typeof props.onBack === 'function')}>
      {props.onBack && (
        <button type="button" data-testid="skill-stub-back" onClick={props.onBack}>
          back
        </button>
      )}
    </div>
  ),
}))

// ── MCP ──
vi.mock('../../../src/renderer/pages/Skills/hooks/useMcpServers', () => ({ useMcpServers: () => state.mcp }))
vi.mock('../../../src/renderer/pages/Skills/components/McpServerList', () => ({
  McpServerList: () => <div data-testid="mcp-list-stub" />,
}))
vi.mock('../../../src/renderer/pages/Skills/components/McpServerCard', () => ({
  McpServerCard: () => <div data-testid="mcp-card-stub" />,
}))
vi.mock('../../../src/renderer/pages/Skills/components/McpEnabledBanner', () => ({ McpEnabledBanner: () => null }))
vi.mock('../../../src/renderer/pages/Skills/components/McpServerForm', () => ({ McpServerForm: () => null }))
vi.mock('../../../src/renderer/pages/Skills/components/PresetTemplates', () => ({ PresetTemplates: () => null }))

// ── 报告 ──
vi.mock('../../../src/renderer/pages/Reports/hooks/useReportsData', () => ({ useReportsData: () => state.reports }))
vi.mock('../../../src/renderer/pages/Reports/components/LazyMarkdownReport', () => ({
  LazyMarkdownReport: () => <div data-testid="report-markdown-stub" />,
}))

// ── 批改 (页面自己还会拉班级 / 学生 / 学业配置) ──
vi.mock('../../../src/renderer/pages/Grading/hooks/useGradingData', () => ({ useGradingData: () => state.grading }))
vi.mock('../../../src/renderer/pages/Grading/components/TaskDetail', () => ({
  TaskDetail: (props: { onClose: () => void }) => (
    <div data-testid="grading-detail-stub">
      <button type="button" data-testid="grading-stub-close" onClick={props.onClose}>
        close
      </button>
    </div>
  ),
}))
vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    eaa: { listStudents: async () => ({ success: true, data: { students: [] } }) },
    class: { list: async () => ({ success: true, data: [] }) },
    academic: { getConfig: async () => ({ success: false }) },
  }),
  errText: (e: unknown) => String(e),
}))

import { AgentsPage } from '../../../src/renderer/pages/Agents/AgentsPage'
import { GradingPage } from '../../../src/renderer/pages/Grading/GradingPage'
import { ReportsPage } from '../../../src/renderer/pages/Reports/ReportsPage'
import { McpTab } from '../../../src/renderer/pages/Skills/tabs/McpTab'
import { SkillsTab } from '../../../src/renderer/pages/Skills/tabs/SkillsTab'
import { resetClassStoreForTest } from '../../../src/renderer/stores/class/store'
import { resetStudentStoreForTest } from '../../../src/renderer/stores/student/store'

const noop = () => {}
/** 没用到的回调一律给空函数: 这里只看版面, 钩子返回值的其余字段不参与 */
const callbacks = (names: string[]) => Object.fromEntries(names.map((name) => [name, noop]))

const agentDetail = { id: 'ag1', name: '教育参谋', status: 'idle' }
const skill = { name: 'a', description: '', content: '# a', source: 'user', filePath: '/skills/a.md' }
const mcpServer = { id: 'm1', name: 'filesystem', enabled: true, connected: false }
const gradingTask = {
  id: 't1',
  name: '期中卷',
  status: 'draft',
  semester: '2026 秋',
  className: '',
  papers: [],
  rubric: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  resetStudentStoreForTest()
  resetClassStoreForTest()
  state.agents = {
    ...callbacks(['fetchAgents', 'toggleAgent', 'updateAgent', 'runAgent', 'abortAgent', 'saveSoul', 'saveRules']),
    agents: [{ id: 'ag1', name: '教育参谋', enabled: true }],
    loading: false,
    selectedAgentId: null,
    selectedDetail: null,
    detailLoading: false,
    selectAgent: state.calls.selectAgent,
  }
  state.skills = {
    ...callbacks([
      'setEditContent', 'setDirty', 'setShowNewForm', 'setNewName', 'setNewDesc', 'setNewContent',
      'loadSkills', 'handleSelect', 'handleSave', 'handleDelete', 'handleCreate', 'handleImport', 'handleFileSelected',
    ]),
    skills: [skill],
    loading: false,
    selected: null,
    editContent: '',
    dirty: false,
    saving: false,
    showNewForm: false,
    newName: '',
    newDesc: '',
    newContent: '',
    editingName: false,
    setEditingName: noop,
    editNameValue: '',
    setEditNameValue: noop,
    setSelected: noop,
    fileInputRef: { current: null },
    confirmState: { open: false },
    setConfirmState: noop,
    userMenuJson: '[]',
    closeEditor: state.calls.closeEditor,
  }
  state.mcp = {
    ...callbacks([
      'setShowForm', 'setEditingServer', 'setShowPresets', 'setPresetDraft', 'loadTools', 'handleToggleMcp',
      'handleTest', 'handleConnect', 'handleDisconnect', 'handleToggleEnabled', 'handleDelete', 'handleEdit', 'handleFormSubmit',
    ]),
    servers: [mcpServer],
    loading: false,
    mcpEnabled: true,
    selectedId: null,
    setSelectedId: state.calls.setSelectedId,
    toolsCache: {},
    toolsLoadingId: null,
    toolsErrorMap: {},
    showForm: false,
    editingServer: null,
    showPresets: false,
    presetDraft: null,
    selected: null,
  }
  state.reports = {
    ...callbacks(['select', 'fetchList', 'generateNow', 'downloadSelected']),
    entries: [{ name: 'weekly_report_1.md', size: 1, mtimeMs: 1, ext: '.md' }],
    loading: false,
    error: null,
    selectedName: null,
    content: '',
    contentLoading: false,
    generating: false,
    downloading: false,
    closePreview: state.calls.closePreview,
  }
  state.grading = {
    ...callbacks([
      'updateTask', 'deleteTask', 'setStatus', 'importPapers', 'assignPaper', 'removePaper', 'mergePapers',
      'runGrading', 'regradePapers', 'identifyPapers', 'abortGrading', 'refresh', 'publish', 'saveReview',
      'loadTasks', 'clearFeedback',
    ]),
    detail: null,
    tasks: [gradingTask],
    loading: false,
    busy: false,
    errorMsg: null,
    notice: null,
    selectTask: state.calls.selectTask,
  }
})
afterEach(cleanup)

describe('AgentsPage 紧凑布局', () => {
  it('没选 Agent 只有列表; 选了只剩详情, 详情拿到返回回调 (回到列表)', () => {
    state.compact = true
    const page = render(<AgentsPage />)
    expect(screen.getByTestId('agent-list-stub')).toBeTruthy()
    expect(screen.queryByTestId('agent-detail-pane')).toBeNull()

    state.agents = { ...state.agents, selectedAgentId: 'ag1', selectedDetail: agentDetail }
    page.rerender(<AgentsPage />)
    expect(screen.queryByTestId('agent-list-stub')).toBeNull()
    expect(screen.getByTestId('agent-detail-pane')).toBeTruthy()
    expect(screen.getByTestId('agent-detail-stub').getAttribute('data-has-back')).toBe('true')
    fireEvent.click(screen.getByTestId('agent-stub-back'))
    expect(state.calls.selectAgent).toHaveBeenCalledWith(null)
  })

  it('桌面布局: 列表与详情并存, 详情拿不到返回回调', () => {
    state.compact = false
    state.agents = { ...state.agents, selectedAgentId: 'ag1', selectedDetail: agentDetail }
    render(<AgentsPage />)
    expect(screen.getByTestId('agent-list-stub')).toBeTruthy()
    expect(screen.getByTestId('agent-detail-stub')).toBeTruthy()
    expect(screen.queryByTestId('agent-detail-pane')).toBeNull()
    expect(screen.getByTestId('agent-detail-stub').getAttribute('data-has-back')).toBe('false')
  })
})

describe('SkillsTab 紧凑布局', () => {
  it('没选技能只有列表; 选了只剩编辑器, 编辑器拿到返回回调', () => {
    state.compact = true
    const page = render(<SkillsTab />)
    expect(screen.getByTestId('skills-list-pane')).toBeTruthy()
    expect(screen.queryByTestId('skills-editor-pane')).toBeNull()

    state.skills = { ...state.skills, selected: skill }
    page.rerender(<SkillsTab />)
    expect(screen.queryByTestId('skills-list-pane')).toBeNull()
    expect(screen.getByTestId('skills-editor-pane')).toBeTruthy()
    expect(screen.getByTestId('skill-editor-stub').getAttribute('data-has-back')).toBe('true')
    fireEvent.click(screen.getByTestId('skill-stub-back'))
    expect(state.calls.closeEditor).toHaveBeenCalledTimes(1)
  })

  it('桌面布局: 列表与编辑区并存, 编辑器拿不到返回回调', () => {
    state.compact = false
    state.skills = { ...state.skills, selected: skill }
    render(<SkillsTab />)
    expect(screen.queryByTestId('skill-item-stub')).toBeTruthy()
    expect(screen.queryByTestId('skills-list-pane')).toBeNull()
    expect(screen.getByTestId('skill-editor-stub').getAttribute('data-has-back')).toBe('false')
  })
})

describe('McpTab 紧凑布局', () => {
  it('没选服务器只有列表; 选了只剩详情, 返回键回到列表', () => {
    state.compact = true
    const page = render(<McpTab />)
    expect(screen.getByTestId('mcp-list-stub')).toBeTruthy()
    expect(screen.queryByTestId('mcp-detail-pane')).toBeNull()

    state.mcp = { ...state.mcp, selectedId: 'm1', selected: mcpServer }
    page.rerender(<McpTab />)
    expect(screen.queryByTestId('mcp-list-stub')).toBeNull()
    const detail = screen.getByTestId('mcp-detail-pane')
    expect(within(detail).getByTestId('mcp-card-stub')).toBeTruthy()
    fireEvent.click(within(detail).getByTestId('mcp-back'))
    expect(state.calls.setSelectedId).toHaveBeenCalledWith(null)
  })

  it('桌面布局: 列表与详情并存, 没有返回键', () => {
    state.compact = false
    state.mcp = { ...state.mcp, selectedId: 'm1', selected: mcpServer }
    render(<McpTab />)
    expect(screen.getByTestId('mcp-list-stub')).toBeTruthy()
    expect(screen.queryByTestId('mcp-card-stub')).toBeTruthy()
    expect(screen.queryByTestId('mcp-back')).toBeNull()
    expect(screen.queryByTestId('mcp-detail-pane')).toBeNull()
  })
})

describe('ReportsPage 紧凑布局', () => {
  it('没点开报告只有列表; 点开后整屏阅读, 返回键回到列表', () => {
    state.compact = true
    const page = render(<ReportsPage />)
    expect(screen.getByTestId('reports-list-pane')).toBeTruthy()
    expect(screen.queryByTestId('reports-preview-pane')).toBeNull()
    expect(screen.queryByTestId('page-back')).toBeNull()

    state.reports = { ...state.reports, selectedName: 'weekly_report_1.md', content: '# 周报' }
    page.rerender(<ReportsPage />)
    expect(screen.queryByTestId('reports-list-pane')).toBeNull()
    const preview = screen.getByTestId('reports-preview-pane')
    expect(within(preview).getByTestId('report-markdown-stub')).toBeTruthy()
    fireEvent.click(screen.getByTestId('page-back'))
    expect(state.calls.closePreview).toHaveBeenCalledTimes(1)
  })

  it('桌面布局: 列表与预览并存, 没有返回键', () => {
    state.compact = false
    state.reports = { ...state.reports, selectedName: 'weekly_report_1.md', content: '# 周报' }
    render(<ReportsPage />)
    expect(screen.getByRole('button', { name: /weekly_report_1\.md/ })).toBeTruthy()
    expect(screen.getByTestId('report-markdown-stub')).toBeTruthy()
    expect(screen.queryByTestId('page-back')).toBeNull()
  })
})

describe('GradingPage 紧凑布局', () => {
  // 批改页现在读路由上的查询参数(通知中心点开一条批完汇报直达任务), 渲染要在 Router 里
  const page = () => (
    <MemoryRouter>
      <GradingPage />
    </MemoryRouter>
  )

  it('没选任务只有任务列表; 选了整屏看详情 (详情头部自带关闭键), 列表不占位', async () => {
    state.compact = true
    const rendered = render(page())
    expect(screen.getByTestId('grading-task-list')).toBeTruthy()
    expect(screen.queryByTestId('grading-detail-pane')).toBeNull()

    state.grading = { ...state.grading, detail: gradingTask }
    rendered.rerender(page())
    expect(screen.getByTestId('grading-detail-pane')).toBeTruthy()
    expect(screen.getByTestId('grading-detail-stub')).toBeTruthy()
    expect(screen.queryByTestId('grading-task-list')).toBeNull()
    fireEvent.click(screen.getByTestId('grading-stub-close'))
    expect(state.calls.selectTask).toHaveBeenCalledWith(null)
  })

  it('桌面布局: 选了任务之后列表与详情分栏并存', () => {
    state.compact = false
    state.grading = { ...state.grading, detail: gradingTask }
    render(page())
    expect(screen.getByRole('button', { name: /期中卷/ })).toBeTruthy()
    expect(screen.getByTestId('grading-detail-stub')).toBeTruthy()
    expect(screen.queryByTestId('grading-detail-pane')).toBeNull()
    expect(screen.queryByTestId('grading-task-list')).toBeNull()
  })
})
