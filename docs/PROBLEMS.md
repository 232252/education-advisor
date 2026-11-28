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

## 已复核的历史待办（2026-11-28）

以下来自归档文件「已发现并记录的真实问题（待修复）」表，本轮逐一复核了
**当前代码是否仍存在**：

| 历史编号 | 问题 | 当前结论 | 证据 |
| --- | --- | --- | --- |
| R24-S1 | 命令注入未拦截（`addStudent('foo;rm -rf /')` 等 shell 元字符 payload 被接受） | **已闭环** | 姓名/参数统一走 `src/main/utils/sanitize.ts` 的 `sanitizeName`（拒绝 `` ` $ ; \| & < > { } \ ``）与 `src/main/services/eaa/tools/sanitize.ts` 的 `sanitizeArg`（拒绝 shell 元字符 + 控制字符）；用例见 `tests/main/sanitize-utils.test.ts`、`tests/main/eaa-tools-sanitize.test.ts` |
| R24-S2 | 路径穿越未拦截（`../../../etc/passwd` 等被接受） | **已闭环** | `sanitizeName` 拒绝 `/` `\` 与 `..` 序列；班级编号另有 `sanitizeClassId`（拒绝 `..` 与 `--` 前缀）；批改链路 `assertTaskId`/`assertPaperId` 白名单 + `safeStoredName` 净化；用例见 `tests/main/sanitize-utils.test.ts`、`tests/main/class-id-sanitize-guards.test.ts`、`tests/main/grading-task-guards.test.ts` |
| R24-S3 | `reasonCode` 传 `--help` / `--version` 未拒绝 | **已闭环** | 所有 EAA 参数经 `sanitizeArg`，显式拒绝 `--` 前缀；用例见 `tests/main/eaa-tools-sanitize.test.ts`（“拒绝 --开头”块） |

## 未复核的历史待办（候选，已进循环队列）

以下条目**没有**在 2026-11-28 这轮复核中确认是否仍存在——它们来自旧外壳的探测，
必须先在当前构建上重测才能定性（避免“凭印象修”）。已列入
`QUALITY_LOOP.md` 的「下一批候选」，重测后在此表更新结论：

| 历史编号 | 问题 | 复核状态 |
| --- | --- | --- |
| R23-W1 | 并发写同一学生 N=10 全部失败、且 history 出现数据不一致（写锁竞争） | 待重测 |
| R21-M1 | 60s 持续操作 heapUsed 26→50MB（疑事件监听器/闭包未释放） | 待重测（batch145 已修一处真实监听泄漏：`initLogger` EPIPE 护栏；其余待查） |
| R20b-A1 | academics 页 React key 重复警告 | 待重测 |
| R20b-S1 | settings 页 13/24 按钮点击失败 | 待重测（设置页此后经过多轮重构，可疑点已变） |

## 误报澄清（保留，避免重复排查）

归档文件里已澄清的两类“非 BUG”：

- `ai.listModels('deepseek')` 只返回 2 个模型是真实数据，不是截断。
- `eaa.addEvent` 的字段名是 `studentName + reasonCode + delta`；旧探查脚本传参名
  错误导致的失败不是产品缺陷。
