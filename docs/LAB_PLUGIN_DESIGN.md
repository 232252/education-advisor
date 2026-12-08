# LabPilot / `eaa-lab` 实验室管理插件设计

- 状态：M1 已实现并通过真实 Electron/Rust 闭环；M2/M3 为后续路线
- 日期：2026-12-01
- 来源：`实验室管理插件产品设计与落地方案.docx`（v1.2，2026-11-16）与 `prototype-html/prototype-lab-manager-v1.html`
- 架构边界：[实验室数据归属 ADR](./decisions/0011-lab-data-ownership.md)、[统一适配路线图](./DSH_ADAPTATION_ROADMAP.md)

## 1. 产品定位

LabPilot 把 Building → Floor → Room → Unit → Layer → Item 变成可视化、可操作、可渐进补全的本地台账。界面保持“一个输入框 + 一张图 + 一张卡片”，复杂能力收进高级面板。

- 泛化：化学、物理、生物共用模型与渲染，场景差异来自模板和标准库，不复制业务代码。
- 渐进补全：有资料就显示，缺资料生成占位和缺口清单，绝不虚构确定数据。
- AI 辅助、人负责：AI 预填必须带来源和置信度，写入/删除/导入由教师确认，可撤销。
- 数据本地优先：台账不含学生个人信息；云端解析需显式授权。
- 双视图：平面图用于定位和比例表达，立体图用于空间理解；正式建模可后置 WebGL。

## 2. 原型事实与差距

原型已实现房间/柜体/分层器材、搜索、批量、缺口核对、实验清单、JSON 导出、平面/立体示意和一句话交互素材，但当前仍是概念原型：

- 数据在内存，只有视图保存在 localStorage。
- “AI 导入/补齐”是定时器和固定模板，不是 OCR、模型或文件解析。
- 没有 IPC、MCP、dsh bundle、持久化或权限。
- PhET 使用未 sandbox 的远程 iframe。
- 标准库只有精选子集，不能当全量权威库。

因此原型只作为交互规格和视觉输入，不能直接打包成生产插件。

## 3. 数据模型

| 实体 | 关键字段 | 约束 |
|:---|:---|:---|
| Building | id、name、floors[] | 学校本地场所标识 |
| Floor | id、buildingId、name、order | 稳定排序 |
| Room | id、floorId、name、width、depth、unitIds、experimentIds、sourceIds | 尺寸用于平面比例 |
| Unit | id、roomId、code、name、category、kind、x/y/width/depth/height、layers[]、missingFields[]、sourceId、confidence、status | kind=placeholder；status=complete/partial/unknown |
| Layer | id、name、order、items[] | 支持排序 |
| Item | id、name、spec、quantity、unit、status、note、standardRefs[] | status=ok/missing；待复核进入 note/状态而非伪造确定值 |
| Experiment | id、name、tag、needs[{name,spec?,quantity}] | 需求与库存分开 |
| Source | id、file、rows、state、time、parser | xlsx/照片/扫描件/AI 样例均可溯源 |
| StandardRef | id、kind、source、version、locator | JY/T、SDS、GHS、课标实验等 |

完整度权重（完整 1、部分 0.6、占位 0.1）仅作展示，不作考核。所有 AI 推断值必须保留 `sourceId` 和 `confidence`，不得覆盖人工已填字段。

## 4. 写入与确认

Rust EAA CLI 是唯一写入者，建议新增 `lab` 子命令族：

- `lab init`：创建空台账，不覆盖已有文件。
- `lab get` / `lab export`：读取或导出结构化数据。
- `lab import --file ... --dry-run`：解析并返回变更预览。
- `lab apply --plan ...`：应用已确认计划，要求计划版本与当前台账一致。
- `lab unit-upsert`、`lab item-upsert`、`lab item-delete`：单一资源变更。
- `lab check-experiment`：只读缺口核对。
- `lab undo --change-id ...`：通过变更记录恢复，不删除审计历史。

约束：

- 使用现有共享/排他锁和 `atomic_write_json()`。
- 损坏 JSON 显式失败，不自动重置。
- 批量导入先完整校验，再一次性替换；中途失败不得留下半份台账。
- 删除采用软删除或可撤销变更记录，保留来源和审计。
- 宿主 MCP 工具再次校验写入权限和教师确认，不能只依赖模型侧工具表。

### 总开关与台账之外的数据（2026-12 补充）

- 设置里有实验室管理总开关 `general.labEnabled`（默认开）。关闭只隐藏入口：侧栏、全局搜索、技能页的「打开实验室」都不再出现，
  `/lab` 重定向回首页；器材数据保留，重新打开即恢复。不能只靠渲染层藏入口——主进程在每一次 `lab:*` 读写前强制检查
  （`src/main/services/lab/lab-switch.ts`），局域网 / 远程面与 AI 工具（`runLab`、`import_source`、`fill_gaps`、`upsert_item`）同样被拒。
- **实验申请**是台账之外的流程数据，由主进程持有：`<数据目录>/lab/applications.json`（原子写），**不写 `lab.json`**，
  Rust `eaa lab` 也不认识它。申请来自外网申请人经中继转来的正文，按不可信输入校验（类型、长度、控制字符）后入库，
  保存提交时的实验名称快照，台账改名或删除不影响已提交申请的展示。最多 5000 条，满了提示清理而不是悄悄丢旧的。
  数据归属的取舍见 [ADR 0013](decisions/0013-lab-applications-and-relay-login.md)。

### 初始化与空状态（2026-12 补充）

「还没初始化」与「已初始化但没有房间」在数据上都是空的，页面上必须分开引导：前者才出现「初始化台账」按钮，后者只指向「JSON 台账导入」。
对已建好的台账再点初始化会被 `lab init` 拒绝（`os error 183`）——2026-12-08 就有照着页面提示点初始化、连点两次都报错的实例。

- `lab:init` 在宿主这一层可重复：`lab init` 失败后台账读得出来（另一扇窗口或手机刚初始化过、页面还停在旧状态）就按成功返回
  `status: 'existing'`，什么也不覆盖；读不出来（损坏、版本不符）才把失败原样交回。CLI 的约定不变——只创建、绝不覆盖。
- `lab:get` 失败时宿主按台账文件在不在分流（`<数据目录>/lab/lab.json`，与 Rust `lab_path()` 同一路径，不比对报错文案）：
  文件不在返回 `code: 'ledger_missing'`，页面显示初始化卡片、不报红；文件在但读不出来照常失败（损坏数据必须显式报错，不自动重置）。

## 5. dsh 插件契约

- bundle：`vendor/eaa-lab`，包名 `@education-advisor/eaa-lab`。
- patch：`cordis.patch.yml` 插入官方 `dsh-mcp-client`，沿用 `eaa-roster` / `eaa-grades` 模式。
- profile：通过 `materializeProfileLinks()` 进入 sdk/web 的 `dsh.profile.bundles`，教师机不执行 `dsh plugin add`。
- 工具前缀：`mcp__lab__*`。
- 首批工具：`list_rooms`、`get_unit`、`search_items`、`import_source`、`fill_gaps`、`check_experiment`、`upsert_item`。
- 查询与写入分别授权；`import_source`、`fill_gaps`、`upsert_item` 和删除必须经过教师确认。
- 技能使用 Markdown + frontmatter，由 `skill-filesystem` 加载；提示词只教意图与确认流程，不内嵌整套工具说明。

## 6. 页面与交互

宿主新增 `/lab`，导航放在“学业”下。页面拆分：

- 房间/楼层导航与搜索。
- 平面图 SVG：比例尺、门、尺寸、类别配色、状态点、柜号、实验/搜索高亮。
- 柜体抽屉：分层器材、编辑、删除、新增、排序、批量操作。
- 默认任务卡：资料缺口、实验缺口、待复核项。
- 一句话入口：入库、找物、备实验、查说明；先显示预填确认卡，再执行。
- 高级面板：导入、实验核对、采购清单、导出、盘点与视图设置。
- 立体视图：MVP 可保留轻量 CSS 3D；M2 再评估 three.js/WebGL 精确尺寸建模。

桌面与 WebUI 复用同一组件和 runtime。WebUI 保存走受控下载，不能弹主机对话框。

右栏的「实验申请」面板（`ApplicationsPanel`）：待处理 / 已通过 / 已退回三页签，带待处理数角标；通过、退回是两个显式按钮，
删除要二次确认。申请变化经 `lab:applications:changed` 推送，桌面、局域网和手机上的教师端都会自动跟上。面板标题右侧的
「分享申请页面」只在本机桌面端出现（签发要经本机的远程访问 Agent）：弹层里是二维码、链接与 10 分钟倒计时，可复制链接、
重新生成；远程访问没开启时说明原因并给设置入口。申请人那一边是中继上的 `/apply` 页，不需要配对或登录。

## 7. AI、标准库与安全

### AI 解析

- M1 先支持结构化 JSON/Excel 导入和规则匹配，不冒充 AI。
- OCR/NLU 接入现有服务时返回字段级来源与置信度；未接入时明确显示“待接入”。
- 置信度 ≥0.85 可进入待抽查；0.6–0.85 标待复核；<0.6 只生成占位和缺口。
- 危险类别、储存、禁配、应急等安全信息只能来自已登记标准库，AI 仅做匹配与摘要。

### 标准库

- 装备目录：JY/T 0385–0388、JY/T 0617–0621。
- 试剂主数据：SDS（GB/T 16483、GB/T 17519）、GHS（GB 15258、GB 30000 系列）及登记来源。
- 实验知识：课程必做实验与器材需求。
- 全量出版物内容走官方导入；匹配不到显示“底库未收录，说明待补”。

### 外链与许可证

- PhET 编译 HTML 单文件按 CC BY 4.0 署名；iframe 必须 sandbox 并配置最小 allow 列表。
- 不混入 PhET GPL 源码；GPL 功能只能独立分支或使用官方授权方案。
- Openclips/CC0、Bioicons、Wikimedia、RDKit 素材逐文件核对许可证和署名要求。
- 不抄 NB/NOBOOK 商业素材。危化品双人双锁只做提示，不替代学校安全制度。

## 8. 分阶段验收

### M1：持久化与最小闭环（本轮目标）

- Rust 台账 CRUD、导入预览/应用、撤销、并发与损坏输入测试。
- `eaa-lab` bundle 与 MCP 工具注册，sdk/web 安装戳一致。
- `/lab` 房间/柜体/器材、缺口、实验核对、确认入库。
- “查器材 → 备实验 → 核对缺口 → 确认入库 → 刷新仍存在”通过。
- 桌面与 WebUI 一致；远程不能绕过确认或写入越界资源。

### M2：可视化与标准库

- WebGL 精确尺寸建模与性能验收。
- 全量标准库导入、来源版本、SDS 解析和实验目录匹配。
- 采购清单与 Excel/PDF 导出。
- PhET 离线包、署名与 iframe 安全策略。

### M3：管理闭环

- 实验申请（已落地第一版）：教师分享一次性链接 → 申请人勾选要做的实验并提交 → 实验室页审批。链接 10 分钟、成功提交一次即作废。
- 盘点差异、借还、危化品双人双锁提示。
- 多角色权限与审计报表。
- 独立 `lab-pilot/` 仓库评估；只有数据契约稳定后才拆分。

## 9. 明确不做

- 不替代专业安全评估或学校安全制度。
- 不采集学生个人信息，不把台账放进插件包或 git。
- 不在未授权时上传台账到云端。
- 不用定时器/模板假扮 AI 识别结果。
- 不直接加载未隔离的远程 iframe。
- 不在 M1 一次性重写全部原型功能。
