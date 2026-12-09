# 质量攻坚手册（QUALITY PLAYBOOK）

> 本手册是 `docs/QUALITY_LOOP.md` 的**方法论配套**：循环日志记录"这一轮修了什么"，
> 本手册沉淀"这类缺陷以后怎么更早发现、按什么模板修、怎么证明修好了"。
> 目标是把历次踩坑从"个案记忆"变成"可复用的巡检手法与修复模板"，
> 让后续维护者（以及自动化轮次）不必重新发现同一类问题。

---

## 1. 缺陷类型目录（按"症状"查找）

每条包含：**典型症状 → 检测手法 → 修复模板 → 本仓库实例**。

### 1.1 失败路径留垃圾（孤儿文件 / 空考试 / 半份数据）

- **症状**：用户重试一次就多一份残留；目录越用越大；列表里出现空壳记录。
- **检测**：审"先写后校验"的顺序——校验放在写之后，失败即留残留。
  `grep -n "copyFile\|writeFile\|createExam\|createTask" src/main/services/**`
- **模板**：把会写盘的循环包在 `try` 里，记录已写项，`catch` 中逐个回收后 `rethrow`；
  或"全部校验通过后才开始写"。
- **实例**：batch169（试卷导入失败留孤儿扫描件）、batch172（成绩导入失败留空考试）。

### 1.2 先截断后写（覆盖用户文件）

- **症状**：写盘失败后教师原文件被毁、只剩半份；回执却说"写入失败"（像是没动过）。
- **检测**：所有面向用户路径/配置的写入必须走原子写。
  `grep -n "fsp.writeFile\|writeFileSync\|XLSX.writeFile" src/main`
- **模板**：`atomicWrite`（异步）/ `atomicWriteSync`（同步，见 `src/main/utils/atomic-write.ts`）；
  XLSX 先用 `XLSX.write(..., {type:'buffer'})` 拿 Buffer 再原子落盘。
- **实例**：batch185/186/187/188（导出、agent 写文件工具、14 个 dsh 配置写入点、日志/技能/母版页）。

### 1.3 失败后无法自救（无出口 / 报错不可操作）

- **症状**：错误页只剩"重试"且重试必然复现；报错只有 `ENOSPC/EBUSY`，
  不说数据现在是什么状态、安全备份在哪、要不要重启。
- **检测**：走一遍"最坏情况"——主进程抛错时用户界面上还剩什么可点？
- **模板**：给失败态补**可执行出口**（重新加载应用 / 明确恢复路径）+ 把
  "现在的数据状态 + 兜底位置 + 下一步动作"写进错误文案。
- **实例**：batch170（App 级错误边界无逃生出口）、batch171（恢复中途失败不可操作）。

### 1.4 并发闸门 TOCTOU（双击 / 重开 / 自动触发同时到达）

- **症状**：费用翻倍、进度乱跳、后写覆盖前写；关掉之后才起来；两份快照互相抹掉。
- **检测**：`grep -n "\.has(\|\.get(" src/main/services | grep -B2 -A6 "await"`
  ——检查"检查"与"占位"之间是否有 `await`。
- **模板**：`acquire → 同步占位(Set/Map 立即写) → await 真正工作 → finally release`；
  释放带**所有权判断**（`if (map.get(id) === myHandle) delete`）；
  失败路径必须释放占位。跨作业互斥可用 `grading/run-guard.ts` 的运行槽。
- **实例**：batch174/175/176（批改/重改/识别）、batch177（渠道连接）、batch180（备份×恢复）、
  batch181（WebUI 启停）、batch191（IM prepare/release）。

### 1.5 关停与在途启动交叉（stop 不生效 / 进程泄漏）

- **症状**：点了"停止/关闭"之后才启动；进程没人回收；切换配置后旧进程常驻。
- **检测**：所有 `start/dispose/stop` 成对 API，问"stop 正落在 start 的 await 中间会怎样"。
- **模板**：`startPromise` + `disposed` 终态标志：stop 先 `await` 在途 start 再收尾；
  start 完成时若发现已关停则**自杀**并抛"已关闭"；关停后 start 明确拒绝（引导重建实例）。
- **实例**：batch178（dsh 子进程）、batch179（ollama serve stop 名存实亡）、
  batch181（WebUI 网关）、batch182（EAA 关停后仍 spawn）。

### 1.6 净化/截断后撞名（同名互相覆盖）

- **症状**：模型调 A 工具却走了 B；打印错页；缓存串号。
- **检测**：凡是 `sanitize/replace(/[^a-z0-9_]/g)/truncate` 生成标识符的地方，
  检查"去重键是否也用了同一个函数"。
- **模板**：去重/唯一性判断必须基于**最终名字**；碰撞按稳定顺序加后缀；
  超长名做确定性截断（保留前缀 + 内容哈希，保证不同原名不会因截断再撞）。
- **实例**：batch163（MCP 工具名碰撞 + provider 64 字符上限）；
  batch213（发布资产：mac 两个构建任务各带一份同名的 `latest-mac.yml`，上传时按文件名互删
  ——改成上传前平铺整理，目标名就是资产名，同名必须合并或报错；见第 4 节）。

### 1.7 部分失败连坐（保留名单/台账算法）

- **症状**：批量操作里少数失败，却把"本该保留"的对象也清掉/改动。
- **检测**：审 `keep/保留/对账` 集合的来源——"成功项"还是"名单项"？
- **模板**：保留集合取"本次输入解析出的全部标识"（含失败/跳重），
  只有真正不在输入里的对象才被移除；失败照实汇报。
- **实例**：batch164（花名册 `replace_class` 把导入失败的学生踢出班）。

### 1.8 静默成功（回执撒谎）

- **症状**：界面显示已保存/已发送，实际没落库/没发出。
- **检测**：每一处 `toast.success` 往上找：是否检查了信封 `success`？
  每个 `send/push` 是否在未连接时也返回成功？
- **模板**：统一走 `runIpcMutation`/`runIpcQuery`；失败必须给出**非空**文案
  （缺省回落"操作失败,请稍后重试"）。
- **实例**：batch156（跨渠道出站契约）、batch192（失败提示空红条）。

### 1.9 随机测试 / 时序测试靠运气

- **症状**：全量并行跑测偶发红灯，单跑永远绿。
- **检测**：`grep -n "randomBytes\|Math.random" 测试` 且同文件有 `toThrow`；
  检查"篡改一个随机字节必须抛错""耗时 < N 毫秒"这类断言。
  渲染层另有一类：`await waitFor(A)` 之后**同步**断言 B——B 若是 effect 或更晚的异步才写的，
  就落在「A 那次提交之后、B 写入之前」的窗口里。
- **模板**：改为**确定性构造**（直接制造非法输入）+ **不变量断言**
  （`要么抛错、要么结果绝不等于原文`）；时序断言优先"等待条件"而非"睡固定毫秒"。
  渲染层：要断言的状态并进**同一个** `waitFor`；「按钮出现」≠「它能做的事已就绪」。
  排查与防复发用「慢调度器」审计：`npm run test:slow`（在 `tests/setup.ts` 加载 React 之前把
  调度器用的 `setImmediate` 换成推迟 15 ms 的版本，把窗口拉大到每次都撞得上；带一个哨兵用例，
  桩没进到 worker 里就判失败，不让审计静默变成一次普通跑；CI 每个平台都跑）。
  **只能经这个脚本跑**：桩是它用 `NODE_OPTIONS --require` 挂进 worker 的，光设 `EA_SLOW_SCHEDULER_DELAY_MS`
  再直接起 vitest 什么都不会发生（一次普通跑）。输出第一行「[test-slow-scheduler] … 带哨兵」、最后一行
  「哨兵:passed」两行都在才算数。「等替身被调用」也不等于「结果已进状态」——替身返回之后组件还要 `await`
  一次才写状态，要等界面上真的显示出那次结果。
  另一类是**护栏类时限**（等子进程打印地址、等端口起来、等握手）：它不是被测行为，只是防卡死——
  按「机器压满时多久」定，不按空闲机器上的实测或单跑的耗时定；真卡死多等一会儿的代价，远小于
  全量偶发红灯没人信。门禁时红时绿，先量一下机器此刻的 CPU 占用再下结论。
- **实例**：batch193（企微解密 ~0.8%/次 随机测试）；
  batch217（`useClassGradesAnalytics` 三处：只等目录就绪就读自动选中的考试、只等 A 就读 B
  与进退统计、只等「有 3 个点」就读均值。macOS 的 CI 偶发一次；本机加压 48 次撞不出来，
  慢调度器探针 6 次全红，修后 6 次全绿）；
  batch218（把探针做成 `npm run test:slow` 并接进 CI：跑一遍渲染层照出另外 5 处同类写法，
  其中「复制令牌」那处还是真实的体验缺口——令牌加载完成前按钮可点、点了没反应）；
  batch287（本机把「60 ms 下跑 6 遍全绿」跑成了空跑：脚本直接起 vitest、桩没有预加载，CI 两个平台各红
  15 条——测试助手只等「选文件的替身被调用」就去点「开始」，选出来的文件其实还没进表单）；
  batch232（`im-web-tools` 等 `dsh web` 子进程打印地址：单跑 3 秒，全量加压时出现过 90 秒零输出
  （缓冲区是空的——子进程在压满的机器上还没跑到第一行日志）；护栏 90 秒 → 4 分钟，报错带时限；
  batch255（`useDashboardAcademicData`：先「等请求发出」、再单独「等 loading 变 false」、最后同步断言
  就绪。loading 在依赖落定前**本来就是 false**，而请求在 effect 里发出、`setLoading(true)` 要下一次
  提交才可见——第二次等在窗口里直接通过。CI 的 macOS 红；本机 60 ms 六次全红。「初始值就满足的条件」
  不能单独等，要和「依赖落定」的标志并进同一个 `waitFor`）；
  batch235（护栏类时限按空闲机器定：启动门禁里 dsh SDK 客户端的握手护栏默认 10 秒。本机 CPU 被别的
  应用占到约 98% 时，握手有时 3 秒、有时超过 10 秒——同一份产物连跑两次，分别红了第一步和第四、五步；
  CI 的 runner 空闲，在它上面从没红过。修法：两个驱动脚本共用一组护栏（握手与请求各 120 秒），门禁
  用例自己的超时才是硬停；握手失败后先关客户端再退出——否则客户端拉起的子进程让事件循环排不空，
  进程挂到外层护栏才被杀）；
  batch239（同一规矩的第三处：临时目录助手的 `afterEach` / `afterAll` 没给时限，吃 vitest 默认的 60 秒，
  满载时删一万多个小文件超了；显式给 5 分钟，用例盯住「钩子带没带时限」）。

### 1.10 平台相关测试基础设施缺陷

- **症状**：只在某平台/某检出配置下误报（CRLF/LF、大小写、路径分隔符）；或者反过来——
  只在某平台才暴露的真实缺陷被「本地全绿」盖住。
- **检测**：测试里出现 `split('\n')`、字符串路径比对、`startsWith` 做目录判定、
  手拼 `file:///`、`file:///${p.replace(/\\/g, '/')}`；文件名长度用 `.length`
  （UTF-16 单元）而非 UTF-8 字节；`realpathSync` 只包在比较的一侧。
- **模板**：`split(/\r?\n/)`；路径比较用 `path.relative` + `path.isAbsolute`，
  Windows 比较前统一小写，两侧都取真实路径；file URL 一律 `pathToFileURL(p).href`；
  落盘文件名按字节封顶（`safeStoredName` / `truncateUtf8Safe`）。
  **在 Windows 上写的修复，要在测试里把不变量写成平台无关的形式**
  （例：`Buffer.byteLength(name) <= 255` 而不是「没报错」），这样 CI 的 Linux job
  才能在同一处红/绿。
- **实例**：batch193（i18n 裸中文守卫 CRLF 误判）；batch205（三处：
  ① 试卷存储名按 120 单元尾截 = 360 字节，Linux `ENAMETOOLONG` 整批导入失败——
  真实缺陷；② 插件链接「是否就位」只 `realpath` 一侧，符号链接祖先下恒为 false、
  每次启动重建链接——真实缺陷；③ 测试手拼 `file:///` 在 POSIX 上多一个斜杠——
  测试缺陷。`main` 最后一次推送（2026-11-13）的 CI 三平台全红，之后的两百多个提交
  都留在开发分支上：Windows 一路转绿，Linux / macOS 的红要到推 `main` 前跑一次
  分支 CI 才被发现）；
  batch215（测试基础设施自身的平台差异：私有临时目录的包装脚本在 macOS 上也设
  `TEMP` / `TMP`，四个读 `process.env.TEMP` 的日志导出用例因此被挪进 `exportLog`
  按设计拦掉的 `/var`——Windows / Linux 全绿。修法是只改该平台 `os.tmpdir()` 真正
  读的变量，并给 `childEnv` 加平台参数，让 win32 / darwin / linux 三种取值都能在
  本机的用例里覆盖）。两次都是推 `main` 前的三平台分支 CI 拦下的；
  batch233（本机平台照不出、分支 CI 也没跑的真实缺陷：batch224 起带可执行位的文件在归档里
  保留完整的 `st.mode`——POSIX 上是带 `S_IFREG` 类型位的 `0o100755`；JS 的左移是 32 位**有符号**
  运算，`0o100755 << 16` 落进符号位成了负数，`writeUInt32LE` 拒收。Windows 的文件没有可执行位、
  一律 `0o644`，本地每次重新出包都是绿的；分支 CI 当时也不跑 `prepackage`（batch240 起三平台都跑）。
  `3.3.7-beta.12` 第一次
  发版，Linux 与两个 macOS 任务同时死在这一行。修法一行（`>>> 0`），用例用 `0o100644` /
  `0o100755` 两个 mode 写归档；本机验证靠加载钩子把「取权限」那一行换成一律 `0o100755`，拿真实的
  11,524 + 2,130 个文件过完整条打包流水线）；
  batch234（门禁的结论依赖机器的系统语言：面板探针按中文文案去点，而面板的界面语言跟着浏览器的
  `navigator.languages` 走。本机是中文系统、一直是绿的；发版 runner 是英文系统，面板渲染成
  `WeChat` / `Feishu`，18 条问题——batch222 把探针接进发版流水线后第一次跑才照出来。修法：探针起
  自己的 Electron 时带 `--lang=zh-CN`。本机仿得出 CI 的条件：Electron 认 `--lang`，把探针的语言
  临时改成 `en-US`，同一份产物上复现出与 CI 相同的失败）；
  batch236（同一类，换了一个环境变量：面板探针的「设置页」按固定像素 `(1248, 16)` 点，布局跟着
  窗口尺寸走——本机隐藏窗口的视口 1264×735，runner 上更窄，坐标落到视口外。修法：步骤一律按
  可访问名称 / 可见文字点，视口经 CDP 的设备度量覆盖钉成 1280×800。仿 CI 的条件：把探针窗口
  临时开到 1024×600，先红后绿）。

### 1.11 重复实现漂移

- **症状**：同一语义有多份实现，修一处忘另一处。
- **检测**：`grep -rn "function atomicWrite\|function sanitize" src`
  —— 关键基础能力应当只有一处权威实现。
- **模板**：抽出共享实现，旧副本删除或改为 re-export；用 `verify:*` 或测试锁住。
- **实例**：batch187/190（三份 `atomicWriteSync` 收敛为一份）、
  batch148/151（批改守卫/存储布局单点化）、
  batch213（发布的上传清单重新实现了打包器自带发布的范围，漂掉了 mac 的 zip
  ——发布范围收拢到 `scripts/lib/release-assets.mjs` 一处，用测试钉住）、
  batch224（运行时归档里「一个文件带不带」对 `@deepseek-ai/*` 与别的包是两条判断，
  「剔掉 source map / README」只写在「别的包」那一条上，整层的 source map、类型声明、`docs/`
  因此随包了几个版本没人发现——两族合成一份规则 `scripts/lib/runtime-archive.mjs`，
  裁剪配内容级守卫，产物再核对一遍）、
  batch226（「不随包的包」名单在闭包脚本与 install-layout 各一份、差两项：排除清单按一份写、
  账目按另一份算——闭包脚本改为只 import）。

### 1.12 无上限缓存 / 长期会话内存增长

- **症状**：长时间运行后内存缓慢上涨；地图/缓存条目只增不减。
- **检测**：`grep -n "new Map<\|new Set<" src/main`，逐个问"键会不会无限增加？"
- **模板**：LRU（上限 + `get` 刷新热度 + 超限逐出最久未用）；落盘侧同口径封顶。
- **实例**：batch190（微信 context_token 用户表）。

### 1.13 导出/媒体大小与内容校验缺口

- **检测**：文件下载/上传/媒体收发路径是否校验 `basename` 干净名、大小上限、
  MIME 推断、路径穿越。
- **模板**：统一走 `storage-layout`/`task-guards` 的单一来源；大小双检
  （声明长度 + 实际字节）。
- **实例**：batch151/152（存储布局与 MIME 单点化）、`weixin/media.ts` 的 100MB 双检
  （content-length 声明 + 实际字节）、batch136（CSV 公式注入前导空白绕过）。

### 1.14 关闭期 socket 没有 error 监听（摘监听后再 close）

- **症状**：断开渠道 / 认证失败后出现 `uncaughtException`（`WS_ERR_*`、`ECONNRESET`）；
  全量跑测偶发「1 error」退出码 1 而用例全绿；本机网络红、海外 CI 绿。
- **检测**：`grep -rn "removeAllListeners('error')\|removeAllListeners()" src/main`
  ——每个命中点问「close 之后到达的 error 由谁接？」
- **模板**：收尾必须保证 socket 上**任何时刻**至少有一个 `error` 监听——
  `_shared/ws-teardown.ts` 的 `detachAndCloseWs`（摘 open/message/close →
  换成单个 no-op 汇 → close）。挂汇与 close 是相邻同步语句，I/O 事件只在
  事件循环派发，所以不存在无监听窗口。
- **实例**：batch197（企微 / 钉钉 / QQ 三个长连接客户端的全部收尾路径）。

### 1.15 单元测试触真实网络

- **症状**：测试结果依赖外网可达性与回包内容（随机红 / 超时随网络波动）；
  单测里出现真实域名；CI 与本机结论不一致。
- **检测**：`npm run test:nettrace` 带连接追踪跑一遍（`scripts/trace-net.cjs` 覆写
  `net.Socket.prototype.connect`，打印非回环目标与调用栈，退出前按主机汇总）。
  **先全量跑一次拿到"基线清单"再下结论**——只桩 `fetch` 不够：WebSocket、
  `https.request`、明文 HTTP、子进程都不经 `fetch`。
- **模板**：每个会联网的依赖都给离线桩（`fetch` + `ws`）；"不发网络请求"类
  契约把 `ws` 建连次数也纳入断言；源码里用静态 `import` 而非运行时
  `require()`（后者绕过 `vi.mock`）。
- **实例**：batch197（企微 `validateConfig` WS 探针真连
  `openws.work.weixin.qq.com`；全量追踪确认整套单测里外网连接仅此一处）。

### 1.16 模型可控的「出站来源」未设防（本地文件 / URL 被读出来发走）

- **症状**：某个功能接受模型输出的路径或 URL 并把**内容发到别处**（IM 会话、
  第三方接口）。文件工具那边守得很严，这边却能读同一份文件。
- **检测**：`grep -rn "readFileSync\|readFile(\|fetch(" src/main/services/channels`
  ——每个命中点问「这个路径/URL 从哪来？内容发到哪？」；凡是回答「来自模型、
  发到外部」的，是否与 `files/security` 的 `assertReadableTarget` 同口径？
  本机抓取的 URL 是否只允许公网地址？
- **模板**：来源校验收敛到一处（`_shared/outbound-media`）：本地来源复用
  `assertReadableTarget`；本机抓取的 URL 过 `assertFetchableOutboundUrl`
  （回环/内网/链路本地/云元数据/带账号密码/非 http(s) 一律拒绝）；
  字节上限前置（本地先 stat、URL 先看声明长度）；单个附件失败不连坐，
  在正文里如实说明而不是静默跳过。
- **实例**：batch198（QQ / 微信既有缺口，飞书 / 元宝随合并带入，一并收口）。

### 1.17 访问控制 / 安全开关的配置解析 fail-open

- **症状**：配置值拼错、大小写不同、手改成别的写法后，功能"看起来生效了"，实际
  回落到**最宽松**的默认值（白名单变不限制、限流变不限）。
- **检测**：`grep -rn "return fallback\|?? fallback\|?? 'open'\|?? true" src/main`
  ——每个回落点问"回落的方向是更松还是更紧？" 表单字段是自由文本还是下拉？
- **模板**：安全相关的枚举值——合法值大小写/空白不敏感；**非法值按最严处理**
  并上报（`_shared/acl` 的 `policyFromConfig(config, { onInvalid })`）；manifest 用
  `select` 且选项引用共享常量，不让教师手输。
- **实例**：batch202（五渠道 ACL 模式）；对照 batch153（Ollama 模型名"先校验后占槽"）。

### 1.18 长连接渠道里的"缓冲中消息"在关停时被丢

- **症状**：开了入站合并/防抖后，点"断开"前后那几秒发的消息没有任何回复；
  而已排队的消息能收到"未处理"提示。
- **检测**：所有持有"已 ack 未入队"消息的缓冲（debouncer / 合并窗口）——
  `grep -rn "debouncer\|\.clear()" src/main/services/channels`，逐个问
  "stop 时这里面的消息去哪了？"
- **模板**：stop 时先 `flushAll()` 进队列，再走统一的队列收尾（`cancelAll`
  会给未开始的消息回"未处理"）；任何"入队被拒"的路径都要撤销去重标记
  （batch96），新加的入队路径容易漏。
- **实例**：batch202（飞书合并缓冲）。

### 1.19 合并长生命周期分支时的"默认行为漂移"

- **症状**：合并一条分叉很久的功能分支后，老用户没改任何设置，行为却变了
  （多出表情提示 / 多出 API 调用 / 新开关默认开）。
- **检测**：对合并带入的每个新行为问"不配置新开关时，行为与原先一致吗？"
  `git diff <merge-base>..<branch-tip> -- '*manifest.ts' 'config/default-settings.json'`
  逐个核对新字段的 `default`。
- **模板**：新行为一律**默认关闭或与原先等价**（默认值 = 原行为）；要默认开启
  必须单独论证并在 CHANGELOG 里明说。合并提交只做合并与必要适配，加固另起批次。
- **实例**：`feat/connection-center-more-channels` 合并（batch198–202 即其加固批次）。

### 1.20 上一步留下的文件被下一步原样打包（输出目录只增不减 / 补丁备份进了发行目录）

- **症状**：安装包随「这台机器做过什么」变胖——CI 正常、本机超预算。两个实例同一天出现：
  ① `dist/main` 里同名不同哈希的 chunk 成串出现（`identify-papers-<hash>.cjs` × 20），
  `app.asar` 多出 44 MiB；② `win-unpacked` 根目录并排两份约 250 MB 的可执行文件
  （`Education Advisor.exe` + `electron.exe.orig`），`Setup.exe` 多出约 80 MB。
  ③ 不一定变胖，也可能是打不出来：文件名带版本的产物（`build/office-kit/office-kit-win32-x64-<版本>.zip`）
  在依赖升级后新旧并存，下游按「恰有一个」计数直接退出，而报错里给的修复动作（「先跑 npm run prepackage」）
  重跑多少遍都修不好——生成方按当前版本的文件名做缓存，命中就退出，旧版本的文件永远不会被它看到（batch223，
  dsh 升级把 `libreoffice-kit` 从 0.1.5 带到 0.2.3 时照出来的；全新检出的 CI 同样看不到）。
- **成因**：一个步骤在自己的目录里留下了文件，另一个步骤把这个目录**整目录**拿走——
  Vite 因 main / preload 共用 `dist/main` 不能清空它；`EA_ELECTRON_DIST` 把
  `node_modules/electron/dist` 整目录抄进 `win-unpacked`。全新检出的 CI 两处都看不到。
- **检测**：先量再归因，不要看一个数字就下结论（batch203 就先被误当成了超预算的主因，
  修完只降了 3 MB）：
  - `node scripts/dist-orphans-check.mjs`（构建后的残留 chunk）；
  - `du -sb release-v11/win-unpacked/*` 与 `resources/*`（哪个部件胖了）；
  - `app.asar` 按包聚合：`asar.getRawHeader(file).header` 递归 `files`，按
    `node_modules/<pkg>` 与 `dist/<子目录>` 汇总，分清「依赖胖了」还是「产物目录脏了」。
- **模板**：① 源头不留——产出方自己负责收（Vite 插件在 `writeBundle` 回收旧 chunk；
  补丁脚本替换成功即删备份，失败把原文件放回去；**文件名带版本的产物，产出方在查缓存之前先清掉
  同目录里别的版本**——`removeStaleKitAssets`）；② 拿走的一方兜底——只认自己该带的
  （afterPack 剔除应用根目录上的 `*.orig` / `*.bak` / …）；③ 打包前再拦一次
  （`run-electron-builder.mjs` 的 `dist/main` 预检）。判定只看产物自身的引用闭包，
  无入口 / 读不出 = 无法判定，一律不删。④ 报错里写「先跑 X」时，X 必须真的能修：
  下游的检查红过一次之后，照着提示做一遍，还在红就是缺口。
- **实例**：batch203（`scripts/lib/dist-orphans.mjs`、`ea:gc-main-outdir`、包装脚本预检、
  `check:bundle` 第三道）；batch204（`patch-electron-icon.mjs` 不留备份、
  `pack-budget.strayAppRootFiles` + afterPack 剔除）；batch223（`pack-budget.staleKitAssets`
  / `removeStaleKitAssets`，`build-office-kit-asset.mjs` 在缓存检查之前清旧版本的 zip）。

### 1.21 随包的工具链版本没有口径（「已暂存就复用」）

- **症状**：CI 产物与本地产物跑在**不同版本**的随包 Node 上，两边都低于 dsh 声明的
  `engines.node`；校验脚本的头注释写着「随包 node 能离线跑 dsh --version」，实际没有对应代码。
- **成因**：暂存脚本用「文件存在」代替「版本正确」；版本是「打包机上现成的那个」，没有钉点。
- **模板**：① 单一钉点（`scripts/lib/node-runtime.mjs` 的 `DSH_NODE_VERSION`）；
  ② 测试把钉点、每个 workflow 的 `node-version`、`package.json` 的 `engines` 三方对齐；
  ③ 版本不等于钉点就替换，落位后真跑 `--version` 并拉起被运行的程序；
  ④ 产物级复查（`verify:dsh --dist` 再查一遍包里的 Node）。
- **实例**：batch206（本机随包的是 09-30 暂存的 v22.23.2，CI 是 Node 22；现在都是 26.13.1）。

### 1.22 测试替身把真实路径挡在外面

- **症状**：新代码的测试全绿，真实一跑就挂——解压在 Node 26 上不报错而是挂死；官方包名
  拼错（`win32-x64`，实际是 `win-x64`），真实下载会 404。
- **成因**：测试里 `extract` / `download` 全部注入替身，真实实现一行没跑过；夹具只有 STORE
  形态，盖不住官方归档的 DEFLATE；负向用例里校验清单是从「被篡改的那份字节」算出来的，等于没篡改。
- **模板**：每个可注入的 IO 依赖至少留一例走真实实现（真解压、回环 http 真下载、真
  `node --version`）；夹具覆盖真实产物的形态；版本名 / 包名 / 校验值对着官方清单取
  （`nodejs.org/dist/index.json`、`SHASUMS256.txt`），不手拼；负向用例让「下载物」与
  「清单声称的内容」各自独立给出。夹具还要和真实数据**同量级**：旧依赖的挂死阈值是
  32 KiB，几十字节的夹具在哪个 Node 上都是绿的；修缺陷时先把夹具改成能复现的、确认红，
  再动实现（batch207）。
- **实例**：batch206（`extractNodeBinary` 真实解压用例、`downloadToFile` 回环下载用例、
  `tests/main/helpers/zip-fixture.ts` 能拼 DEFLATE / zip64 夹具）；batch221（产物的 dsh
  启动门禁 `verify:dsh:boot`：`verify:dsh --dist` 只跑 `dsh --version` 与原生插件加载，
  web 宿主与 sdk profile 真正要执行的包一个没跑过——改为在打好的产物上解压、用随包 Node
  真实握手并取回根页面）；batch222（面板探针 `scripts/lib/im-panel-probe.mjs`：启动门禁证明不了
  界面还在——60 个界面包逐个拿掉它都照样绿；改为在真实浏览器里把连接中心按路径点一遍，
  页面文字与零报错才判过）。

### 1.23 测试在系统临时目录留垃圾（各写各的清理 / 压根不删）

- **症状**：每跑一轮全量，系统临时目录就多出一批 `ea-*` / `wx-*` / `im-host-test-*` 目录，
  只等系统清理；CI runner 上无所谓，开发机上日积月累（本机 6,138 个）。看源码判不准：
  有的文件写了清理却只删了一部分，有的在失败路径上才漏。
- **成因**：63 个测试文件各自 `mkdtemp`，清理钩子各写一套（`const dirs = []` + `afterEach`），
  新写的测试要么照抄一份、要么忘写；没有任何门禁知道「谁没清」。
- **模板**：① 一个共享助手（`tests/main/helpers/temp-dir.ts`：建了就登记，用例结束统一删，
  逐个都试完再报错）；② 名单棘轮——还直接建目录的测试文件列在名单里，新增就红，
  迁完必须从名单删掉（名单只许变短）；③ **实测**优先级——`npm run test:leaks`（把每个测试
  文件单独跑在一个私有临时目录里，跑完看剩下什么），先迁真漏的，不为「看起来没清」的文件白忙；
  ④ 写法太多、名单追不过来时**从根上断**：跑测试时把系统临时目录指到私有目录（只改该平台 `os.tmpdir()` 真正读的那个变量），
  跑完整个删掉，并数残留、超预算就失败（`scripts/test-private-tmp.mjs`，`LEAK_BUDGET` 只许往下调）；
  ⑤ 同一种 mock 不要每个文件各写一遍——electron 的 `getPath` 统一走 `tests/main/helpers/electron-mock.ts`
  （userData 是助手建的私有目录；写法一字不差的几十个文件用脚本换，带其它成员的手改）；
  ⑥ 「文件跑完之后目录又回来」是另一类问题：被测代码里挂着的定时器（节流写盘）会在收尾之后把目录
  建回来。用真实服务的测试在收尾先把挂着的写落定（`flush()`）；兜底靠登记簿——助手建过的目录记在
  私有目录里，整轮跑完再删一遍（`recordTrackedDir` / `finishRoot`），补删的不算残留但要打印出来；
  ⑦ 「实测在漏的」迁完不等于收口：自己会清、但建在公共位置（固定名字共用、跨次运行还在）的存量
  也要迁，并且把静态门禁扩到**所有写法**（不止 mkdtemp），名单只减不增——否则新写法还会长出来。
- **实例**：batch208（助手 + 门禁 + 报告工具；迁 11 个文件，其中 6 个实测在漏；
  清空临时目录后跑一轮全量，已迁移的 7 类前缀零新增）；batch211（剩下 8 个实测在漏的全部迁走，
  名单里 43 个按前缀实测零残留；助手加 `scope: 'file'`——整组共用、或在 import 阶段就被 mock
  用到的目录，文件跑完再删）；batch212（细查出 202 个文件不走 mkdtemp：userData 指到临时目录根、
  固定名字、时间戳随机名——改成私有 TEMP + 残留预算棘轮；同一口径重测，名单里又量出 2 个按前缀
  量不到的残留）；batch215（包装脚本只改该平台 `os.tmpdir()` 真正读的变量——macOS 上多设的
  `TEMP` / `TMP` 把四个日志导出用例带红）；batch216（37 个 `getPath: () => os.tmpdir()` 的文件收成
  一个 electron mock 助手，逐个实测残留全部为 0；预算 80 → 70）；batch219（实测在漏的 46 个文件迁到
  `fileTmpDir()`，22 个手写的假 `resourcesPath` 收成 `pinFakeResourcesPath()`；整轮残留 0，预算 70 → 0）；
  batch219b（预算 0 让三平台 CI 照出 macOS / Linux 各自特有的残留）；batch220（门禁扩到所有写法、
  先红 114 个文件，再迁 115 个文件把它压绿；`NOT_YET_MIGRATED` 42、`READ_ONLY_TMPDIR` 6）；
  batch227（**被测代码里**给测试留的兜底也是同一类：`settings-service` 在 userData 为空时落到公共位置的
  固定名目录——收口前先取证「把兜底改成抛错、全量没有一例因为它红」，再收紧成报错点名）。

### 1.24 成文约束没有门禁在查（文档写了「必须一致」，没人把关）

- **症状**：文档写着「根与 vendored pi-ai 的依赖字面一致、共用应用树」，实际锁文件里 pi-ai
  自己带了一份 `typebox@1.4.3`（根是 `^1.4.7`），打包产物里两份都进了 `app.asar`；
  没有任何检查变红，dependabot 每周照常开「只升根」的 PR。
- **成因**：约束只存在于文档和 `UPSTREAM.json` 的说明文字里；dependabot 只改根 `package.json`；
  npm 对 `file:` 链接进来的本地包**单独解析**依赖，分叉是静默的（`npm ls` 在根上看着一切正常）。
- **模板**：① 把文档里的一句话翻译成可机检的不变量（两边声明字面相等；锁文件里
  `vendor/<pkg>/node_modules/` 下没有运行时依赖）；② 源码级放进已有门禁（`verify:vendor`），
  产物级再查一遍（`app.asar` 头：成组钉死的依赖不得以 pi-ai 自带副本的形态出现。不能按
  「包名重复」判——同名不同版本各就各位是 node_modules 的常态，打包出的包里 `https-proxy-agent`
  就有 9.1.0 / 7.0.6 / 5.0.1 三份分属 pi-ai / gaxios / axios；第一版规则按包名判，在新包上误报）；
  ③ 让自动工具知道这条约束：`dependabot.yml` 的 ignore 里列出来并写原因，再用测试守住
  ignore 与两份清单同步；④ 先让门禁在现状下红一次，证明它查得到，再修。
- **实例**：batch209（`typebox` 就是这么漂的：门禁先红，钉点对齐后转绿）；
  batch214（同一类：dsh 的升级规程写着「四个 pin + `allowScripts` 版本键 + 兜底值一起改」，
  其中只有「兜底值 = 已安装版本」一处有测试 → 补齐其余断言 + dependabot ignore。这组包的现状
  本来就是对的，没有「先红后绿」可看：用假清单的用例证明门禁查得到范围写法、漏声明、版本不一致）；
  batch229（`sharp`：根写 `^0.35.5`、dsh-attachment-local 精确钉 `0.35.5`，树里靠「恰好同版本」共用一份。
  `npm update` 不会动它（取不到共同可升的版本），dependabot / 手动升根却会装出第二份原生副本——
  把「隐含的共用」变成三处明文：根钉精确版本、dependabot ignore、测试守着字面一致与「锁里只有一份」）；
  batch230（**「为什么不升」的说明也会过期**：`xlsx` 钉在 0.18.5 的理由写的是「后续版本改成了专有许可」，
  把 CDN tarball 里的 LICENSE 与旧版逐字一比——字节相同的 Apache-2.0。钉着的代价是两个 high 公告。
  依赖升级被文档里的理由挡住时，先去核对那个理由的原始证据）。

### 1.25 fire-and-forget 的写盘没人等（shutdown / 外部替换 / 测试收尾之后晚到的写）

- **症状**：`shutdown()` 返回了、备份恢复替换完文件了、测试收尾删完目录了，之后还有一笔写落地——
  轻则把刚删的目录建回来（全量跑结尾偶发一行「补删 ← 某文件」），重则把恢复进来的文件盖回旧内存
  （batch96 / batch160 那一类数据事故）。
- **成因**：节流写盘到点后 `void` 出去，谁也不持有它的 promise。`shutdown` 只清还没到点的定时器、
  只等自己那一次 flush；「暂停写盘」的闸门只拦得到还没到点的定时器——**已经开写的那一笔**拦不住。
  看源码判不准：要不要等、等谁，取决于 fs 的快慢（慢机器、杀毒软件扫描时窗口才开）。
- **检测**：`grep -rn "void this\.\(persist\|save\|flush\)" src/main/services`，逐个问
  「这笔写进行中时，谁会动同一个文件？」
- **模板**：① 写盘串成一条链（`enqueueWrite`）：每一笔排在上一笔之后，链子本身永不 reject，
  前一笔失败不拖死后面的写；② 给「要动文件的人」一个等待入口（`settleWrites()`）：shutdown 的
  最后一笔排在在途之后（返回即全部落盘），备份恢复在替换文件**之前**先等，从盘重载先等；
  ③ 在途状态要能稳定复现——测试里用一道可控闸门把 `atomicWrite` 卡在「已开写、没落盘」
  （`tests/main/helpers/deferred.ts`），不靠 sleep 猜；④ 测试收尾也要落定：用真实服务的测试文件
  在文件级 `afterAll` 里先 `shutdown()`，静态门禁守住（`tests/main/test-teardown-hygiene.test.ts`）。
- **实例**：batch60 / batch96 / batch142 / batch160（settings 与 cron 的恢复窗口，闸门拦「还没到点」
  的写）；batch228（拦不住的「在途」那一笔：cron 写盘链 + 恢复前 settle + 测试收尾门禁。顺带照出
  一个测试文件把 userData 给成空串，服务把任务文件写到了仓库根——cron 现在和 settings 一样，
  空 userData 直接报错）；batch231（同一类巡检到 `agent-scheduler`：Agent 开关 / 改名的保存也是
  `void` 出去的，改成写盘链 + `AgentService.shutdown` 返回前 `settleWrites`——巡检命令就是下面那条 grep，
  照着它逐个问「谁会动同一个文件」）。

---

## 2. 巡检命令清单

```bash
# 契约漂移：测试停更后被测源码改动多次（排序巡检）
npm run test:drift -- --min-commits 6 --top 12

# 非原子写盘点（应全部指向 atomicWrite/atomicWriteSync）
grep -rn "fsp.writeFile\|writeFileSync\|XLSX.writeFile" src/main

# 检查-占位之间存在 await（TOCTOU 候选）
grep -rn "\.has(\|\.get(" src/main/services | grep -A3 await

# 无上限集合巡检
grep -rn "new Map<\|new Set<" src/main/services | grep -v "__tests__"

# 测试里依赖随机/真实耗时
grep -rln "randomBytes\|Math.random" tests src --include=*.test.ts | xargs grep -ln "toThrow"
grep -rn "toBeLessThan([0-9]" tests --include=*.test.ts

# 摘 error 监听后再 close 的收尾点(应全部改走 _shared/ws-teardown)
grep -rn "removeAllListeners('error')\|removeAllListeners()" src/main | grep -v _shared/ws-teardown

# 单元测试是否触真实外网(全量跑一遍,打印所有非回环连接 + 调用栈;见 1.15)
npm run test:nettrace                        # = node scripts/trace-net.cjs -- run
node scripts/trace-net.cjs -- tests/main/channels   # 只追踪某个目录

# 渠道出站:有没有绕过来源守卫直接读文件/抓 URL 的点(见 1.16)
grep -rn "readFileSync\|readFile(\|await fetch(\|fetchImpl(" src/main/services/channels/adapters \
  | grep -v "_shared/outbound-media\|downloadILinkMedia\|attachment-store"

# 输出目录残留:入口引用不到的旧构建产物(见 1.20)
npm run build && node scripts/dist-orphans-check.mjs

# 打好的应用根目录上有没有备份/临时文件与没改名的 electron.exe(见 1.20)
node -e "import('./scripts/lib/pack-budget.mjs').then(m=>console.log(m.strayAppRootFiles(require('fs').readdirSync('release-v11/win-unpacked'))))"

# 随包 Node:钉点 = CI node-version = engines,且暂存的就是钉点版本并能拉起 dsh(见 1.21)
npx vitest run tests/main/node-runtime.test.ts && node scripts/stage-dsh-node.mjs
npm run verify:dsh -- --dist release-v11/win-unpacked      # 再查一遍,含用包里的 Node 加载全部原生插件
npm run verify:dsh:boot -- release-v11/win-unpacked        # 产物的 dsh 启动门禁:解压后用随包 Node 真实握手 + 拉起 IM web 宿主 + 面板探针(约 1.5 分钟;见 1.22)
EA_PANEL_PROBE_OUT=tmp/panel npm run verify:dsh:boot -- release-v11/win-unpacked   # 留着面板每一步的截图与明细

# 官方界面包只留连接中心用到的:宿主例外(9 个)与停用行(50 条,dsh rc.5)钉在当前 dsh 版本上(见 1.24)
npx vitest run tests/main/dsh-official-ui.test.ts tests/main/im-panel-probe.test.ts

# fire-and-forget 写盘:用真实 cronService 的测试文件,文件级收尾必须先 shutdown()(见 1.25)
npx vitest run tests/main/test-teardown-hygiene.test.ts tests/main/cron-service-write-chain.test.ts tests/main/cron-reload-after-restore.test.ts

# 测试临时目录:还在直接建目录的测试文件只许在名单里(见 1.23)
npx vitest run tests/main/test-temp-dir-hygiene.test.ts tests/main/test-temp-hygiene.test.ts tests/main/test-private-tmp.test.ts tests/main/temp-dir-helper.test.ts tests/main/temp-dir-fs-mock.test.ts tests/main/fake-resources-helper.test.ts tests/e2e/harness-lazy-env.test.ts
npm run test:leaks -- weixin        # 逐个运行名单里的文件(可按路径关键词筛),报告谁还留东西;约 3 分钟
npm run test:leaks -- --all         # 全部测试文件,4 路并行约 15 分钟:每个文件单独跑在私有临时目录里
npm test                            # 每跑一轮都会数私有临时目录里的残留,超过 LEAK_BUDGET(现为 0)就失败并点名

# 发布资产:同名的更新描述合并成一份、mac 的 zip 进产物、上传后逐个核对(见 1.6 / 1.11)
npx vitest run tests/main/release-assets.test.ts

# dsh 家族的 pin:四个直接依赖、allowScripts 版本键、兜底版本、dependabot ignore 是同一个版本(见 1.24)
npx vitest run tests/main/dsh-pins.test.ts

# 被包精确钉住、整棵树共用一份的依赖(sharp):根的声明与 dsh-attachment-local 字面一致、锁里只有一份、在 dependabot ignore 里(见 1.24)
npx vitest run tests/main/sharp-pin.test.ts

# 只在厂商 CDN 上的依赖(xlsx):来源是 SheetJS CDN 的 tarball、锁里有 integrity、版本不低于安全修复版、源码不调 XLSX.readFile(见 1.24)
npx vitest run tests/main/xlsx-pin.test.ts

# 慢调度器审计:渲染层时序竞态从偶发变必现(约 15 秒;CI 每个平台都跑;见 1.9)
npm run test:slow                                   # 渲染层全部
npm run test:slow -- tests/renderer/pages/classes   # 只跑路径里含这个词的
EA_SLOW_SCHEDULER_DELAY_MS=40 npm run test:slow     # 窗口拉得更大
# 只能经这个脚本跑(桩由它预加载):光设环境变量直接起 vitest 是空跑(batch287);
# 输出首行「[test-slow-scheduler] … 带哨兵」、末行「哨兵:passed」两行都在才算数

# vendored pi-ai 与应用共用同一份依赖(见 1.24):四个 SDK 两边字面一致、锁文件里 pi-ai 下没有运行时依赖副本
npm run verify:vendor
node -e "const l=require('./package-lock.json');console.log(Object.keys(l.packages).filter((k)=>k.startsWith('vendor/pi-ai/node_modules/')&&!l.packages[k].dev))"
npm run verify:dsh -- --dist release-v11/win-unpacked   # 产物里 pi-ai 对成组钉死的依赖用的是应用那一份

# 历史改写是否收口:远端上还有没有 tag 钉在主线历史之外(改写之前打的);--scan 再用门禁扫这些 tag 的顶层树
npm run privacy:stale-refs            # 加 --scan 约 3 分钟;只输出计数与文件路径
npm run privacy:stale-refs -- --check # 有非留档的 tag 在主线之外 → 退出码 1(收口之前恒红,见 QUALITY_LOOP 候选 13)

# 门禁全跑（提交前）
npm run typecheck && npm run lint && npm run test && npm run build \
  && npm run check:bundle && npm run ipc:contract && npm run prompt:lint \
  && npm run verify:vendor && npm run verify:dsh && npm run verify:eaa \
  && npm run doc:check
```

---

## 3. 单批次作业流（TDD）

1. **选靶**：从巡检清单/漂移报告/用户可见症状里挑一个**可复现**的问题。
2. **先写红**：测试要能描述"旧实现的错误行为"，且断言失败信息能说清缺陷形态。
3. **再写绿**：最小改动修复；保持错误文案、锁粒度、既有语义不变（除非本批就是改它）。
4. **回归锚**：至少补一条"正常路径/旧行为不变"的用例，防止修过头。
5. **文档三件套**：`CHANGELOG.md`（用户视角）、`docs/QUALITY_LOOP.md`（轮次日志）、
   必要时更新对应 `docs/features/*.md` / `ARCHITECTURE.md`（`npm run doc:stats`）。
6. **门禁**：第 2 节命令全绿；新模块/文件数变化时跑 `node scripts/doc-stats.mjs --write`。
7. **提交**：单批次单提交，中文 commit 写清"缺陷形态 → 修法 → 验证"。

---

## 4. 工具使用避坑（自动化轮次实操经验）

| 坑 | 现象 | 对策 |
| --- | --- | --- |
| PowerShell 内联 `node -e` 写中文/引号 | 语法错误、文件被写坏（`\n` 字面量） | 用 `write` 工具写临时 `.mjs` 脚本执行，或直接用 `edit` 工具改文件 |
| `[IO.File]::WriteAllLines` | 把 LF 文件改成 CRLF，触发平台相关门禁误报 | 统一 `WriteAllText` + 显式 `\n`；改动后确认换行风格 |
| `npx <未安装命令>` | 触发交互式下载，命令挂死 | 只用仓库 `package.json` 里声明过的脚本/工具 |
| 覆盖已有测试文件 | 用 `write` 前未确认文件是否已存在，丢失既有用例 | 先 `read`/`glob`；已存在则 `edit` 追加 |
| 测试 mock 相对路径层级 | mocks 未生效，真实模块被加载（连带 electron/fs 报错） | `tests/main/x.test.ts` 用 `../../src/...`；子目录按层数递增 |
| 源码里的运行时 `require()` | `vi.mock('ws')` 拦不住 `require('ws')`，桩没生效却毫无报错，测试照常真连外网 | 被测模块用静态 `import`；桩是否生效要有断言（如建连次数） |
| 假 socket 覆写 `removeAllListeners(event?)` | `super.removeAllListeners(event)` 把**显式 `undefined`** 传下去，Node 26 下不清监听器 —— 无参清理形同虚设，「清理后监听数」类断言在假 socket 上假绿 | 假实现不要覆写 `removeAllListeners`/`off`；清理一律按事件名 |
| `NODE_OPTIONS=--require ./相对路径` | 被 spawn 的子进程换了 cwd 找不到 preload 而崩溃，表现为无关用例失败 | preload 一律写绝对路径（`npm run test:nettrace` 已内置） |
| 追踪/桩只覆盖一种建连入口 | `net.connect(options)` / `http.get()` 经 Agent 传给 `Socket.connect` 的是归一化数组 `[options, cb]`，按对象读 `host` 会把明文 HTTP 外网连接全漏成本机 → 得出"只有一处触网"的错误结论 | 工具自己要有自测覆盖全部建连入口（`tests/main/scripts-trace-net.test.ts`） |
| 凭产物名猜源码路径后就往里写 | `appendFileSync` 把不存在的路径**新建**成文件；未跟踪的文件 `git checkout` 也还原不了（batch203 验证 watch 时误建过一个） | 写任何文件前先 `existsSync`；临时探针优先只改 mtime（`utimesSync`）不碰内容，且只挑已跟踪、工作区干净的文件 |
| `@electron/asar` 读单文件 / 列目录 | `extractFile(file, 'a/b.cjs')` 在 Windows 上报 not found；`asar.statFiles` 在这个包里根本不存在 | 路径按 `path.sep` 分段（`join('dist', 'main', 'index.cjs')`）；列目录用 `getRawHeader(file).header` 递归 `files`（见 1.20） |
| 在复用的工作区上比较两次构建的产物 | `dist/main` 里混着十几次构建的 chunk，比出来全是噪音（batch203 排查时入口「涨了 2.3 MB」其实只是换了分包边界） | 先 `npm run build`（自动回收）再比；比 bundler 升级前后要比**模块集合**（产物里的 `// <模块路径>` 横幅），不是比文件数或入口大小 |
| 装包体积异常只查一个部件就下结论 | batch203 修完 `Setup.exe` 只从 373.4 降到 370.1 MB——真正的大头是 `win-unpacked` 根目录多出的一份 250 MB `electron.exe.orig`（batch204），`app.asar` 根本不是主角 | 归因前先把 `win-unpacked/*` 与 `resources/*` 逐个量一遍，列出「压缩前 / 压缩后」两列再下结论；一个修法落地后重新量，不达预期就继续查 |
| 只在本机（Windows）跑绿就推 `main` | 推 `main` 即自动发版，而 CI 的 `pull_request` 只对 `main` 开；分支上的提交没有 PR 时 CI 不会跑——`main` 最后一次推送（11-13）CI 三平台全红，开发分支上 Windows 转绿后 Linux / macOS 的红没人看见（batch205） | 推 `main` 前先 `gh workflow run ci.yml --ref <分支>` 等三平台全绿再快进 |
| 升了运行时，旧依赖的真实路径却没跑过 | `extract-zip@2.0.1`（已是最新版）在 Node 26 上解 DEFLATE 不报错而是挂死：事件循环耗尽，进程以 exit 13「unsettled top-level await」退出；测试里解压是替身，所以全绿 | 升运行时后每个 IO 依赖都用真实路径跑一遍。「挂死不报错」用带超时的探针复现，再到旧运行时上对照（22 / 24 正常 ⇒ 是依赖与新运行时的兼容问题，不是自己的代码） |
| GNU tar 遇到带盘符的路径 | `tar -xzf C:...` 报 `Cannot connect to C: resolve failed`——`host:path` 被当成远程主机 | 归档按「所在目录 + 文件名」传（`cwd` + `basename`），测试夹具同理 |
| 照 `process.platform` 拼官方包名 | Node 官方 Windows 包是 `node-v26.13.1-win-x64.zip`，拼成 `win32-x64` 真实下载 404，替身测试照样绿 | 包名与校验值对着官方清单取，断言里写真实文件名 |
| 一份字节既当「下载物」又当「清单来源」 | 篡改归档的用例里校验值是从同一份字节算的，该 reject 的地方 resolve 了 | 负向用例让两者独立给出（夹具分别提供归档与清单声称的内容） |
| 把「加载原生插件」写成 require 所在的包 | `@img/sharp-win32-x64` 这类二进制包的 `exports` 不暴露包根，按包名 require 直接 `ERR_PACKAGE_PATH_NOT_EXPORTED`；注入替身的测试全绿，直到在真实产物上跑才暴露（batch206 门禁第一版） | 加载 `.node` 文件本身；新门禁先在真实产物上跑一次再提交 |
| 测试夹具比真实数据小几个量级 | `extract-zip` 在 Node 26 上对压缩数据超过 32 KiB 的条目必挂，既有夹具只有几十字节 → 服务层测试全绿（batch207） | 夹具按真实产物的形态与量级造（真实 kit 全是几十 KiB 以上的二进制）；修缺陷时先把夹具改成能复现的、确认红，再改实现 |
| 拿 Electron 的可执行文件当 Node 跑脚本却没设 `ELECTRON_RUN_AS_NODE=1` | Electron 当成启动应用，弹出默认窗口直到被杀（batch207 的探针踩到） | 一律 `ELECTRON_RUN_AS_NODE=1 electron.exe -e …`，调用处写注释 |
| 一个脚本里连做多次字符串替换再一并落盘 | 某一处断言失败时，前面已写的文件回不去；靠拼接挪括号层级容易错位（batch206 改测试时弄乱过一次，靠重读文件手工改回） | 一份脚本只改一个文件；失败后先 `git diff` 看已落盘的改动；结构性增删用编辑工具做 |
| 按文本查源码的门禁连注释一起查 | 「测试里不许直接 `mkdtemp`」的门禁把只在注释里提到它的文件也数了进去（`log-handler-utils.test.ts`），这种文件永远「迁移」不了；门禁自己写了那个正则也得把自己排除掉 | 查之前先去注释（`scripts/lib/test-temp-hygiene.mjs` 的 `stripComments`），扫描逻辑放进库里让门禁自己也不用排除自己；给这种门禁写测试时，夹具里别直接写出被查的文本（用 `['mkd', 'temp'].join('')` 拼），否则测试文件自己先红 |
| 下游工作流把「上游跑完了」当成「上游做事了」 | gitee-sync 监听 Release 的 `workflow_run` completed；Release 每次推 `main` 都跑一遍，版本已发过时只解析版本就成功结束——下游照样把镜像删掉重建、把约 70 MB 的 office-kit 重传一遍（上传这一步实测 54–103 分钟，期间镜像缺附件），真发布的那次同步还得排队。第一版修法只比对「这一轮跑的提交是不是 tag 指向的提交」：手动补发（同一个提交重传安装包）会被误判成空跑，空跑跳过后上一轮失败留下的缺口也没人补（batch237） | 下游按两件事判定：上游这一轮到底做没做事（触发方式、跑的提交与 tag 的关系）、自己的产物完不完好；都从两边只读接口取数。判定抽成纯函数配用例（404、带注释 tag 的 `head_sha`、手动触发的上游、缺附件），取不到数时不下「跳过」的结论；先有实现后补的用例，把实现逐处改坏确认会红 |
| 发版流水线在构建之前就推 tag | `prepare` 任务解析完版本就把 tag 打好推上去，构建排在后面；构建失败时远端上留着一个没有 Release 的 tag——重发前不删，Release 就挂到旧提交上，而安装包是新提交打出来的（batch233 照出来的；`3.3.7-beta.12` 前两次发版各留下一个） | 凡是「对外可见、失败后得手工收拾」的动作（打 tag、建 Release）都排在所有可能失败的步骤之后；已有产物时核对它对应的就是这次的提交，对不上就停、不自动挪（batch238） |
| Windows 上写带真实 git 的用例 | 每起一个 git 进程就是 2–3 秒（init / clone / push 都这个量级，不是仓库的问题）；每个用例自己建远端、再克隆，一条用例 16–18 秒，机器压满时会撞 60 秒时限（batch238 第一版） | 远端模板只建一次、每个用例拷一份目录；只有验证「浅克隆」那一条走 `file://` 的智能协议，其余普通克隆；护栏时限按「机器压满时多久」显式给 |
| 用顶层 import / 顶层 require 引一个重的外部包 | 主进程启动要先求值整份入口包：`tls.ts` 顶层 `createRequire(...)('selfsigned')`、飞书适配器顶层 import SDK、四个文件顶层 import `xlsx`——所在模块只要在启动闭包里，包就一启动被整份加载。构建日志里看不出代价（只有几条「无效动态 import」的警告），要起真应用给 `Module._load` 计时才知道：这一步占了出窗口时间的一半以上（batch242） | 只在个别功能里用到的外部包，在函数体内按需加载（缓存一次）；要被 `vi.mock` 拦住的用 `await import()`，纯内部的可用 `createRequire`。拿不准什么在启动闭包里就跑 `npm run startup:profile`——先量再定范围，别照着警告清单动手 |
| 把顶层 `import { x } from '包名'` 改成 `await import('包名')` 后从命名空间上读 `x`，只拿 `vi.mock` 的用例验证 | 原生 `import()` 加载 CJS 包时，具名导出是 Node 靠静态分析认出来的，认不出的名字在命名空间上就是 `undefined`：electron-updater 的 `autoUpdater` 是个按平台惰性构造的 getter，真实 Electron 里 `(await import('electron-updater')).autoUpdater` 是 `undefined`，只有 `.default.autoUpdater` 拿得到。可 `vi.mock('electron-updater', () => ({ autoUpdater }))` 的工厂返回什么名字，用例里就拿得到什么名字——85 个用例全绿，真实应用里「下载并安装」会直接抛 `setFeedURL of undefined`。在 vitest 进程里直接 `import()` 也照不出来：它给 CJS 包的命名空间带着 `module.exports` 上的全部属性（batch243，是给真实 Electron 起探针才照出来的） | 懒加载外部包时读的每个名字，都在**干净的 Node 子进程里用原生 `import()`** 核对（`tests/main/lazy-import-interop.test.ts`：扫 `src/main` 的每一处动态 import，包与读的名字登记在表里，新增加载点不登记就红）。认不出的具名导出改从 `default` 上读，mock 照真实形状给 `{ default: { … } }`。mock 验证通过不等于真实运行时可用——动了模块的加载方式，起一次真应用（或真 Node）核对 |
| 看到剖析报告里「启动时加载了某个包」就把它改成用到才加载 | batch244 把 `cross-spawn`（入口包里剩下最贵的一家，17–30 毫秒）改成经加载器模块用到才加载：源码级守卫绿了，入口包求值期间的 npm 包耗时从 24–42 降到 6–17 毫秒——可产物级核对还是红。它只是被挪到了「首次起子进程」，而 `eaaBridge.initialize()` 里不等结果的 `doctor` 探活启动时就起子进程，启动时间一点没变，整个改动回退。「启动期间加载过」不等于「占入口包的时间」（`better-sqlite3` 压根不在入口包求值里）；同批量出 `ws` + `protobufjs` 合计只有 5–10 毫秒，原计划的「渠道适配器按需加载」收益不到入口包的十分之一 | 归因先于动手：剖析报告把包分成「入口包求值期间」与「之后才加载」两组并给出各自耗时（batch244 加的），只对前一组里启动路径确实用不到的包动手；改完必须跑 `npm run startup:profile`，产物级核对还红就是没做成——回退，别解释 |
| 把「关闭」写成「通知对方、等对方配合」 | WebUI 网关关停时对每个 WS 客户端只发关闭帧，等对方回关闭帧——`ws` 库给这一步兜了 30 秒。手机离开 Wi-Fi、标签页还开着时，关停与「刷新令牌」卡 30 秒；这期间编排层已经显示「未监听」，旧连接却还能调 handler（batch248，用一个不理会关闭帧的原始 TCP 客户端量到 30,004 毫秒） | 关停由自己收尾：直接销毁连接（`terminate` / `closeAllConnections`），不依赖对端配合；入口处看「关停标志」，置真之后一律不处理。验证要用**不配合的对端**——用正常的客户端测，永远量不出这个等待 |
| 让「可能不做」的辅助函数返回 void，调用方照常报成功 | WebUI 的「在浏览器打开」调用外链白名单；白名单只放 `https` / `mailto`，协议选 HTTP 时被静默拒绝，而按钮照样提示成功、系统浏览器毫无反应——从代码到用例没人知道它没开（batch247）。同批另一条同类：设置页写着「`?k=`、Cookie、Bearer 三者等价」，可「Cookie 重访」这条入口只有网关一侧实现了，前端桥见到没 token 就不连，也没有一条用例从「重访」的角度走一遍 | 静默拒绝的辅助函数返回「做没做成」（布尔或结构化结果），调用方如实转告；凡是文档里承诺「几种方式等价」的功能，每种方式都要有一条端到端走通的用例，而不是只测其中最顺手的那条入口 |
| 把「收到的文件」所在的目录当成永久存储，或者反过来直接按年龄清 | 两头都出过事：`webui-uploads` 从不清理，教师每学期经网页版导入的试卷在暂存目录里永远多留一份（导入时已经拷进任务目录）；可要直接按天清又会踩雷——网页版里选的 WebUI 证书 / 私钥也落在这里，路径存在设置里、网关每次启动重读，清掉之后 HTTPS 悄悄退回自签证书（batch249 动手前逐个核对了 `pickFile` 的 6 个调用点才查出来） | 暂存目录写明约定（只留 N 天、要长期用自己拷走），清理件带保留名单；动手清理之前先查「谁把这里的路径存了下来」，而不是只看清理那一步。同批一条：没读完正文就回应（413 / 503）时响应带 `Connection: close`，否则剩下的正文会被当成下一条请求；也不要销毁请求来「止损」——套接字一断，客户端只看得到连接被重置，看不到状态码 |
| 异步加载的存储 + 同步的「没有就建一个」 | 密钥库启动后异步读入；WebUI 服务读到空就铸新令牌写回去。可加载落定前的「空」只是还没读到——写回去的新值把磁盘上的旧令牌盖掉，教师手机上存的链接全部失效。托盘建菜单比 `init()` 更早调它，磁盘慢一点就撞上（batch250；同型的 `load` 语义「不覆盖缓存里已有的键」对用户手输的新值是对的，对程序自己铸的值是反的） | 存储暴露同步可查的「加载落定」标志；「没有就建」的逻辑先 `await ready()`，未落定时按「拿不到」处理而不是按「没有」。等落定的回调里不要再挂同一个等待（在途只挂一个）——否则落定后仍拿不到时会沿微任务一路重挂，把事件循环饿死。写 mock 时 `ready()` 要与真实实现同形：每次给同一个 promise |
| 文档说「几种凭据等价」，实现却按固定优先级只看第一种；失败计数器没有时间窗 | WebUI 网关只比对请求里的第一份凭据（`?k=` 优先）：刷新令牌后手机书签里的旧 `?k=` 盖过浏览器记住的新 Cookie → 401 并记一次失败；计数只增不减，隔几天攒满 12 次就把这台设备锁 30 秒，连对的链接也 429（batch251） | 「等价」的凭据逐个比对、任一匹配即通过，全不对才算一次失败；计数器带滑动窗口，并想清楚「谁会零星地错」——真实用户不是攻击者那种连发 12 次的节奏 |
| 默认开启的可选协议栈只写成功路径；界面上的可选清单与后端支持的清单各写一份 | 网页服务默认开 IPv6，`lan` 模式只试绑 `::`——机器禁用 IPv6 时整个服务起不来，而 `0.0.0.0` 本来可用；本机一直有 IPv6，谁也没走到过这条失败路径。证书选择器列了 `.p12` / `.pfx`，解析器只认 PEM / DER，选了只会静默回退（batch252） | 默认开的东西要写出「不可用时怎么办」（按候选表回落，只把需要上层处理的错误原样抛）；本机造不出的系统条件就在系统调用上模拟（`net.Server.prototype.listen` 对特定地址报错、其余照真），用真实网关验证。同一份「支持什么」的清单只写一处，或至少有一条用例把两处对一遍 |
| 保存时「顺手同步」另一个存储，而同步的默认分支是破坏性的；编辑表单用可能为空的对象播种 | 学生档案每次保存都同步花名册里的班级：表单里班级非空就设、为空就清。可花名册导入的学生档案本来就没记班级（那一栏显示的是花名册的值，不进表单），教师只改电话保存 → 清班级，学生从班里消失；档案加载失败时表单是空的，任何一次保存都清，而失败被 hook 丢掉、页面毫无提示（batch253，渲染端审计的第一条） | 破坏性的同步只跟「用户真的改了这一栏」走（和加载时的原值比），不要每次保存都做；编辑表单只在数据加载成功后才出现——没加载成功时给提示和重试，而不是用空对象播种表单。hook 算出来的 `errors` 要一路返回到页面，否则「失败必须可见」的契约只到 hook 边界为止 |
| 同一个「失败标记」两处各认各的；mock 的形状与真实生产者对不上 | EAA CLI 对 privacy 子命令失败时仍回 `success:true`、错误藏在 `data` 里（`❌` 开头）。主进程认得这个标记（只用来决定不缓存密码），却把原信封交给渲染层；渲染层只看 `success` → 密码错误时显示「已解锁」。既有用例 mock 的是 `{success:false}`——主进程从来不会给这个形状，所以一直是绿的（batch254，渲染端审计第 ③ 条） | 外部工具的结果在进入本进程的第一处归一成信封（一个共用件），下游主进程与渲染层看同一个布尔；写 mock 之前先看这份数据是谁产生的、真实形状是什么，「注释里写着会失败」不等于「失败长这样」 |
| 「失败」与「没有」在数据上长得一样；错误条只在一处接了线 | 主进程把 handler 的抛错转成 `{success:false}` 信封，渲染层 5 个 hook 的 fetcher 写成 `res.success && res.data ? res.data : 兜底`：加载失败落成空数组 / 空对象，页面已有的「N 项数据加载失败」条只在 throw 时才出现——于是首页显示空排行、学业页显示「没有考试」并劝人去建考试；三个 hook 各写了一份解包，`errors` 有的算了不返回、有的调用方不读（batch255，渲染端审计第 ② 条）。同型的缺口：`getErrorMessage` 只读 `data` / `stderr`，主进程抛的错一律显示「未知错误」 | 兜底值只留给「成功但没有数据」；失败信封在 fetcher 里必须 throw，解包只留一个共用件、原因的取法也只留一处。一个「失败必须可见」的机制要沿着链路查到底：hook 记了 → 返回了 → 页面读了 → 画出来了，缺哪一环都等于没有。红测要断言「失败后 errors 里有这个 key」，只断言「没崩、有兜底」的用例恰好把缺陷钉死 |
| 把失败降级成告警再往下走，job 的绿不代表结果对；校验只做了「一头」 | 镜像同步的上传步骤对失败的附件只 `::warning::` 并计数，整轮 job 照样绿：office-kit 被 Gitee 回 HTTP 400，`FAILED_COUNT=1`，运行显示成功，镜像少一个附件——而同一个工作流对 tag 早就做了「不一致就让 job 失败」。看运行时长也会误判：几次「半小时以上」的运行，耗时大头是排队等 runner，不是上传（batch256） | 「尽力而为」的步骤后面要跟一个**核对终态**的步骤：读回结果、与应有的比，缺了就失败——不信任前一步的退出码，也不信任它自己数的失败数。可以重试的先重试，但重试完还不对必须红；失败时把服务端给的原因带出来，否则下一步只能猜。看耗时先分清排队与执行 |
| 确认框把每一次 Enter 都当成一次确认；「出错提示」只设不清 | 删除请求发出到列表刷新完，确认框还开着：再按一次 Enter、按住不放的自动重复、再点一下确认，同一个删除再发一遍。报告中心的错误条只在没有成功路径清它：失败过一次就一直挂着，再成功也还在（batch257，渲染端审计第 ④ 条）。第一版修法「加载成功就清全部」又被「生成失败 5 秒后的自动刷新成功」照出问题——不相关的成功把失败盖掉 | 「确认」是一次性的意图：异步的确认动作把 promise 交回给对话框，落定前按钮转圈、重复确认不触发；拿不到 promise 的调用点就先关框再发请求。几处失败各记各的、各自的成功只清自己的，别让一个共享的 error 串台；按住不放的自动重复（`keydown.repeat`）在任何「一次按键一次动作」的地方都要排掉 |
| `catch {}` 配一个兜底文案；「空结果」同时代表「没有」和「没拿到」 | 首页四个诊断动作失败一律「未知错误」，数据引擎没就绪还是路径没权限看不出来；班级成绩 AI 分析把 agent 列表「加载失败」落成空数组，于是提示教师「没有可用的 Agent，请先去启用」——那边明明是启用的。写用例时整个替掉 `ipc-client` 却没带上 `errText`，hook 的 catch 里再抛一次，`waitFor` 挂满 10 秒才红（batch258，渲染端审计第 ④ 条） | 失败提示 = 「哪个动作失败」+「原因」，原因从信封 / 异常里取（取法只留一处）；一个「空」值若同时可能是「没有」和「没拿到」，就别用同一个状态表示——失败单独记，并给重试。部分替掉一个模块时用 `importOriginal` 把其余导出带上；红测红的原因要对得上缺陷，别是 mock 缺东西 |
| 给失败加了诊断，第一件事就是照出一条没人知道的硬限制 | 上传步骤开始打印响应体之后，第一次实战就照出 Gitee 免费版还有「仓库附件总配额 1 GB」：每个 Release 都带一份同版本的 office-kit，发到第 13 份就把配额吃满——而同一个文件在镜像上本来就有两份，重试多少次都一样（batch259）。同一轮里还踩到：对外的说明被放进未加引号的 heredoc（反引号是命令替换）；测试抓到下载链接读错了环境变量名 | 「重试」只对偶发有效：失败原因能取就取出来再决定重试不重试，别对确定性失败退避。容量类的限制要在动手前算（先盘点存量、再定「进得来多少」），并且把「同一份东西别重复占位」做成规则。对外文案要按它将被怎样解释来写（放进 shell / heredoc / markdown 各有什么坑）。多走一步真实接口的演练：假接口只能验证「我以为的形状」 |
| 用「同名同大小」认「同一份文件」；核对与出错的地方共用同一份判断；演练被跳过后直接上了真实环境 | 镜像同步按「同名同大小」去重，可 `latest.yml` / `SHA256SUMS` 每版都变、字节数常常相同——beta.14 的 5 个附件全被当重复删掉，镜像上一个都没剩；末尾核对按同一份计划判了齐全。用例只拿带版本号的 office-kit 测过去重；本机对真实接口的演练被限流跳过，于是在文档里写了「没验到」之后还是让它自动跑在了镜像上（batch261，修 batch259） | 「同一份」的判据要落在**不会撞车的特征**上（文件名带版本号），不要落在「长度相同」这种巧合上；去重类规则要专门想一遍「哪些东西名字一样但内容不同」。核对不能和被核对的东西共用一个判断——加一道从另一个方向看的保险（同步前有的，同步后不许少）。真实演练做不了时，第一次真实运行要选**最小、可恢复**的那条路（先只读、或先指定一个旧 tag），而不是让它跟着推 main 自动跑 |
| 同一段 effect 的三份拷贝；「置忙」之后、try 之外的调用；逐项循环只认信封不认抛错 | 从通知 / 全局搜索点进 Agent、班级、学生页时，如果列表还没加载成功，跳转参数被清掉——三处是同一段 effect 的三份拷贝，带着同一个毛病（「没在加载 + 空列表」与「拉取失败」长得一样），修其中一处时才发现另外两处。Excel 导入先置 `importing: true`、再在 try 之外订阅进度，订阅一抛错对话框永远关不掉。聊天多选文件的循环里 `readFile` 只认失败信封，调用抛错就被最外层 catch 接走：后面的文件全不读，提示说的是「选择文件失败」（batch262） | 同一个判断出现在三处，就收成一个共用件，把规则（什么时候消费、什么时候等）只写一遍——修缺陷前先搜一遍同样的写法。「置忙」之后到 try 之间的任何调用都可能抛：要么放进 try，要么把置忙也放进 try。逐项处理的循环里，「调用本身抛错」要按这一项失败处理（转成信封），别让最外层的通用提示盖掉。审计报告里「没逐行核实」的线索要逐条给结论——4 条里 3 条属实、1 条核实后不是缺陷，不动的也要写明为什么 |
| 「收尾时落定异步工作」只写在某一组 describe 的收尾里 | 全量跑结尾偶发一行「补删 ← settings-service-reject.test.ts」：那个文件五组 describe，只有第一组的 afterAll 里 `await settingsService.flush()`，后面几组与最后一组里的 `reset()`（立即写盘、不等结果）没人等；temp-dir 助手删目录之后，在途写盘把目录建回来。同一类问题 cron 那边早有静态门禁（batch228），settings 没有（batch263） | 「收尾时落定」必须是**文件级**的钩子：describe 自己的收尾只管它那一组，后面几组照样会留下挂起的写盘。一种缺陷立了门禁（这里是「用了真实服务的测试必须在文件级收尾里先落定」），就顺着找同类的其它服务，别等下一次偶发才想起来。单跑复现不了（单跑时写盘抢在收尾前落定，新旧各 8 次都是 0）不等于没问题——偶发类的结论靠门禁与实现本身 |
| 同一个窗口只堵了一头；「重载时再读一遍盘」被当成防住了在途写盘 | 备份恢复是「先替换文件、再让服务以磁盘为准重载」。cron 的写盘 batch160 / 228 堵过两次（挂起 + 等在途落定），settings 没有：安全备份里顺带的那一次 flush 只管得到恢复开始之前；之后起的在途写盘晚于替换落地，或 `settings.json` 换完之后、重载之前到点的节流写盘，都会把恢复值盖回旧内存——而 `reloadFromDisk` 的注释写着「在途写入完成后以磁盘为准再读一次，防旧值 rename 晚于恢复落盘」，其实它只是让内存跟上盘上谁赢了。红测：可控闸门把一笔写盘卡在「已开写、没落盘」，恢复照样往下替换；替换窗口里插一笔更新，恢复值从 dark 变回 light（batch264） | 「A 替换文件、B 以盘为准重建」这种流程，B 的写盘在窗口里必须闸住，定时器与在途两头都要管——同一个流程里几个服务各写各的文件，就逐个过一遍，别只堵第一个出过事的。「等它落完再读盘」保的是内存与磁盘一致，保不了刚写进去的那个文件。注释里的「防住了」要拿红测验一遍再信 |
| 按名字硬编码的「清理清单」；确认文案与处理器的行为各说各的 | 恢复默认设置逐个点名清 keystore 里的渠道凭据：飞书 / 钉钉 / 企微各一行，后加的微信、QQ 没人回来补，凭据永远删不掉；确认框却写着「不会清除飞书凭证」，而处理器从第一版起就在清。这个处理器 300 多行、没有一条行为测试，两处都是补测试时才看见（batch265）。另一个坑：`node tmp/mutate-NNN.mjs \| head -3`——EPIPE 把「改源文件 → 跑测试 → 恢复」的脚本半路杀掉，源文件被截成 0 字节 | 新增一类东西（这里是「又一个渠道」）时，顺着找所有「按名字枚举同类事物」的地方——写入口与清理口共用一张表最省事。用户看得见的承诺（确认框、提示语）要有一条用例与实际行为对一遍；没测试的处理器先写 characterization 再动。会改文件再恢复的脚本：输出别接 `head`，写回用「临时文件 + rename」，恢复放在同步的 finally 里 |
| 去重之前没有行为测试；重构后的「行为不变」没有凭据 | 同一段逻辑有五份拷贝（每个渠道一份重连闭包），四份相同的密钥分支——没人敢合并，因为这个处理器 300 多行、没有一条行为测试（batch265 / 266） | 先写 characterization 把现状钉住，再合并；「行为不变」的凭据是**用例一字未改全绿**，不是「看着一样」。合并完对着新结构再做一轮变异检查：batch265 那轮全杀的同类突变，在新结构里有一处（重连不看凭据）没人管——旧用例只盖到了旧形状，补上那一例才算数 |
| 取数辅助函数替调用方做了「失败 → 空集合」的决定 | Agent 的花名册导入工具里 `listActiveStudents()` 在 `list-students` 失败时返回 `[]`：两个调用点各自把它当成真话——Excel 预览把谁都标成新增；「纠正错导名单」的移出那一步一个人都不移，结果里却只字不提，助手照样说「导入完成」（batch267；与 batch255 的「失败与没有长得一样」同族，这次在工具层） | 辅助函数别吞失败：要么抛，要么返回带失败标记的结果，由看得见后果的调用方决定怎么办。「先读后写」的流程里，读失败就必须停在写之前；写到一半的后续步骤失败，要进结果里的失败清单，不能让结果看起来像完成了 |
| 降级链的最后一环是「换个方向继续」；兜底扫描只认内置目录 | 默认服务商是本地 Ollama、没配具体模型时，Ollama 没启动 / 没下载模型 → `listModels()` 把连接失败吞成 `[]` → `selectModel` 第 2 步打一行「falling through」后继续 → 第 4 步扫到任何一个有 key 的云端服务商就用了：教师选本地是为了学生数据不出机器，对话却悄悄发去云端并按云端计费；没有云端 key 时报的是「No model available with a configured API key」，渲染层还会追加「请配置 API Key」。同一函数的第 4 步只遍历 `getProviders()`：教师配了自定义模型的自建网关不在官方目录里，有 key 有模型却报「没有可用模型」（batch268）。顺带看见：第 5 步「最终兜底名单」与第 4 步读的是同一份目录（`getModels(p)` 非空 ⟺ `getModel(p, m)` 能命中），实际不可达，留作纵深防御；一条用例盯着这三个模型在随包目录里都还在 | 「降级」只能在**同一个选择**里换候选，不能换掉教师做过的那个选择（本地 ↔ 云端是隐私边界）：选了本地而列不出模型，就地报清楚（两种可能都说：没启动 / 没下载），fail-closed。「有哪些服务商可选」的来源要把教师自己配的那份（`customModels` 的键）并进去，别只认内置目录。决策表测试用**真的** `resolveModel` / `costScore` 配假目录，比全部替掉更能照出组合出来的缺陷——这次扫描范围的缺陷，就是用例的场景先写错、失败信息与预期对不上时照出来的 |
| 用「清掉 Map 里的引用」当作「让进行中的工作作废」；用「结果表里有没有」判断「要不要收尾」 | MCP 连接池的 `reloadConfig` / `destroy` 调 `disconnectAll()` 之后再 `clearConnectingLocks()`，注释写的是「避免进行中的 doConnect 把旧配置的 client 插回来」——清 Map 只放下了 Promise 的引用，`doConnect` 照样 resolve 并 `clients.set`，重载 / 退出后池里仍留着旧配置的连接。同一个池里，改配置 / 删除两处用 `clientsMap.has(id)` 判断要不要断开，而首连的 server 连完之前根本不在 `clients` 里，整段「等连接 → 断开」被跳过；旧连接的 `finally` 还会无条件删锁，把之后新发起的连接的锁删掉（batch269）。写用例时自己先踩了一次「看起来对」：`cfg(id, over)` 被叫成 `cfg({ args })`，键成了 `[object Object]`，断言全错——靠把中间状态落盘才看清 | 「作废进行中的工作」要有一个**代数 / 令牌**：发起时记下，落地前对一眼，不对就自己收尾并报错；清引用、清锁都只是放掉句柄，拦不住已经在跑的那一段。「要不要收尾」看的是「有没有在进行 / 已有的两种状态」（锁表 ∪ 结果表），别只看结果表；更好的是让管这两张表的对象自己提供一个「断开这个 id」，调用方不再各写一遍。收尾代码动共享状态前先确认「还是我那一条」（按身份比对）。并发用例的断言别拿 async 函数的返回值做身份比对（每次调用都是一个新 Promise）；红得莫名其妙时先把中间状态写进文件看，别靠推 |
| 用「整条路径含某个词」排除一类可执行文件；拿大小写敏感的键名去删环境变量 | dsh-node 在 PATH 里找 node 时用 `!line.includes('electron')` 排除 Electron 本体——目录名带 electron 字样的真 node 也被排除，钩子不装、dsh 起不来；去掉 `ELECTRON_RUN_AS_NODE` 只删大写的键，而 Windows 的环境变量不分大小写（batch270）。两处都是「在自己机器上试过是对的」的写法 | 排除一类文件看**文件名**，别看整条路径（路径里的目录名是用户起的）；环境变量在 Windows 上大小写不敏感，按键名比对要先归一。没盖到的分支先列决策表（去哪找 → 找不到怎么办 → 记不记住 → 装几次）再写用例——这两处就是列决策表时看见的 |
| 用 `typeof v === 'object' && v !== null` 判「是对象」；边界用例只给出过事的入口补 | 批改 IPC 的 `isRecord` 把数组也当成对象：`createTask([1])`、`updateTask(t, [])`、`saveOverlayPrint(t, [])`、`saveReview(…, { questions: [] })` 都越过了「必须是对象」这道边界，靠服务层各自的校验才拦下。同一个文件 26 个入口只有 11 个有边界用例，按入口清单补齐时才看见（batch271） | 「是对象」要排掉数组（`!Array.isArray(v)`）；`typeof` 对 `null` 和数组都返回 `'object'`，凡拿它做类型判定的地方都把这两个例外想一遍。边界用例按入口清单逐个数着补，别只补出过事的那个；这些入口经 WebUI 网关同样可达 |
| 本机是 Windows，路径相关的用例只用 Windows 写法的路径 | batch270 的 `isElectronExecutable` 第一版用 `path.basename` 取文件名；本机全绿、Windows CI 绿，Ubuntu / macOS 红——POSIX 上 `basename('C:\tools\electron.exe')` 不认反斜杠，整条路径成了「文件名」。用例本身也只写了反斜杠路径，等于只测了一个平台 | 从路径里取文件名 / 目录名时，如果输入可能来自别的平台写法（用例、日志、配置），自己按两种分隔符切，别依赖当前平台的 `path.basename`。路径相关的用例把 `/` 与 `\` 两种写法都列上；「本机绿 + 一个平台绿」不等于跨平台，分支 CI 三平台都过了才算 |
| 用 `includes('429')` 认状态码；分类函数只测正例 | 模型调用失败的文字里按子串找 429 / 500 / 1311：token 数、请求号、用量里都有同样的数字——确定性失败被重试一轮、连接测试白换模型（batch272）。两处都是「手头一条错误文案试出来」的写法；既有用例只列了正例 | 认状态码 / 错误码用 `\b` 边界（前后都不是数字或字母）。分类函数的正例、反例各列一张表，反例专门放「长得像的」（数字里夹着码的、相邻的码）。重试 / 换模型的判定尤其怕误判成「可以再试」——那是白花钱、白等待 |
| 多字段更新逐个「查一个改一个」；入参校验只写在界面上 | `updateAgent` 先把 name / description / modelTier 写进配置，再校验 capabilities / mcpServers，失败才返回：界面提示保存失败，内存里的名字已经变了（override 没落盘，重启又变回去）；name / description / modelTier 完全不校验，空名与拼错的档位（`high-quality` → 选模型时悄悄当成 low_cost）直接落地（batch273） | 多字段更新分两步：**先校验整份、再统一落地**，任何一步失败都不留半截。校验放在「数据的所有者」那一层（服务），界面上的校验只是体验。枚举型字段（档位、状态）到了写入口要核一遍取值——「不是 A 就当 B」的三目写法会把拼错的值悄悄吞掉 |
| 「写完再刷新缓存」只写在成功路径上；可选参数「可以不给」被当成「给了什么都行」 | 批量写分是多文件写，handler 在 `await batchSetGrades()` 之后才作废缓存；中途抛错时前面的学生已经落盘，界面在 TTL 内读旧分（batch274）。影响只有 5 秒，但「失败 = 什么都没发生」这个假设在多步写里本来就不成立。班级成绩的 `subjectId` 可省略，于是没校验类型，数字原样传进服务层 | 多步写的缓存作废放 `finally`：失败不等于没写。可选参数分两种情况校验——省略是一种，给值就要核类型 |
| 在共用的系统临时目录上做「前后差集」测量 | 量「哪个测试文件留了目录」时数的是跑前跑后的差集——本机另一个项目的测试同时在跑（每秒建 3 个目录），一个只漏 1 个的文件被算成 15 个 | 给每个测试文件一个**私有临时目录**（`os.tmpdir()` 读的那个变量指过去），跑完看剩下什么：不受别的程序干扰，也不漏任何写法。中间版「只数以该文件前缀开头的目录」比差集准，但量不到 electron mock 建的固定名目录（batch208 → batch212） |
| 靠静态名单追一种写法 | 「不许直接 mkdtemp」的门禁立住了，可不走 mkdtemp 的写法还有 202 个文件（userData 指到临时目录根、固定名字、时间戳随机名），名单永远追不完，也拦不住新写法（batch212） | 写法发散的问题在**环境**上收口，不在源码上：跑测试时把临时目录换成私有的，跑完整个删；用「残留条目数 ≤ 预算」做棘轮，预算只许往下调 |
| 判「测试有没有清理临时目录」靠看源码 | 有 `rm` 调用不等于都删了：`atomic-write` 的测试有删除调用却漏了 321 个目录；反过来静态判「没清理」的 5 个文件实测是 0 | 静态判断只用来选候选，结论以实测为准（`npm run test:leaks`）；文档里的数字写明是哪个口径量出来的 |
| 把 `file:` 链接进来的本地包（`vendor/*`）当成普通依赖升 | 根 `package.json` 升了 `typebox`，`vendor/pi-ai/package.json` 没动 → npm 给 pi-ai 单独再装一份，两份都进 `app.asar`；根上 `npm ls` 一切正常，文档里的「必须一致」没人查（batch209） | 升级后看 `vendor/<pkg>/node_modules/` 下有没有多出运行时依赖；门禁同时查锁文件与产物；dependabot 只会升根，成组钉死的依赖要进 ignore |
| 用第三方 API 建 Release，却没先把 tag 推过去 | Gitee：tag 不存在就打在它自己 `main` 的头提交上，而镜像的 `main` 落后几百个提交 → 九个 tag 全指到同一个旧提交，工作流照样全绿，没有任何一步对比过两边的 tag（batch210） | 建 Release 之前先把 tag 原样推过去（强制更新，顺带纠正存量）；同步结束后校验「两边 tag 指向同一个提交」，放在附件传完之后——校验失败不拦附件同步，但要让 job 失败；凭证走 `credential.helper` 不进 URL |
| 测试目录用模块级 `let` 懒建，而它会在 import 阶段被用到 | electron 的 mock 在 `utils/log/rotation` 模块顶层就调 `app.getPath`，这时模块体的 `let` 还在暂时性死区 → `Cannot access before initialization`；改成在 mock 工厂里建之后又漏删了原来的同步 `vi.mock('electron')`，后注册的覆盖前者，`getPath` 返回 undefined（batch211） | 这类目录在 `vi.mock('electron', async () => { const { tempDir } = await import('./helpers/temp-dir'); … })` 工厂里建，`scope: 'file'`；改完 `grep -c "vi.mock('electron'"` 必须是 1 |
| 把「describe 顶层建、整组共用」的目录换成默认作用域的助手 | 第一个用例结束后目录就被删，第二个用例找不到文件 | 共用目录用 `scope: 'file'`；`tests/main/temp-dir-helper.test.ts` 有用例钉住「之后的用例里目录与文件都还在」 |
| 多个构建任务各带一份同名文件，一起交给上传动作 | mac 的 x64、arm64 各有一份 `latest-mac.yml`。动作按文件名建资产、「先删旧的再传新的」，两路并发时一路 `Not Found`：Release 少了这个文件、工作流判失败、下游同步被跳过；没撞上时谁后传谁赢也是随机的，x64 机器读到只列 arm64 的那份就没有文件可挑（batch213） | 上传前把要发布的文件平铺到一个目录：文件名就是资产名，天然唯一；同名的更新描述**合并**（更新器自己按架构挑文件，所以一份列全才是对的），别的撞名直接报错。合并是否正确别靠读源码推断——直接加载仓库里更新器挑文件的函数来验 |
| 把一段流程从「工具自带」改成「自己写」时，清单凭印象重列 | 发布从打包器自己上传改成中转后手工上传，上传范围按 Windows 的产物写，mac 的 zip 没了——而更新器在 mac 上只从 zip 安装。v3.3.3 有、之后三个版本都没有，期间没有任何一步对比过「该有哪些资产」（batch213） | 换实现时先列出旧实现的**全部输出**再对照（`gh release view <旧tag> --json assets`）；发布范围只写在一处（整理脚本），用测试钉住；上传后逐个核对，缺一个就红 |
| 用另一个库重新序列化别人的产物文件 | 合并 `latest-mac.yml` 时用 `yaml` 写出，`releaseDate` 不带引号——写的人看是同一个值，读的人（更新器用的 js-yaml）拿到的却是 Date 对象，不再是字符串（batch213，靠真实文件跑一遍才看见，夹具里都是 `yaml` 自己写的） | 能原样搬的就原样搬（逐字节），只对不得不改写的部分重新序列化；必须重写时用**读的那一方自己的解析器**验一遍类型（`electron-updater/out/providers/Provider.js` 的 `parseUpdateInfo`） |
| 改环境变量时「所有平台的写法都设一遍，保险」 | 私有临时目录的包装脚本在 macOS 上也设了 `TEMP` / `TMP`。macOS 本来没有这两个变量，于是读 `process.env.TEMP` 的测试从 `/tmp` 被挪到 `/var/folders/…`，撞上应用自己「不往系统目录写」的规则；Windows / Linux 全绿，本机怎么跑都看不见（batch215） | 只改**这个平台上真正被读到**的那个变量，其余原样保留——测试环境越像真实环境越好。涉及平台差异的函数把平台做成参数（`childEnv(env, root, platform)`），让三种取值都能在任一平台的用例里覆盖 |
| 清理钩子写在助手里，助手却在用例内部才第一次被加载 | electron mock 助手在某个用例里才被 `await import`，它模块顶层的 `afterAll` 登记得太晚、不算数——新建的目录全留下；新写的助手测试自己就量出 3 个残留（batch216） | 钩子必须在收集阶段登记：文件顶部写一行静态 import，或让工厂在 import 源码模块时就被触发。写完助手第一件事是把它自己的测试单独量一遍（`npm run test:leaks -- --all <文件名片段>`） |
| 时序竞态「本机复现不出来」就按偶发处理 | 渲染层一个用例只在 macOS 的 CI 上红过一次；本机 6 路并行加压跑 48 次全绿，因为窗口只有几十微秒。第一次把桩写在测试的 `vi.hoisted` 里，计数为 0——`tests/setup.ts` 早就把 React 加载好了，调度器捕获的是原函数（batch217） | 复现不了就**把窗口拉大**而不是加次数：`node --require` 预加载一个慢调度器，让每次都撞上；再确认桩真的被调用过（数一下调用数）。同一个探针跑一遍整个渲染层，顺带照出同类写法（已做成 `npm run test:slow`） |
| 把 Windows 路径放进 `NODE_OPTIONS` | `--require "C:\Users\…\stub.cjs"` 被 Node 解析成 `C:Users…`（双引号里反斜杠是转义符），子进程起不来；本机第一次端到端跑慢调度器审计就栽在这里，单元测试用的全是正斜杠路径所以全绿（batch218） | 路径一律换成正斜杠再拼进 `NODE_OPTIONS`；凡是「拼一段交给别的进程解析的字符串」都要用本机的真实路径端到端跑一次 |
| 在 `vi.hoisted` 的同步块里调用 import 进来的助手 | `vi.hoisted` 早于所有 import 执行，那里的 `fileTmpDir()` 撞上「导入的绑定还没初始化」，六个文件加载即红（batch219）；第一版绕法是在块里用 `require('node:os')` 自己挑目录、出来再登记，样板又长又容易和后面的路径对不上（`agents.yaml` 写到了与 constructor 钉住的不同的目录） | 写成 `await vi.hoisted(async () => { const { fileTmpDir } = await import('./helpers/temp-dir'); … })`——vitest 会等这个块落定再执行 import；「确实早于 import」要用一个 import 时就产生副作用的夹具模块钉住（`tests/main/helpers/fixtures/reads-resources-at-import.ts`）。`vi.hoisted` 只能写在模块顶层，放进用例里 vitest 直接拒绝加载 |
| 给 `vitest` 整体打 mock 来截某个钩子 | 助手的测试想手动触发 `afterAll`，于是 `vi.mock('vitest', …)` 把 `afterAll` 换成收集函数——助手自己依赖的 `temp-dir` 也从这个 mock 里拿 `afterAll`，清理钩子全被截走，助手的测试自己量出 1 个残留（batch219） | 不要 mock 测试框架本身。要「钩子被登记了什么」，把登记函数做成助手的参数（`pinFakeResourcesPath(register = afterAll)`），用例里传自己的 |
| 以为 vitest 的 worker 退出时会走 `process.on('exit')` | 收尾之后目录又被写回来，想在 worker 退出时再删一遍——探针实测 `exit` / `beforeExit` 都不触发，挂着的 `setTimeout` 也不会跑：worker 跑完文件就被硬杀。按这个思路写的用例本机稳定红，但红的原因是机制不存在，不是实现有 bug（batch219） | 进程内的生命周期靠不住时，把收尾挪到**活到最后的那一方**：worker 把建过的目录写进私有目录里的登记簿，包装脚本在 vitest 退出后按登记簿补删。先用一个只写文件的最小探针确认「这个钩子到底触不触发」，再写实现 |
| JSDoc 注释里写了 `*/` | 注释里引用路径 `ea-userdata-*/settings.json`，`*/` 把块注释提前收尾，后面的注释变成了代码——整个脚本语法错，四个用到它的测试文件加载失败（batch219） | 块注释里出现 `*/` 的写法（`*-`、`*/` 紧挨着）改成 `…`；脚本改完先 `node --check`，比跑一轮测试快 |
| 把调用方传入的路径原样当成 `os.tmpdir()` 的值 | `EA_TEST_TMP_ROOT=C:/…`（Git Bash 里顺手就这么写）时 `os.tmpdir()` 原样返回它，而 `path.join` 的结果是本平台写法——Windows 上一个正斜杠一个反斜杠，三个拿 `tmpdir()` 去比对路径的用例红，报错看着像测试本身的问题（batch219） | 凡是「交给别人当环境变量、又会被原样读回来」的路径，入口处归一成本平台的原生绝对路径（`resolve`） |
| 以为整组被跳过的测试文件「什么都不做」 | e2e 的环境在模块顶层就 `mkdtemp`，没有二进制的平台整组 `describe.skip`——可目录已经建了，而 vitest 在「一个用例都没跑」的文件里不执行任何钩子（文件顶层的 `afterAll` 也不跑），macOS 的 CI 每轮留 4 个目录。Windows / Linux 有二进制、用例真跑、清理真执行，本机怎么跑都是 0（batch219b） | 测试环境**懒建**：第一次用到才建（`createEaaEnv` 的 `testRoot` / `testData` 是取值时才建的 getter），或者至少以「会不会被跳过」的同一个条件把关。把预算压到 0 的意义就在这：换一个平台跑，谁在建目录立刻被点名 |
| 以为私有临时目录里的东西都是测试建的 | Linux 的 CI 多出 `node-addon-native-custom-loader-1001`：dsh 家族加载原生插件用的 `node-addon-require-builtin` 把缓存在 POSIX 上建到 `os.tmpdir()` 下、按 uid 命名、从不清理；测试拉起的子进程继承了私有临时目录。Windows 上它在 `%LOCALAPPDATA%`，所以本机看不见（batch219b） | 残留的名字先 `grep` 仓库，再 `grep` `node_modules`——不一定是测试的锅。第三方有环境变量可改位置就用（`NARB_NATIVE_CACHE_DIR`），指进私有目录里的固定位置并在数残留时排除；没有的话再看能不能不触发它 |
| 批量替换脚本按文本换，注释和字符串里的也一起换了 | 把测试里的 `os.tmpdir()` 换成助手：4 个文件只是**注释**被改成了不通的句子，1 个文件里**子进程自测脚本的字符串**被改——跑起来才报 `ReferenceError`；还有一处混合文件里 mkdtemp 那行仍要用 `tmpdir`，`import { tmpdir }` 却被脚本当成没用删了（batch220） | 脚本只动「注释之外」的行（现成的 `stripComments`），改完做两个核对：对比改前改后的全部字符串字面量、对比注释行里被替换词的数量；然后把改过的文件全部跑一遍（`tests/` 不在 tsc 和 biome 的范围里，跑用例是唯一的类型检查） |
| 测试助手用 `import` 进来的 fs，测试文件却 mock 了 fs | `vi.mock('node:fs/promises', () => ({ default: { rm: mocks.rm, … } }))` 把助手 `import` 的 `fsp.rm` 也换成了替身——清理静默失效，目录每轮都留；只有整轮的登记簿兜底时它不进残留数，只在结尾多一行「补删 1 个目录」。第一版用例没红：mock 的是具名导出 `rm`，助手用的却是默认导出（batch220） | 测试基础设施的文件操作走原生 `require`（`createRequire(import.meta.url)('node:fs')`），不经过 vitest 的 mock；给助手配一条「在被 mock 的文件里也工作」的用例，mock 的写法照抄真实出事的那个文件。排查「谁留下的」靠登记簿里的创建方（调用栈里的测试文件），不然只剩一个认不出的目录名 |
| 助手里的「尽力而为」把助手自己的 bug 也吞了 | `electronMock()` 收尾时等真实 `settingsService` 写盘落定，外面套了 `try/catch`（文件把依赖 mock 成加载不了的形状时不该炸）。第一版相对路径写错一层，模块找不到——被同一个 `catch` 吞掉，助手静默失效；直到用例红在那里才发现（batch220） | `catch` 只吞「预期内的那一种」：模块找不到这类是自己的 bug，原样抛出。写完带 `catch` 的代码，先确认它不工作的样子（用例先红）再确认它工作的样子 |
| 真实服务在 constructor 里就起了一次写盘 | `settingsService` 初始化时把默认数据目录落盘（`atomicWrite`：先 `mkdir -p` 再写）。机器忙时这次写盘越过测试文件的收尾，把刚删掉的 userData 建回来——全量跑每几轮在结尾多一行「补删」，单跑永远复现不出来（batch220） | 用真实服务的测试在收尾先 `flush()`；统一 mock 的助手（`electronMock()`）把这一步做成默认动作，排在删目录之前（后登记的 `afterAll` 先执行）。被测代码里「先 mkdir 再写」的写法是目录「死而复生」的直接原因，排查时从这里入手 |
| 产物级校验只查「版本号对、插件能加载」，就当运行时闭包完整 | `verify:dsh --dist` 跑的是 `dsh --version` 与原生插件加载；连接中心的 web 宿主、sdk profile 真正要执行的包一个没跑过。「显示层必去」的瘦身动的恰恰是这些包——校验全绿，面板起不起得来没人知道（batch221） | 在打好的产物上照首启的装配路径**真拉起一次**：生产代码解压归档，随包 Node 完成 `initialize` 握手，web 宿主拿到带 token 的地址后把根页面取回来（`npm run verify:dsh:boot`，接在 `release.yml` 的 `verify:dsh --dist` 之后）。新门禁先在真实产物上跑一次，再做变异验证：拿掉一个包看它红不红 |
| 门禁用例默认跳过，`npm test` 里一路绿 | 启动门禁要 import 生产的 TS 模块，只能在 vitest 里跑；不给产物目录就只能跳过——于是日常全量里它永远是「skipped」，看着像验过 | 产物级门禁由入口脚本给目录（`EA_DSH_DIST`），产物不完整**直接失败**而不是让用例跳过；文档写明「在 `npm test` 里绿 ≠ 验过」。跳过的原因放进用例标题，报告里一眼看得出是没给目录还是产物缺东西 |
| 启动门禁绿了，就以为闭包里的包可以随便裁 | 逐个拿掉解压后闭包里的 72 个界面 / web / sdk 包再跑门禁：只有 7 个变红（5 个 sdk 侧的 → 握手失败，`dsh-web-app` / `dsh-web-frontend` → 宿主起不来）；60 个 `dsh-client-ui-*` 全部照样通——它们只在界面的具体功能里才加载，「宿主启动 + 取回根页面」这一步根本不碰（batch221 的变异验证） | 门禁绿只是裁包的**必要条件**，量不出界面功能的依赖：那要在浏览器里量（无头 Electron 打开面板，记下实际加载了哪些包），再对每个没加载的包在界面 / 配置里找一遍入口。给门禁写文档时把「盖不住什么」用数字写清 |
| `spawn node.exe ENOENT` 就以为可执行文件丢了 | 启动门禁第一版把子进程的 `cwd` 指到一个还没建的目录，Node 报的是 `spawn node.exe ENOENT`，查了半天随包 Node 在不在——其实是 cwd 不存在（batch221） | 先把 `cwd`、`env` 里要用到的目录都建好再拉起；这个报错同时覆盖「可执行文件不存在」和「cwd 不存在」两种情况，别只查前者 |
| 用 Node 的 `fetch` 直接跟带 token 的地址 | web 宿主的 `/?token=…` 先 303 并 `set-cookie`，再由 cookie 放行；`fetch` 没有 cookie 罐，自动跟随重定向时不带 cookie，落到 401——看着像 token 不对（batch221） | `redirect: 'manual'` 拿 303 与 `Set-Cookie`，下一次请求手动带上 `cookie` 头。照真实客户端（连接中心的 iframe）的行为逐步断言，每一步的状态码都写进断言信息 |
| 在可能整组被跳过的 `describe` 顶层建临时目录 | `describe.skipIf(...)` 的回调在收集阶段照常执行，顶层的 `tempDir()` 把目录建了；整组被跳过 ⇒ 一个用例都没跑 ⇒ 任何钩子都不执行，目录整个一轮没人删，只在结尾多一行「补删 2 个目录」（batch221；batch219b 是同一类，那次在模块顶层） | 建目录挪进 `beforeAll`：组不跑就不建。看到「补删」先分辨是哪一种——单跑这个文件也出现 ⇒ 收尾之后被写回来；只有全量跑出现且这个文件被跳过 ⇒ 收集阶段建的 |
| 用例里拿 `relative(cwd, 临时目录)` 造一个「相对路径」 | Windows 上跨盘时 `path.relative()` 给回的是带盘符的绝对路径。本机仓库与临时目录同在 C:、macOS / Linux 没有盘符，处处都绿；GitHub 的 Windows runner 工作区在 D:、临时目录在 C:，分支 CI 的 Windows 任务一跑前置断言就红（batch221） | 「按哪个目录解析」做成函数的显式参数（`bootGateDist(argv, { cwd })`），用例把「产物所在目录」当工作目录传进去；要核对默认值就拿报错里的绝对路径比对，不要对机器的盘符布局做任何假设 |
| 界面「用不用得到某个包」靠看包名、看启动能不能起来 | 启动门禁变异验证：60 个 `dsh-client-ui-*` 逐个拿掉，握手与 web 宿主全部照样绿——它们只在界面的具体功能里才加载。按这个结论去裁，面板坏了也没人知道（batch221 的边界 → batch222 的修法） | 两个口径一起上：**按声明**算依赖闭包（插件在 `dsh.client.inject` 里声明了它要什么，沿官方包的依赖声明走），**按行为**在真实浏览器里把面板按路径点一遍、与裁之前的结果逐项对比。名单钉在当前版本上，升级后变了先红，重新量过再更新 |
| 裁掉的包只从「运行时归档」里拿掉，忘了它还在另一份清单里 | 第一次 prepackage 之后 `electron-builder.yml` 的排除清单少了 58 行，其中 7 个是被裁界面包的依赖（zod、cosmokit…）：这些界面包本来就在发货树里（靠排除清单挡着），从「排除候选」里消失后就被当成随包的 resident，依赖跟着进 `app.asar`（batch222） | 一个包不随包，要同时检查它出现在哪几份清单里（归档集合、打包器排除清单、asar 落盘清单）；生成文件改完先 `git diff` 看变了什么，少了行和多了一样要解释 |
| 去 patch 里停用「所有引用了这个包」的行 | 第一版扫了全部随包的 patch，多出 3 条来自实验束的行（`cot-translation` / `session-inspector` / `ui-voice-input`）；那些 bundle 默认不在 web profile 里，行根本不存在，去停只是每次启动换来一条 Loader 警告（batch222） | 先查清这个 profile 由哪几个 bundle 组成（官方 `PROFILE_TEMPLATES.web`，现为 `dsh-base` + `dsh-web-app`），只在它们的 patch 里找行；清单跟着官方常量走，不手写 |
| 用正则从 YAML 里抠「行 id → 包名」 | patch 文件里有 `!!js` 标签、单双引号混用、预设树里还有同名的嵌套行；正则一碰到写法变了就漏（batch222 的实验探针用正则，落地时改成了 AST） | 用 `yaml` 的 AST（`!!js` 用自定义标签接住，取表达式原文），只走「顶层数组 + insert 列表」这两层——预设树（`config.plugins`）里的行不在 `--patch` 能改的那一层 |
| 锁文件只重解析「一族」之后就当作只有这一族变了 | 从旧锁里摘掉 `@deepseek-ai/dsh*` 再让 npm 重解析，看起来只有 dsh 家族与逐字钉死的 `zod` 变了；但 `libreoffice-kit*` 六个条目也跟着家族从 0.1.5 升到了 0.2.3——实验提交的记录里没提它，升级当天也没有任何守卫报出来，直到出包时 `build/office-kit` 里新旧 zip 并存才暴露（batch223） | 重解析之后拿改前的锁逐包对账，**家族之外出现的每一个条目都要能说出「为什么必须跟着动」**（被家族逐字钉死 / 随家族升的组件）；对账脚本按顶层包分组打印，不要只看 `changed / added / removed` 三个计数。随家族升的组件要过一遍「它的产物是怎么生成、缓存在哪、文件名带不带版本」 |
| 升级之后直接把钉死的名单改成新值 | `dsh-official-ui` 钉的是「在真实浏览器里验证过的那一版」。升级让它变红是设计如此——红了就照新值改回去，等于把守卫改成「永远记录现状」：面板依赖其实变了也不会有人知道（batch223 升 rc.5 时的两条新停用行） | 顺序固定：先在新产物上跑绿产物级门禁（`verify:dsh --dist` → `verify:dsh:boot`），再拿开发态宿主（完整依赖树）跑一遍同样的探针与产物逐步对照，最后才按实测重钉名单，并在名单的注释里写下这次验证的版本与数字 |
| 把升级实验分支的锁文件直接 cherry-pick 过来 | 实验是在旧主线上做的，主线此后又动过锁文件；git 能把两边的 hunk 自动合并，合出来的锁「看着」两边都对，却不是 npm 解析出来的东西（batch223） | 代码与名单可以 cherry-pick，锁文件回到主线版本重做一遍解析（规程在 `DEVELOPMENT.md`「dsh 小升级实操」），生成物（`electron-builder.yml` 的清单段）同理——让它由脚本重新生成，再 `git diff` 看是不是只有预期的行 |
| 对某一族包「按顶层目录白名单整份拷贝」，别的包才走过滤 | 归档对 `@deepseek-ai/*` 整目录拷贝（`lib`、`dist`、`docs`…），source map 33.7 MB / 3,098 个文件、类型声明、开发者文档随包了好几个版本，而同一份脚本对别的包是剔的（batch224） | 同一个判断（带不带）只留一份实现，按「包族」只允许是规则里的一个分支，不能是另一条代码路径；排除 / 裁剪类改动每加一条规则，配一道内容级守卫（这次是「相对导入仍能解析」）+ 产物级核对，别只靠「看起来运行时用不到」 |
| 裁掉一类文件靠直觉判断「运行时读不到」 | `.ts` 源码看起来永远不会被加载，但 Node 23.6 起默认支持直接加载 `.ts`（类型剥离）：「只带 `.ts` 不带 `.js`」的包是真会跑的，裁掉就是加载即崩；开发树里的测试跑的是 `node_modules` 不是归档，什么都照不出来（batch224） | 先对现有产物逐条分类量出来（哪几类、各多少字节与文件），再查运行时引用；拿「裁剪前的全量」当输入，对每个随包 JS 文件的相对导入算一遍「裁完还剩什么目标」，只剩要裁的那类就报错。守卫先在真实依赖树上预演（这次 0 处断链、命中的两条是 `*.test.js`），再写进打包脚本 |
| 测试进程里起了一个服务端，再用 `spawnSync` / `execFileSync` 起子进程去连它 | 假模型服务起在门禁进程里，子进程用随包 Node 发请求：请求永远到不了，60 秒后「Request timed out」，看着像运行时连不上回环（batch225）。根因是同步 spawn 把父进程的事件循环卡住了，同一个进程里的服务端没法应答 | 同进程里既有服务端又有子进程时，子进程一律异步起（`execFile` + promisify）。分不清是谁的锅时先写一个最小回环探针（同一个服务端、同一个 Node、一个 fetch），别急着怀疑被测的那一边 |
| 门禁里复用同一个会话 id 跑第二轮 | 会话落在 `DSH_HOME` 里持久化：同一个目录下第二次用同名会话 `prompt`，报 `session "…" already exists`，第二轮一条事件都没有（batch225） | 每一轮给一个新的会话 id；或者每轮一个全新的 home。报错长这样时先看是不是「上一轮留下的状态」，不是运行时的问题 |
| 从模型请求里抠「技能列表的第一项」 | 列表是 Markdown：`- `名字`: 说明`。正则写成了「破折号紧挨反引号」，漏了中间的空格，于是永远抠不到名字，假模型一直回文本、不点工具 —— 表现是「工具那步没执行」，看着像运行时的问题（batch225；同一个坑在探针阶段又踩了一次，因为补丁脚本是用 heredoc 写的，反斜杠被吃掉） | 先拿真实的请求体（假服务原样记下来）对着正则试一遍再接进流程；写含转义的内容用编辑器工具落文件，不走 heredoc |
| 以为在 `--import` 预加载里替换 `fs.statSync`，具名导入的那一方就会用到替身 | 想在本机伪造「POSIX 上的 `st.mode`」来复现 batch233：预加载里改了 `fs.lstatSync` / `fs.statSync`，脚本照常跑完、退出码 0，归档却还是 Windows 口径（全是 `0o644`）——被测模块写的是 `import { lstatSync } from 'node:fs'`，拿到的是原函数。实测（Node 26）：静态与动态 `import` 的具名绑定都**不等于**替换后的 `fs.statSync` | 伪造平台条件用模块加载钩子：`node --import` 里 `module.registerHooks` 的 `load` 只替换**取值的那一行源码**（找不到就抛），仓库文件不动；进程退出前断言「确实替换了 1 处」，否则非零退出。第一次静默无效就是这么被下一版的守卫兜住的——「伪造没生效」本身也要有断言 |
| 把 `<<` 当成「往左挪若干位」 | JS 的位运算是 32 位**有符号**的：`0o100755 << 16`（`0x81ED0000`）最高位是 1，结果是负数 `-2115174400`；交给 `writeUInt32LE` 直接 `ERR_OUT_OF_RANGE`。夹具只用了 `0o644` / `0o755`（最高位是 0），怎么测都是绿的（batch233） | 结果要落进无符号字段（`writeUInt32LE`、`>>> 16` 读回）的左移，一律写成 `((x << n) >>> 0)`；夹具要带上「最高位是 1」的输入（POSIX 的 `st.mode` 都带 `S_IFREG` 类型位 `0o100000`） |
| 门禁的结论跟着机器的系统语言走 | 面板探针按中文文案点（「扫码接入机器人」……），dsh 前端的界面语言却跟着浏览器的 `navigator.languages` 走。本机是中文系统，门禁一直绿；发版 runner 是英文系统，面板渲染成 `WeChat` / `Feishu`，18 条问题——探针接进发版流水线后第一次跑才照出来（batch234）。取证时先改宿主的语言（`DSH_IM_LANGUAGE=en`）：面板纹丝不动，页面的文字根本不由宿主决定 | 断言依赖的环境前提（语言、区域、时区）由门禁自己钉死，不继承 runner 的：探针起 Electron 时带 `--lang`。仿 CI 的条件不需要换机器——同一个开关把语言改成英文，先在同一份产物上复现出 CI 的失败，再确认修后通过 |
| 握手失败后只设退出码、不关客户端 | 启动门禁第一步的驱动脚本在 `catch` 里写了 stderr、设了 `exitCode = 1`，但客户端拉起的 dsh 子进程还活着——事件循环排不空，进程一直挂到外层的 170 秒护栏才被杀；日志里看着像「握手超时之后又卡了三分钟」（batch235）。同一类：护栏时限按空闲机器的实测定（握手 10 秒），机器被别的应用占满时同一份产物时红时绿 | 失败路径也要 `close()` 客户端（`try / finally`）；护栏时限按「机器压满时多久」定，一组时限只写一份。内嵌在用例里的驱动字符串抽成模块，用一份假的 SDK 入口（构造时起一个没人清的定时器）把它当真脚本跑：修之前挂满外层超时，修之后毫秒级退出 |
| 浏览器探针按固定像素点控件 | 面板探针的「设置页」按 `(1248, 16)` 点：本机隐藏窗口的视口 1264×735，点得到；发版 runner 上窗口更窄，坐标落到视口外——「找不到可点的元素」，而其余按可见文字点的步骤都照过（batch236） | 步骤一律按可访问名称 / 可见文字点；视口由探针自己钉死（CDP `Emulation.setDeviceMetricsOverride`），布局只取决于这一个值。仿 CI 的条件不需要换机器：把探针窗口临时开窄，先复现那一条失败，再确认修后通过 |

---

## 5. 门禁矩阵（本地 vs CI）

| 门禁 | 本地命令 | CI |
| --- | --- | --- |
| 类型 | `npm run typecheck` | ✅ |
| 静态检查 | `npm run lint` | ✅ |
| 单测+覆盖率 | `npm run test` / `test:coverage` | ✅ |
| IPC 契约 | `npm run ipc:contract` | ✅ |
| 提示词契约 | `npm run prompt:lint` | ✅ |
| 文档统计漂移 | `npm run doc:check` | ✅ |
| 打包形状 | `npm run build && npm run check:bundle`（懒加载分割 / ESM-only require / `dist/main` 残留） | ✅ |
| 主进程启动闭包 | `npm run startup:profile`（本机起一次真应用，报告入口包加载耗时与启动时加载的 npm 包、各是谁 require 的；核对名单上的包没在启动时加载——batch242。会弹一下窗口，只能本机跑） | ✅（源码级：`tests/main/startup-lazy-externals.test.ts` 盯「名单上的包不许在 `src/main` 的模块顶层 import / 加载」，名单在 `scripts/lib/startup-lazy-externals.mjs`；真实产物上的核对只能本机做） |
| 懒加载的外部包：源码里读的名字在原生 `import()` 下拿得到 | 本机起真应用点一遍用到那个包的功能 | ✅（`tests/main/lazy-import-interop.test.ts`：扫出 `src/main` 里每一处动态 import 的 npm 包，在干净的 Node 子进程里用原生 `import()` 加载，核对读的名字不是 `undefined`——`vi.mock` 的用例与 vitest 进程内的 `import()` 都照不出这一类问题，batch243） |
| 安装包残留产物 | `node scripts/run-electron-builder.mjs` 启动前自检 | ✅（release.yml 同一包装脚本） |
| vendor 补丁 | `npm run verify:vendor` | ✅ |
| pi-ai 与应用共用同一份依赖 | `npm run verify:vendor`（四个 SDK 两边字面一致 + 锁文件无嵌套副本）与 `tests/main/vendor-pins.test.ts`（含 dependabot ignore 同步） | ✅（均在 `verify:vendor` / `npm run test` 内） |
| dsh 装配 | `npm run verify:dsh` | ✅ |
| 运行时归档能在本平台打出来 | `npm run prepackage`（随包 Node、office 组件、两份 STORE zip；Windows 的文件没有可执行位，POSIX 才走得到的分支本机照不出来——batch233） | ✅（ci.yml 三平台门禁任务末尾各跑一遍、再 `verify:dsh`——batch240，接线由 `tests/main/ci-runtime-archives.test.ts` 钉住；release.yml 走同一 prepackage） |
| 随包 Node 版本与原生插件 | `node scripts/stage-dsh-node.mjs`（prepackage 自动跑）+ `verify:dsh --dist`（含用包里的 Node 加载运行时闭包的全部 `.node`） | ✅（ci.yml 与 release.yml 走同一 prepackage；产物上的 `--dist` 校验在 release.yml） |
| 打包产物的 dsh 启动 | `npm run verify:dsh:boot -- <win-unpacked 目录>`（生产代码解压 `dsh-runtime.zip` / `dsh-im.zip`，随包 Node 完成 sdk `initialize` 握手，`DshImWebHost` 取回根页面，再在真实浏览器里把连接中心面板按路径点一遍（探针的浏览器语言钉成中文 `PANEL_LANGUAGE`，不跟 runner 的系统语言走——batch234；步骤按可访问名称 / 可见文字点、不按像素坐标，视口钉死 1280×800——batch236）；用例 `tests/main/dsh-dist-boot.test.ts` 在 `npm test` 里默认跳过——**绿 ≠ 验过**；入口由 `tests/main/dsh-boot-gate.test.ts` 盯住、面板探针的判定由 `tests/main/im-panel-probe.test.ts` 盯住、驱动脚本的护栏时限与握手失败的收尾由 `tests/main/dsh-handshake-driver.test.ts` 盯住） | ✅（release.yml Windows 打包任务 `dsh boot gate (win)`，排在 `verify:dsh --dist` 之后、上传之前；步骤顺序由 `tests/main/release-assets.test.ts` 钉住） |
| 官方界面包只留连接中心用到的 | `tests/main/dsh-official-ui.test.ts`（在 `npm run test` 内）：`dsh-client-ui-*` 只留 IM 面板依赖闭包里的 9 个、要停用的 48 行，两份名单钉在当前 dsh 版本上；`npm run verify:dsh -- --dist` 核对归档里只剩例外、清单 `uiRowsDisabled` 与归档对得上 | ✅（release.yml 的 `verify:dsh --dist` 与 `dsh boot gate (win)`；名单变化在 `npm run test` 内先红） |
| 钉点 = CI = engines | `tests/main/node-runtime.test.ts`（在 `npm run test` 内） | ✅ |
| 运行时整包解压 | `tests/main/zip-extract.test.ts` + 首启解压 / office 组件的服务层用例（真实量级夹具）；构建侧的 STORE 写入器 / 读取器 `tests/main/store-zip-read.test.ts`（含 POSIX `st.mode` 带类型位时外部属性按无符号写，batch233） | ✅ |
| 测试临时目录 | `tests/main/test-temp-dir-hygiene.test.ts` 两条：直接 mkdtemp 的测试文件只许在 `NOT_YET_MIGRATED` 里、直接引用 `os.tmpdir()` 的只许在 `NOT_YET_MIGRATED` ∪ `READ_ONLY_TMPDIR` 里，两份名单只减不增（在 `npm run test` 内）；`npm test` 跑在私有临时目录里（Windows 改 `TEMP` / `TMP`，其余平台只改 `TMPDIR`），残留超过 `LEAK_BUDGET`（0）即失败并点名——助手建过、收尾之后又被写回来的目录由登记簿在整轮结束时补删（报出创建它的测试文件），不算残留；`tests/main/test-private-tmp.test.ts` / `temp-dir-helper.test.ts` / `temp-dir-fs-mock.test.ts` / `fake-resources-helper.test.ts` / `tests/e2e/harness-lazy-env.test.ts` 盯住助手与包装脚本的契约 | ✅（CI 的 `npm run test` / `test:coverage` 走同一包装脚本；`childEnv` 把 win32 / darwin / linux 三种取值都覆盖到；预算为 0，哪个平台多一个目录都会红） |
| 发布资产（同名 / 漏发） | `tests/main/release-assets.test.ts`（合并规则 + release.yml 的上传范围与步骤顺序；在 `npm run test` 内） | ✅（release.yml 发布任务：`stage-release-assets.mjs` 撞名即失败，上传后 `Verify release assets` 逐个核对） |
| dsh 家族的 pin（四个直接依赖 / `allowScripts` 版本键 / 兜底版本 / dependabot ignore） | `tests/main/dsh-pins.test.ts`（在 `npm run test` 内） | ✅ |
| 渲染层时序竞态 | `npm run test:slow`（慢调度器下跑渲染层；哨兵用例没过即判失败） | ✅（ci.yml「Renderer tests under a slow scheduler」，三平台各跑一次） |
| Rust 引擎 | `npm run verify:eaa` | ✅ |

> 新增门禁时两侧必须同时接入，否则"本地绿、CI 红"或反之。
