# ADR 0018：模型页只做 dsh 模型配置的薄界面

- 状态：已接受
- 日期：2026-12-07
- 相关：[调研报告](../research/2026-12-07-thinking-levels-dsh-semantics.md)、
  [ADR 0017](./0017-thinking-levels-follow-dsh-semantics.md)、[官方插件标准](../DSH_PLUGIN_STANDARD.md) §2.8

## 背景

dsh 只有一份当前模型：profile 里的 `agent-default-model`（`provider` + `model`）。「模型」页却在它旁边叠了一套 dsh 不认的
平行配置：默认 Provider、高质量 / 低成本双槽位、两个「自定义模型 ID」输入框，外加一张独立成卡的 dsh 路由映射。
选模型的时候应用早就「有 dsh 路由就无视双槽位」（`agent-model-selector.ts` 的 `selectModelForRun`），
所以双槽位大部分时候只是摆设，还会让人以为真能给不同用途配不同的模型。

动手重排界面时读代码确认，有两处与「只有一份当前模型」不符：

1. **批改的回退链不看当前模型。** 没单独配置批改模型时，主进程 `resolveGradingModelIds` 只看旧设置的双槽位
   （`defaultProvider` + `highQualityModel`），不看 dsh 的当前模型。教师换了当前模型之后，批改仍用旧的「高质量模型」；
   而换模型的界面写的只是 dsh 路由，`highQualityModel` 根本不会跟着变。双槽位从界面拿掉以后更是没处改。
2. **对话页只在第一次进来时读当前模型。** 对话店的 `initFromSettings` 用「店里已有模型」当「教师手选过」的守卫，
   所以只有第一次进对话页会读 dsh 的当前模型；之后在别处换了模型（模型页、网页端），要重启应用才生效。

另外，「测试连接」失败时卡片上倾倒的是厂商原样抛回的一大段
（`dsh turn error: 400 {"type":"error","error":{…},"request_id":"…"}`），教师看不出是密钥错了、欠费了还是网不通。

## 决策

1. **当前模型只有一个来源。** dsh 的 `agent-default-model`；没有时才回落到旧设置。渲染层统一经
   `pickCurrentModel`（`src/renderer/lib/current-model.ts`）取，对话店、「当前模型」卡、批改模型卡三处显示的才是同一个模型。
2. **模型页顶部是一张「当前模型」卡。** 服务商 · 模型 · 能力（上下文、最大输出、图片、档位、价格）· 默认思考档位 ·
   更换模型。「更换模型」复用对话工具栏的 `ModelSelector`（加了三个可选开关，见后果）。
   双槽位与「自定义模型 ID」输入框从界面拿掉；自定义模型仍在各服务商卡里添加。
3. **默认思考档位写 `chat.thinkingLevel`。** 与对话工具栏、智能体是同一个键、同一条校验。
   不写进 dsh 的 `agent-default-model.reasoningEffort`：应用每次 `initialize` 都自带档位，写它只是一份没人读的副本。
4. **换完就生效。** 卡片改了模型或档位，直接同步进对话的店；对话页每次进来都重新以 dsh 的当前模型为准。
   「启动窗口内教师手选过就不覆盖」的守卫保留，改成按手选计数判断（`_modelPickSeq`），不再拿「店里非空」当手选。
5. **批改不单独配置时跟随当前模型。** 主进程 `resolveGradingModelIds` 先看 `settings.grading`，再看 dsh 的当前模型，
   最后才退回旧设置。卡上写明现在跟随的是哪个模型、它收不收图片（批改要看试卷图片）。
6. **dsh 路由映射收进折叠的「高级」。** 留作逃生口，默认不展开；「存成 `pi` 的旧值改回 `dsh`」的迁移在挂载时做，与展不展开无关。
7. **报错说人话。** `src/shared/provider-errors.ts` 是纯函数：拆出状态码、错误码和厂商的说明，再归成一类
   （密钥无效、套餐未开放、额度不足、限流、连不上……）。`ProviderError` 组件按类给一句话和下一步，原文要点「详情」才展开。
8. **不新增 IPC 通道**（现有的 `ai.getDshRoute / selectDshRoute / listModels / testConnection` 够用）；
   **不嵌官方模型页**（[要功能，不要官方界面](../DSH_CORE_RUNTIME.md)）。

## 后果

- 旧设置里的 `models.defaultProvider / highQualityModel / lowCostModel` 留在类型里当回退，界面上不再有地方改它们。
- `DefaultModelConfig` 删除；`GradingModelConfig` 改名 `GradingModelCard`，文案「跟随高质量模型」改成「跟随当前模型」，
  现在说的是实话。
- `ModelSelector` 多了三个可选 prop，缺省值就是原来的行为：`label`（触发按钮显示指定文字）、`autoSelect={false}`
  （没有选中项时不替教师挑一个——模型页上挑的那个会被写成 dsh 的当前模型）、`panelAlign="right"`（按钮在卡片右上角时
  面板向左展开，不伸出页面右缘）。另补一处：选中项在挂载之后才到时，把它的目录拉下来，打开面板就能看到当前模型在哪。
- 跟随的当前模型不收图片时，批改照旧在启动前报错，只是报错指向的是当前模型；卡上的提示会让教师提前单独选一个。
  报错里的入口从「设置→模型」改成「模型」页的「批改作业模型」。
- 归不出来的报错（`unknown`）：标题是「连接失败」，厂商的说明直接摆在第二行，原文仍可展开。
- 手机（窄于 768px）上「更换模型」占满一行、下拉面板跟着占满。服务商列表的手机排版在下一个 PR 里。

## 验证

- `tests/shared/provider-errors.test.ts` 36 例：各家文档与实测到的报错形态逐条归类；说明里不混进 `request_id`。
- `provider-error.test.tsx` 6 例：一句话 + 状态码、原文折叠、换了一条报错重新归类、两本字典键集合一致。
- `provider-card-test-result.test.tsx` 4 例：连接测试失败走人话，成功与「密钥没存上」的文案不变。
- `current-model-card.test.tsx` 12 例：显示与能力行；档位只列模型支持的、存的档没有时显示实际档并说明；
  改档位写 `chat.thinkingLevel` 并同步对话的店；换模型写 dsh 当前模型并同步；两种失败信封都显示「保存失败」。
- `grading-model-card.test.tsx` 5 例：跟随的是谁、收不收图片、没有当前模型、单独配置时不显示跟随、保存路径不变。
- `agent-runtime-config.test.tsx` 8 例：默认折叠、展开 / 收起、折叠时迁移照做、改删增映射的整对象写回。
- `model-selector-card-props.test.tsx` 4 例 + `model-selector-default-race.test.tsx`：三个开关生效，缺省行为不变。
- `chat-slices.test.tsx`：店里已有模型而 dsh 的当前模型换了 → 跟着换；没变时不重拉；启动窗口内手选不被覆盖（原有）。
- `tests/main/grading-pipeline.test.ts`：跟随当前模型、半条路由不算、没有当前模型时的回退、显式配置优先。
