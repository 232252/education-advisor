# 调研报告：MiniMax「测试连接」报 2013——思考档位在应用与 dsh 之间被写反

> 日期：2026-12-07 ｜ 性质：**调研 + 落地（三个 PR，逐个发版）**
> 背景：用户在「模型」页对 MiniMax（中国）点「测试连接」，报
> `400 … model "MiniMax-M3.1-Flash" requires adaptive thinking; thinking.type="disabled" (including reasoning.effort=none) is not allowed (2013)`；
> 同时要求「模型和对话优化、直接使用 dsh 的模型配置、大改界面」。
> 现状基线：`origin/main` = `7ff88375`（release 3.3.7-beta.20）。**本文的行号都指这个提交**，改动落地后会漂移。
> 决策见 [ADR 0017](../decisions/0017-thinking-levels-follow-dsh-semantics.md)（思考档位的语义）；
> 模型页只做 dsh 配置的薄界面这一条记在 [ADR 0018](../decisions/0018-models-page-thin-ui-over-dsh-config.md)。

---

## 0. 速览结论

1. **不是密钥、网络或模型下线的问题**。请求打到了 MiniMax 并被参数校验拒绝：M3.1-Flash / M4 的思考**不能关闭**
   （[官方文档](https://platform.minimax.cn/docs/guides/text-generation)：「深度思考不支持关闭」，发 `thinking.type="disabled"`
   或 `effort="none"` 返回 400）。是应用把「不能关闭」写成了「可以关闭」。
2. **根因是一次语义反转**。pi-ai 目录里 `thinkingLevelMap.off` 为 `null` 表示「该模型不能关闭思考」；
   应用把它原样翻译成 dsh 配置里的 `reasoningEfforts.off = null`，而 dsh 对这个写法的定义是「**off 可用**，发送时省略参数」。
   于是被钉住的路由宣称 M3.1-Flash 支持「关闭」，不带档位的请求被 pi-ai 发成 `thinking: {type: "disabled"}`。
3. **影响面是全目录**：`vendor/pi-ai` 里 `off: null` 的模型条目 401 条，遍布 34 个服务商文件（OpenAI、Google、Anthropic、各家中转站）。
   「测试连接」从不带档位，所以这些模型只要厂商真的拒绝关闭，就一律测不通。
4. **界面也没说实话**：对话工具栏对这些模型照样列「关」，实际发的是「不带档位」＝厂商默认（MiniMax 默认还是**最高档**，
   最慢最贵）；而且 dsh 目录侧读的是一个不存在的字段，档位过滤在 dsh 迁移时整个丢了，工具栏对每个目录模型都列全 7 档。
5. **模型页叠了 dsh 不认的平行配置**：「高质量 / 低成本双槽位」「dsh 路由映射」。dsh 只有一份当前模型
   （`agent-default-model`），而选模型时早已是「有 dsh 路由就无视双槽位」。
6. 落地分三个 PR：① 按 dsh 的语义翻译思考档位（修 400，并让工具栏说实话）；② 当前模型卡 + 默认思考档位 + 报错说人话；
   ③ 服务商列表重排成「一行一家、一次展开一张编辑卡」。

---

## 一、现象与根因

### 1.1 请求是怎么发出去的

「测试连接」走的是一次真实的 dsh 子进程调用，不是直接的 HTTP 探测：

1. `src/renderer/pages/Models/hooks/useModelsData.ts:95` → `ai.testConnection(providerId, typed)`。
2. `src/main/services/pi-ai/connection-test.ts:29-57`：取该服务商的模型，按价格从低到高挑候选（`rankProbeModels`，
   `src/main/services/pi-ai-helpers.ts:66-70`）。MiniMax（中国）的四个模型里 M3.1-Flash 最便宜（输入 0.1494 / 输出 0.5976 美元每百万），
   所以**第一个测的就是它**。
3. `connection-test.ts:85-102` `probeOnce` → `completeDshText({ provider, model, text: 'ping', maxTokens: 5, apiKey })`。
4. `src/main/services/dsh/text-call.ts:11-26` → `createDshRuntime({ provider, model, maxTokens, probeCredential })`。
   **全程没有 `reasoningEffort`。**
5. `src/main/services/dsh/runtime.ts:516-524`：给这一次子进程要用的路由钉上一个模型条目
   （`dshRouteModelEntry`），`src/main/services/dsh/provider-patch.ts:157-161` 把它写进该路由的 `models`。
6. dsh 子进程里 `dsh-llm-pi-ai` 适配器按这个条目还原模型，`lib/index.js:2101`
   `resolveReasoningLevel(model, options.reasoningEffort ?? profile.reasoning)` 得到 `undefined`，交给 pi-ai。
7. `vendor/pi-ai/dist/api/anthropic-messages.js:752-757`：没有档位 → `thinkingEnabled: false`；
   `:913` `thinkingDisabled = model.reasoning && thinkingEnabled === false && model.thinkingLevelMap?.off !== null`；
   `:974-978` → 请求体里写 `thinking: { type: "disabled" }`。MiniMax 拒绝。

MiniMax（中国）在目录里走 Anthropic 兼容协议（`api: "anthropic-messages"`，`baseUrl: https://api.minimaxi.com/anthropic`）。

### 1.2 「不能关闭」是在哪里变成「可以关闭」的

| 层 | 位置 | `off` 的写法 | 含义 |
| --- | --- | --- | --- |
| pi-ai 目录 | `vendor/pi-ai/dist/providers/data/minimax-cn.json` | `thinkingLevelMap.off: null` | **不能**关闭思考 |
| 应用翻译 | `src/main/services/dsh/profile-overrides.ts:168-177` | `reasoningEfforts.off = null` | 原样照搬 |
| dsh 适配器 | `node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js:594-617` | 值为 `null` 的 `off` **不进** `thinkingLevelMap` | off **可用**，发送时省略参数 |
| pi-ai 协议层 | `anthropic-messages.js:913` | `thinkingLevelMap?.off !== null`（键不存在也成立） | 判定为「支持关闭」→ 发 `disabled` |

dsh 的定义在它自己的注释和 README 里写得很清楚（`lib/index.js:585-588`；`README.zh.md:109`「选择 `off` 不保证禁用推理」；
`README.zh.md:270`「不带等级的请求（包括 `off`）会发送 pi-ai 的关闭思考配置，无法关闭思考的模型……可能拒绝该请求」）。
dsh 把 `reasoningEfforts` 里**没写的档**钉成「不支持」，唯独 `off: null` 是例外——它表示「支持关闭，关闭就是什么都不发」。
应用的注释只对了一半：「目录里的 null 意思是该模型不走这档，在 dsh 侧的正确写法就是不写这一档」——对 `minimal` 等档是对的，
偏偏代码给 `off` 留了特例，把 `null` 写了上去。

现有单测 `src/main/services/dsh/__tests__/profile-overrides.test.ts:164-168`
（「null 只有 off 一档可以带」）把这个行为固定了下来：它只验证了 dsh 不拒绝这条路由（当时 `medium: null` 会让整条路由被拒），
没有验证 `off: null` 在 dsh 侧是什么意思。

### 1.3 对话里的同一问题

选了「关」、或选了该模型没有的档位时，对话走同一条路：

- `src/main/services/dsh/route-names.ts:61-71` `dshReasoningEffort`：`off` 或目录里为 `null` 的档 → 返回 `undefined`（不带档位）。
- `src/main/services/pi-ai-service.ts:182`（对话）与 `src/main/services/agent/execution.ts:392`（智能体）都调它。
- 所以请求同样是「不带档位」：对能关闭的模型等于关闭；对不能关闭的模型是**厂商默认档**（MiniMax 是 `max`），
  界面却显示「关」。

### 1.4 档位过滤在 dsh 迁移时丢了

`ai:list-models` 现在返回 dsh 目录侧的数据（`src/main/ipc/ai/provider-handlers.ts:28-33` → `listDshModels`）。
`src/main/services/dsh/dsh-model-catalog.ts:181-183` 读的是模型对象上的 `reasoningLevels` 字段，而 pi-ai 的模型对象只有
`thinkingLevelMap`——这个字段永远是 `undefined`。渲染层 `src/renderer/stores/chat/model-slice.ts:97` 存成
`currentModelReasoningLevels: null`，`src/renderer/pages/Chat/components/ChatToolbar.tsx:75` 的
`allowed = reasoningLevels ?? THINKING_LEVELS` 于是对**每个**目录模型都放开全部 7 档。

另外 `src/shared/thinking-levels.ts:13-24` `visibleThinkingLevels` 无条件保留「关」，`effectiveThinkingLevel`（`:27-29`）
在所选档不可用时一律显示「关」。

---

## 二、影响面

对 `vendor/pi-ai/dist/providers/data/*.json` 做统计（每条是一个「服务商 × 模型」条目，同一模型上多个中转站会重复计）：

- 带档位表的条目 826 条，其中 `off` 为 `null`（不能关闭思考）的 **401 条**，分布在 34 个服务商文件里。
- 修复前先跑了一遍新写的扫描测试（见第四节），它按修复前的翻译规则实测出 **44 条**被写成只剩 `off` 一档：
  43 条目录只标了 `{"off":null}`（如 Azure 上的 gpt-5 系列），1 条四档全空。按 dsh 的校验代码
  （`lib/index.js:606`「offers no level beyond "off"」），这种条目会让 dsh **整条拒绝这条路由**——表现为对话直接起不来，
  而不是 400。应用这一侧的输出是实测；dsh 侧的表现是读代码得出的，未在真实子进程里复现。
- 目录里**没写** `off` 键的条目也不少（如 `{"xhigh":"xhigh","max":"max"}` 83 条、`{"xhigh":"xhigh"}` 67 条）。
  按 pi-ai 的缺省规则，缺键的基础档算可用；应用把它们一律不写，dsh 于是把「关」「低 / 中 / 高」都钉成不支持。
  这类模型目前不出错，但可选档位比实际少。

---

## 三、dsh 的语义与翻译表

dsh 把 `reasoningEfforts` 翻成 pi-ai 的 `thinkingLevelMap`（`lib/index.js:607-612`）：写了值的档用那个值；
**没写的档钉成 `null`（不支持）**；`off: null` 例外，表示「支持关闭、发送时不带参数」。
pi-ai 自己的缺省规则相反：基础五档缺键算可用，`xhigh` / `max` 缺键算不支持。

应用要表达目录里的每一种情况，只有下面这一种写法：

| pi-ai 目录 `thinkingLevelMap` | 含义 | 写进 dsh `reasoningEfforts` |
| --- | --- | --- |
| `"low": "low"` | 可用，发这个值 | `low: low` |
| `null`（**包括 `off: null`**） | 该模型不走这档 | **不写** |
| `off` 键缺省 | 可以关闭，关闭＝不带参数 | `off: null` |
| `low` / `medium` / `high` 键缺省 | 可用，按原名发 | `low: low` … |
| `minimal` / `xhigh` / `max` 键缺省 | 不支持 | 不写 |
| 没有目录（自定义模型） | 无从判断 | 整个字段不写 |

`minimal` 缺省时不补，是沿用现状：Anthropic 协议下 pi-ai 会把缺键的 `minimal` 发成 `low`，各协议不一致，
宁可少一档也不发一个可能被拒的值。

---

## 四、落地方案

### PR 1 `fix(dsh)`：思考档位按 dsh 的语义翻译

- `src/shared/thinking-levels.ts` 成为唯一权威：`dshReasoningEfforts(map)`（上表的翻译）、
  `supportedThinkingLevels(map)`（`off` 只在可用时才列；基础档缺键算可用）、
  `effectiveThinkingLevel`（所选档不可用时**升到最近的可用档**，选「关」则落到最低可用档）。
- `profile-overrides.ts` 改调 `dshReasoningEfforts`；`route-names.ts` 的 `dshReasoningEffort` 先算实际档再取线上值，
  界面显示与实际发送用同一个函数；`dsh-model-catalog.ts` 从 `thinkingLevelMap` 算 `reasoningLevels`。
- 对话工具栏的提示改为说实话（「这个模型没有『关』，已按『低』发送」）。
- 测试：改掉固定错误行为的那条断言；新增全目录扫描——对目录里每个模型，断言线上条目不会在目录说「不能关闭」时写 `off: null`、
  至少有一个非 `off` 的档、按 dsh 的还原规则得到的档位集合等于 `supportedThinkingLevels`。
- 「测试连接」本身不改：根因修掉以后，它发出去的是「不带思考参数」，正是 MiniMax 文档说的默认路径（思考默认开启）。

### PR 2 `feat(renderer)`：当前模型卡、默认思考档位、报错说人话

模型页顶部换成一张「当前模型」卡（服务商 · 模型 · 能力 · 默认思考档位 · 更换模型），数据只来自 dsh 的
`agent-default-model` 与目录；删掉「高质量 / 低成本双槽位」和两个「自定义模型 ID」输入框（`DefaultModelConfig.tsx`）；
「dsh 路由映射」收进折叠的「高级」。测试连接的报错不再整段倾倒 JSON：取出厂商的 message、状态码、错误码，
按码给一句中文，原文折叠在「详情」里。实施时读代码又确认了两处与「只有一份当前模型」不符的地方，一并修（见第八节）：
批改的回退链不看当前模型、对话页换了模型要重启才生效。

### PR 3 `feat(renderer)`：服务商列表重排

「已配置 / 未配置两组卡片 + 已隐藏列表」改成一张列表：一行一家、一次只展开一张编辑卡（与 dsh 官方模型页同一姿态）；
模型表加「思考档位」「设为当前模型」；手机上表格改堆叠卡片、编辑卡进全屏抽屉。

实际落地（2026-12-07，决策补在 [ADR 0018](../decisions/0018-models-page-thin-ui-over-dsh-config.md) 第 9 条）：
`ProviderCard` 拆成 `ProviderRow` / `ProviderEditor` / `ApiKeyField` / `ModelTable`，`ModelRow` 的编辑表单拆出 `CustomModelRow`，
`ProviderGroup` 与 `HiddenProviderList` 删除；筛选条（全部 / 已配置 / 未配置 / 已隐藏）与搜索框叠加，逻辑是纯函数
`lib/providers-filter.ts`。「设为当前模型」与「当前模型」卡的「更换模型」走同一个 `selectCurrentModel`：写 dsh、同步对话的店、
通知页面上读当前模型的地方重读。代价：恢复一家隐藏的服务商比以前多两步（切到「已隐藏」→ 点开 → 取消隐藏）。

实施时顺带查清的一件既有问题（自定义模型，12-07）：自定义模型存在 `settings.models.customModels` 里，而模型表读 dsh 的目录与 profile，
新加的要等运行时把它钉进 profile 才出现——以前点「添加模型」提示成功、表里却什么都没多。这一版列模型时把设置里的自定义模型并进来
（只补还没有的 id），添加后立刻可见。但官方目录里已有的服务商上，dsh 仍不认这些自定义模型：`dsh-llm-pi-ai` 的 `resolveRouteModels`
对一条路由只认官方目录或一份完整的 `models` 清单，`modelOverrides` 只能改目录里已有的模型；应用对这类路由不写清单。实测把刚添加的
自定义模型设为当前模型后发一轮对话，应用日志是 `pi-ai provider "minimax-cn" has no configured model "e2e-custom-model"`
（证据留在本次工作的记录里）。要定的取舍见 ADR 0018「后果」。

---

## 五、手动验证清单

PR 1 发版后：

1. 模型页 → MiniMax（中国）→「测试连接」→ 应显示「连接成功 (…ms) [MiniMax-M3.1-Flash]」。
2. 把当前模型切到 MiniMax-M3.1-Flash → 对话工具栏的思考档位只有 低 / 中 / 高 / 最高 / 极限，**没有「关」**。
3. 设置里原本存的是「关」时切到这个模型：工具栏显示「低」并带提示，发一轮对话不报 400。
4. 切回一个可以关闭思考的模型（如 MiniMax-M2.7）：「关」重新出现，选「关」的那一轮回复里没有思考内容。
5. 任选一个 OpenAI 或 Google 的不能关闭思考的模型重复第 1、2 步。

PR 2 / PR 3：

6. 模型页顶部是「当前模型」卡，改「默认思考档位」后新开一轮对话，工具栏显示的档位与之一致。
7. 故意填错密钥点「测试连接」：看到的是「API Key 无效或已过期」一句中文，原文要点「详情」才展开。
8. 服务商列表一次只能展开一家；手机（宽度 < 768px）上点一家进入全屏编辑卡，表格不横向滚动。

---

## 六、实施阶段的端到端实测（PR 1，2026-12-07）

做法：用本工作树的构建、另起一个隔离的用户数据目录启动应用，只把真实目录里**加密的密钥库**和
safeStorage 用的 `Local State` 拷一份过去（设置、数据库、日志一概不拷），经调试口在页面里点按钮；跑完隔离目录删掉，
真实目录的文件修改时间前后一致。探针脚本在 `tmp/` 下（不进仓库）。

| 场景 | 结果 |
| --- | --- |
| 智谱（中国）`glm-5.3-flash`（同样不能关闭思考）→「测试连接」 | **连接成功 (4807ms)** |
| 同上 → 对话工具栏的思考档位 | 只有 低 / 高 / 极限，**没有「关」** |
| 同上 → 用最低档发一轮对话 | `turn 1 ended: stopReason=stop … outputLen=2`（回复「收到」），没有 400 |
| MiniMax（中国）`MiniMax-M3.1-Flash` → 思考档位下拉 | 只有 低 / 中 / 高 / 最高 / 极限，没有「关」 |
| MiniMax（中国）→「测试连接」 | **401 `invalid api key`**（不再是 400 / 2013） |

MiniMax 这一行没走到「连接成功」，原因在密钥而不在修复：用密钥库里存的那把 MiniMax 密钥直连端点，
三种形态（不带思考参数 / 关闭思考 / 自适应低档）**一律 401**——MiniMax 先验密钥、后验参数。
反过来说，当初报的 400 / 2013 是用输入框里临时填的另一把（有效的）密钥测出来的，存下来的那把已经失效。
**MiniMax 上的最终确认要等教师重新填一次有效的密钥**（手动清单第 1–3 步）。

顺带记下三件实测得到的事实：

- Windows 上 Electron `safeStorage` 的密钥放在用户数据目录的 `Local State` 里（外层仍是 DPAPI）：只拷 `keystore.enc` 解不开。
- pi-ai 的 OpenAI 兼容协议在 `zai` / `qwen` / `together` 这几种思考格式下，不带档位就发 `thinking: {type:"disabled"}`，
  **不看目录里 `off` 是不是 `null`**（`deepseek` / `openrouter` 两种格式会看）。智谱实测不拒绝这种请求，所以本次没有处理；
  对话与智能体路径对不能关闭思考的模型总会带上档位，不受影响。
- Anthropic 协议层会看 `off`：为 `null` 时不发任何思考参数，这正是 MiniMax 那条路径修复后的形态。

## 七、未实测与风险

- **MiniMax 端点对两种请求形态的接受情况**没有用有效密钥实测：①「不带思考参数 + `max_tokens: 5`」（修复后「测试连接」发的形态，
  也是官方文档说的默认路径）；② `thinking: {type:"adaptive"}` + `output_config.effort`（对话带档位时发的形态，报错文案里的
  `requires adaptive thinking` 指的就是它）。若 ① 被拒（比如嫌输出上限太小），探测请求对不能关闭思考的模型改带最低可用档，
  并把上限提到 64。
- 「被写成只剩 `off` 一档的 44 条会让 dsh 整条拒绝」：应用这一侧是实测，dsh 那一侧是读它的校验代码得出的，
  未在真实子进程里复现。PR 1 的全目录扫描测试在应用侧守住这类条目，dsh 侧的实际表现以发版后的真机为准。
- GitHub 上两个同主题的 issue（kodus-ai #2036、hermes-agent #143065）在调研时连不上，没有参考到别人的修法。
- MiniMax 国内站地址：目录里是 `api.minimaxi.com`，官方文档站已迁到 `api.minimax.cn`（文档给的地址是 `https://api.minimax.cn/anthropic`）。
  旧地址仍在应答（这个 400 就是它返回的），本次不改，等上游目录更新。

## 八、PR 2 实施时补查到的两处（2026-12-07）

立项时只看了界面上的平行配置，动手重排时把「当前模型」的读写两边都追了一遍，又确认两处与
「只有一份当前模型」不符。两处都是读代码确认的，没有在真实环境里复现过症状；决策与做法记在
[ADR 0018](../decisions/0018-models-page-thin-ui-over-dsh-config.md)。

1. **批改的回退链不看当前模型。** 没单独配置批改模型时，主进程 `resolveGradingModelIds`（`grading/grading-pipeline.ts`）
   只看旧设置的双槽位：`defaultProvider` + `highQualityModel || defaultModel`，不看 dsh 的 `agent-default-model`。
   而换模型的界面（旧的双槽位下拉、对话里的选择器）写的只是 dsh 路由，`highQualityModel` 并不跟着变。
   所以教师换了当前模型之后，批改仍用旧的「高质量模型」；卡上写的「未选择时跟随高质量模型」说的也不是教师以为的那个。
   双槽位从界面拿掉以后，这个值更没处改。**做法**：回退链改成「显式配置的批改模型 → dsh 的当前模型 → 旧设置」；
   卡上写明现在跟随的是哪个模型、它收不收图片（批改要看试卷图片，不收图片时提醒单独选一个）。
2. **对话页只在第一次进来时读当前模型。** 对话店的 `initFromSettings` 用「店里已经有模型」当「教师手选过」的守卫，
   于是只有第一次进对话页会读 dsh 的当前模型；之后在别处换了模型，要重启应用才生效。
   **做法**：守卫改成按手选计数判断（启动窗口内手选过仍然不覆盖）；每次进对话页都重新以 dsh 的当前模型为准，
   没变就不动状态。「当前模型」卡改完模型或档位还会直接同步进对话的店。

顺带给 `ModelSelector` 加了三个可选开关（`label` / `autoSelect` / `panelAlign`），缺省值就是原来的行为；
对话里的用法没有变。
