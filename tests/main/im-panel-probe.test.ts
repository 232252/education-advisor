// =============================================================
// batch 222 — 连接中心面板探针的判定逻辑(scripts/lib/im-panel-probe.mjs)
//
// 探针本身要 Electron 与打好的产物(tests/main/dsh-dist-panel.test.ts,接在
// npm run verify:dsh:boot 里);这里只用构造的结果钉住「什么算过、什么算不过」,
// 免得门禁在没人注意时变成永远绿。
// batch234 另钉一条:探针认的文案是中文的,探针自己的浏览器语言就必须钉成中文 ——
// 否则门禁的结论跟着 runner 的系统语言变。
// batch236 再钉一条:每一步都按可访问名称 / 可见文字点,不按像素坐标;探针的视口尺寸自己钉死 ——
// 否则门禁的结论跟着 runner 的窗口尺寸变。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  CHANNEL_LABELS,
  PANEL_LANGUAGE,
  PANEL_STEPS,
  PROBE_VIEWPORT,
  REQUIRED_TEXT,
  electronArgs,
  judgePanel,
} from '../../scripts/lib/im-panel-probe.mjs'

/** 一份「全好」的结果:每步都点到了、文字齐全、零报错 */
function goodResult() {
  const text = `${CHANNEL_LABELS.join(' ')} 扫码接入机器人 手动接入 尚未接入机器人`
  return {
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    httpErrors: [],
    failed: [],
    steps: PANEL_STEPS.map((step) => ({
      name: step.name,
      action: step.clickText
        ? `clicked <button> "${step.clickText}"`
        : step.clickLabel
          ? `clicked <button> "${step.clickLabel}"`
          : '',
      errorsAfter: 0,
      newErrors: [],
      screenshot: true,
      state: { dimPage: 1, dimLayout: 1, inputs: step.minInputs ?? 0, buttons: 24, text },
    })),
  }
}

describe('judgePanel', () => {
  it('路径覆盖:初屏、手动接入、扫码、全部频道、设置页;初屏必须出现的文字含全部频道', () => {
    expect(PANEL_STEPS.map((s) => s.name)).toEqual([
      'initial',
      'manual',
      'scan',
      ...CHANNEL_LABELS.map((_, i) => `channel-${String(i).padStart(2, '0')}`),
      'settings',
    ])
    expect(new Set(PANEL_STEPS.map((s) => s.name)).size).toBe(PANEL_STEPS.length) // 截图文件名不撞
    for (const label of CHANNEL_LABELS) expect(REQUIRED_TEXT, label).toContain(label)
    expect(REQUIRED_TEXT.slice(0, 2)).toEqual(['扫码接入机器人', '手动接入'])
  })

  it('全好的结果判过', () => {
    expect(judgePanel(goodResult())).toEqual({ ok: true, problems: [] })
  })

  it('面板没渲染出来 / 初屏缺文字 / 某步点不到 / 缺输入框 / 有报错 / 没截到图 —— 各自点名', () => {
    const noPanel = goodResult()
    noPanel.steps[0].state.dimPage = 0
    expect(judgePanel(noPanel).problems).toEqual([expect.stringContaining('面板没有渲染出来')])

    // 文字比对先压掉空白:入口被换行 / 空格拆开(「企业微信应用 (实验功能)」)算在
    const splitBySpace = goodResult()
    splitBySpace.steps[0].state.text = splitBySpace.steps[0].state.text.replace('飞书', '飞 书')
    expect(judgePanel(splitBySpace)).toEqual({ ok: true, problems: [] })

    const gone = goodResult()
    gone.steps[0].state.text = gone.steps[0].state.text.replace('飞书', '')
    expect(judgePanel(gone).problems).toEqual([expect.stringContaining('「飞书」')])

    const notFound = goodResult()
    notFound.steps[1].action = 'NOT FOUND'
    expect(judgePanel(notFound).problems).toEqual([expect.stringContaining('「manual」这一步找不到可点的元素')])

    const actionFailed = goodResult()
    actionFailed.steps.at(-1).action = 'ACTION FAILED: 页面里执行失败: TypeError'
    expect(judgePanel(actionFailed).problems).toEqual([expect.stringContaining('「settings」这一步点击失败')])

    const noInputs = goodResult()
    noInputs.steps[1].state.inputs = 0
    expect(judgePanel(noInputs).problems).toEqual([expect.stringContaining('「manual」这一步应有至少 2 个输入框,实际 0')])

    const errors = goodResult()
    errors.steps[3].errorsAfter = 2 // channel-00
    errors.steps[3].newErrors = ['TypeError: Cannot read properties of undefined', 'Failed to load resource']
    expect(judgePanel(errors).problems).toEqual([
      expect.stringContaining('「channel-00」这一步之后出现 2 条报错:TypeError: Cannot read'),
    ])

    const noShot = goodResult()
    noShot.steps[2].screenshot = false
    expect(judgePanel(noShot).problems).toEqual([expect.stringContaining('「scan」这一步没截到图')])
  })

  it('报错发生在两步之间(初屏加载期)也要报出来', () => {
    const r = goodResult()
    r.httpErrors.push('404 http://127.0.0.1:1/plugins/x/client.js')
    expect(judgePanel(r).problems).toEqual([expect.stringContaining('全程出现 1 条报错')])
  })

  it('结果缺 steps / 缺 initial → 不判过', () => {
    expect(judgePanel({}).ok).toBe(false)
    expect(judgePanel({ steps: [] }).problems).toEqual(['没有 initial 这一步的结果'])
  })
})

describe('探针的浏览器语言', () => {
  it('钉成中文:探针认的文案是中文的,而前端的界面语言跟着浏览器的 navigator.languages 走', () => {
    // batch234:发版流水线的 runner 是英文系统,面板渲染成 WeChat / Feishu,按中文文案去点的 18 步
    // 全部落空;本机是中文系统,这个依赖平时照不出来。门禁量的是「面板还能不能用」,
    // 不是「这台机器说什么语言」。
    expect(REQUIRED_TEXT.slice(0, 2).join('')).toMatch(/[\u4e00-\u9fff]/)
    expect(PANEL_LANGUAGE).toMatch(/^zh/)
  })

  it('起 Electron 的命令行带上语言开关,其余参数(入口脚本、调试端口、用户目录)照旧', () => {
    // 纯函数,不落盘:路径随便给
    const userDataDir = '/probe/userdata'
    expect(electronArgs({ port: 9333, userDataDir })).toEqual([
      expect.stringMatching(/im-panel-probe-electron\.cjs$/),
      `--lang=${PANEL_LANGUAGE}`,
      '--remote-debugging-port=9333',
      `--user-data-dir=${userDataDir}`,
    ])
  })
})

describe('探针怎么点、在多大的视口里点', () => {
  it('每一步都按可访问名称 / 可见文字点,不按像素坐标;设置页按「通用设置」', () => {
    // batch236:设置页原先是按固定坐标 (1248, 16) 点的 —— 面板的布局跟着窗口尺寸变,发版 runner 上
    // 隐藏窗口比本机窄,坐标落到视口外,「找不到可点的元素」;本机窗口够宽,这个依赖平时照不出来。
    for (const step of PANEL_STEPS) expect(step, step.name).not.toHaveProperty('clickAt')
    expect(PANEL_STEPS.at(-1)).toMatchObject({ name: 'settings', clickLabel: '通用设置', minInputs: 1 })
  })

  it('视口尺寸由探针自己钉死:CDP 的设备度量覆盖,不继承 runner 的窗口 / 缩放', () => {
    expect(PROBE_VIEWPORT).toEqual({ width: 1280, height: 800 })
  })
})
