# 教育参谋 v3.3.7-beta.7 CDP 全功能实测报告

- **实测日期**：2026-11-13（Asia/Shanghai）
- **被测版本**：3.3.7-beta.7（本地 win-unpacked，app.asar 已核对版本；与 GitHub Release v3.3.7-beta.7 同源，commit 8650889a）
- **实测方式**：CDP（Chrome DevTools Protocol）驱动隔离测试实例，逐功能操作 + 截图存证 + 接口落库核对
- **隔离措施**：独立 `--user-data-dir`（tmp/cdp-e2e/profile）+ 独立 `EAA_DATA_DIR`（tmp/cdp-e2e/eaa-data）+ 调试端口 9223；全程不触碰用户在用的安装版与真实数据
- **驱动与脚本**：tmp/cdp-e2e/driver.mjs、helpers.mjs、t1-boot-nav.mjs、t1-fix-wizard.mjs、t2-chat.mjs、t3-models-settings.mjs、t3-fix.mjs、t4-business-crud.mjs
- **证据目录**：截图 tmp/cdp-e2e/shots/（41 张），结果 tmp/cdp-e2e/results-t*.json

---

## 一、总体结论

| 指标 | 数量 |
|---|---|
| 实测功能点 | 44 |
| 通过 PASS | 41 |
| 失败 FAIL（真实缺陷） | 1 |
| 受限（无凭据，不伪造） | 2 |

**核心判断**：beta.7 的界面渲染、导航、对话页交互、设置、业务数据 CRUD（班级/学生/操行事件/考试/成绩/批改任务）全部实测通过，数据落库经接口二次核对。发现 1 个真实 UI 缺陷（斜杠菜单点选后不收起）。AI 真实生成与 AI 批改因隔离实例无模型凭据标「受限」，未伪造结果。

---

## 二、白屏卡点根因（上一会话遗留，本轮已解决）

**现象**：上一会话从助手 shell 启动的测试实例，主进程完全就绪（DB/18 agents/EAA doctor 通过），但渲染进程 JS 从不执行，连 data: URL 都白屏；而用户在用的安装版渲染正常。

**根因**：测试实例继承了助手 shell 注入的环境变量——`NODE_OPTIONS=--require <回收层 safe-delete.cjs>` 及一组 `QWEN_RECYCLE_*`、`ELECTRON_FORCE_RENDERER_ACCESSIBILITY` 等。打包态 Electron 渲染进程拒绝 NODE_OPTIONS（主进程日志 `node_bindings.cc: Most NODE_OPTIONs are not supported in packaged apps`），导致渲染 JS 无法启动。安装版从资源管理器启动、不带这些变量，故正常。**属测试环境污染，非应用代码缺陷。**

**解法**：启动测试实例前，在同一 shell 内清除 `QWEN_*`、`ELECTRON_*`、`NODE_OPTIONS`、`CHROME_*`、`WPK_*` 等注入变量再启动。清除后渲染立即恢复，无需切 dev 模式兜底。该经验已写入长期记忆，后续会话起隔离实例须先清环境。

**附带修复的测试基建问题**（非应用缺陷）：
- driver.mjs 的 `ev()` 原「先 evaluate 再 awaitPromise」在本环境取异步值落空 → 改为 `awaitPromise:true` 直等。
- 窗口失焦/最小化时 Chromium 停帧致截图挂起 → 截图改短超时多次重试 + 触发重绘兜底，并加 `Emulation.setFocusEmulationEnabled`。

---

## 三、逐功能实测明细

### T1 启动 / 引导 / 导航（F01–F09）

| 编号 | 功能 | 结果 | 证据/说明 |
|---|---|---|---|
| F01 | 启动落地仪表盘 | PASS | hash=#/dashboard（f01-dashboard.png） |
| F02 | 首用向导自动弹出 | PASS | 新数据目录无班级时弹出（f02-onboarding.png） |
| F03 | 向导 Esc 跳过 | PASS* | 欢迎页 Esc 刻意不关闭（防误触设计）；「跳过引导」正常关闭并写完成标记 ea.onboarding.done=1（f03-wizard-skipped.png）。*初判 FAIL 系测试把 Esc 派发到 document 且未区分欢迎页，复核后确认应用行为符合设计 |
| F04 | 仪表盘内容渲染 | PASS | 卡片/统计文本齐全 |
| F05 | 侧栏导航项齐全 | PASS | count=13 |
| F06 | 侧栏折叠/展开 Ctrl+B | PASS | 240→68→240（f06-sidebar-collapsed.png） |
| F07 | 命令面板 Ctrl+K 打开与搜索 | PASS | f07-palette.png |
| F08 | 主题切换 | PASS | false→true（f08-theme.png） |
| F09 | 通知中心打开 | PASS | f09-notifications.png |

### T2 对话页（F10–F21）

| 编号 | 功能 | 结果 | 证据/说明 |
|---|---|---|---|
| F10 | 对话页渲染与 Agent 选择器 | PASS | textarea=true，agentOptions=16（f10-chat-page.png） |
| F11 | 对话模式 普通/计划/代码编排 | PASS | standard/plan/ptc 三档切换生效（f11-mode-ptc.png） |
| F12 | 思考级别切换 | PASS | medium→off，共 7 档 |
| F13 | 新建会话 | PASS | 1→2（f13-new-session.png） |
| F14 | 会话切换高亮 | PASS | 点击切换并高亮 |
| F15 | 删除会话+二次确认 | PASS | 确认框→确认，2→1（f15-delete-confirm.png） |
| F16 | 斜杠菜单 弹出/过滤/点选填入 | PASS | 全量 6 项，/pl 过滤出 /plan，点选填入"/plan "（f16-slash-menu.png） |
| **F16b** | **斜杠菜单点选后自动收起** | **FAIL** | **点选后残留 1 个选项。真实缺陷，见第四节 P1** |
| F17 | 会话文件面板 展开/空态/刷新 | PASS | 默认收起，展开后空态+刷新正常（f17-files-panel.png） |
| F18 | 上下文状态条 | PASS | 上下文/输出上限/充裕状态齐全 |
| F19 | 清空显示+二次确认 | PASS | 确认框→确认→关闭（f19-clear-confirm.png） |
| F20 | 无凭据发送 优雅失败不卡死 | PASS | 无流式态残留，乐观态正确回滚（f20-send-no-credentials.png） |
| F21 | AI 对话真实生成（流式/多轮） | 受限 | 隔离实例未配置任何模型凭据，无法验证真实生成；不伪造 |

### T3 模型 / 连接中心 / 设置 / 关于（F22–F33）

| 编号 | 功能 | 结果 | 证据/说明 |
|---|---|---|---|
| F22 | 模型管理中心 渲染/搜索 | PASS | 搜索 deepseek 过滤生效（f22-models.png） |
| F23 | 连接中心弹层打开 Alt+C | PASS | viewport 渲染，进度"正在启动连接中心…"（f23-connection-center.png） |
| F23b | IM 宿主启动（无凭据） | PASS | 无报错；渠道登录需真实凭据，标受限（f23b-im-host.png） |
| F23c | 连接中心 Alt+C 开 / Esc 关 | PASS | opened=true closed=true（复核纠正初判） |
| F24 | 设置页 10 节齐全 | PASS | 通用/连接中心/本机WebUI/对话/MCP/诊断/日志/记忆/数据/关于（f24-settings.png） |
| F25 | 界面语言切换 zh→en→zh | PASS | 双向切换生效（f25-lang-en.png、f25-lang-zh.png）。初判 FAIL 系测试按中文 aria-label 定位、切英文后失效，改按 title 定位后通过 |
| F26 | 设置写入生效 | PASS | chat.maxTokens 4096→8192→还原 |
| F27 | 关于页版本核对 | PASS | version=3.3.7-beta.7，dsh=0.2.2-rc.1，dsh-im=5.10.0，Electron=45.0.0（f27-about.png）。各节默认收起，点开「关于」后读取 |
| F28 | 恢复默认二次确认（取消） | PASS | 确认框弹出后取消，未执行重置 |
| F29 | Agent 控制台页渲染 | PASS | f29-agents.png |
| F30 | 技能列表页渲染 | PASS | f30-skills.png |
| F31 | 任务调度中心页渲染 | PASS | f31-scheduler.png |
| F32 | 隐私控制中心页渲染 | PASS | f32-privacy.png |
| F33 | 报告页渲染 | PASS | f33-reports.png |

### T4 业务数据 CRUD（F34–F41，全部测试数据）

| 编号 | 功能 | 结果 | 证据/说明 |
|---|---|---|---|
| F34 | 新建班级（编号自动生成） | PASS | 七年级1班→autoId=G7-1，创建成功（f34-class-created.png） |
| F35 | 添加学生（必选班级） | PASS | 测试学生甲，班级必填校验生效（f35-student-added.png） |
| F36 | 学生操行事件添加 | PASS | 原因码 MONTHLY_ATTENDANCE +2，接口核对 events_count=1、score=102（f36-event-added.png） |
| F37 | 学业页+新建考试 | PASS | 测试月考创建成功（f37-exam-created.png） |
| F38 | 成绩录入保存（落库核对） | PASS | 语文 88/150，getGrades 接口确认落库（f38-grade-saved.png） |
| F39 | 新建批改任务（草稿） | PASS | 测试批改任务创建成功（f39-grading-created.png） |
| F40 | AI 批改真实执行 | 受限 | 隔离实例无模型凭据，无法验证真实批改；不伪造 |
| F41 | 仪表盘数据联动 | PASS | 学生总数 1、有效事件 1、总分数变动 +2.0（f41-dashboard-data.png） |

---

## 四、缺陷与分优先级改进建议

### P1（真实缺陷，建议修复）

**D1 斜杠指令菜单点选后不自动收起（F16b）**
- **现象**：输入 `/` 弹出 6 项指令菜单，点选 `/plan` 后输入框填入 `/plan `（带尾空格），但菜单仍残留 1 个选项不收起。
- **根因**：`src/renderer/pages/Chat/components/SlashCommandMenu.tsx:17-19` 以 `input.trim()` 判断是否含空格——`"/plan ".trim()` 得 `"/plan"` 无空格，仍满足弹出条件；而点选回调 `onSelect` 填入的正是带尾空格的 `/${name} `，意图是"已选指令、开始写参数"，但 trim 把尾空格抹掉导致判定失效。
- **影响**：点选指令后菜单持续遮挡输入区上方，需手动清空或继续输入才消失，交互不符合预期。
- **建议**：弹出判定改用未 trim 的原始 input 检测空格（`/\s/.test(input)`），或在点选后由父组件显式关闭菜单。属低风险前端改动，建议补一条组件测试钉死"点选后菜单消失"。

### P2（体验/健壮性观察，非阻塞）

- **O1 无凭据发送的失败提示不明显（F20）**：发送后乐观态正确回滚、无卡死，但页面上未见明确的"未配置模型/失败"文案（errHint=false）。建议无凭据时给出显式 toast 或引导去模型页配置，避免用户以为消息已发出。
- **O2 班级编号自动生成依赖名称含阿拉伯数字班号**：`computeAutoClassId` 从名称提取 `\d+` 作班号，"七年级1班"可生成 G7-1，但纯中文"测试一班"无法自动生成编号，保存被校验拦下且提示为通用 toast。建议对无法解析的名称给出更明确的编号填写引导。
- **O3 设置各节默认收起**：关于页版本等关键信息需点开才可见，自动化与用户首屏都易漏看。可考虑关于节默认展开或提供锚点直达。

### P3（测试基建/流程改进，非应用缺陷）

- **T1 隔离实例启动须先清助手 shell 注入变量**（白屏根因），已写入长期记忆；建议把"清环境 + 起实例 + 等端口"固化成一个启动脚本，避免下次再踩。
- **T2 断言应优先接口落库核对**：本轮 F36/F38 初版用页面文本断言出现假通过，改为 `eaa.history`/`academic.getGrades` 接口核对后才可靠。建议后续实测一律"UI 操作 + 接口核对"双证据。
- **T3 选择器应随语言/折叠态自适应**：aria-label 随语言变化、设置节默认收起，曾导致 F25/F27 初判失败。建议定位优先用稳定的 title/id/role，文本断言先确保目标节已展开。

### 受限项（无凭据，如实标注，不伪造）

- F21 AI 对话真实生成（流式/多轮）
- F40 AI 批改真实执行
- 连接中心各渠道（飞书/企微/钉钉/QQ/微信）真实登录

以上需真实模型凭据与渠道凭据，隔离实例未配置，无法验证真实链路。建议在具备凭据的环境补测，或由用户在安装版自行验证后反馈。

---

## 五、交付物清单

- 本报告：`docs/CDP_E2E_TEST_REPORT_20261113.md`
- 截图证据（41 张）：`tmp/cdp-e2e/shots/`
- 结构化结果：`tmp/cdp-e2e/results-t1.json`、`results-t1-fix.json`、`results-t2.json`、`results-t3.json`、`results-t3-fix.json`、`results-t4.json`
- 可复用测试脚本：`tmp/cdp-e2e/*.mjs`

**进程清理确认**：测试实例进程树已全部结束，调试端口 9223 已释放；用户在用的安装版应用（6 个进程）未受影响。

---

## 六、修复记录（2026-11-14，TDD 先红后绿 + CDP 复验）

针对第四节列出的应用层问题全部修复，另在复验中发现并修复 1 个真实缓存缺陷。每项先写失败测试（RED）→ 最小实现（GREEN）→ 重建包 CDP 复验。

### 已修复缺陷

| 编号 | 问题 | 修复 | 验证 |
|---|---|---|---|
| **D1 (P1)** | 斜杠菜单点选后不收起 | `SlashCommandMenu.tsx` 空格检测改用原始 `input`（`/\s/.test(input)`）而非 `trim()` 后的值，点选填入的 `"/plan "` 尾空格不再被抹掉 | 单测 2 例 + CDP FIX-D1：点选后菜单 present=false |
| **O1 (P2)** | 无凭据/零输出发送后无可见反馈 | `agent-bridge-slice.ts` idle 分支：非中止且零输出时，`result.status==='error'` → 错误 toast 指引配置模型；其余零输出 → 温和提示。真实无凭据路径走 error 事件本就有「错误:」气泡，复验确认运行结束后可见反馈、无流式态残留 | 单测 4 例 + CDP FIX-O1：错误气泡可见、streaming 残留=false |
| **O2 (P2)** | 班级名称无法解析班号时无填写引导 | `ClassFormDialog.tsx` 新建态编号为空且名称非空时显示琥珀色手动填写引导（双语 i18n） | 单测 4 例 + CDP FIX-O2：无数字名称出引导、含数字后引导消失且自动生成 G7-2 |
| **O3 (P2)** | 关于节默认收起，版本首屏不可见 | `AboutSection.tsx` 传 `defaultOpen`，版本信息首屏可见 | 单测 + CDP FIX-O3：expanded=true、版本可见 |
| **D2 (新发现, P1)** | 建班后立刻去学生页添加学生，班级下拉是旧缓存（空），提示"请先创建班级" | 共享 class store 有 3s TTL，建班只 force 刷新了班级页自身读取，未重置 `lastFetchedAt`，学生页非强制 fetch 命中旧缓存。新增 `invalidateClassCache()`，在建班/改班/存档/恢复/删除/向导建班成功后调用，重置 TTL 使下一处读取强制重拉 | 单测 3 例（写后 lastFetchedAt 归零、失败不失效）+ CDP：建班后学生表单立即含新班级、添加成功落库 |

### 测试基建改进（P3，非应用缺陷）

- **固化启动脚本** `tmp/cdp-e2e/start-instance.mjs`：spawn 前剥离助手 shell 注入变量（`NODE_OPTIONS`/`QWEN_*`/`ELECTRON_*` 等，白屏根因），支持 `start/stop/status` 与 `EA_CDP_PROFILE`/`EA_CDP_DATA` 全新目录复验；只管理本测试目录实例，不触碰安装版。
- **T4 脚本加固**：学生姓名输入精确匹配 `placeholder==='姓名...'`（原 `includes('姓名')` 误中搜索框）；表单确认按钮按"含班级 select 的容器"定位（学生页工具栏另有同名 aria-label=确认 按钮）；事件/学生落库改接口轮询核对。这些是测试脚本选择器问题，非应用缺陷。
- 新增测试纳入 `tmp/run-dsh-regression.mjs`；裸中文守卫行级白名单随导入行号漂移同步更新。

### 验证证据

- **单元测试**：新增/更新 6 个测试文件（slash-command-menu、chat-agent-bridge、class-form-dialog、class-form-cache、about-runtime-versions、settings-page），全部先红后绿。
- **回归**：`tmp/run-dsh-regression.mjs` **68/68 文件通过**；`npm run typecheck`、`npm run lint` 干净。
- **CDP 复验**（含全部修复的本地包，全新数据目录）：FIX-D1/O1/O2/O3 全 PASS；T1 启动导航、T2 对话页（F16b 转 PASS）、T3 模型/设置/关于、T4 业务 CRUD（F34–F41 全 PASS，仪表盘联动 学生 1/事件 1/+2.0）通过。
- 复验截图：`tmp/cdp-e2e/shots/fix-*.png`；结果：`tmp/cdp-e2e/results-fixes.json`。

### 仍受限（无凭据，不伪造）

F21 AI 真实生成、F40 AI 批改、渠道真实登录——需真实凭据，隔离实例未配置，维持「受限」标注。

**改动范围**：10 个源文件 + 6 个测试文件（+139/−8 行），未改 DSH/vendor，未动连接中心与教师对话主链路。修复在本地 win-unpacked 已验证；如需发布到 GitHub Release，另行推送触发云端打包。