# 质量优化循环（Quality Loop）

> 本文件是**自主/持续质量优化循环**的现场记录与作业协议。
> 目的：让每一轮优化都可追溯、可复现、可交接 —— 新会话或新同学
> 读这一页就能接着干，不必从零摸索。
>
> 维护规则：每轮结束（一次提交）后追加一行到「轮次日志」；
> 新的待办加到「下一批候选」；做完的划掉或删除。
>
> 方法论与巡检手法见 **[QUALITY_PLAYBOOK.md](./QUALITY_PLAYBOOK.md)**
> （缺陷类型目录 / 巡检命令 / TDD 作业流 / 工具避坑 / 门禁矩阵）。

---

## 循环协议（每轮怎么干）

1. **取证，不猜**：先跑门禁与检索（测试、`TODO`/`FIXME`、契约漂移、日志、
   文档版本声明），拿到**确定性证据**再改代码。禁止"觉得不好就重构"。
2. **TDD 红→绿**：先写能复现缺陷的测试（红灯），再改实现到绿灯；
   测试文件名与注释写清缺陷形态与用户可见后果（仓库既有风格）。
3. **最小面**：一次提交只做一类事（缺陷修复 / 去重收口 / 依赖升级 / 文档校准），
   便于回滚与定位。
4. **全量门禁**：见下节。任何一项红就不提交。
5. **提交信息写三件事**：缺陷是什么（含用户可见后果）、怎么修、验证口径。
6. **更新本文件**：轮次日志 + 下一批候选。

### 门禁清单（提交前全绿）

```bash
npm run typecheck        # tsc --noEmit
npm run lint             # biome check src/
npm run test             # 全量 vitest（当前 1025 文件 / 7870 用例，其中 3 例默认跳过——打包产物的 dsh 启动门禁：
                         # 握手 / IM 宿主 / 连接中心面板探针，
                         # 要经 npm run verify:dsh:boot -- <win-unpacked> 给了产物目录才跑；跑在私有临时目录里，
                         # 残留超预算（0）即红；退出码必须为 0——"用例全绿但有 uncaught error"同样算红，见 batch197）
npm run test:slow        # 渲染层在慢调度器下再跑一遍（时序竞态从偶发变必现；约 15 秒，见 1.9）
npm run build            # 三进程产物
npm run check:bundle     # 懒加载分割 + entry 体积 + dist/main 残留产物
npm run ipc:contract     # preload ↔ ipcMain 对账
npm run prompt:lint      # agent prompt 规则
node scripts/doc-stats.mjs --check   # 架构文档自动统计漂移
npm run verify:vendor    # vendored 包与 API
npm run verify:dsh       # dsh 运行时闭包（动 dsh/依赖时必跑）
npm run verify:dsh:boot -- <win-unpacked>   # 产物的启动门禁:握手 / IM 宿主 / 面板探针（动 dsh、界面包名单、装配脚本后必跑）
npm run verify:eaa       # Rust 数据/脱敏引擎功能自证
npm run doc:check        # 同 doc-stats --check（CI 同名门禁）
```

### 红线

- 不改 `vendor/` 内第三方代码（要改走 vendor 更新流程 + 重跑 `verify:vendor`）。
- 不把真实学生姓名/成绩写进仓库；提交前 `privacy-gate` 会自动拦（`.githooks`）。
- 不为了"绿灯"放宽守卫常量；要么修实现，要么更新守卫并在提交信息里说明理由。

---

## 轮次日志

| 轮次 | 主题 | 关键内容 | 状态 |
| --- | --- | --- | --- |
| batch 142 | 渲染端 IPC reject 收口 + 成绩撞名清洗 + 套打/技能/模型表单防呆 + 花名册 PII 扩充 | `useGradingData`/`useModelsData`/`useSkillsData` 全链 try/catch/finally；撞名同文件按 `studentName` 过滤；生日/宿舍床位纳入遮蔽与脱敏登记 | 已提交 `dcaa7d8c` |
| batch 143 | 陈旧测试契约收回 + MQTT 发布永挂 | weixin 解析（msg_id 去重）、空密钥附件、`useExamGradeSheet` 失败信封三处测试断言停在旧行为；`publishChecked` 补 10s 超时闸（离线排队/无 PUBACK 会永挂） | 已提交 `3fd3c1e8` |
| deps 2026-11-28 | 依赖升级 20 个包 | vite 8.4 / vitest 5.1.2 / electron 45.5 / biome 2.6.9 等；验证口径与"四组不可单独升"写入 `docs/DEVELOPMENT.md` | 已提交 `3cd64e14` |
| batch 144 | 批改域公共件收口 + 围栏剥离缺陷 | 新增 `llm-json` / `prompt-shared` / `llm-message` 三个公共模块，消除 5 处解析阶梯与 2 处逐字重复函数；修掉「评语含 ``` 被全局 replace 剥坏」（batch81 同型漏网）；文档补模块地图、校准 Electron/Vite/React/TS 版本声明 | 已提交 `f7b4356b` |
| batch 145 | 日志监听泄漏 + 微信媒体无字节上限 | ①`initLogger` EPIPE 护栏补幂等标记（原重复 init 叠加监听 → `MaxListenersExceededWarning`，全量跑测成片刷屏）；②`weixin/media` 下载/上传补 `WEIXIN_MAX_MEDIA_BYTES`(100MB) 双检（原整体读入内存无上限，可打满主进程）；两模块原覆盖率 0%，新增 11 例测试 | 已提交 `08f860a5` |
| batch 146 | 关闭窗口「最小化到托盘」收口 | `close-behavior` 在托盘不可用时谎报已启用（只写设置不走 `updateTray` 联动）、反而退出应用、还持久化成 `tray` 让教师每轮多弹一次询问；改为"就地补建托盘 + 以实际结果为准"（建成→隐藏并记 tray；失败→如实告知、保持窗口、记 ask）；补 11 例测试（原覆盖率 0%） | 已提交 `cda2cf0c` |
| batch 147 | MCP spawn env 脏值 + PATH 变体 | `server.env` 里的对象会变成 `[object Object]` 传给 MCP 子进程、非法键名不可用；Windows 上 `Path`/`PATH` 双变体只追加到其中一个，子进程可能拿到没有新路径的那份（"加了 PATH 还 ENOENT"）。现归一标量、丢弃非标量并 warn、合并 PATH 变体去重；补 11 例跨平台测试（含 `process.platform` 桩） | 已提交 `24a987cf` |
| batch 148 | `grading-service` 巨石首拆 | 10 个入参/落盘名守卫抽到 `grading/task-guards.ts`（纯函数，1135→1002 行），守卫可单独测试；批改口径枚举两处定义收成一处（service 私有 `GRADING_STRICTNESS` → 复用 `prompt-shared.GRADING_MODES`），新增 `coerceGradingMode` 区分"写库拒绝"与"读库兜底"；补 16 例守卫测试 | 已提交 `19e0d67d` |
| batch 149 | PROBLEMS.md 去重归档 | `docs/PROBLEMS.md` 与 `docs/archive/PROBLEMS-round-log.md` 是同一份 2766 行流水账（仅页首 4 行不同）；索引页收成 3.9KB（-2704 行重复），归档原件保留；逐条复核历史「待修复」表：R24-S1/S2/S3 三项已由 sanitizeName/sanitizeArg 闭环（附测试证据），R23-W1/R21-M1/R20b-A1/R20b-S1 标注"未复核"并进候选队列 | 已提交 `3720479b` |
| batch 150 | 计划文档状态索引 | `docs/plans/` 5 份 2026-09 设计与实施计划全部已落地但无状态标记，读者容易把当时的 `file:line` 当成现状；新增 `docs/plans/README.md` 状态表（现状 + 可验证证据），并给每份计划加一行状态横幅（已落地 / 目录级），正文一字未改以保追溯性 | 已提交 `3b87667d` |
| batch 151 | 批改存储布局抽出 | 路径拼接与「落盘名安全/MIME」抽到 `grading/storage-layout.ts`（纯函数、不触碰 FS）；落盘名判定从内联三条 `includes` 收成 `isSafeStoredName` 单点（拒绝空名/分隔符/`..`/控制字符/超长/非字符串）；预览 MIME 由拼字符串改为统一 `mimeFromExt`（未知回落 `image/jpeg`，不再糊 `image/heic`）；补 13 例测试 | 已提交 `33dca487` |
| batch 152 | console 违规门禁 + 两处撞 key | 测试 setup 原把 `console.error/warn` 全吞，React 四类高危告警（key 重复/缺 key/更新死循环/渲染期更新他组件）隐身；改为收集+命中即失败（`CONSOLE_VIOLATIONS=warn` 可降级）。开启当天抓出并修掉两处真实撞 key：学生档案事件页「类型全部/时间全部」共用 `key={val}`、套打母版两页同内容 `key=master-截尾`；各补行为/回归测试，全量在严格模式绿 | 已提交 `a8ca85a1` |
| batch 153 | Ollama 模型名边界 + 门禁扩到 DOM 嵌套 | `ollama:pull-model`/`delete-model` 的 modelName 零校验直写 HTTP body（`undefined` 会被 JSON.stringify 丢掉→"无名字"请求；非法名还会先占唯一 pull 槽再失败）；新增 `ollama/validation.ts` 归一校验，pull/delete 在联网与占槽前拒绝并回可读文案；console 违规清单增补 `validateDOMNesting`（当前全量 0 命中，作为未来守卫）；补 11 例测试 | 已提交 `7a45b1f9` |
| batch 154 | 历史待办复核之一 | 用仓库内可验证证据给 6 条历史待办中 4 条定性：R24-S1/S2/S3（注入/穿越/`--`）由 sanitize 层闭环、R23-W1（并发写）由 eaa-bridge 写队列+写命令不重试闭环（附三份用例）、R20b-A1（React key）由 console 门禁闭环；剩 R21-M1（内存，部分闭环）与 R20b-S1（设置页按钮）进队列 | 已提交 `07d3b088` |
| batch 155 | 契约漂移巡检脚本 + Slack 运行时补测 | 新增 `scripts/test-contract-drift.mjs`（`npm run test:drift`）：按「测试停更后被触碰的提交次数」排序，排除中枢热点文件，纯巡检默认 0、`--check` 供发布前巡检；用它定位 Slack 适配器 18 次改动无运行时测试 → 补 14 例并修出两个真缺陷：握手失败后状态卡在 `connecting`（徽标永显示连接中）、握手期间 `disconnect()` 要等满 20s 才 reject | 已提交 `2b39acec` |
| batch 156 | 跨渠道出站一致性契约 | 14 个适配器的 `push`/`sendReply` 用表驱动钉死：未连接必须 reject 且不发网络请求、初始状态非 connected、id 与 manifest 一致（56 例）；测试当场抓出飞书 `sendReply` 未连接返回 `{}` 假成功（消息静默丢失，`push` 却抛错）→ 修为抛「飞书未连接」并补 2 例回归 | 已提交 `7ed7d9e5` |
| batch 157 | 历史待办 5/6 闭环 | R20b-S1（设置页按钮）按「16 份设置域渲染测试 + 各分区守卫」证据化闭环，旧 CDP 点击计数口径作废；仅剩 R21-M1 内存需真机 profiling；`DEVELOPMENT.md` 补漂移巡检用法 | 已提交 `6b2186e3` |
| batch 158 | QQ 扫码绑定边界 | `qq/onboard.ts`（0% 覆盖）：网关返回 HTML/空体时抛原生 `SyntaxError`（教师见 “Unexpected token '<'”）、`data` 脏形状导致 status=undefined 永远 pending（过期不提示）。现统一归一可读错误；补 15 例（含 AES-GCM 确认态解密回填） | 已提交 `f57a4efa` |
| batch 159 | manifest 必填 ⟺ validateConfig 契约 | 表驱动扩展：manifest `required` 字段在空值时 validateConfig 必须失败并定位（14 渠道，累计 84 例）；发现 3 处矛盾——`email.imapPort`/`smtpPort`、`mqtt.port` 标必填却有默认值且校验器从不检查 → 从 manifest 去掉 required，与默认值语义对齐 | 已提交 `4203b81d` |
| batch 160 | 恢复窗口的 cron 挂起写盘 | 全量跑测暴露 `cron-reload-after-restore` 偶发红灯：恢复流程"替换文件→重建内存"窗口内,恢复前挂起的 500ms 节流写盘可能落地覆盖恢复值（batch96 同型窗口）。新增 `cron/write-gate.ts` 闸门:恢复替换前 suspend、重建后 resume,期间到点的节流写盘丢弃;`cron.schedule-overrides.json` 同受保护。补机制级测试（挂起期不落地/恢复后正常）+ 端到端恢复窗口测试 | 已提交 `b64610af` |
| batch 161 | 套打落库抽出 + 空白标定时间 | `sanitizeQuad`/打印设置校准/母版模板校验抽到 `grading/overlay-store.ts`（依赖注入，可纯内存测试），service 1011→852 行；补 12 例。抽模块时发现 `calibratedAt` 纯空白被当"已标定"落库（渲染层据此显示已校准、跳过标定入口）→ 先 trim 再判空 | 已提交 `ab18fc25` |
| batch 162 | vendor/pi-ai 补丁门禁 + 升级手册 | 用 `npm pack` 对比上游 1.4.0 与 vendor dist，**首次查明本地补丁实为两处共 6 文件**（流式 tool call delta 不做 O(n²) 重解析 ×5；Bedrock chunk 静态 import ×1）；把补丁逐字校验并入 `verify:vendor`（26 项）并接入 CI 质量门禁；`DEVELOPMENT.md` 固化升级手册（1.7.0 依赖 delta、补丁点复核清单、必须真机 provider 冒烟）。当前刻意停在 1.4.0（无真实 key 无法验证不破坏功能） | 已提交 `31e60d24` |
| batch 163 | MCP 工具名净化碰撞 + 超长名 | 聚合层按**净化前**名去重，净化后撞名（my-server/my_server、a-b/a_b）→ 同 Agent 出现同名工具（provider 400 duplicate function name 使 Agent 起不来 / 调用被派发到别的工具）；另 provider 函数名上限 64 而 MCP 名可超长。现按最终名去重并加 `__2` 后缀（execute 仍指向各自原始 server/tool），新增 `clampAgentToolName` 确定性截断；补 6 例 | 已提交 `25400369` |
| batch 164 | 花名册 replace_class 误伤失败学生 | `importStudentsTool` 的保留名单只取"导入成功者"，名单内因瞬时错误失败的学生被当"名单外"移出班级（教师只看到失败计数，成员被悄悄改动）。现保留名单取本次解析出的全部姓名（含失败/跳重），只有真正不在名单的才移出；补 2 例（失败不踢人 + 全成功回归锚） | 已提交 `640e9694` |
| batch 165 | 出厂重置后定时任务复活 | `factoryResetAll` 只删 `cron.user.json`/`cron-logs.jsonl`：内存任务与 `agent-schedule` 覆盖仍在（任何 toggle/退出 flush 把旧任务写回→重启后复活），`cron.schedule-overrides.json` 从未删除。新增 `cronService.resetScheduleStateForFactoryReset()`（清内存+覆盖+取消挂起写盘），重置顺序改为「先清内存再删三文件」；补工厂重置顺序测试 + 内存侧契约测试 | 已提交 `598f2f6e` |
| batch 166 | 出厂重置残留其余用户数据 | 重置后仍留 `mcp.user.yaml`（含第三方密钥）、`agents.user.yaml`、`channels/`（渠道状态/收到文件）、`feishu-files/`。现于渠道全部停止后删除两 yaml 并清空两目录；补测试预置四类残留并断言清空 | 已提交 `8dd081f7` |
| batch 167 | 发布链路抽出 + 补测试 | `publishTask`（建考试/回填 examId/幽灵成绩对账/upsert/终态）数据关键路径历史修过三次却零测试；抽到 `grading/publish-task.ts`（依赖注入可内存测），service 852→806 行；补 6 例（状态机拒绝/无成绩带原因拒绝/首次发布落盘顺序/重发布复用考试/幽灵成绩按 note 清理不连坐/upsert 失败不写终态） | 已提交 `45e3617a` |
| batch 168 | 试卷级写入抽出 + 补测试 | 复核/快照/身份三块「校验+改字段+落盘」抽到 `grading/paper-store.ts`（依赖注入可内存测），service 806→712 行；复核校验（batch103/132 锚点）此前无直接测试，补 15 例（9 类非法复核输入、正常落库、状态闸、快照回滚、身份形状与 readAt 兜底） | 已提交 `3e0d7d26` |
| batch 169 | 导入失败的孤儿扫描件 | `importPapers` 逐文件校验+拷贝，中途失败整体抛错但已拷贝文件留在 `files/<taskId>/`（任务未落库 → 永久孤儿，重试生成新 id 再也对不上，撑大数据目录）。现失败路径尽力回收已拷贝文件（回收失败不掩盖原错误），成功路径不变；补 3 例集成测试 | 已提交 `8f7c3065` |
| batch 170 | 错误页无逃生出口 | App 级 `ErrorBoundary` 包在 Router 外：它一触发整个路由/侧边栏被替换，只剩「重试」——确定性错误下教师只能杀进程。默认错误页补「重新加载应用」（重载渲染进程带 hash 重建）+ 提示文案；受限环境 reload 抛错退回清错误态（`lib/reload-app.ts` 可注入）；补 4 例测试 | 已提交 `b9469b52` |
| batch 171 | 恢复中途失败的报错不可操作 | `restoreFromZip` 逐文件替换中途失败会留"新旧混合"磁盘状态，settings/cron 内存重建被跳过，教师只看到 `ENOSPC/EBUSY` 泛化文案。错误文案改为「数据可能新旧混合 + 安全备份绝对路径 + 请重启后再用该备份恢复」；补 1 例（mock 第二次写入抛 ENOSPC，断言文案三要素 + 安全备份文件真实存在） | 已提交 `ebd62a81` |
| batch 172 | 成绩导入写失败留孤儿考试 | `eaa_import_grades` 先建考试再写成绩：写阶段失败会留空考试，重试再建同名考试 → 累积空考试污染学业页（batch67 只挡了写前校验）。现失败即 `deleteExam` 回滚 + 失效缓存，文案"已回滚、数据未变"；回滚失败给残留 id 让教师手动删；补 3 例 | 已提交 `e77aebdb` |
| batch 173 | 试卷导入抽出 paper-intake | 最后一个文件摄入巨石（展开/校验/拷贝/登记/落库）抽到 `grading/paper-intake.ts`（依赖注入可用临时目录测），service 712→620 行；batch51/106/169 语义集中；补 6 例边界（空批/类型/超限/300 份上限/状态闸/同名碰撞/mime 登记） | 已提交 `bbb46c6a` |
| batch 174 | 开始批改 TOCTOU 竞态 | `startGrading` 把 `activeRuns.set` 放在 await getTask/setStatus 之后，两次并发 start 都能过检查 → 同任务两条管线（每卷批两遍、费用翻倍、写覆盖）。检查+占位收成同步原子区，失败退回占位，finally 只清自己的 controller；补 2 例（并发第二次被拒且仅一条管线 / 校验失败后占位释放可重试） | 已提交 `beea9931` |
| batch 175 | 重改竞态 + 重置后失败丢分 | `regradePapers` 同型 TOCTOU（双击重改/与批量批改并发 → 两作业并跑，第二份快照可能拍到已重置空 ai，回滚抹掉旧分）；且 batch64 只回滚 reset 循环内失败，`setStatus('grading')` 抛错时旧分/复核已被清空不恢复。现检查+占位原子化，"重置→setStatus"整段同回滚范围；补 3 例（并发被拒/两卷回滚恢复旧分/快照失败不重置且占位释放） | 已提交 `7a9896d8` |
| batch 176 | 三种作业互斥(运行槽) | 「识别归属」无在途保护、三作业间无互斥（双击识别并跑、识别与批改/重改交错 → 同卷两次钱、assignPaper 覆盖）。新增 `grading/run-guard.ts` 统一运行槽（同步占位+所有权释放），批改/重改/识别都走它，冲突文案按作业类型，批改内部识别用 allowKinds 放行；补 6 例 | 已提交 `9d709469` |
| batch 177 | 渠道连接/断开在途竞态 | `ChannelManager.start` 无在途保护（双击连接 → 双长连接、重复收消息/回复）；`stop` 不等在途 connect（点连接立刻点断开 → 界面已断开、长连接仍活着）。Manager 层统一：重复 start 明确拒绝，stop 先等 start 落定再 disconnect，失败不留残影；补 4 例 | 已提交 `17d72d3f` |
| batch 178 | dsh 子进程泄漏(dispose 竞态) | `DshRuntime.start` 握手异步，`dispose` 在窗口期看不到 client 直接返回 → 握手成功后 client 赋给已关闭实例、进程无人 close（切模型路由累积孤儿 dsh 进程）。dispose 置标志并等在途 start；start 握手后见 disposed 立即 close 并拒绝；disposed 后 start 明确拒绝；补 3 例 | 已提交 `d4353255` |
| batch 179 | ollama serve 停止名存实亡 | `stopServe` 只 kill 当前进程、不通知在途 start：spawn 前停止 → 进程随后拉起成孤儿占 11434；健康等待期停止 → `doStartServe` 仍返回 true（界面"已启动"、实际已停）。加 `stopRequested` 标记，spawn 前与等待后都检查并自杀进程；新一轮启动清除意图；补 3 例 | 已提交 `dbe83b6e` |
| batch 180 | 备份产出 × 恢复 未互斥 | 恢复中仍可"立即备份"（读到新旧混合文件、产出可疑包还参与保留策略），自动备份任务同样会到点；反向：备份在途时恢复读到半份数据。加 `backupInFlight` 与 `restoring` 双向互斥，安全备份走内部实现绕闸；补 3 例 | 已提交 `ff512f35` |
| batch 181 | WebUI 关停后仍监听 | `stop()` 不等在途 `start`：启动窗口里改回 off/定时结束 → stop 先返回"没在监听"，start 随后赋 handle，网关留在监听而界面显示已关闭（lan/all 绑定 = 端口仍暴露）。改用 `startPromise`：并发 start 共享、stop 先等启动落定；sync 比对在途启动的配置键，旧令牌起的先关再按新键重启（守住 batch62）；补 2 例 | 已提交 `79b0f347` |
| batch 182 | EAA 关停后仍 spawn | `shutdown()` 只杀在途进程、不设终态：退出/重置/恢复窗口里后续 execute 照常 spawn → 应用退出留孤儿（持 .lock）、重置窗口继续写数据。shutdown 先置终态，之后 execute/initialize 明确拒绝（"EAA 已关闭(应用即将重启)"）；状态在实例内；补 3 例 | 已提交 `94f5ac10` |
| batch 183 | 批改纯函数拆出巨石 | `staged-pipeline.ts` 混着纯函数与编排：定位/解析/外扩/坐标回映/取中位拆到 `staging/locate.ts`，批注框解析从 `grading-pipeline` 拆到 `grading/annotation.ts`（避免 import 环）；`staged-pipeline` 841→767 行只剩编排，两处 re-export 原名、既有 import/测试零改动（相关 68 例全绿） | 已提交 `e6779a67` |
| batch 184 | 参考答答案/转写纯函数拆出 | 参考答答案三形态解析 + 客观题转写 prompt/解析（178 行）拆到 `staged/transcribe.ts`；`staged-pipeline` 767→615 行只剩编排，re-export 原名与 `TranscribedItem` 类型，既有 import/测试零改动（staged 7 文件 74 例全绿） | 已提交 `db9edd3c` |
| batch 185 | 导出先毁原文件 | 成绩 CSV / 批注 PDF / 学生模板三处 `writeFile`/`XLSX.writeFile` 会先截断目标：写盘失败即毁掉教师原文件、只剩半份（半份 CSV 少人看不出来、半份 xlsx 打不开）。统一改 `atomicWrite`（XLSX 先 write buffer），失败保原文件；补断言（CSV/PDF 走原子写且不再 writeFile） | 已提交 `a5a22445` |
| batch 186 | agent 写文件工具先截断 | `write_file`/`write_csv`/`write_excel` 直接 writeFile/XLSX.writeFile 先截断原文件，失败即毁原文且回执"写入失败"误导。三工具统一 `atomicWrite`（XLSX 先 buffer），失败保原文件；补 4 例（三工具走原子写/失败保原内容不谎报） | 已提交 `23e932d4` |
| batch 187 | dsh 配置同步写会留半份 | 14 个 dsh 模块用 `writeFileSync` 覆盖 patch/AGENTS/技能挂载（dsh 启动时读取）：写到一半崩溃留半份 → dsh 解析失败、AI 整体不可用。新增同步版 `atomicWriteSync`（tmp+fsync+rename、失败清 tmp 保旧文件、兼容历史第三参与 mode），21 处写入点全部迁移；补 6 例 | 已提交 `4770dce8` |
| batch 188 | 日志导出/技能/母版页非原子写 | 巡检收尾三处：`exportLog` 写教师目标路径先截断（毁原文件）、`saveSkill` 覆盖技能 .md（半份且列表仍显示）、母版标定逐页写 JPEG（半份致套打错位）。分别改 `atomicWrite`/`atomicWriteSync`；补 2 例（技能原子写+失败保原文），两处日志导出守卫的合法路径断言改为校验真实落盘 | 已提交 `c1cb5093` |
| batch 189 | 批改纯函数拆分收尾 | 批次规划+规则判分 → `staged/rules.ts`（154 行）、逐题聚焦 prompt/解析 → `staged/focus-grade.ts`（89 行）、`parseDeductions` 并入 `annotation.ts`（断反向依赖）；`staged-pipeline` 累计 841→403 行只剩编排，全部 re-export 原名，既有 import/测试零改动（grading 43 文件 319 例全绿） | 已提交 `09870320` |
| batch 190 | 微信 token 表无上限 + 重复原子写 | `contextByUser` 无上限 Map（内存/落盘无界增长）且每条消息整体重写文件；persist 里还有第三份手写 atomicWriteSync（缺 fsync）。改 LRU 上限 512（get 刷新、恢复与落盘同口径封顶），删除副本复用共享 atomicWriteSync；补 3 例 | 已提交 `f869545f` |
| batch 191 | IM 准备并发泄漏挂载 | `prepareDshImEducationLaunch` 无在途互斥：双击/重开并发 prepare 各自 mount，后者覆盖 held → 前一次 EAA 挂载永久泄漏；release 与在途 prepare 交叉 → 关闭后端点仍挂。并发 prepare 共享同一次准备，release 先等准备落定；补 3 例（im-education 首次直接测试） | 已提交 `a8b8df55` |
| batch 192 | 失败提示空红条 | `runIpcMutation` 在信封失败但无 error 文案（或 failMsg 返回空串）时 `toast.error('')`，教师看到无字提示只能反复重试。补默认回落「操作失败,请稍后重试」（zh/en 新增 `common.operationFailed`），其余语义不变；补 3 例 | 已提交 `094c9a59` |
| batch 193 | 随机测试 + 上传通知刷屏 + 守卫 CRLF 误判 | ① `wecom-crypto` 篡改用例撞 AES-CBC 随机性（~0.8%/次 偶发红灯）→ 改确定性构造 + 不变量断言；② `useFileUpload` 多选 20 文件发 40 条通知把失败提示顶出屏幕 → 聚合为进度/成功/失败各一条；③ `i18n-no-bare-chinese` 用 `split('\n')` 在 Windows 检出（CRLF）下注释剥离失配 → `split(/\r?\n/)` | 已提交 `9a7dbf11` |
| batch 196 | 读取工具泄漏凭据/私有数据给模型 | `read_file/list_dir/read_excel/read_image` 内容会发给模型，而注释宣称的「14 个敏感路径黑名单」实际不存在（只挡 `..`）→ 可读 keystore/渠道 state/~/.ssh。新增 `assertReadableTarget`（应用数据目录 + 6 类凭据路径拒绝），四工具统一接入，并修正 3 处漂移注释；补 3 例 | 已提交 `c131da2e` |
| batch 195 | 文件写入工具保护应用数据 | `write_file/write_csv/write_excel` 路径只挡 `..`，模型可直接覆盖 `settings.json`/`agents.user.yaml`/`cron.user.json`/`backups/`。新增 `assertWritableTarget`：应用数据根与安装目录内拒绝（仅放行 agent_outputs 与教师普通目录），无 Electron 环境降级只护安装目录；补 4 例 | 已提交 `4598930e` |
| batch 194 | 质量攻坚手册（方法论沉淀） | 新增 `docs/QUALITY_PLAYBOOK.md`：13 类缺陷按「症状」索引（检测命令 + 修复模板 + 本仓库实例批次）+ 巡检命令清单 + TDD 作业流 + 工具避坑表 + 本地/CI 门禁矩阵；`QUALITY_LOOP` 与 `DEVELOPMENT` 挂链，门禁清单补 `verify:eaa`/`doc:check` 与当前基线 | 已提交 `5b4a616d` |
| batch 197 | 长连接关闭期未捕获异常 + 单测触网（**主干基线红 → 绿**） | 接手时 HEAD 全量退出码 1（用例全绿但有 1 个 uncaught error）：企微/钉钉/QQ 三个长连接客户端的收尾路径都「摘 error 监听再 close」，关闭握手期迟到 error → `uncaughtException`；触发源是连接中心契约测试让企微 `validateConfig` WS 探针**真连外网**（本机网络回非法帧；海外 CI 绿，长期未暴露）。修法：新增 `_shared/ws-teardown.ts`（`detachAndCloseWs`：摘业务监听 → 保留恰一个 no-op error 汇 → close）统一 3 个客户端全部收尾路径；QQ 网关握手失败不再留无监听死连接；企微/钉钉 `createSocket` 的运行时 `require('ws')` 改静态 `import`（`vi.mock` 才拦得住）；契约测试改离线 `ws` 桩并把「不发网络请求」断言扩到 WebSocket。新增巡检工具 `scripts/trace-net.cjs`（`npm run test:nettrace`，自测 5 例、零出网），全量追踪确认整套单测外网连接为 0。补 20 例收尾契约 + 5 例工具自测；手册新增缺陷类型 1.14/1.15 与 4 条工具避坑 | 已提交 `31b44c78` |
| 合并 | 收回 `feat/connection-center-more-channels`（搁置 2.5 个月的 Sprint 4「QwenPaw 对齐」，7 提交 / +4767 行） | 元宝 protobuf WS 完整客户端、小艺双 WS A2A 客户端、渠道共享层（ACL/防抖/退避/健康）、飞书/微信/QQ 媒体出站与访问控制、电报退避。分支落后主线 428 提交，14 个文件冲突：**两边语义都保留**——主线加固补丁全部在场；飞书群聊默认口径以主线「必须 @到本人 + 身份未知保守忽略」为准，分支的 `requireMention` 开关只在显式 false 时放行；微信 finalize 同时保留 batch107 闩锁与「文本+媒体」出站。合并适配：元宝/小艺未连接出站补拒绝守卫（batch156 契约）、`outboundText` 收敛共享实现、`protobufjs` 升直接依赖并进 `APP_KEEP_ROOTS`（主进程启动即 require）、飞书测试补桩并新增 6 例钉住 fail-closed | 合并提交 `36e88921`（全量 986 文件 / 7520 用例，退出码 0） |
| batch 198 | 渠道出站媒体来源未设防（**既有漏洞**，合并扩大到四渠道） | QQ/微信本就「拿到路径就读、发到会话」，飞书/元宝随合并接入同一条路且本机抓任意 URL —— 模型输出 `[FILE: C:/…/keystore.enc]` 即可让机器人把凭据传出群，batch195/196 的文件工具防护被整个绕开。新增 `_shared/outbound-media`（单一权威实现）：本地来源复用 `assertReadableTarget`；本机抓取的 URL 仅公网 http(s)（含 IPv4 映射 IPv6 / 非标准 IP 写法）；字节上限前置（先 stat / 先看声明长度）；单个附件失败不连坐并在正文如实说明；三份重复的标记解析收敛。补 20 例（守卫契约 + 四渠道接入 + 回归锚）；手册新增缺陷类型 1.16 | 已提交 `ecb41473` |
| batch 199 | 元宝收附件路径穿越 / 下载无上限 / 写进系统临时目录（合并带入） | `fetchAttachment` 把入站 `fileName` 直接拼路径 `writeFile`（远端可写到任意位置）、下载不设上限、附件地址本机直抓可指向内网、落在临时目录而出厂重置清不到。改走 `writeAttachmentBytes`（清洗 + 目录边界 + 防重名）与 `ctx.filesDir`，地址过公网校验，50MB 双检，失败一律返回可读原因；移除可由配置指定任意写目录的 `mediaDir`。补 8 例 | 已提交 `9eea9b18` |
| batch 200 | 元宝 / 小艺长连接的关停与在途启动（合并带入）+ 小艺备份链路默认关 TLS 校验 | 两个新 WS 客户端写于主线的关停加固之前：无连接代数（stop 落在取 token / 握手中间 → 关掉之后才连上；小艺握手期断开 `connect()` 永不返回）、收尾不留 error 监听（batch197 同型；小艺连接后甚至无常驻 error 监听）、打开阶段失败留死连接、认证期对端断开干等 30s、心跳间隔无上限（uint32 上限溢出定时器 → 1ms 洪泛）、适配器再连不收旧客户端。修法与 wecom/钉钉同口径：连接代数 + 可中断的打开阶段、统一走 `_shared/ws-teardown`、失败先收尾、心跳间隔钳制、适配器层对「连接在途时断开」静默落定。另：小艺备份链路默认指向裸 IP 且关闭 TLS 校验 → 改为显式 opt-in（仅 IP 直连的备份地址跳过校验并记告警）。补 23 例（红态确认：旧实现下多个用例直接挂死） | 已提交 `355692d2` |
| batch 201 | 微信 typing 停不下来 + 电报退避睡眠不可打断（合并带入） | ① 微信 typing 只在 ReplySession 收尾时停，命令回复/兜底发送走 `sendText` 路径永远不停（5s 一次常驻）；`start()` 在途时渠道停止，迟到的续体照样起循环（关停与在途启动交叉）；票据缓存无上限；无最长时限。② 电报退避睡眠是裸 `setTimeout`，`disconnect()` 要等它睡完最长 60s；退避计数跨连接不复位。修法：`sendText` 路径 `finally` 停 typing；`WeixinTypingManager` 加代数 + LRU 上限 256 + 最长 10 分钟；电报睡眠可打断、连接时复位退避。新增 `runtime/lru-map`（真 LRU，供新增缓存复用）。补 16 例 | 已提交 `e4e39300` |
| batch 202 | 访问控制 fail-open + 飞书合并缓冲丢消息 + 表情默认开启 + 小艺会话表/静默（合并带入） | ① ACL 模式解析对非法值回落默认 `open`，而表单是自由文本框 → 教师手输 “AllowList”/“白名单” 被静默当成不限制。改为大小写不敏感 + 非法值按 deny 处理并经 `onInvalid` 上报；五渠道 manifest 字段改 select，选项引用共享常量 `ACL_MODE_OPTIONS`。② 飞书合并窗口内的消息在 stop() 时被 `clear()` 静默丢弃 → 先 `flushAll()` 进队列再统一收尾；冲刷遇队列满补 `dedup.forget`（batch96 同型漏网）。③ Typing/DONE 表情默认开启（每条消息两次 API、Typing 不移除、与占位卡片重复）→ 改 `typingReaction` 显式开启。④ 小艺会话表无上限 → `LruMap`(512)；流式会话发送失败静默 → 占位失败拒绝建会话、终稿/错误提示失败收尾拒绝。补 23 例 | 已提交 `25f20289` |
| style | 清零合并带入的 biome 警告 | 23 → 0：全部是「用非空断言绕过类型」（`parseImageSize` 字节读取、COS 签名的表头取值、`mergeTextMessages`、`parseDataUrl`）；签名输出由既有用例逐字锁定 | 已提交 `08d06e11` |
| docs | 合并后文档同步 + QwenPaw 归属许可随包分发 | 合入的渠道代码注明「Protocol port from QwenPaw」(Apache-2.0) 却没有归属条目：上游 LICENSE 逐字入库（`THIRD-PARTY-LICENSES/`，sha256 钉住、`.gitattributes` 强制 LF），`scripts/lib/repo-notices.mjs` 在 afterPack 并入 `resources/THIRD-PARTY-NOTICES.txt`（仓库自带的移植代码没有包内 LICENSE 可扫），缺失或被改动即打包失败；计划索引/横幅、ARCHITECTURE 渠道层、CONFIGURATION 新渠道字段同步。补 6 例防漂移 | 已提交 `a3b4532a` |
| deps 第二批 | protobufjs 7→8、lucide-react 1.83、GitHub Actions 对齐 | `protobufjs` 用**线格式金样本**把关（往返断言证明不了字节没变）：16 个字段类型全覆盖样本，升级后 8 个变短且全为「7.x 把显式默认值也编上线、8.x 按 proto3 省略」——无取值/顺序变化，语义等价；金样本重生成并把原因记入样本历史。Actions：`setup-node` v7、`labeler` v7、`privacy-gate` 的 `checkout` v7（取代 dependabot PR #43）。全量 998 文件 / 7619 用例 + 全门禁绿 | 已提交 `501a52a4` |
| deps 复核 | dsh rc.1 → rc.5：验证通过但**未合入**（体积预算） | 兼容性干净：只改 pin + 重解析锁文件（直接 `npm install` 会 ERESOLVE，须先从旧锁摘掉整个 dsh 家族再 `--package-lock-only`）+ 四处名单同步（新官方工具行 `tool-agent-team` / `tool-office` 关闭、`LIVE_MISSING_PEERS` 15→19、兜底版本、欢迎说明常量正则）；全量 998 / 7619 含真实拉起 dsh 子进程的集成测试全绿。卡在 `prepackage`：运行时归档 240,455,687 字节 / 21,588 文件 > 预算 230,000,000（rc.1 为 173.8 MB / 15,299 文件）；+66.7 MB 来自 rc.2 把官方网页撑大（web-frontend +14.7 MiB、文档预览 +7.9 MiB），低风险可裁项仅 6.5 MiB。保持 rc.1，实验留在本地分支 `wip/dsh-rc.5-blocked-by-budget` | 未合入（已记录） |
| 稳定性 | 连续 2 次全量跑测（batch191 后） | 973 文件 / 7436 用例 × 2 次全绿 —— 本轮新增大量时序测试（gate 计时/原子写/并发闸门）后无 flake，作为基线记录 | 已记录 |
| batch 203 | 旧构建产物被原样打进安装包（`app.asar` +44 MiB；本地打包超预算的**次要**因素，主因见下一行） | 根因不是依赖：`vite.config.main.ts` 与 preload 共用 `dist/main`，只能 `emptyOutDir:false`，带哈希的 chunk 每构建一次新增一批、无人回收——本机累积到 275 个文件（244 个残留 / 44.2 MiB，最早 10-09），CI 全新检出所以看不到。用 asar 头部按包对比定位：`node_modules` 仅 +5.5 MiB，`dist/main` 13.6 → 47.4 MiB。修法三层：`scripts/lib/dist-orphans.mjs`（入口可达闭包 = live；无入口 / 读不出 = 无法判定，一律不删；比最新 live 产物还新的不动）；主进程 vite 插件 `ea:gc-main-outdir` 在 `writeBundle` 回收（`--watch` 重建同效，构建失败不动旧产物）；`run-electron-builder.mjs` 打包前拦截 + `check:bundle` 第三道。实测：污染目录一次构建 275 → 31、剩余 111 处 chunk 引用全部可解析、两道门禁都拦得住、watch 重建回收生效。但 `Setup.exe` 只从 373.4 降到 370.1 MB——说明还有更大的来源，继续查即 batch204。顺带查明当天上午 vite 8.4.0 升级只改了分包边界（见候选 10）。补 16 例；手册新增 1.20 与 4 条工具避坑 | 本轮提交（与 batch204 同一提交） |
| batch 204 | postinstall 图标补丁遗留的 250 MB 备份被打进安装包（本地打包超预算的**主因**） | `patch-electron-icon.mjs` 把原文件改名成 `electron.exe.orig` 后从不清理——没有任何脚本读它，第二次运行后连「原始文件」都不是。而 `node_modules/electron/dist` 正是 `EA_ELECTRON_DIST`（文档推荐的 Electron 下载超时兜底）整目录抄进 `win-unpacked` 的目录：`win-unpacked` 根目录并排两份约 250 MB 的可执行文件，备份被原样 7z，`Setup.exe` 多出约 80 MB。CI 自己下载干净的 Electron 所以一直正常；此前没有任何守卫，文档里只有一句「检查没有第二个 electron.exe」靠人眼。修法两层：① 补丁脚本重构为可测的 `patchElectronExe`——替换成功即删备份、删不掉明确告警、写回失败把原文件放回去（原实现在「改名成功但写回失败」时会让 `electron.exe` 直接消失）；② afterPack 用共享规则 `strayAppRootFiles` 剔除应用根目录上的 `*.orig/.bak/.old/.tmp/~` 与没改名的 `electron.exe`，存量机器上的遗留文件也打不进包。本机实测：脚本跑一次即清掉 250 MB 遗留备份，Electron 仍正常启动。**收口验证**：本地完整打包 `Setup.exe` 373,405,254 → 370,057,166（只修 203）→ **287,948,424** 字节（两处都修，预算 310,000,000；CI beta.6 为 287,236,873）；`verify:dsh --dist` 69/69；打好的应用用临时配置启动 12.4s 进入 `#/dashboard`，输出无 `Cannot find module`，QwenPaw 归属许可随包。补 12 例；手册 1.20 扩成「上一步留下的文件被下一步原样打包」一类 | 本轮提交（203 / 204 同一提交：同一症状的两次归因） |
| batch 205 | Linux / macOS 的 CI 质量门禁是红的（推 `main` 前在分支上跑三平台 CI 才发现） | `main` 最后一次推送（11-13）CI 三平台全红，之后的两百多个提交都在开发分支上；分支上 Windows 转绿、Linux / macOS 仍红而没人看见（CI 的 `pull_request` 只对 `main` 开，分支没有 PR 就不跑）。三处：① 试卷存储名按 120 个 UTF-16 单元尾截 = 360 字节，Linux 上 `copyFile` 直接 `ENAMETOOLONG`、整批导入失败——**真实缺陷**；`safeStoredName` 增加字节预算，入库处按「255 − 前缀 − 撞名后缀预留」封顶，共享截断层新增 `truncateUtf8Safe` / `utf8ByteLength`（渲染进程也用，不依赖 `Buffer`）。② dsh profile 的链接就位判断只 `realpath` 一侧，符号链接祖先下恒为 false → 每次启动重建 `node_modules` 链接——**真实缺陷**；新增 `sameRealDir` 两侧都取真实路径。③ 测试手拼 `file:///` 在 POSIX 上多一个斜杠——测试缺陷，改 `pathToFileURL`。补 12 例；存储名回归测试改为断言 `Buffer.byteLength ≤ 255` 这种平台无关的不变量。手册 1.10 扩充 + 新增避坑「只在 Windows 跑绿就推 main」 | 本轮提交 |
| batch 206 | 随包的 Node 与 CI 的 Node 没有版本口径：本机随包的是 09-30 暂存的 v22.23.2、CI 是 runner 的 Node 22，都低于 dsh 声明的 `engines.node >=24.9.0`，且没有任何校验（用户要求升到最新稳定版） | `scripts/stage-dsh-node.mjs` 只要 `vendor/dsh-node` 里已有文件就「already staged」复用，不看版本；`verify-dsh-package.mjs` 头注释写着「随包 node 能离线跑 dsh --version」，实际没有对应代码。修法：`scripts/lib/node-runtime.mjs` 做单一钉点 `DSH_NODE_VERSION`（26.13.1，26 LTS；按官方发行索引核对为最新稳定版，27 线只有 alpha）——钉点不满足已装 dsh 的 `engines.node` 就失败；已暂存版本 ≠ 钉点就替换（打包机的 Node 恰为钉点 → 复制，CI 不依赖网络；否则下载官方归档并按 `SHASUMS256.txt` 校验，缓存命中不重下，坏归档不留在缓存）；落位后必须报出钉点并能离线拉起 `dsh --version`。三份 workflow 的 `node-version`、`package.json` 的 `engines`（`>=24.9.0`）与钉点由测试对齐；`verify:dsh --dist` 对产物里的 Node 再查一遍，并新增一道门禁：解出 `dsh-runtime.zip`，用包里的 Node 逐个加载本平台的 `.node` 预编译件（原生插件是升随包 Node 时最先断的部分，`dsh --version` 不加载它们；闭包里 5 个 Windows x64 预编译件全部通过）。这道门禁的第一版按包名 `require`，在真实产物上直接失败——`@img/sharp-win32-x64` 的 `exports` 不暴露包根——改为直接加载 `.node` 文件。**升级路上暴露并修掉的真问题**：① `extract-zip@2.0.1`（已是最新版）底下的 yauzl 在 Node 26 上解 DEFLATE 条目挂死，而构建脚本原本靠它解归档——改给 `store-zip.mjs` 补读取器（`readZipDirectory` / `readZipEntry`：STORE + DEFLATE、zip64、CRC-32 核对，加密或未知压缩法直接失败）；② 官方 Windows 包名是 `win-x64` 而不是 `win32-x64`；③ zip64 扩展字段的取值顺序写反（测试抓到）；④ GNU tar 把 `C:...` 当成远程主机名，改为「所在目录 + 文件名」传归档；⑤ 官方源直连 5 分钟超时只抛一行 `TimeoutError`，改为带 `NODE_MIRROR` 提示。**验证**：本机经镜像下载 41,166,246 字节，SHA-256 与官方清单逐位一致；暂存 2.1s 完成，`vendor/dsh-node/node.exe` 报 v26.13.1、拉起 dsh 得 0.2.2-rc.1；用钉住的 26.13.1 跑全量 1003 文件 / 7705 例全过。完整打包 `Setup.exe` 292,507,111 字节（升前 287,948,424：`node.exe` 大 13 MB，压缩后净增 4.4 MB；预算 310,000,000），`verify:dsh --dist` 73/73，启动冒烟 4.9s 进入 `#/dashboard` 且无错误输出。补 46 例（node-runtime 26、zip 读取器 11、原生插件门禁 9）；运行时仍用 extract-zip 的两处当天列为候选 10，batch207 闭环 | 本轮提交 |
| batch 207 | 首启解 dsh 运行时、首次转 PDF 解 office 组件在 Node 26 上会卡死（batch206 的后续；应用今天跑在 Electron 内置的 Node 24 上所以还没爆发） | 两处整包解压都靠 `extract-zip@2.0.1`。用探针量出确切触发条件：单个 DEFLATE 条目的压缩数据超过 32 KiB 就必挂（26.3.0 / 26.13.1 上 1 字节正常、33,000 字节每次都挂；Node 22 / 24 正常），而原有测试的夹具只有几十字节。把夹具换成真实形态（DEFLATE + 目录条目 + 64 KiB 的「主程序」）后，旧代码下首启解压与 4 条 office 组件端到端用例全部超时——确认是测试盖不住，不是「小概率竞态」。新增 `src/main/utils/zip-extract.ts`：先校验整份目录再动目标目录（条目名越界 / 符号链接 / 加密 / 未知压缩法整体拒绝）；不超过 32 MiB 的条目一次读入、同步解压、原生 CRC-32、整文件写出，更大的走「按偏移读 → InflateRaw → 边写边算 CRC-32」；每条目核对大小与 CRC-32，归档只打开一次、用完关闭。目录解析（`parseCentralEntry`，含 zip64）与流式 CRC-32（`createCrc32`）从备份用的 `utils/zip.ts` 抽出共用，内存读取改走同一份解析（既有 25 例保持绿）。`extract-zip` 依赖移除，`verify:dsh --dist` 新增「它不在 app.asar」。**验证**：真实的 office 组件包（735 文件）与 dsh 运行时包（16,054 文件）在纯 Node 26 与 Electron 内置 Node 上解出的每个文件都与 bsdtar 结果哈希一致；Electron 内置 Node 上首启解压 27.7s → 约 20s，office 组件 2.4s → 约 3.4s（多出的是旧实现没有的 CRC-32 校验，一次性首用）；完整打包 `Setup.exe` 292493853 字节，`verify:dsh --dist` 74/74，启动冒烟首屏 1.8s、无错误输出。补 17 例（解压器 12、共享解析 4、服务层 1）；两处变异验证（关掉 CRC 校验、流式读取差一字节）各让 2 例变红 | 本轮提交 |
| batch 208 | 测试在系统临时目录留垃圾（每跑一轮全量都留下新目录，只等系统清理） | 取证：全仓 63 个测试文件直接 `mkdtemp`，清理各写各的；本机系统临时目录里本仓库测试留下的目录有 **6,138 个**（`im-host-test-` 1,199、`ea-scheduler-` 963、`wx-engine-` 889、`wx-media-` 824、`ea-app-protocol-*` 321、`ea-atomic-` 321……，抽样确认都是测试造的假数据，已清）。静态看「有没有 rm 调用」判不准（有的文件有删除调用却只删了一部分），改为实测：逐个运行测试文件、数临时目录多出的目录。修法三层：① 共享助手 `tests/main/helpers/temp-dir.ts`（`tempDir` / `tempDirAsync`：建了就登记，当前测试文件的每个用例结束后统一删除，逐个都试完再报错）；② 棘轮门禁 `tests/main/test-temp-dir-hygiene.test.ts`——先去注释再查（`scripts/lib/test-temp-hygiene.mjs`；`log-handler-utils.test.ts` 曾只因一句注释被数进去），注释之外直接建目录的测试文件只许在 `NOT_YET_MIGRATED` 名单里，迁完必须同步从名单删掉；③ `npm run test:leaks`（`scripts/temp-leak-report.mjs`）——逐个运行名单里的文件并报告谁还留目录，**只数以该文件传给 mkdtemp 的前缀开头的目录**：临时目录是全机器共用的，本机实测另一个项目的测试同时在跑时会把一个文件「多算 14 个目录」。本批迁移 11 个文件（6 个实测在漏：`agent-scheduler` / `atomic-write` / `image-tools` / `grading-archive-import` / `app-protocol` / `im-web-tools`；5 个是 206 / 207 新写的，去掉各自一份样板）。**验证**：清空临时目录后跑一轮全量（1006 文件 / 7725 例全过），只剩未迁移的 8 个文件留下的 38 个目录，已迁移的 7 类前缀零新增；`test:leaks` 实测名单剩 51 个，其中仍会留目录的 8 个（每轮 35–38 个：`dsh-im-host` 11、`weixin-connection-engine` 8–9、`weixin-media-size-guard` 8、`weixin-cursor-order` 3–4、`mcp-spawn-env` 2、`agent-privacy-file-tools` 1–2、`dingtalk-reply-session` 1、`weixin-parsing-persist` 1），其余 43 个自己会清。门禁两个方向各用探针验证会红（新增直接调用的文件被点名；名单残留已迁移文件被要求删掉）。补 22 例（助手 3、源码扫描 7、泄漏报告 11、门禁 1）。另查明不走 mkdtemp、用「时间戳 + 随机数」拼路径的另一类测试目录每轮约 22 个（`cron-guard-test-…`、`settings-proto-…` 等），列为候选 12 | 本轮提交 |
| batch 209 | 打好的应用里有两份 `typebox`（vendored pi-ai 自带一份旧的）；「与 pi-ai 字面一致、共用应用树」只写在文档里，没有任何检查 | 取证：应用代码与 vendored pi-ai 都直接用 `typebox`；dependabot 把根升到 `^1.4.7` 后 pi-ai 清单仍是 `1.4.3`，npm 给 `file:` 链接进来的 pi-ai 单独再装一份（锁文件里有 `vendor/pi-ai/node_modules/typebox@1.4.3`），electron-builder 原样打进 `app.asar`——根 1,552,297 字节 / 1,418 文件，pi-ai 下 1,551,123 字节 / 1,420 文件。每次推 `main` dependabot 还会重开「只升根」的 PR（#63 / #64），合进去同样会让 pi-ai 多带一份。修法三层：① 源码级门禁进 `verify:vendor`（`scripts/lib/vendor-pins.mjs`）——四个 SDK 在根与 pi-ai 两处字面一致；锁文件里 pi-ai 下不得有运行时依赖；② 产物级门禁进 `verify:dsh --dist`——成组钉死的依赖不得以 pi-ai 自带副本进 `app.asar`；第一版按「pi-ai 下有任何嵌套」判，在新包上误报 `https-proxy-agent`（electron-builder 给链接包就近放置的依赖，全包根上那份是别的版本），第二版按「包名重复」判，又误报（同名不同版本各就一位是常态），最终按「成组钉死集合 ∩ pi-ai 下嵌套」判；③ `vendor/pi-ai/package.json` 的 `typebox` 钉到 `1.4.7`（与应用同一份、也是最新）→ `npm install`（锁文件只少那一条嵌套）→ 刷新 `UPSTREAM.json`；`.github/dependabot.yml` 把五个成组钉死的依赖列进 ignore 并写原因，测试守住 ignore 与两份清单同步。**验证**：门禁先在现状下红（`verify:vendor` 退出码 1 点名 `typebox@1.4.3`；旧产物 `--dist` 74/75 点名 `typebox`），修后 `verify:vendor` 28/28；产物级检查在真实 `app.asar` 头上做变异验证（原样为空，塞回嵌套 `typebox` 后被点名）；九项门禁全绿，全量 1010 文件 / 7761 例；完整打包 `Setup.exe` 292,113,562 字节（修前 292,493,853），`verify:dsh --dist` 75/75，启动冒烟无错误输出。补 18 例（vendor-pins 13、privacy-stale-refs 5）。**顺带盘出的待办（未动，见候选 13）**：远端上仍有 tag 钉在主线历史之外的旧提交上（origin 11 个、gitee 41 个）；盘点脚本 `npm run privacy:stale-refs` 随本批入库 | 本轮提交 |
| batch 210 | Gitee 镜像上的 Release tag 全部指错了提交，而工作流一直报成功 | 取证：对比 origin 与 gitee 的同名 tag，`v3.3.4` … `v3.3.7-beta.8` 九个全指向 gitee 旧 `main` 的头提交 `29c2d053`。成因：`gitee-sync.yml` 用 Gitee API 建 Release 时只给 tag 名（`target_commitish` 写的是 `main`），Gitee 上没有这个 tag 就打在默认分支的头提交上，而 gitee 的 `main` 落后主线几百个提交。国内用户按 tag 下载源码拿到的是错的代码（附件不受影响），没有任何校验。修法：建 Release 之前先 checkout 完整历史并把 GitHub 上的 tag 原样推到 Gitee（`+refs/tags/<tag>` 强制更新，已错标的也纠正），顺手把 `main` 快进过去（不强推，推不动只告警）；附件传完、Summary 之后加一步校验 Gitee 上的 tag（带注释的取 `^{}` 剥壳行）与 GitHub 指向同一个提交，不一致 `::error::` 退出 1——放在最后，校验失败不拦附件同步，但要让 job 失败。凭证走 `credential.helper`，不拼进 URL。`tests/main/gitee-sync-tag-mirror.test.ts` 钉住步骤顺序与内容。**验证**：在临时分支上实跑工作流两次——已对齐的 `v3.3.7-beta.8`：9 步全绿，校验输出「GitHub 与 Gitee 都指向 6e23f3c01c06」；再把 gitee 上的 `v3.3.7-beta.6` 故意改回错标形态（轻量 tag 指到 `29c2d053`）后跑：镜像步骤输出 `+ 29c2d053...88a39acf (forced update)`，校验通过，gitee 与 origin 的 tag 对象与剥壳提交逐位一致。存量九个错标 tag 已手工对齐；临时分支已删。补 4 例 | 本轮提交 |
| batch 211 | 实测仍往系统临时目录留目录的 8 个测试文件（batch208 名单里剩下的全部） | 取证：`npm run test:leaks` 逐个运行，8 个文件每轮合计 35–38 个目录。8 个都有建了不删的 mkdtemp 目录（`dsh-im-host` 每次 `makeLayout()` 建一个根目录、11 个用例 11 个；`weixin-connection-engine` / `weixin-cursor-order` 的 `beforeEach` 每个用例建一个 `userDataDir`；`weixin-media-size-guard` / `mcp-spawn-env` / `dingtalk-reply-session` / `weixin-parsing-persist` / `agent-privacy-file-tools` 在各自建目录处不删）；其中 4 个另有 electron mock 把应用目录指向系统临时目录里一个**固定名字**的目录（`wx-engine-default` / `wx-cursor-default` / `wx-parse-test` / `privacy-file-tools-electron`）——不仅每轮留文件，测试之间还隔着上一轮留下的东西。修法：全部改走 `tests/main/helpers/temp-dir.ts`；助手新增 `scope: 'file'`（`describe` 顶层建、多个用例共用，或在 import 阶段就被用到的目录，整个文件跑完再删；`afterAll` 收尾）。踩到两处：① electron 的 `getPath` 在 import 阶段（`utils/log/rotation` 模块顶层）就被调用，模块体里的 `let` 变量还在暂时性死区 → 目录必须在 `vi.mock('electron', async () => {…})` 工厂里用 `await import('./helpers/temp-dir')` 建；② 改 mock 时漏删了原来的同步 `vi.mock('electron')`，后注册的覆盖前者，`getPath` 返回 undefined。**验证**：`test:leaks` 对名单里剩下的 43 个文件逐个实测——零残留（此前 8 个）；迁移后的 8 个文件 + 助手测试单独跑，系统临时目录零新增；名单 51 → 43；全量 1011 文件 / 7767 例全过。补 2 例（file 作用域：之后的用例里目录与文件都还在、默认作用域的对照目录已删） | 本轮提交 |
| batch 212 | 测试往系统临时目录留东西的另一类写法：不走 mkdtemp 的 202 个测试文件（electron 的 mock 把应用目录指到临时目录根、固定名字的目录、「时间戳 + 随机数」拼的路径），静态门禁只查 mkdtemp，查不到它们 | 取证：盘点直接调 `tmpdir()` 不建独立子目录、或自己拼名字再 `mkdirSync` 的测试文件，共 202 个——写法太发散，名单追不完，也拦不住新写法。改成在**环境**上收口：① `scripts/test-private-tmp.mjs` 包装 vitest（`npm test` / `test:coverage` / `test:watch` / `test:stress` 都走它）——把 `TEMP` / `TMP` / `TMPDIR` 指到 `os.tmpdir()/ea-t<pid>`（环境变量必须在进程启动前设好，`os.tmpdir()` 只在启动时读一次），跑完数残留并打印 `测试私有临时目录残留 N 个条目(预算 M)`，超过 `LEAK_BUDGET`（80，实测 51）即失败，然后整个删掉；启动时顺带清理超过 24 小时的旧 `ea-t*` 根（上次被强杀留下的）；② `npm run test:leaks` 改口径——每个测试文件单独跑在一个私有临时目录里，不再按前缀归因：时间戳随机名、固定名、userData 指到临时目录根全都量得到，别的程序同时在系统临时目录里建目录也混不进来；`--all --jobs N` 可全量审计；③ 门禁的文件清单改用共享的 `listTestFiles`。**验证**：全量审计（1013 个文件、5 路并行、27 分钟）：**64 个文件留下 80 个条目**（`settings.json` / `logs` / `.r2-path-migrated` 这类固定名在整轮里共用，所以整轮跑只剩 51）；名单里 43 个按新口径重测，量出 2 个此前按前缀量不到的残留（`archive-zip-pdf-logical-name`、`grading-logical-name-collision`）；整轮 `npm test` 1012 文件 / 7773 例全过、私有目录残留 51 / 预算 80、系统临时目录零新增。新增 `test-private-tmp.test.ts` 8 例；泄漏报告的用例按新口径重写为 9 例（含并行时结果仍按文件原序）。顺带发现：固定名字的目录在并行跑的测试文件之间是共用的，两个文件同时写同一个 `settings.json` 可能互相干扰，迁到助手时一并消失 | 本轮提交 |
| batch 213 | Release 少了 `latest-mac.yml`、工作流判失败（下游 Gitee 同步被跳过）；且自 2026-11-12 起 Release 上没有 mac 的 zip | 取证：beta.9 的 Release 任务日志——上传动作「先删旧资产再传」，两份 `latest-mac.yml`（mac x64、arm64 各一份）同名，一路 `Not Found`；beta.8 / beta.6 是同一写法、只是没撞上，谁后传谁赢全凭调度。用仓库里 electron-updater 的 `filterFilesForArch` + `findFile` 实测：只列 arm64 的那份在 x64 机器上得到空列表（`No files provided`），所以「留一份」也不对，必须合并。再查资产清单：v3.3.3（打包器 `--publish onTag` 自己上传）有 `*-arm64.zip` / `*-x64.zip`；e6a9c118 起改成中转后手工上传，清单按 Windows 产物写，`*.zip` 没了——而 mac 的更新器只从 zip 安装（`findFile(files, "zip", ["pkg","dmg"])` 找不到就抛错），所以 beta 系列的 mac 应用内更新一直是断的。修法：① 构建任务的产物加 `release-v*/*.zip`；② `scripts/lib/release-assets.mjs` + `scripts/stage-release-assets.mjs`：平铺到 `artifacts/stage/`（文件名 = 资产名），同名的 `latest*.yml` 合并（`version` 不一致、其余字段不一致都报错；`files` 按序去重；`releaseDate` 取最晚；顶层 `path` / `sha512` 指向第一个文件），其它撞名报错，找不到安装包报错，重跑先清空；③ 上传动作只认 `artifacts/stage/*`；④ 上传后 `Verify release assets` 逐个核对，缺一个 `::error::` 退出 1；⑤ `SHA256SUMS` 改为在平铺目录里生成（覆盖全部发布的二进制包、含 zip；路径就是资产名，`sha256sum -c` 可直接用），所以顺序是：整理 → 校验和 → 上传 → 核对。发布任务为此补 `setup-node` + `npm ci`（解析 YAML 用仓库依赖里的 `yaml`）。**验证**：20 例全绿，其中 1 例直接加载仓库里 electron-updater 的挑文件代码：合并后的描述在 arm64 / x64 上各挑中自己的 zip，单架构那份在另一种机器上抛 `No files provided`；6 例钉住 release.yml（依赖 → 整理 → 校验和 → 上传 → 核对的顺序、上传范围、校验和取自平铺目录、zip 进了产物）。写合并结果时发现一处类型漂移：`yaml` 库写出的 `releaseDate` 不带引号，更新器用的 js-yaml 会把它读成 Date——改为单独一份逐字节照搬、只给合并过的加引号。全量 1013 文件 / 7793 例全过（5 例按环境跳过），私有目录残留 51 / 预算 80；`verify:dsh` 23/23、`verify:vendor` 28/28。beta.9 的 Release 已用两次 mac 构建的真实文件合并补传（15 个资产齐）、手动触发 Gitee 同步；真实发布链路随下一次推 `main` 验证 | 本轮提交 |
| batch 214 | dependabot 对成组钉死的 `@deepseek-ai/dsh-*` 逐个开 PR，四个（#65–#68）全部在 `npm ci` 失败；「几处 pin 必须同版本」只写在规程里 | 取证：这组包彼此的 peer 依赖写的是精确版本（报错形如 `peer @deepseek-ai/dsh-commands@"0.2.2-rc.1"`），锁文件里约 330 个 `dsh-*` 同版本；dependabot 只升根里一个，三平台 `Install dependencies` 全红。规程（DEVELOPMENT.md「dsh 小升级实操」）写明升级要一起改四个 pin + `allowScripts` 的版本键 + `dsh-version.ts` 的 `FALLBACK_VERSION`，但只有「兜底值 = 已安装版本」一条有测试（`dsh-version-pin`），「四个 pin 一致」「白名单版本键一致」没有任何检查。修法：① 四个直接依赖进 dependabot ignore（注释指向规程）；② `scripts/lib/dsh-pins.mjs` + `tests/main/dsh-pins.test.ts`（8 例）：`dshPinMismatches`（范围写法、没声明都算不一致）、`allowScriptVersions`，以及仓库现状四条断言（pin 一致、白名单版本键一致、兜底值一致、ignore 覆盖全部四个）。rc.5 升级本身的卡点不变：运行时归档 240.5MB > 预算 230MB，前置是候选 9。全量 1014 文件 / 7801 例全过（5 例按环境跳过） | 本轮提交 |
| batch 215 | batch 212 的私有临时目录在 macOS 上把 4 个日志导出用例带红（分支 CI 的 macOS 任务） | 取证：`log-export-target-validation` / `log-export-win32-case-guard` / `log-handlers` / `log-modules` 各红 1 例，都是 `exportLog` 返回 0 字节。四个用例用 `process.env.TEMP` / `TMP` / `'/tmp'` 依次兜底来拼导出目标；包装脚本在所有平台上都设 `TEMP` / `TMP` / `TMPDIR`，而 macOS 上本来没有前两个——目标于是从 `/tmp` 被挪到 `/var/folders/…`（macOS 的系统临时目录），撞上 `getSystemBlockedPrefixes()` 的 `/var`。那条规则本身是对的；错在测试环境不像真实环境。Windows / Linux 全绿，本机（Windows）怎么跑都看不见，是推 `main` 前的三平台分支 CI 拦下的。修法：`childEnv(env, root, platform)` 只改该平台 `os.tmpdir()` 真正读的变量（Windows：`TEMP` / `TMP`，并去掉大小写变体；其余：`TMPDIR`），其余环境变量原样保留。**验证**：用例先红（4 例）后绿；平台做成参数，win32 / darwin / linux 三种取值都能在本机的用例里覆盖。第一次推上分支后 Linux 的 CI 又红了一次，这回是 215 自己新加的「默认平台」用例写错了：按变量名筛「被换掉的是哪几个」，可 POSIX 上 `TEMP` / `TMP` 本来就原样保留——改成按值判断（哪些变量的值等于私有目录），并显式传 linux / darwin 在本机核对过。全量 1014 文件 / 7803 例全过（5 例按环境跳过），私有目录残留 51 / 预算 80（macOS 54、Linux 38） | 本轮提交 |
| batch 216 | 37 个测试文件把 electron 的 userData 指到系统临时目录的根（`getPath: () => os.tmpdir()`），被测代码写出的 `settings.json` / `logs` / `profiles` 落在公共位置没人清理，并行时还互相覆盖 | 取证：`git grep -F 'getPath: () => os.tmpdir()'` 37 个文件，其中 36 个写法一字不差；batch212 的全量审计里 18 个在漏（共 21 个条目）。逐个文件各写一套「建目录 + 清理」容易漏，收成一个助手：`tests/main/helpers/electron-mock.ts` 的 `electronMock({ prefix, extra })`——userData 是 `tempDir(prefix, { scope: 'file' })` 建的私有目录，其余成员用 `extra` 合进来；文件里写 `vi.mock('electron', async () => (await import('<rel>/helpers/electron-mock')).electronMock())`（工厂里动态 import，见 batch211 的暂时性死区）。迁移：31 个原样匹配的用脚本换（顺手删掉不再用的 `import os`），6 个带 `ipcMain` / `protocol` / `dialog` 的手改。踩到一处：助手第一次是在某个用例内部才被加载的，它登记的 `afterAll` 不算数，目录全留下（新写的助手测试自己就量出 3 个残留）——钩子必须在收集阶段登记；文件顶部写一行静态 import 即可，头注释里写明。**验证**：37 个文件逐个单独跑在私有临时目录里，残留全部为 0；全量 1015 文件 / 7806 例全过，整轮残留 50（此前 51）；`LEAK_BUDGET` 80 → 70，测试里同时钉住下限（最高平台实测 × 1.3）与上限（只许往下调）。补 3 例（助手） | 本轮提交 |
| batch 217 | 渲染层测试在 macOS 的 CI 上偶发失败：`useClassGradesAnalytics`「目录就绪 + 自动选考试」读到 `examId = ''` | 取证：用例只等 `catalogReady` 就同步读 `examId`；而自动选考试在「目录就绪」之后的一次 effect 里，目录那次提交之后、effect 跑完之前有一个窗口——React 把这次更新排成前后两个调度器任务，`waitFor` 的定时检查（每 50 ms）能插在中间。本机并行加压跑 48 次撞不出来（窗口只有几十微秒）。写探针复现：用 `node --require` 在任何人加载 React 之前把 `setImmediate` 换成推迟 40 ms 的版本（写在测试里不行——`tests/setup.ts` 已经先把 React 加载好了，调度器捕获的是原函数，探针计数为 0），原写法 6 次全红、报错与 CI 一字不差；修后 6 次全绿。修法：要断言的状态并进同一个 `waitFor`。同一个探针照出同一文件里另外两处同类写法（只等 A 就读 B；只等「有 3 个点」就读均值），一并修；跑遍渲染层（推迟 15 ms）还有 4 例在别的文件里，列为下一批 | 本轮提交 |
| batch 218 | 慢调度器探针照出渲染层另外几处时序竞态；其中「复制令牌」是真实的体验缺口 | 取证：把 batch217 的探针跑遍渲染层（推迟 15 ms）：1399 例里 4 例红，都在别的文件——① 设置页 `agent-runtime-config` 只等标题出现就读输入框的值；② 默认模型配置里把「`getDshRoute` 被调用」当成「结果已渲染」，模型下拉还没出现就 `fireEvent.change`（报错是 `Unable to fire a "change" event`）；③ 插件中心只等「批改任务数」就去数「已接入 / 未接入」，连接状态是另一步异步；④ 「复制令牌」等不到错误提示——根因在组件：按钮一直可点，令牌（异步拉的）没到之前点下去走的是 `if (!status?.accessToken) return`，既不复制也不提示。慢调度器不是百分之百必现：同一个文件里第五处（改/删/增映射）是后面几次才照出来的。修法：①–③、⑤ 把「等要断言的那个状态」写对（`findByDisplayValue` / 等下拉出现 / 两件事并进同一个 `waitFor`）；④ `WebUiSection` 的「复制令牌」加 `disabled={!status?.accessToken}`（置灰不可点，加载后恢复），配一条用例钉住「没加载时不可点、点了什么都不发生、加载后可点」。工具化：`scripts/lib/slow-scheduler.mjs` + `scripts/test-slow-scheduler.mjs`（`npm run test:slow`），经 `NODE_OPTIONS --require` 预加载 `scripts/lib/slow-scheduler-stub.cjs`；带哨兵用例（`tests/renderer/slow-scheduler-sentinel.test.tsx`，平时跳过）——桩没进到 worker 就判失败；延迟填 0 拒绝。ci.yml 加一步「Renderer tests under a slow scheduler」。踩到一处：`NODE_OPTIONS` 的双引号里反斜杠是转义符，Windows 路径必须换成正斜杠——单元测试用的都是正斜杠路径所以全绿，本机第一次端到端跑才暴露。**验证**：修之前慢调度器下稳定红；修之后 `npm run test:slow` 连跑 3 次全绿（1401 例，哨兵通过）；把桩换成空文件 → 审计判失败（退出码 1）；延迟填 0 → 退出码 1；全量 1017 文件 / 7816 例全过（6 例按环境跳过）。推上分支后 Linux 的 CI 红在哨兵自己身上：`setTimeout(f, 15)` 在 Linux 上实际 14.17 ms 就触发（计时器有时钟粒度的提前量），而哨兵按「不少于 15」卡——桩明明生效却判失败。改成「三次取最小，不少于配置值的一半」：生效时 14–16 ms，没生效时 0.03 ms（用空桩验过，仍判失败）。补 10 例（工具 9、按钮 1） | 本轮提交 |
| batch 219 | 逐文件口径还剩 46 个测试文件每跑一轮都往临时目录留东西；另外 22 个文件把 `process.resourcesPath` 钉到同一个公共目录、钉上不还原 | 取证：`npm run test:leaks` 逐个实测的名单（batch216 之后 46 个文件 / 59 个条目）——写法是 `path.join(os.tmpdir(), '固定名')`、「时间戳 + 随机数」拼的路径、electron mock 指到自建目录却不删。`git grep fake-resources` 22 个文件，19 个写法一字不差：`if (!process.resourcesPath) Object.defineProperty(…, join(tmpdir(), 'fake-resources'))`——路径是公共位置，`agent-service-update` 往同一个目录里写 `agents.yaml` 且从不清理；钉上不还原（同一个 worker 里 `process` 共用）；「没设才设」让前面文件漏下来的值被默默沿用。修法三层：① `tempDir` 助手加 `fileTmpDir()`（本文件专用的临时目录根，文件跑完连带删），46 个文件用脚本换（写法一字不差的机械替换，6 个在 `vi.hoisted` 里调用的手改成懒取）；② `tests/main/helpers/fake-resources.ts`（`pinFakeResourcesPath()`：本文件专属的假目录，`afterAll` 还原；登记钩子做成可注入的参数，便于在用例里手动触发），22 个文件收过去；③ 收尾之后目录又被写回来：全量连跑发现每三四轮多一个 `ea-userdata-…/settings.json`，内容是默认设置——真实 `settingsService` 的节流写盘（500 ms）在文件跑完之后触发。先用探针确认 vitest 的 worker 是被硬杀的（`exit` / `beforeExit` 都不触发，挂着的定时器也不跑），进程内兜不住；改为助手建目录时登记到私有目录里的登记簿（`recordTrackedDir`），整轮跑完由 `finishRoot` 按登记簿补删再数残留（只动私有目录之内的路径），逐文件的泄漏报告走同一个函数；补删的不算残留但打印出来。用真实 `settingsService` 的 5 个测试另在收尾先 `flush()`。`im-web-tools` 拉起的 `dsh web` 子进程把临时目录指到本次启动专属的目录（vendor 在真实的系统临时目录里建 `dsh-spill-*` / `dsh-acl-skill-*`，本机攒了 424 个）。踩到四处：`vi.hoisted` 早于 import，同步写法里调助手撞「导入的绑定还没初始化」，要写成 `await vi.hoisted(async () => …)` 动态 import（配一个 import 时就读 `resourcesPath` 的夹具模块，钉住「确实早于 import」）；`vi.hoisted` 只能写在模块顶层，放进用例里 vitest 直接拒绝加载；给 `vitest` 整体打 mock 来截 `afterAll`，会把助手自己的清理钩子也截掉（助手的测试自己量出 1 个残留）——改成把登记钩子做成参数；`EA_TEST_TMP_ROOT` 传 `C:/…` 时 `os.tmpdir()` 原样返回、`path.join` 的结果是反斜杠，三个比对路径的用例红——`privateTmpRoot` 归一成原生绝对路径。另有一处自己埋的：JSDoc 注释里写了 `ea-userdata-*/settings.json`，`*/` 把注释提前收尾，整个脚本语法错（`node --check` 拦下）。**验证**：71 个改动的测试文件逐个单独跑在私有临时目录里残留全部为 0；登记簿上线后全量连跑 5 轮残留都是 0，其中 1 轮打印「补删 1 个目录」；`LEAK_BUDGET` 70 → 0（macOS / Linux 以 CI 为准）；全量 1018 文件 / 7833 例全过（6 例按环境跳过）。补 11 例（假 resourcesPath 助手 3、登记簿 3、`fileTmpDir` 与 hoisted 里的用法 3、路径归一 1、助手的登记 1）。**顺带记下（未动）**：`settings-service` 的 constructor 有一个只在测试可达的兜底——`userData` 为空时落到 `<tmpdir>/ea-settings-fallback-userdata`（又一个公共位置的固定名目录），等 mock 都迁完再收紧（候选 14）；另有约 150 个测试文件仍直接在 `os.tmpdir()` 下建目录（自己会清、实测零残留），静态门禁查不到这一类（候选 11） | 本轮提交 |
| batch 219b | `LEAK_BUDGET` 压到 0 之后，分支 CI 在 macOS / Linux 上各照出平台特有的残留（Windows 连跑 9 轮都是 0） | 取证：三平台 CI 的任务日志——Linux 1 个（`node-addon-native-custom-loader-1001`）、macOS 4 个（`eaa-e2e-…` / `eaa-pages-…` / `eaa-render-…` / `eaa-userflow-…`），用例全绿。macOS 的四个：`tests/e2e/harness.ts` 的 `createEaaEnv` 被调用时就 `mkdtemp`，测试文件在模块顶层调用它；没有 eaa 二进制的平台整组 `describe.skip`，而 vitest 在「一个用例都没跑」的文件里不执行任何钩子——文件顶层的 `afterAll` 也不跑，清理永远走不到。改为懒建（第一次用到 `testRoot` / `testData` 才建），`user-flow-simulation` 自己建根的那份改走共享助手、名单里删掉。Linux 的一个：dsh 家族加载原生插件用的 `node-addon-require-builtin` 把缓存在 POSIX 上建到 `os.tmpdir()` 下、按 uid 命名、从不清理；测试拉起的 dsh 子进程继承了私有临时目录。用它支持的 `NARB_NATIVE_CACHE_DIR` 指进私有目录里的固定位置（`childEnv` 里「别的变量不动」的唯一例外），数残留时不计。**验证**：懒建的用例先红后绿（1 例）；`childEnv` 补 2 例、`leftovers` 补 1 处断言；四个 e2e 文件在本机（有二进制）经包装脚本跑 44 例全过、残留 0；`NOT_YET_MIGRATED` 43 → 42；全量 1019 文件 / 7835 例全过（6 例按环境跳过），残留 0。这正是「预算只许往下调、红了就修」该有的样子：残留归零之后，任何一个平台多出一个目录都会被点名 | 本轮提交 |
| batch 220 | 还有 117 个测试文件直接在系统临时目录下建目录（自己会清、实测零残留），静态门禁只查 mkdtemp，查不到这一类 | 取证：按「是否 mkdtemp」与「在不在 NOT_YET_MIGRATED 名单里」给直接引用 `tmpdir()` 的 158 个文件分类——39 个只有 mkdtemp、2 个混合（都在名单里）、117 个不走 mkdtemp（全不在名单里），写法 36 种，主流是 `path.join(os.tmpdir(), '固定名')` / 时间戳拼的 userData mock 与临时根。隐患：固定名字的在并行跑的文件之间共用、两轮测试之间隔着上一轮留下的文件，且没有任何东西拦新写法。修法：① 先把门禁扩出去——`scripts/lib/test-temp-hygiene.mjs` 加 `directTmpdirRefs`（注释之外 `os.tmpdir()` / 裸 `tmpdir()` 的个数），门禁新增一条「直接引用系统临时目录的测试文件只许在名单里」，名单 = `NOT_YET_MIGRATED` ∪ `READ_ONLY_TMPDIR`（只在断言 / 夹具文本里提到的 6 个），两个方向都查（新的引用被点名；名单里不再引用的被要求删掉）。新门禁先红：114 个文件。② 脚本换 119 个文件（非 mkdtemp 的行 `os.tmpdir()` → `fileTmpDir()`，助手的 import 放第一条，清掉没用的 `node:os` import）；6 个在 `vi.hoisted` 同步块里调用的改成 `await vi.hoisted(async () => …)`（第二份脚本）。踩到四处：脚本连注释和字符串里的也换了——4 个文件只是注释被改、1 个子进程自测脚本的文本被改（跑起来是 `ReferenceError`），写了个「对比改前改后的全部字符串字面量」的核对脚本才把只改了注释的那几个揪出来；混合文件里 mkdtemp 那行还要用 `tmpdir`，`import { tmpdir }` 却被当成没用了删掉；biome 要求 `src/` 下那个文件的 import 排序；`template-calibrate` 单跑必留目录——它 `vi.mock('node:fs/promises')` 换掉了默认导出上的 `rm`，助手 `import` 进来的 `fsp.rm` 成了替身，清理静默失效（此前不用助手所以没暴露，迁过来之后靠登记簿兜底才没进残留数）。助手改用原生 `require` 拿 fs（不经过 vitest 的 mock），配一条用例（同样 mock 掉默认导出上的 `rm`：目录照样被删、被 mock 的 `rm` 没被调用）。顺带：登记簿多记一列「创建它的测试文件」（调用栈里取），补删时报出 `ea-file-… ← tests/main/template-calibrate.test.ts:104`——正是靠它才定位到上面那一处；随后又在全量跑里靠它抓到那个每几轮出现一次的「补删 1 个目录:ea-userdata-…(settings.json)」：真实 `settingsService` 在 constructor 里就起了一次写盘（默认数据目录落盘），机器忙时越过测试文件的收尾、把刚删掉的 userData 建回来。`electronMock()` 登记一个排在删目录之前的 `afterAll`，先 `flush()` 等写盘落定（配一条用例：`update()` 之后磁盘上还没有、settle 之后才有）。第一版把相对路径写错了一层，`catch` 把「模块找不到」吞掉、静默失效——用例红在那里才发现；现在这种错直接抛出。**验证**：119 个改动的测试文件逐个单独跑在私有临时目录里残留全部为 0；全量 1020 文件 / 7841 例全过（6 例按环境跳过），残留 0；`NOT_YET_MIGRATED` 42、`READ_ONLY_TMPDIR` 6。补 6 例（扫描器 2、门禁 1、fs mock 2、settle 1） | 本轮提交 |
| batch 221 | 打包产物的 dsh 启动门禁 `npm run verify:dsh:boot`（候选 9 第一步） | 缺陷形态：发布流程里的产物级校验 `verify:dsh --dist` 只跑 `dsh --version` 与「原生插件能不能加载」；而「显示层必去」的瘦身（`DSH_CORE_RUNTIME.md` §3.2，改 `NOT_SHIPPED`）动的是 web 宿主与 sdk profile 真正要执行的包——版本号对、插件能加载，都证明不了面板起得来。取证：照教师机首启的装配路径（`app-lifecycle` / `dsh-im-handlers`）在本机打好的 `win-unpacked` 上真实拉起一遍能通，「能不能拉起」可以做成门禁。修法三层：① 门禁本体 `tests/main/dsh-dist-boot.test.ts`——用生产的 `ensureExtractedArchive` 把 `dsh-runtime.zip` / `dsh-im.zip` 解到临时目录；sdk profile 用随包 Node 从解压后的 `dsh-sdk-client` 完成 `initialize` 握手（只握手、不发 prompt，不产生 token 消耗），并核对归档里的 dsh 版本 = 仓库钉的版本；IM web 宿主用生产的 `DshImWebHost` 拿到带 token 的本机地址，再照连接中心 iframe 的做法走一遍：带 token 的根地址 → 303 + 签名 cookie → 带 cookie 取回根页面。② 入口 `scripts/verify-dsh-boot.mjs` + `scripts/lib/dsh-boot-gate.mjs`（`bootGateDist`：产物目录归一成绝对路径、缺哪个文件点名；产物不完整退出码 2，不让用例以「跳过」收场），经私有临时目录的包装脚本起 vitest（dsh 子进程会往临时目录建东西）。③ 接线：`release.yml` Windows 打包任务新增 `dsh boot gate (win)`，排在 `verify:dsh --dist` 之后、上传之前；`verify:dsh --dist` 通过后提示接着跑它。用例本身默认跳过（要 import 生产的 TS 模块，只能在 vitest 里跑；没给产物目录就跳）——所以它在 `npm test` 里是绿的不代表验过。踩到五处：子进程的 `cwd` 不存在时 Node 报「spawn node.exe ENOENT」，看着像随包 Node 丢了；Node 的 `fetch` 不带 cookie 罐，直接跟 303 落到 401，要 `redirect: 'manual'` 手动接 cookie；`serverInfo.version` 是 SDK 协议服务端的版本（`0.0.1`），不是 dsh 包的版本，版本要另从归档里的 `package.json` 核对；全量跑结尾多一行「补删 2 个目录」——整组被跳过时 `describe` 顶层的 `tempDir()` 在收集阶段照常建目录，而一个用例都没跑的文件不执行任何钩子（与 batch219b 同一类，这次在 `describe.skipIf` 的顶层），建目录挪进 `beforeAll`，包装脚本的「补删」提示改写为两种成因（收尾之后被写回来 / 整组没跑、钩子没执行）；分支 CI 在 Windows 上红了一例——用例拿 `relative(cwd, 临时目录)` 造相对路径，而 GitHub 的 Windows runner 工作区在 D:、临时目录在 C:，跨盘时 `relative()` 给回的是带盘符的绝对路径（macOS / Linux 没有盘符、本机也在同一个盘上，只有 CI 的 Windows 照得出来），`bootGateDist` 的工作目录改成可注入的参数，用例按「产物所在目录」写相对路径。**边界（变异验证：逐个拿掉解压后闭包里的 72 个界面 / web / sdk 包，再跑这两步）**：红的只有 7 个——`dsh-app-boot`、`dsh-sdk-app`、`dsh-sdk-client`、`dsh-sdk-jsonrpc-server`、`dsh-sdk-protocol`（握手失败），`dsh-web-app`、`dsh-web-frontend`（宿主起不来）；其余 65 个照样绿，包括全部 60 个 `dsh-client-ui-*`（`dsh-sdk-minimal`、`dsh-web` 及三个 web 插件也一样）。这道门禁证明的是「两个 profile 起得来」，不是「面板的每个功能都在」——候选 9 的第二步（逐包判断）不能省，而且要在浏览器里量（看面板真正加载了哪些 `client-ui-*`），这道门禁量不出来。**验证**：本机打好的 `win-unpacked` 上 2 例全过、私有临时目录残留 0；不设 `EA_DSH_DIST` 的全量跑里整组跳过、不再出现「补删」；补 5 例（入口 4：用法 / 相对路径按给定工作目录归一 / 默认按当前工作目录 / 产物不完整点名；`release.yml` 的步骤顺序 1）；全量 1022 文件 / 7848 例（2 例按环境跳过），残留 0 | 本轮提交 |
| batch 222 | 连接中心宿主瘦身：官方界面包按模式只留面板用到的 9 个（候选 9 第二步，dsh rc.5 的前置） | 缺陷形态：`runtimeArchivePackages` 把锁里全部 `@deepseek-ai/*` 都打进运行时归档，`DSH_CORE_RUNTIME.md` §3.2 写明「必去」的 60 个 `dsh-client-ui-*` 一个不少地随包（rc.1 里 26.9 MiB；rc.5 整层变大，归档 240.5 MB > 预算 230 MB，升级因此卡住）。取证（先量再裁）：① 按声明算——IM 插件与 `eaa-panel` 的 `dsh.client.inject` 沿官方包的依赖声明算闭包，界面包只有 9 个；② 按行为量——浏览器探针（仓库里的 Electron + CDP）对完整运行时与「拿掉 51 个、停用 54 行」的运行时各点一遍 18 步（初屏 / 手动接入 / 扫码 / 14 个频道 / 设置页）：页面文字逐步一致、输入框数一致、两边零报错，瘦身侧少发 13 个请求（全是官方界面自己的 API）；顺带量出 web profile 只由 `dsh-base` + `dsh-web-app` 两个 bundle 组成（官方 `PROFILE_TEMPLATES.web`），可选项束的行不在 profile 里。修法三层：① `scripts/lib/install-layout.mjs`——`OFFICIAL_UI_PREFIX` 按前缀不随包，`IM_PANEL_SEEDS` 的闭包为「宿主例外」（`webHostUiClosure` / `officialUiNotShipped`）；`uiRowsDisabledByArchive` 算要停的行：名字落在被裁包上的行 + 连坐（浏览器那一半落在这些包里的宿主包，传递），只取 web profile 的 bundle 的 patch，用 yaml 的 AST 取行（`!!js` 标签照常解析，预设树里的行不算）；② 清单 `dsh-runtime.json` 多一列 `uiRowsDisabled`，`src/main/services/dsh/im-host-ui.ts` 据此生成 `eaa-host-ui-off` 补丁（排在最后一份 `--patch`，后写才压得住），`dsh-im-handlers` 打包态传 `runtimeManifestPath`；③ 门禁——`verify:dsh --dist` 核对归档里的界面包只剩例外、清单与归档对得上；启动门禁多一步面板探针（`scripts/lib/im-panel-probe.mjs`，`judgePanel` 的每一条判定都有单测）。踩到两处：`excludeCandidates` 漏了被裁的包——第一次 prepackage 之后 electron-builder 的排除清单少了 58 行，其中 7 个是被裁界面包的依赖（zod、cosmokit…）：包不在「排除候选」里就被当成随包的 resident，其依赖跟着进 `app.asar`；停用行第一版扫了全部随包的 patch，多出 3 条来自实验束的行（`cot-translation` / `session-inspector` / `ui-voice-input`），那些 bundle 默认不在 web profile 里，去停只是换来 Loader 警告——改为只取 `PROFILE_TEMPLATES.web` 的 bundle，48 行。**验证**：`npm run verify:dsh --dist` 77/77；启动门禁 3 例全过（含面板探针，18 步零报错）；新产物的探针结果与裁之前的基线逐项对比，18/18 步文字一致、0 报错；应用本体冒烟——全新用户目录启动刚打出来的包，打开连接中心，21 秒后面板出现，页面与渲染层各 0 报错、无 Loader 警告；归档 175,328,945 → 149,310,193 字节（−26.0 MB、−1355 个文件），`Setup.exe` 284,775,182（上一个本地包 292,113,562，−7.3 MB）；补 19 例（界面包规则 7、宿主补丁 3、宿主接线 2、IPC 边界 1、面板探针判定 5、启动门禁 +1）；全量 1025 文件 / 7867 例（3 例默认跳过），残留 0 | 本轮提交 |
| batch 223 | dsh 运行时 0.2.2-rc.1 → 0.2.2-rc.5（候选 6 ② 收口）；顺带修掉 office-kit 资产目录里旧版本 zip 不清的防呆缺口 | 缺陷形态：dsh rc.5 的兼容性在 2026-11-28 的实验里已经证明干净，卡在运行时归档 240.5 MB > 预算 230 MB；batch222 裁掉官方界面层之后预算卡点拆除，但升级本身还没落地，实验留在本地分支 `wip/dsh-rc.5-blocked-by-budget`。做法：新分支上 cherry-pick 实验提交（锁文件不沿用合并结果，回到主线锁重做「摘掉 dsh 家族再只重解析这一族」），对账——329 个包全部 rc.5、新增 15 / 移除 7，家族之外只有 `zod` 4.4.3 → 4.6.6（rc.5 全族逐字钉）与 `@deepseek-ai/libreoffice-kit*` 0.1.5 → 0.2.3（随家族升）两处跟着动。名单同步沿用实验的四处（`hardening.ts` 关 `tool-agent-team` / `tool-office`、`LIVE_MISSING_PEERS` 15 → 19、兜底版本用例改读已安装包、`welcome-notice` 常量正则），加上 batch222 的 `dsh-official-ui` 两份名单——按规程**先在新产物上把启动门禁跑绿，再重钉**：宿主例外仍是 9 个，裁掉的界面包 51 → 53、停用行 48 → 50（多出 `ui-account-notifications`、`ui-agent-team`）。取证：开发态宿主（`node_modules` 里的完整官方界面）与瘦身产物各跑一遍面板探针逐步对照——18/18 步页面文字相同、输入框数相同、两边 0 报错，产物少发 9 个官方壳的 API 请求。踩到一处（升级照出来的防呆缺口）：`build/office-kit` 里的资产 zip 文件名带组件版本，`libreoffice-kit` 升级后新版本的 zip 就位、旧版本的原地不动，打包按「恰有一个」数出两个就退出，提示「先跑 npm run prepackage」——而 prepackage 只认当前版本的文件名（缓存命中直接退出），重跑修不好。修法：`pack-budget.mjs` 新增 `staleKitAssets` / `removeStaleKitAssets`（与清旧 `win-unpacked` 目录共用同一段带重试的删除），资产脚本在查缓存之前清掉其它版本的 zip，删不掉就报错退出。**验证**：归档 191,634,012 字节 / 516 包 / 17,807 文件（预算内；rc.1 瘦身后 149,310,193——多出的 42 MB 主要是官方前端外壳 `dsh-web-frontend` 5.6 MB → 21.0 MB）；`Setup.exe` 295,525,772（预算 310,000,000）；`verify:dsh --dist` 81/81；`verify:dsh:boot` 3 例全过、连跑两轮；应用本体冒烟——全新用户目录启动新包，27 秒进到连接中心、面板正常、页面与渲染层各 0 报错；补 3 例（只删旧版本 zip、别的文件不动 / 只有当前版本或目录不存在时不做事 / 脚本里的清理排在缓存命中之前）；全量 1025 文件 / 7870 例（9 例跳过），残留 0；实验分支并入后删除。体积归因时量出下一刀：归档对 `@deepseek-ai/*` 包按顶层目录整份拷贝，不像别的包那样剔掉 `.map` / `.d.ts`——source map 一类 33.7 MB / 3,098 个文件（前端外壳里就有 15 MB），`@deepseek-ai/dsh/docs` 是开发者文档 5 MB | 本轮提交 |
| 稳定性 | 连续 3 次全量跑测 | 948 文件 / 7329 用例 × 3 次全部绿（batch160 修掉偶发项后无 flake）；作为"时序测试不得靠运气"的基线记录 | 已记录 |

---

## 下一批候选（按优先级）

1. **覆盖率驱动的补测与缺陷挖掘**：`npm run test:coverage` 后按模块看未覆盖分支，
   优先补「主进程 service 的失败/异常路径」与「IPC 边界脏输入」，测出来的缺陷
   按 TDD 修（本轮已确认 CLI/日志/通道类模块覆盖率偏低）。
2. **主进程健壮性 TDD 批次**：继续在 `src/main/services/**` 扫确定性缺陷
   （静默 catch、信封与异常混用、超时缺失、脏值穿透）。方法：对每个 service
   的 IPC 入口做「脏输入/断连/超时」三态审计，先写测试。
3. **渲染端健壮性 TDD 批次**：`src/renderer/pages/**` 的 hook 在 IPC reject /
   组件卸载 / 快切竞态下的表现（batch142 只覆盖了 grading/models/skills 三处）。
4. **巨石拆分（第二批）**：`grading-service.ts`（1083 行）按「任务 CRUD /
   试卷文件与套打存储 / 发布落库」再拆；`OverlayPrintDocument.tsx`（1091 行）
   把布局数学与渲染分离。要求：纯搬运 + 测试全绿，行为零变化。
5. **契约漂移自动化**：把「源码契约演进、老测试断言未同步」这类长期红灯
   变成可发现的信号（当前靠全量跑测试才暴露）。可做一个脚本：对每个测试文件
   记录最近修改时间 vs 其被测源文件修改时间，差异过大时输出待复核清单。
6. **依赖升级的两组硬约束（2026-11-28 复核，均已查明卡点）**：
   - vendored pi-ai 1.4.0 → 1.7.0：补丁点与依赖 delta 已写入 `docs/DEVELOPMENT.md`
     「vendor/pi-ai 的本地补丁清单与升级手册」；涉及 `@google/genai` major，**必须先有真实
     provider 流式冒烟环境**（Anthropic/OpenAI/Google/Bedrock 各跑一次工具调用）。
   - dsh 运行时 0.2.2-rc.1 → rc.5：**已合入（batch223）**。当时卡在运行时归档 240.5MB > 预算 230MB，
     batch222 裁掉官方界面层之后回到 191.6MB；实操表在 `docs/DEVELOPMENT.md`「dsh 小升级实操」。
7. **历史待办复核（进展：5/6 已闭环）**：`docs/PROBLEMS.md` 索引页已给出证据化结论——
   R24-S1/S2/S3（注入/穿越/`--` 前缀）由 sanitize 层闭环；R23-W1（并发写）由
   `eaa-bridge` 写队列 + 写命令不重试闭环（用例 `eaa-bridge-writequeue` 等）；
   R20b-A1（React key）由 console 违规门禁闭环；R20b-S1（设置页按钮）由设置域
   16 份渲染测试 + 分区守卫闭环（旧 CDP 点击计数口径作废）。
   仅剩 R21-M1 内存增长需 DevTools heap snapshot 长会话复测（batch145 已修掉其中
   一处真实监听泄漏），属"需要真机 profiling"的条目，进独立任务。
8. **`grading-service` 巨石二次拆分**：`grading-service.ts` 仍约 1000 行（batch148 已把
   守卫抽出）。下一步把「试卷文件与套打存储」（`paperFilePath` / `templateDirPath` /
   `readPaperFile` / overlay 模板与九宫格落盘）拆成独立模块，service 只留任务状态机与
   发布落库；要求纯搬运 + 全量测试绿。
9. **连接中心宿主瘦身（已落地，batch222；dsh rc.5 也已合入，batch223）**：官方 web 宿主此前把整套
   界面闭包带进运行时归档，`docs/DSH_CORE_RUNTIME.md` §3.2 要求显示层必去。现在：打包按前缀只留
   IM 面板声明的依赖闭包里的 9 个界面包（rc.5 上裁 53 个、停用 50 行），归档 191.6 MB；
   `npm run verify:dsh:boot` 在真实浏览器里把面板按路径点一遍（batch221 的启动门禁 + batch222 的
   面板探针）。**下一步**是归档里剩下两类不该随包的东西：① 运行时归档对 `@deepseek-ai/*` 包按顶层
   目录整份拷贝，不带别的包那套「剔掉 `.map` / `.d.ts` / README」的过滤——batch223 归因时量出 source map
   一类就有 33.7 MB / 3,098 个文件（`dsh-web-frontend` 一个包里 15 MB），`@deepseek-ai/dsh/docs` 是
   开发者文档约 5 MB；文件数直接关系首启解压时间与安装后的磁盘占用。裁之前逐类确认运行时真的不读
   （`.map` 只在 DevTools / 栈映射时用；`docs` 要查有没有 bundle 清单引用它），每条规则配内容级守卫，
   再走 `verify:dsh --dist` + `verify:dsh:boot` + 应用本体冒烟三层。② 实验功能束 `dsh-experimental-*`
   （rc.5 上 24 个包、约 5.5 MiB）与电脑操作 `dsh-cua*`（约 1 MiB）按 §3.3 应不进教师包，目前仍在归档里，
   它们是独立的 bundle、默认不在 web / sdk profile 的加载列表里，裁之前要单独验。
   另有一处重复实现没动：`scripts/compute-unpack-closure.mjs` 与 `install-layout.mjs` 各有一份
   `NOT_SHIPPED` 清单（差一项），该收成一处。
10. **主进程启动闭包瘦身**（2026-11-28 排查 batch203 时查明，未动）：`index.ts` 静态引用
    `agent-service → agent/execution → agent-model-selector → pi-ai-service → providers/all`，
    整条 agent / 批改 / 渠道栈在启动时全部加载，`index.cjs` 2.95 MB。构建日志有 9 条
    `INEFFECTIVE_DYNAMIC_IMPORT`（既被动态 import 又被静态 import，懒加载形同虚设：
    `dsh-im-handlers` / `dsh-node` / `cron-service` / `identify-papers` / `attachment-store` 等）。
    当天上午 vite 8.3.8 → 8.4.0 只是把同一批模块从 48 个文件并成 31 个（模块级对比：自有模块
    逐目录数量一致、第三方只少不多），**不是回退**，无需回滚；但每次启动都要解析整包是真的。
    做法：把 `ipc/index.ts` / `app-lifecycle.ts` 对重模块的静态 import 改成按需注册，让上述
    警告逐条消失，每条配「启动后未触达的功能不加载」的产物级断言。同时清掉
    `vite.config.main.ts` 里已无引用的 `noExternal`（`http-proxy-agent` / `https-proxy-agent` /
    `agent-base`，产物里已不再出现）。
11. **测试临时目录：预算已到 0、静态门禁已覆盖所有写法，只剩「还没迁的 42 个 mkdtemp 用户」（batch220 之后）**：
    `npm test` 跑在私有临时目录里，跑完数残留、超预算（0）就失败；`tests/main/test-temp-dir-hygiene.test.ts`
    守着两条：直接 mkdtemp 的、直接引用 `os.tmpdir()` 的测试文件都只许在名单里，名单只减不增
    （`NOT_YET_MIGRATED` 42、`READ_ONLY_TMPDIR` 6——后者只在断言 / 夹具文本里提到它，能不写就不写）。
    收尾之后又被写回来的目录由登记簿在整轮结束时补删（不算残留，但打印「补删 N 个目录：… ← 创建它的测试文件」）。
    剩下的：① `NOT_YET_MIGRATED` 里 42 个直接 mkdtemp 的文件迁到 `tempDir()` / `tempDirAsync()`，去掉各自一份
       「建目录 + 清理」的样板（失败路径上仍可能漏）——每个文件都有自己的清理代码，要手改，不能脚本换；
    ② 看到打印「补删」就去修根因，两种成因：那个测试的收尾先把挂着的异步工作落定（真实 `settingsService` 的 `flush()`）；
       或者它在收集阶段（模块顶层 / `describe` 顶层）建了目录而整组没跑、钩子没执行——建目录挪进 `beforeAll`
       （batch221 在启动门禁的用例上又踩了一次；提示里现在把两种成因都写明了）；
    ③ `settings-service` constructor 里那个只在测试可达的兜底（候选 14）。
12. **不走 mkdtemp 的另一类测试临时目录（batch208 盘点时查明，batch212 已从根上断）**：
    盘点时以为只有「时间戳 + 随机数」拼路径的十来个文件，细查是 202 个——electron 的 mock 把
    应用目录指到 `os.tmpdir()`、固定名字的目录、时间戳随机名，写法太多、逐个改也拦不住新的。
    所以不再扩静态门禁，改成跑测试时把系统临时目录指到私有目录（Windows 改 `TEMP` / `TMP`，其余平台只改 `TMPDIR`，见 batch215）+ 残留预算棘轮，
    后续压预算见第 11 条。顺带发现的隐患（未动）：固定名字的目录在并行跑的测试文件之间是
    **共用**的（同一个私有目录根），两个文件同时写同一个 `settings.json` 就可能互相干扰——
    迁到助手建的目录时这类隐患一并消失。
13. **历史改写的收口：远端旧 tag 的去向待定（batch209 收支线时盘出，未动）**：主线历史在 9 月改写过，
    远端上仍有 tag 钉在主线历史之外的旧提交上——`npm run privacy:stale-refs` 盘出 origin 11 个、
    gitee 41 个（`v0.x`–`v3.3.3`）。clone 带 tag 的仓库仍能拿到这些旧提交。涉及已发布的 Release，
    取舍留给人：① 仍在用的 release tag（`v3.3.x`、`v3.2.0`）挪到改写后历史上对应的提交（Release 跟着
    tag 走，资产不丢）；② 无人再用的旧 tag 连 Release 一起删；③ 两个平台各联系支持清理不可达对象；
    ④ `npm run privacy:stale-refs -- --check` 转绿后再把它列进门禁清单。本地仓库里若留着指向旧提交的
    tag，**不要 `git push --tags`**。本轮已做的不涉及发布物：gitee 上 4 个旧历史的分支已删
    （`__probe_del` 在本地留了 `refs/archive/gitee-probe-del-2026-05`，不推送）；gitee `main` 快进到主线；
    gitee 上 9 个被发布同步工作流错标到旧 `main` 的 release tag（`v3.3.4` … `v3.3.7-beta.8`）已对齐到
    与 origin 相同的提交（根因见 batch210，工作流以后会自己推 tag 并校验）。
14. **`settings-service` 的 constructor 里有一个只在测试可达的兜底（batch219 记下，未动）**：
    `app.getPath('userData')` 为空时落到 `<系统临时目录>/ea-settings-fallback-userdata`——又一个公共
    位置的固定名目录。生产环境走不到这个分支；留着它，只会让「mock 在 import 期返回空串」的测试
    悄悄往公共位置写。等候选 11 的 ① 把 userData mock 都迁到 `fileTmpDir()` / `electronMock()` 之后，
    把这个兜底收紧成明确报错（或至少不用固定名）。

---

## 已知环境注意事项

- **Node 官方源直连慢**：`prepackage` 下载随包 Node 时若报「没下完」，设
  `NODE_MIRROR=https://npmmirror.com/mirrors/node`（镜像给的归档照样按 SHASUMS256 校验）。
  打包机的 Node 恰好是钉点版本时根本不下载（CI 即如此）。
- **`extract-zip@2.0.1` 在 Node 26 上解 DEFLATE 挂死**（yauzl 2.10.0 的流拼接；Node 22 / 24
  正常，STORE 条目不受影响）：构建脚本已改用 `scripts/lib/store-zip.mjs` 的读取器；
  构建脚本与运行时都已不用它（batch206 / 207）。给解压写测试时夹具必须是真实量级的
  DEFLATE 条目——几十字节的小夹具在哪个 Node 上都是绿的。
- **Electron 二进制**：`npm install` 后若 `node_modules/electron/dist` 缺失，
  用 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 跑
  `node node_modules/electron/install.js`，再跑 `node scripts/patch-electron-icon.mjs`
  （替换成功即删备份，不再留 `electron.exe.orig`；旧版本脚本留下的那份可直接删——
  留着会被 `EA_ELECTRON_DIST` 打包带走，batch204）。
- **`npm update` 全树重解析**很慢（dsh 依赖树巨大，个别包 `FETCH_ERROR` 重试）；
  改依赖时优先「显式写目标版本 + `npm install`」，`--prefer-offline` 可能拿到
  过期 packument 报 `ETARGET`，那时换 `--prefer-online`。
- **全量测试**约 80 秒 / 668 个 worker；单次改动先用 `npx vitest run <路径>`
  收敛，最后再跑全量。
- **系统临时目录是全机器共用的**：量「测试留了多少目录」时（`npm run test:leaks`），
  别的程序（IDE、另一个项目的测试）可能同时在里面建目录，所以报告只数以该测试文件
  传给 `mkdtemp` 的前缀开头的目录；本机 2026-11-29 就撞上另一个项目的测试每秒建 3 个目录，
  不按前缀归因时一个文件会被多算 14 个。
