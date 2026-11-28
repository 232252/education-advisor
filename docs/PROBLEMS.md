# 已知问题索引（Known Issues Index）

> **本页职责**：只做「问题从哪来、现在去哪看」的索引，不再承载流水账。
> 2026-11 之前的历史记录（R19–R59+，约 2700 行夜间自动化测试流水账）已完整
> 归档到 [`docs/archive/PROBLEMS-round-log.md`](./archive/PROBLEMS-round-log.md)，
> 内容一字未删（归档前的 `PROBLEMS.md` 与该文件逐行相同，仅页首说明不同）。
>
> **现状入口**：
> - 当前的质量优化循环（协议、门禁、逐轮日志、下一批候选）→
>   [`docs/QUALITY_LOOP.md`](./QUALITY_LOOP.md)
> - 现存的架构/代码级整改建议 → `docs/review/` 系列
> - 新问题请走 GitHub issue 模板（bug_report / feature_request），
>   或按 `QUALITY_LOOP.md` 的「循环协议」写成可复现的测试。

---

## 历史流水账的定位

归档文件记录的是 **2026-07 的 Tauri 时代**：用 CDP 9222 在真实应用里逐个调用
`window.api`、覆盖 11 个页面 / 570 次按钮点击的自主测试轮次（R19 起）。
当时的应用外壳、IPC 形态、部分服务实现都已被重写（Tauri → Electron + dsh 运行时），
因此**流水账里的具体复现步骤多数已不适用**，但缺陷的「形态」仍有参考价值
（脏输入穿透、并发写竞争、监听器泄漏、渲染 key 重复都是反复出现的类型）。

## 已复核的历史待办（2026-11-28 / 2026-11-28 复核轮 2）

以下来自归档文件「已发现并记录的真实问题（待修复）」表，逐一复核
**当前代码是否仍存在**：

| 历史编号 | 问题 | 当前结论 | 证据 |
| --- | --- | --- | --- |
| R24-S1 | 命令注入未拦截（`addStudent('foo;rm -rf /')` 等 shell 元字符 payload 被接受） | **已闭环** | 姓名/参数统一走 `src/main/utils/sanitize.ts` 的 `sanitizeName`（拒绝 `` ` $ ; \| & < > { } \ ``）与 `src/main/services/eaa/tools/sanitize.ts` 的 `sanitizeArg`（拒绝 shell 元字符 + 控制字符）；用例见 `tests/main/sanitize-utils.test.ts`、`tests/main/eaa-tools-sanitize.test.ts` |
| R24-S2 | 路径穿越未拦截（`../../../etc/passwd` 等被接受） | **已闭环** | `sanitizeName` 拒绝 `/` `\` 与 `..` 序列；班级编号另有 `sanitizeClassId`（拒绝 `..` 与 `--` 前缀）；批改链路 `assertTaskId`/`assertPaperId` 白名单 + `safeStoredName` 净化；用例见 `tests/main/sanitize-utils.test.ts`、`tests/main/class-id-sanitize-guards.test.ts`、`tests/main/grading-task-guards.test.ts` |
| R24-S3 | `reasonCode` 传 `--help` / `--version` 未拒绝 | **已闭环** | 所有 EAA 参数经 `sanitizeArg`，显式拒绝 `--` 前缀；用例见 `tests/main/eaa-tools-sanitize.test.ts`（“拒绝 --开头”块） |
| R23-W1 | 并发写同一学生 N=10 全部失败、且 history 出现数据不一致（写锁竞争） | **已闭环（应用层）** | `eaa-bridge` 的 `WRITE_COMMANDS` 经 `writeQueue` 串行化，读命令等写完成、读之间仍可并发；写命令的瞬态重试刻意跳过 `EAA_EMPTY_STDOUT`（空 stdout 可能已落盘，重试会重复加分/导入）。用例：`tests/main/eaa-bridge-writequeue.test.ts`（串行/读不阻塞/读等写/写集合完整性）、`tests/main/eaa-write-retry-idempotent.test.ts`、`tests/main/eaa-transient-retry.test.ts`。注意：绕过 bridge 直接 spawn EAA 的路径（外部 CLI、第二个应用实例）不在本层保护范围内——这是进程外并发，EAA 自身文件锁是最后防线 |
| R20b-A1 | academics 页 React key 重复警告 | **已闭环（门禁化）** | 测试期 `console.error/warn` 不再被静默吞掉，命中「key 重复 / 缺 key / 更新死循环 / 渲染期更新他组件 / 非法 DOM 嵌套」即让测试失败（`tests/setup.ts`，`CONSOLE_VIOLATIONS=warn` 可降级）。门禁启用当天抓出并修掉两处真实撞 key：学生档案事件页「类型全部/时间全部」、套打母版两页同内容（batch152）。此类问题今后会在 CI 直接变红 |
| R20b-S1 | settings 页 13/24 按钮点击失败 | **已闭环（覆盖口径已重构）** | 旧结论来自 Tauri 时代 CDP 点击计数，设置页此后经多轮重构且已建立 16 份设置域测试：`settings-page.test.tsx`（页面加载/分区导航/失焦保存/失败重试/语言切换/重置确认/运行时版本一致性）+ 各分区守卫（`settings-reset-envelope`、`data-section-restart-guard`、`number-setting-row-guard`、`schema-form-port-range`、`log-section-*`、`webui-copy-failure`、`webui-phone-url`、`channels-ui`、`local-channel-cards`、`about-runtime-versions` 等）。旧 CDP 口径不再适用；若再现“点了没反应”，按 `QUALITY_LOOP.md` 新增对应 section 的点击断言用例，而不是回到点击计数 |

## 仍未复核的历史待办（候选，已进循环队列）

以下条目**没有**在复核中确认是否仍存在——它们来自旧外壳的探测，必须先在当前
构建上重测才能定性（避免“凭印象修”）。已列入 `QUALITY_LOOP.md` 的「下一批候选」：

| 历史编号 | 问题 | 复核状态 |
| --- | --- | --- |
| R21-M1 | 60s 持续操作 heapUsed 26→50MB（疑事件监听器/闭包未释放） | **部分闭环**：batch145 修掉一处真实监听泄漏（`initLogger` 的 EPIPE 护栏重复安装）；剩余是否为真泄漏需 DevTools heap snapshot 复测（长会话操作后对比保留对象） |

## 误报澄清（保留，避免重复排查）

归档文件里已澄清的两类“非 BUG”：

- `ai.listModels('deepseek')` 只返回 2 个模型是真实数据，不是截断。
- `eaa.addEvent` 的字段名是 `studentName + reasonCode + delta`；旧探查脚本传参名
  错误导致的失败不是产品缺陷。
