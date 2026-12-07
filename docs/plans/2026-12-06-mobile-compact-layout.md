# 手机紧凑布局、AI 权限补齐与中继入口页：实施计划

- 日期：2026-12-06
- 性质：实施计划（三个**互不叠放**的 PR，都从 `origin/main` 开出；只开不合并）
- 基线：`origin/main` = `88d00ab9`（release 3.3.7-beta.19）
- 关联文档：[调研报告](../research/2026-12-06-remote-access-mobile-usability.md)（现象 → 根因 → 方案 → 验证清单，含 AI 权限现状）、
  [ADR 0015 紧凑布局](../decisions/0015-mobile-compact-layout.md)、[远程访问与 P2P 中继](../REMOTE_ACCESS.md)、
  [对话的工具与产品界面边界](../CHAT_TOOL_SKILL_BOUNDARIES.md)

---

## 0. 结论

用户的一条反馈拆成三件事。三只 PR 触及的文件互不重叠，所以不做叠放（叠放的 PR 在改指到 `main` 之前不跑 CI / CodeQL）。

| PR | 分支 | 内容 | 生效条件 |
| --- | --- | --- | --- |
| A | `feat/mobile-compact-layout` | 手机紧凑布局 + 远程连接体验 + 探针逐页扫描（渲染层） | 随桌面版发布 |
| B | `feat/ai-lab-remote-tools` | AI 工具：实验申请、应用状态、受限的设置写入、远程访问操作（主进程） | 随桌面版发布 |
| C | `fix/relay-entry-mobile` | 中继的配对 / 恢复 / 申请三个入口页的手机适配（`server/`） | **合并后还要重新部署线上中继** |

按用户要求，这一轮**不合并、不更新线上中继、不发版**。

**不在范围**：手机端「设置只读、远程访问管理只在电脑端」的边界；独立手机 App / 离线；更多表格的卡片化；批改页的专门排布。

---

## 1. PR A：手机紧凑布局

根因与证据见调研报告第一节。设计取舍见 ADR 0015。

### 1.1 基础

| 改动 | 文件 |
| --- | --- |
| `useCompactLayout()`：`matchMedia('(max-width: 767px)')` + `useSyncExternalStore`；`matchMedia` 不存在时为 false；给 `<html>` 打 `data-viewport` | `src/renderer/hooks/useCompactLayout.ts`（新增） |
| 软键盘弹出时按可视视口收缩根高度 | `src/renderer/hooks/useVisualViewport.ts`（新增） |
| viewport 加 `viewport-fit=cover` | `src/renderer/index.html` |
| 只在窄屏生效的全局规则：禁下拉刷新、去点击高亮、输入控件 16px、`100dvh` | `src/renderer/styles/globals.css` |

### 1.2 外壳与抽屉

| 改动 | 文件 |
| --- | --- |
| 顶栏 + 底部标签栏（仪表盘 / 对话 / 学生 / 学业 / 更多） | `src/renderer/layouts/CompactShell.tsx`（新增） |
| `MainLayout` 按 `compact` 分支，桌面分支原样保留 | `src/renderer/layouts/MainLayout.tsx` |
| 全屏抽屉（标题 / 返回 / 滚动内容） | `src/renderer/components/Sheet.tsx`（新增） |

### 1.3 共用件

`PageHeader`（操作区换行）、`Tabs`（横向可滚）、`SettingRow`（上下堆叠）、`SplitPane`（上下堆叠）、
`ModelSelector` / `ClassFormDialog` / `TaskCreateDialog`（加宽度上限）、`Button` 与 `btnStyle`（紧凑布局下最小高度 40px）、
`ContextMenu`（输入框不再拦截系统菜单；带 `data-ctx-menu` 的元素长按呼出）。

### 1.4 页面

统一写法：`const compact = useCompactLayout()`。主从布局改成「一次只显示一栏，详情带返回」；侧栏式的选择器进 `Sheet`，
里面包的还是原来那个组件。对话页另处理输入法组字中的回车与发送键提示。

### 1.5 远程连接体验

| 改动 | 文件 |
| --- | --- |
| 退避重连时派发 `ea:host-connection`；回到前台、网络恢复时立即重连 | `src/renderer/lib/web-bridge.ts` |
| 顶部横幅「与电脑的连接中断，正在重连…」 | `src/renderer/components/HostConnectionBanner.tsx`（新增） |
| 连接失败页加「重试」；远程页面给「重新连接」（指向 `/resume`） | `src/renderer/lib/connecting-screen.ts`（新增，从 `main.tsx` 抽出） |

### 1.6 探针

`verify:webui:boot` 新增「紧凑布局逐页扫描」：390×844 与 375×667 下遍历全部路由，硬断言
① 文档不横向溢出 ② 内容区宽度不小于视口的 90% ③ 可见输入控件字号不小于 16px ④ 没有写死宽度超出屏幕的元素。
`EA_PROBE_SHOTS=1` 时逐页截图到 `tmp/mobile-shots/` 供人工核对。真中继那段加一条：手机路径下底部标签栏在、侧边栏不在。

---

## 2. PR B：AI 权限补齐

| 改动 | 文件 |
| --- | --- |
| `lab_list_applications`（`lab_read`）、`lab_decide_application`（`lab_write` + 教师确认） | `src/main/services/eaa/tools/lab-application-tools.ts`（新增），并入 `registry.ts` 与 `EAA_LAB_TOOLS` |
| 应用管理域：`app_read` → `app_status`；`app_manage` → `app_set_setting`、`remote_start`、`remote_stop`、`remote_disconnect`、`remote_pair`、`remote_key_create`、`remote_key_revoke` | `src/main/services/agent/app-tools.ts`（新增）；`agent/tools.ts` 按能力注入；`config/agents.yaml` 只授予 `main` |
| 新的确认类型 `settings-write`、`remote-control`；未知类型不再落进「删除考试」的文案 | `src/main/services/teacher-confirm.ts`、`src/shared/api/teacher-confirm.ts`、`src/renderer/components/TeacherConfirmHost.tsx` |
| 设置写入与界面同一条校验 / 联动路径 | 从 `src/main/ipc/settings-handlers.ts` 抽出副作用函数 |
| `remote_pair` / `remote_key_create` 后电脑端弹出「远程控制」面板 | 新增仅桌面端（`native-device`）的事件通道 |
| 技能、提示词、边界文档 | `skills/LAB_LEDGER.md`、`agents/main/AGENTS.md`、`docs/CHAT_TOOL_SKILL_BOUNDARIES.md`、`docs/EAA_BRIDGE.md`、`docs/REMOTE_ACCESS.md` |

三条硬线：`app_set_setting` 只认五个键；每个写操作先 `requireTeacherConfirm`；凭据（配对码、访问钥匙、密码、设备私钥）
不出现在任何工具返回值里。中继账号登录不开放。

---

## 3. PR C：中继入口页

`pair.html` 套上居中栏、输入框占满一行、按钮不小于 48px、禁下拉刷新；三个入口页补 `viewport-fit=cover`。
文件在 `server/internal/relay/web/`，**合并后要重新部署线上中继才生效**。

---

## 4. 门禁

- 每只 PR 先红后绿；`npm run typecheck`、`npm run lint`、`npm test`（新写或改过的渲染层测试另用
  `EA_SLOW_SCHEDULER_DELAY_MS=60` 各跑几遍）、`npm run doc:check`（新增文件后先 `npm run doc:stats`）、
  `npm run prompt:lint`、`npm run privacy:gate`、`npm run check:bundle`；PR B 另跑 `npm run ipc:contract`；
  PR C 另跑 `cd server && go test -race ./... && go vet ./...`。门禁输出重定向到文件再看退出码。
- PR A 另跑 `npm run verify:webui:boot`（含逐页扫描）。
- 变异检查：去掉 AI 工具的白名单或教师确认、把紧凑分支恒置假，对应测试必须变红。
- 推送后等三平台 CI + CodeQL 全绿，处理告警与未解决的审查对话。

---

## 5. 合并与部署顺序（待用户拍板，这一轮不做）

1. PR A 与 PR B 都改了 i18n 字典与 CHANGELOG，合并第二只之前先变基。
2. 三只都合并后再部署线上中继（一次带上 PR C 与上一轮第 2、3 批的中继侧改动），然后发下一个 beta。
3. 中继重启时在线手机断几秒；凭访问钥匙配对过的手机会自动恢复。
