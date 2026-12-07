# ADR 0017：思考档位以 dsh 的语义为准，应用只留一份翻译

- 状态：已接受
- 日期：2026-12-07
- 相关：[调研报告](../research/2026-12-07-thinking-levels-dsh-semantics.md)、
  [DSH 核心运行时规划](../DSH_CORE_RUNTIME.md)、[官方插件标准](../DSH_PLUGIN_STANDARD.md) §2.8

## 背景

「模型」页对 MiniMax（中国）点「测试连接」报 `400 … requires adaptive thinking … (2013)`。
MiniMax 官方文档写明 M3.1-Flash / M4 的思考不能关闭；是应用把「不能关闭」写成了「可以关闭」：

pi-ai 目录里 `thinkingLevelMap.off` 为 `null` 表示「该模型不能关闭思考」。应用把它原样翻译成 dsh 配置里的
`reasoningEfforts.off = null`，而 dsh 对这个写法的定义是「off **可用**，发送时省略参数」。于是被钉住的路由宣称
该模型支持「关闭」，不带档位的请求被 pi-ai 发成 `thinking: {type: "disabled"}`，厂商拒绝。

这不是一处笔误，而是两边各有一套缺省规则、应用在中间按自己的理解翻译：

| | 目录写了值 | 目录写 `null` | 档位没写 |
| --- | --- | --- | --- |
| pi-ai（协议层） | 发那个值 | 不走这档 | off / minimal / low / medium / high 算可用，xhigh / max 不算 |
| dsh（profile 的 `reasoningEfforts`） | 发那个值 | 只有 `off: null` 合法，且意思是「可以关闭」 | 一律钉成不支持 |

影响面是整张目录：带档位表的 826 个模型条目里，`off` 为 `null` 的有 401 条，遍布 34 个服务商文件。修复前的测试实测，
有 44 条被应用写成了只剩 `off` 一档（43 条目录只标了 `{"off":null}`，如 Azure 上的 gpt-5 系列）——按 dsh 的校验代码，
这种条目会让它以 `offers no level beyond "off"` 拒掉整条路由（dsh 侧的表现未在真实子进程里复现）。
对话工具栏同一问题：对这些模型照样列「关」，选了「关」实际发的是「不带档位」＝厂商默认（MiniMax 默认是最贵的最高档）。

## 决策

1. **一份权威。** 界面列哪些档、这一轮实际发哪一档、写进 dsh profile 的 `reasoningEfforts`，三件事都从
   `src/shared/thinking-levels.ts` 算（`supportedThinkingLevels` / `effectiveThinkingLevel` / `dshReasoningEfforts`）。
   别处不再自己解读档位表。
2. **翻译按 dsh 的语义来。** 目录里写了值的档原样发；目录里的 `null`（**包括 `off: null`**）一律不写——dsh 把没写的档
   钉成不支持；目录没写 `off` 才写 `off: null`（可以关闭，关闭就是不带参数）；目录没写的 low / medium / high 按原名补上，
   minimal / xhigh / max 没写不补。没有目录时整个字段不声明，沿用 dsh 自己的能力。
3. **不推理的模型不声明档位。** dsh 的规则是「声明了 `reasoningEfforts` 就是推理模型」。目录标 `reasoning: false`
   却带着档位表的模型（两条 gpt-5-chat-latest）原样翻译会被变成「不能关闭的推理模型」。
4. **界面显示的档 = 实际发送的档。** 所选档该模型没有时，升到它之上最近的可用档（「关」没有就落到最低可用档），
   上面也没有就退到下面最近的。对话工具栏与发给 dsh 的 `reasoningEffort` 用同一个函数，提示里写明原选的是什么、
   这一轮按什么发。不再「显示『关』、实际发厂商默认」。
5. **「关」不是恒在的。** 目录里 `off` 为 `null` 的模型不列「关」；不推理的模型只有「关」（pi-ai 对它一个思考参数都不发）。
6. **minimal 有意从严。** pi-ai 的缺省把「没写的 minimal」也算可用，但各协议对它的译法不一（Anthropic 协议会发成 low）；
   应用不列、也不替教师补写，少一档，不发一个可能被拒的值。
7. **「测试连接」不改。** 它从不带档位；根因修掉后发出去的是「不带思考参数」，正是厂商文档说的默认路径。

## 后果

- 不能关闭思考的模型，「测试连接」与不带档位的请求不再被发成「关闭」；选了「关」的对话改发最低可用档。
- 修复前被写成只剩 `off` 一档的 44 条恢复可用：条目里补出了 low / medium / high。
- 目录只标了 xhigh / max 的模型（Bedrock 上的 Claude 等 171 条），低 / 中 / 高从「不可选」变成可选——
  这是按 pi-ai 与 dsh 的缺省规则补齐的，属于行为扩张，由全目录扫描测试守着。
- 所选档不可用时不再退回厂商默认，而是升到最近的可用档：回答质量不低于教师的选择，代价可能略高。
- 新增全目录扫描测试（`dsh/__tests__/thinking-levels-catalog-sweep.test.ts`）：读真实目录里的每个模型，
  按 dsh 自己的还原规则回推，断言「目录说不能关闭 ⇔ dsh 那头也不能关闭」「应用列的档位 = dsh 认的档位」。
  dsh 升级后规则若变，这条先红。
- 不做的：不改 `vendor/pi-ai`（上游包）；不改 MiniMax 国内站地址；不给自定义模型补档位表（没有依据）。

## 验证

- 共享规则 15 例：没有档位表、`null`、缺键、`off: null`、`off` 缺键各形态；实际档位的升降与兜底。
- 路由条目与 `reasoningEffort` 取值 32 例：MiniMax-M3.1-Flash 夹具（条目不含 `off`，选「关」发 `low`）、
  不推理的模型不带档位、不认识的档位名不带字段。
- 全目录扫描 7 例：修之前报 44 条「只剩 off」、615 条「两边档位不一致」，修之后为 0。
- 对话工具栏 4 例：不能关闭思考的模型没有「关」；存着「关」时显示「低」并提示；自定义模型照旧列全部。
- DSH 目录加载 2 例：`reasoningLevels` 由 `thinkingLevelMap` 算出（以前读的是不存在的字段，恒为空）。
