# Changelog

All notable changes to **Education Advisor** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Repository scope** — This file documents the **desktop** repository at
> <https://github.com/232252/education-advisor>. The **Rust data engine (`core/eaa-cli/`)**
> (the `eaa-cli`) has its own
> [`CHANGELOG.md`](https://github.com/232252/education-advisor/blob/main/CHANGELOG.md)
> in its own repository. Cross-reference both when troubleshooting.

## [Unreleased]

### Changed

- **套打的可打印页独立成文件，并第一次有了直接测试（batch246）**：`OverlayPrintDocument.tsx` 从 1145 行减到 912 行——把真正送去打印的两页（试卷页、校准页）原样搬到同目录的 `OverlayPrintPages.tsx`，代码逐字不变。这两页此前没有任何直接测试，现在有 6 个渲染用例盯着：校准页的刻度与四角十字、分数 / 批注 / 总分落在纸上的毫米位置、底图按四点拉正。打印结果不变。

### Fixed

- **手机网页版（WebUI）三处用起来不对的地方（batch247）**：① 协议选了 HTTP 时，设置页和托盘的「在浏览器打开」点了没反应，却报成功——打开外链的白名单只放 HTTPS，HTTP 被静默拒绝。现在应用自己的访问地址（主进程按监听地址拼出来的）走单独的入口，HTTP 也开；真没打开时会如实报失败并带上地址。② 用带令牌的地址打开过一次之后，从书签或历史再进来打不开应用——页面凭「记住的 Cookie」能加载，但负责连本的桥见到地址里没有令牌就不连了，还提示「确认地址里带有访问令牌」。现在没有令牌也连（浏览器会自己带上 Cookie），并补了一条真实网关的用例盯住「升级请求凭 Cookie 放行」。③ 「恢复默认设置」之后，旧的访问令牌在这次运行里一直有效，界面和托盘也还显示它，重启后才换新——服务内存里那份没清。现在立刻换成新令牌并重启网页服务（旧链接马上失效，手机要重新扫码）。

## [3.3.7-beta.13] — 2026-11-30

> 预发布版（batch 237–245）。**对教师可见的变化只有一条：启动更快**——主进程「加载入口包」这一步从约
> 460–540 毫秒降到约 120 毫秒，出窗口从约 850–910 毫秒降到约 360–450 毫秒（同一台机器实测；机器忙的时候
> 这些数字都会放大）。做法是把五个只在个别功能里才用到的外部包（WebUI 自签证书、飞书 SDK、Excel 读写、
> 拼音、自动更新库）改成用到才加载；读 Excel、导入花名册、生成证书、连飞书机器人、下载并安装更新的行为
> 不变。工程侧：发布流程两处修正——发版 tag 改到四个平台都构建通过之后才推；Gitee 镜像不再为「没有新
> 发布」的那一轮空跑而重建（此前每推一次 `main` 就重传约 70 MB、耗时 54–103 分钟，期间镜像缺附件）；
> 分支 CI 每个平台都真跑一遍运行时归档；新增两条守卫，分别盯住「这些包不许在模块顶层加载」与「懒加载
> 的包在真实运行时拿得到代码读的名字」。没有新的设置项，没有数据格式变化。

### Changed

- **主进程启动时不再加载自动更新库 `electron-updater`（batch243）**：它和它的依赖占了启动时加载的 27 个 npm 包里的 15 个，而只有「下载并安装更新」这一步用得到——启动时的检查更新走的是 GitHub API。改成用到才加载后，启动时加载的包降到 12 个；同一台机器上交替实测三轮，入口包加载从 172–297 毫秒降到 108–142 毫秒（中位数 215 → 119），出窗口的中位数从 426 毫秒降到 391 毫秒。同时补了一条守卫：`src/main` 里每一处「用到才加载」的外部包，都在一个干净的 Node 进程里真加载一遍，核对代码读的名字拿得到——改这一批时正是靠它照出了问题：`electron-updater` 的 `autoUpdater` 在原生 `import()` 下是 `undefined`（它是个惰性构造的 getter），单测里 mock 给了这个名字所以全绿，真实应用里点「下载并安装」却会直接报错；现已改成从 `default` 上取，并用真实 Electron 核对过。现有的 11 个懒加载外部包（含上一批的飞书 SDK）全部通过。加载失败时会变成看得懂的提示，下次点击会重新加载；「下载并安装」、便携版提示的行为不变。
- **主进程启动快了约 300 毫秒：四个只在个别功能里用到的外部包改为用到才加载（batch242）**：剖析量到「加载入口包」这一步本机暖启动 460–540 毫秒、冷启动约 1 秒，而出窗口的时间里一半多花在这里；其中 `selfsigned`（WebUI 自签证书）、飞书 SDK、`xlsx`、`pinyin-pro` 都是模块顶层加载，一启动就整份读进来。改成用到才加载后入口包加载降到约 175–195 毫秒，出窗口从约 850–910 毫秒降到约 530–565 毫秒；读 Excel、导入花名册、生成 WebUI 证书、连飞书机器人的行为不变。新增 `npm run startup:profile`（本机起一次应用，报告入口包加载耗时与启动时加载的包，并核对这些包没在启动时加载）；CI 里由源码级守卫盯住「名单上的包不许在模块顶层加载」。
- **依赖小批：`lucide-react` 1.83.0 → 1.84.0（batch241）**：渲染层约一百个文件在用的图标库（dev 依赖，打包时进渲染层）。没有安全公告，只是把 dev 依赖跟到最新；根里照旧精确钉版本，锁文件只动这一个包。同一次 `npm outdated` 里其余过期的（四个模型 SDK、`cross-spawn` 8、`sharp` 0.35.6）各有不能单独升的理由，记在轮次日志里。

### Fixed

- **分支 CI 每个平台都真跑一遍运行时归档（batch240）**：`prepackage`（随包 Node、office 组件、两份运行时归档）此前只在发版流水线里跑，而 Windows 上照不出 POSIX 才走得到的分支——`3.3.7-beta.12` 第一次发版就死在 Linux / macOS 的这一步，四个平台任务白跑一轮（约 10 分钟）。现在三平台的门禁任务末尾都跑 `npm run prepackage`，并紧跟着再验一遍装配（干净检出上原本被跳过的「office-kit 清单在位」这时是真的）；每个平台多 11–20 秒。
- **测试临时目录的收尾钩子带显式护栏时限（batch239）**：本机 CPU 被别的应用占到约 98% 时，删一个有一万多个小文件的目录超过了 vitest 默认的 60 秒钩子时限（`Hook timed out`），用例本身都是过的。与 batch232 / 235 同一条规矩——护栏时限按「机器压满时多久」定：删目录的 `afterEach` / `afterAll` 显式给 5 分钟；用例盯住「两个钩子都带这个时限」。
- **发版流水线的 tag 改到四个平台都构建通过之后才推（batch238）**：以前版本一解析完就先打并推 tag，构建排在后面——构建失败时远端上留着一个没有 Release 的 tag，指向发不出去的提交（`3.3.7-beta.12` 前两次发版各留下一个，重发前得先手工删掉；不删的话 Release 会挂到旧提交上，而安装包是新提交打出来的）。现在 tag 由发布任务在建 Release 之前打；已有 tag 时核对它指向的提交就是这次构建的提交，对不上就停下来报错，不挪、不覆盖。
- **Gitee 镜像不再为「没有新发布」的那一轮发版空跑而重建（batch237）**：Release 工作流每次推 `main` 都会跑一遍，版本已发过时只解析版本就成功结束；而 Gitee 同步监听的是「跑完了」——于是每次推 `main` 都把 Gitee 上的 Release 删掉重建、把约 70 MB 的 office-kit 重传一遍（上传这一步实测 54–103 分钟，期间镜像缺附件），真正发布那一次的同步还得排在后面。现在同步前先判断两件事：这一轮有没有新发布（手动补发也算）、Gitee 镜像完不完好；没有新发布且镜像完好才跳过下载与重建，缺附件则照常补齐——上一轮同步失败留下的缺口，会在下一次推 `main` 时自愈。推 tag 与校验 tag 两步不受影响。
- **`im-web-tools` 的用例在压满的机器上误报「dsh web 没有在时限内打印地址」（batch232）**：这条用例真的拉起一个 `dsh web` 子进程、等它打印地址，时限只是「卡死」的护栏，却按空闲机器定在 90 秒。单跑时 3 秒左右就打印；但全量加压时（本机一轮起 758 个 worker）出现过一次 90 秒零输出——机器被压满时，子进程把整个运行时加载起来就是这么慢。护栏放到 4 分钟、报错里带上时限：真卡死时多等一会儿，慢机器 / 慢 runner 上不误报。

## [3.3.7-beta.12] — 2026-11-29

> 预发布版（batch 221–231，另含发版过程中照出来并修掉的四处：233 / 234 / 235 / 236）。两条主线：**随包的 DeepSeek 运行时 dsh 升到 0.2.2-rc.5**——升级前先把
> 连接中心宿主里的官方界面层裁到只剩面板用到的 9 个包（面板按路径逐步对照、无差异），运行时归档再
> 剔掉 source map / 类型声明 / 开发文档，从 175.3 MB 降到 131.3 MB，首次启动要解的东西少了四分之一；
> **两个安全修复**——`cross-spawn`（Windows 上经 cmd.exe 拉起 `.cmd` 垫片时的命令注入与实参注入；随包
> 运行时里 MCP stdio 客户端拉 `npx` 这类垫片走的正是这条路）与 `xlsx`（原型污染、正则拒绝服务；npm 上
> 的版本停在 0.18.5，改从 SheetJS 官方 CDN 装 0.20.3，许可不变）。另有三处「写盘没人等」的数据可靠性
> 修复：定时任务与 Agent 开关的保存，在应用关停、备份恢复时都等得到在途的那一笔（备份恢复此前有一个
> 很小的窗口，会把刚恢复的任务文件盖回旧内容）。工程侧：发布流程多了一道产物级启动门禁——在打好的
> 包上真跑一轮对话（不联网、不耗 token）。对教师可见的变化：首次启动更快；其余是看不见的修复与加固。
> 有一条对少数人的行为变化：自己配的 MCP 服务若把命令和参数写在同一个字符串里（如 `npx -y xxx`），
> Windows 上会从「碰巧能跑」变成报错——命令与参数要分开写。

### Added

- **打包产物的 dsh 启动门禁 `npm run verify:dsh:boot -- <win-unpacked 目录>`（batch221）**：发布流程里原有的产物级校验（`verify:dsh --dist`）只跑 `dsh --version` 和「原生插件能不能加载」，证明不了**面板起得来**——连接中心的 web 宿主与 sdk profile 真正要执行的包，此前一个都没在产物上跑过。新增一道门禁，照教师机首启的装配路径真实拉起一次：① 用生产的 `ensureExtractedArchive` 把 `dsh-runtime.zip` / `dsh-im.zip` 解到临时目录（校验和、标记文件都在）；② sdk profile：用随包 Node 从解压后的 `dsh-sdk-client` 完成 `initialize` 握手（只握手、不发 prompt，不产生 token 消耗），并核对归档里的 dsh 版本就是仓库钉的那个；③ IM web 宿主：生产的 `DshImWebHost` 拿到带 token 的本机地址后，照连接中心 iframe 的做法走一遍——带 token 的根地址 303 并种下签名 cookie，带 cookie 取回根页面。已接进 `release.yml`（Windows 打包任务，排在 `verify:dsh --dist` 之后、上传之前）；`verify:dsh --dist` 通过后会提示接着跑它。**注意**：门禁用例在 `npm test` 里默认跳过（它要 import 生产的 TS 模块，只能在 vitest 里跑；没给产物目录就跳）——在那里是绿的不代表验过，只有经 `verify:dsh:boot` 给了产物目录才算数；产物不完整时直接失败，不以「跳过」收场。**边界**：它盖得住「宿主起不来、握手完不成」，盖不住界面功能——变异验证逐个拿掉解压后闭包里的 72 个界面 / web / sdk 包，只有 7 个变红（`dsh-app-boot`、`dsh-sdk-app`、`dsh-sdk-client`、`dsh-sdk-jsonrpc-server`、`dsh-sdk-protocol` → 握手失败；`dsh-web-app`、`dsh-web-frontend` → 宿主起不来），其余 65 个照样绿，包括全部 60 个 `dsh-client-ui-*`。下一步的显示层瘦身仍要逐包判断。踩到四处：子进程的 `cwd` 不存在时 Node 报的是「spawn node.exe ENOENT」，看着像随包 Node 丢了；Node 的 `fetch` 不带 cookie 罐，直接跟 303 会落到 401，要 `redirect: 'manual'` 手动接 cookie；整组被跳过时 `describe` 顶层的 `tempDir()` 照常建目录而钩子不执行，全量跑结尾多一行「补删 2 个目录」——建目录挪进 `beforeAll`，包装脚本的「补删」提示同时写明两种成因（收尾之后被写回来 / 整组没跑、钩子没执行）；分支 CI 在 Windows 上红了一例——用例拿 `relative(cwd, 临时目录)` 造相对路径，而 GitHub 的 Windows runner 工作区在 D:、临时目录在 C:，跨盘时 `relative()` 给回的是带盘符的绝对路径（macOS / Linux 没有盘符、本机也在同一个盘上，所以只有 CI 的 Windows 照得出来），`bootGateDist` 的工作目录改成可注入的参数，用例按「产物所在目录」写相对路径，不再假设机器的盘符布局。**验证**：本机打好的 `win-unpacked` 上 2 例全过、私有临时目录残留 0；不设 `EA_DSH_DIST` 的全量跑里整组跳过、不再出现「补删」；补 5 例（入口 4：用法 / 相对路径按给定工作目录归一 / 默认按当前工作目录 / 产物不完整时点名；`release.yml` 的步骤顺序 1）；全量 1022 文件 / 7848 例（2 例按环境跳过），残留 0。

- **连接中心面板的浏览器探针，接进启动门禁（batch222）**：`npm run verify:dsh:boot` 多一步——用仓库里的 Electron 开一个隐藏窗口打开连接中心的地址，按路径逐个点（初屏 / 手动接入 / 扫码 / 14 个频道 / 设置页），面板出现、入口文字在、每一步都点得到、全程零报错才判过（`scripts/lib/im-panel-probe.mjs`，约 1 分钟）。为什么必须有它：启动门禁的前两步（握手、宿主起不起得来）量不出界面这一层——60 个官方界面包逐个拿掉它们都照样绿。判定逻辑单测钉住（面板没出来 / 缺文字 / 点不到 / 缺输入框 / 有报错各自点名），免得门禁在没人注意时变成永远绿。要留着截图看：`EA_PANEL_PROBE_OUT=<目录> npm run verify:dsh:boot -- …`。

- **启动门禁第四、五步：在打包产物上跑一轮真实的 agent 循环（batch225）**：此前产物级只验到「sdk 握手成功、IM 宿主起得来、面板点得动」。教师对话真正要走的那条路——agent 循环、系统提示拼装、工具表、模型请求、流式事件、工具执行——在打包产物上一次都没有执行过（开发树里的测试跑的是 `node_modules`，不是归档）；batch224 一口气裁掉六千多个文件，靠的是「相对导入仍能解析」的守卫，它盖得住「加载即崩」，盖不住「某一轮对话里才走到的那条路径」。现在门禁在解压后的运行时上真发一次 prompt：模型指向门禁自己起的本地假服务（`scripts/lib/fake-model-server.mjs`：OpenAI 兼容的 SSE，不联网、不耗 token、回复可控），路由声明与加固补丁走生产的写法，子进程用随包 Node、家目录指到本次专属的目录（只看随包带了什么技能，不读这台机器 `~/.agents/skills` 里的东西，换一台机器结论不变）。第四步纯文本一轮：多条流式分片拼回原句、用量对得上假服务回的数、`turn/end` 是 completed、请求里带着加固后的工具表（教师侧只剩 `skill`）。第五步让假模型点一个随包的技能：运行时真的执行 `skill` 工具、把技能正文回给模型、再收到收尾的一句。判定（`judgeTurn`）每一条都有单测：报错 / 没收尾 / 收尾是 error / 最后一句不对 / 没说话 / 用量为零 / 没起步 / 没点工具 / 工具没执行 / 执行结果是错误或空的，各自点名。**变异验证**（对解压后的运行时逐个拿掉包再跑这两步）：拿掉 `dsh-llm-pi-ai`（no adapter registered）、`dsh-agent-loop` 与 `dsh-system-prompt`（子进程直接断）、`openai` SDK（Cannot find package）、`dsh-session` 都红；拿掉 `dsh-tool-skill` 或 `dsh-skill` 第五步红、第四步的工具表断言红；拿掉 `dsh-skill-office`（技能来源之一，还有别的随包技能）与不在路径上的实验包照样绿——边界如实记下。踩到三处：假服务就起在门禁进程里，子进程必须**异步**起——`spawnSync` 把事件循环卡住，请求永远到不了，表现是 60 秒后「Request timed out」，很像运行时的问题；会话落在 `DSH_HOME` 里持久化，同一目录下第二次用同名会话报 `already exists`，每轮给新 id；从请求里抠技能名时把 Markdown 列表的「`- `名字`」写成了「``-`名字`」（漏了破折号后的空格），假模型就一直回文本而不是点工具。**边界**：教育工具（花名册 / 成绩 / 批改，要走主进程里的 EAA 工具桥）与各家模型自己的线协议（假服务只会 OpenAI 兼容的那一种）这两步盖不住。

### Changed

- **`sharp` 在根里钉成精确版本 `0.35.5`，跟着 dsh 的钉点走；`0.35.6` 暂不升（batch229）**：随包的 `@deepseek-ai/dsh-attachment-local` 把 `sharp` 精确钉在 `0.35.5`，整棵树靠「恰好同版本」共用一份——连同它的原生二进制。根原来写的是 `^0.35.5`，`0.35.6` 一出 `npm outdated` 就提示可升；照着升上去（dependabot 每周就会开这种 PR），npm 会在 dsh-attachment-local 下面再装一份旧版，两份 sharp、两份 `@img/sharp-*` 都进产物（batch209 的 `typebox` 同型）。而 `npm update sharp` 反而不会动它——有一方精确钉着，取不到共同可升的版本——所以更隐蔽。现在三处对齐并有测试守着（`tests/main/sharp-pin.test.ts`：根与 dsh-attachment-local 的声明字面一致、锁文件里只有一份、`sharp` 在 dependabot 的 ignore 里）。`0.35.6`（2026-11-28，修了几处内存泄漏与保留 ICC 配置文件时的潜在损坏）要升，就等 dsh 把钉点挪走，两处一起改；单独给根升一份只会多出一个原生副本。
- **运行时归档只装运行时文件：`dsh-runtime.zip` 191.6 MB → 131.3 MB、文件数 17,807 → 11,524（batch224）**：打包脚本对 `@deepseek-ai/*` 按顶层目录整份拷贝（`package.json`、`lib`、`dist`、`docs`……），「剔掉 source map / README」那一套只对别的包生效；别的包自己也还带着 `.ts` 源码（模型 SDK 的 `src/`）。batch223 做体积归因时量出来：`@deepseek-ai/*` 一族 72.4 MiB 里 source map 占 33.7 MB / 3,098 个文件、类型声明 5.3 MB / 1,574 个、开发者文档 `docs/` 9.1 MB / 559 个，另有 1,052 个 `.ts` 源码——教师机上没有任何代码读它们，而归档是不压缩的 STORE、首启整包解压，文件数直接关系解压时间与磁盘占用。落地为三层：① **规则只有一份**——`scripts/lib/runtime-archive.mjs`（`isRuntimeArchivePath`）：所有包同一套「开发与调试文件不带」（`*.map`、类型声明、`.ts/.tsx/.mts/.cts/.jsx` 源码、`.DS_Store`），`@deepseek-ai/*` 另有不带包根的 `docs/`；`package.json` 永远带（有代码靠 `require.resolve('<包>/package.json')` 探测包在不在），许可证留，README 的深度规则两族照旧（`@deepseek-ai/*` 只动包根的——技能 / 参考资料目录里的 README 可能是写给模型看的）；② **裁之前的内容级守卫**——`findBrokenImports`：Node 23.6 起默认能直接加载 `.ts`，「只带 `.ts` 不带 `.js`」的包是真会跑的，所以裁源码之前先看每个随包 JS / JSON 文件的相对导入，哪一个「裁剪前就只有 `.ts` 源码这一个解析目标」就点名退出（无后缀、`.js` 改写成 `.ts`、显式 `.ts`、目录的 `index.ts` 四种写法都认；`*.test.js` / `*.spec.js` 不参与判定；解析不到的不算——那不是裁剪裁坏的）。真实依赖树上 0 处断链；③ **产物级核对**——`verify:dsh --dist` 多两项：两个 zip 里不许再出现这几类文件（归档不是这次 prepackage 产出的、或规则被绕过，都在这里红）。每次打包把「每类裁了多少」打进日志，某一类突然变大看得见。**验证**：归档 191,634,012 → 131,265,262 字节（−60.4 MB）、17,807 → 11,524 个文件（裁掉 source map 3,098 / 类型声明 1,574 / 源码 1,052 / 文档 559）；`dsh-im.zip` 72,850,227 → 72,318,414；本地 `Setup.exe` 295,525,772 → 285,119,571（−10.4 MB）；`verify:dsh --dist` 83/83；`verify:dsh:boot` 3 例全过（握手 / 宿主 / 面板探针 18 步零报错），探针结果与「完整依赖树」的开发态宿主逐步对照 18/18 相同；应用本体冒烟——全新用户目录启动新包，面板渲染正常、页面与渲染层各 0 报错；补 13 例（路径规则 3、导入抽取 1、导入守卫 5、产物核对 1、目录遍历 2、打包脚本接线 1）。
- **DeepSeek 运行时 dsh 0.2.2-rc.1 → 0.2.2-rc.5（batch223）**：2026-11-28 的实验已经证明兼容性干净，卡在运行时归档 240.5 MB 超出 230 MB 预算；batch222 把官方界面层裁掉之后这个卡点拆除，这次按 `DEVELOPMENT.md`「dsh 小升级实操」在新分支上重做，实验分支 `wip/dsh-rc.5-blocked-by-budget` 的改动全部并入后删除。改动都是「pin / 名单」类，没有运行时代码：① pin——`package.json` 四个 `dsh-*`、`allowScripts` 的版本键、`dsh-version.ts` 的兜底值；② 锁文件——从旧锁里摘掉整个 `@deepseek-ai/dsh*` 家族后 `npm install --package-lock-only` 只重解析这一族：329 个包全部 rc.5，新增 15 / 移除 7，锁里其余条目只有两处跟着动——`zod` 4.4.3 → 4.6.6（rc.5 全族逐字钉这个版本）、`@deepseek-ai/libreoffice-kit*` 0.1.5 → 0.2.3（随家族升，Office 转 PDF 的组件）；③ 名单——`hardening.ts` 关掉 rc.2 起转正的 `tool-agent-team`（多代理协作，与已关闭的 subagent 四行同族）和 rc.5 新增的 `tool-office`；`LIVE_MISSING_PEERS` 15 → 19（`dsh-deepseek-account` 变成常规依赖，bash-local / jobs / workflow / error / workspace-path 变成仅 peer）；兜底版本用例改读已安装包；`welcome-notice` 的常量正则兼容三种引号（官方打包器 rc.5 起用不带空格的反引号，值未变）；④ batch222 的两份名单按新版重钉——宿主例外仍是那 9 个界面包，裁掉的界面包 51 → 53、停用的行 48 → 50（多出 `ui-account-notifications`、`ui-agent-team`），重钉之前先在新产物上把启动门禁跑绿。**验证**：`verify:dsh --dist` 81/81；`verify:dsh:boot` 3 例全过、连跑两轮（sdk 握手 / 宿主根页面 / 真实浏览器里的面板探针 18 步零报错）；开发态宿主（`node_modules` 里的完整官方界面）与瘦身产物的探针结果逐步对照，18/18 步页面文字相同、输入框数量相同、两边 0 报错，产物少发 9 个官方壳自己的 API 请求；应用本体冒烟——全新用户目录启动新包，27 秒后进到连接中心、面板渲染正常、页面与渲染层各 0 报错（上一版 21 秒：首启要解的归档大了）；全量 1025 文件 / 7870 例（7861 过、9 例默认跳过），私有临时目录残留 0；typecheck / lint / doc:check / check:bundle / ipc:contract / prompt:lint 绿。**体积**：运行时归档 191,634,012 字节 / 516 包 / 17,807 个文件（rc.5 带整层界面时 240,455,687 / 21,588；rc.1 瘦身后 149,310,193），本地 `Setup.exe` 295,525,772 字节（rc.1 瘦身后 284,775,182，+10.7 MB；预算 310,000,000）。比 rc.1 多出来的 42 MB 里最大的一块是官方前端外壳 `dsh-web-frontend` 5.6 MB → 21.0 MB（面板跑在它里面，裁不得），其中约 15 MB 是 source map——归档对 `@deepseek-ai/*` 包按顶层目录整份拷贝，不像别的包那样剔掉 `.map` / `.d.ts`（整份归档里 source map 一类就有 33.7 MB、3,098 个文件，单独立项清）。
- **连接中心宿主瘦身：官方界面包只留面板用到的 9 个，运行时归档 175.3 MB → 149.3 MB（batch222，dsh rc.5 升级的前置）**：打包脚本此前把锁里全部官方 `@deepseek-ai/*` 都打进运行时归档，设计文档（`DSH_CORE_RUNTIME.md` §3.2）写明「必去」的 60 个官方界面包一个不少地随包——rc.5 里这一层整体变大，把归档顶出 230 MB 预算，升级因此卡住。先用真实浏览器量面板到底用到哪些：把 IM 插件与 `eaa-panel` 声明的依赖（`dsh.client.inject`）沿官方包的依赖声明算闭包，界面包只有 9 个；拿掉其余 51 个、停掉对应的行之后，在 Electron 里按路径把面板点一遍（18 步），页面文字与完整运行时逐步一致、输入框数量一致、零报错，还少发了 13 个官方界面自己的请求（凭据引导、插件清单、命令与技能列表、「用其他应用打开」等）。落地为三层：① **打包规则**——`install-layout` 按前缀排除 `dsh-client-ui-*`，只留闭包里的「宿主例外」，新版本再加同类界面包不用改规则；② **清单**——归档里没有的包对应的行 id（浏览器那一半落在这些包里的宿主行连坐）在打包时从 web profile 的两个 bundle 的 patch 里取，记进 `dsh-runtime.json` 的 `uiRowsDisabled`，连接中心宿主启动时据此生成一份 `--patch`（开发态没有清单，官方界面原样都在）；③ **门禁**——`verify:dsh --dist` 核对归档里的界面包只剩例外、清单与归档对得上，启动门禁多了上面的面板探针。踩到两处：被裁的包必须留在 electron-builder 的排除清单里——漏了这一条，它们会被当成「随包」的包，其依赖跟着进 `app.asar`；停用的行只取 web profile 的两个 bundle（`dsh-base` + `dsh-web-app`），可选项束的行不在 profile 里，去停只会换来「目标行不存在」的警告。**验证**：`npm run verify:dsh --dist` 77/77；启动门禁 3 例全过（含面板探针，18 步零报错）；新产物上的探针结果与裁之前的基线逐项对比，18/18 步页面文字一致、0 报错；应用本体冒烟——全新用户目录启动刚打出来的包，打开连接中心，21 秒后面板出现、页面与渲染层各 0 报错；归档 175,328,945 → 149,310,193 字节（−26.0 MB、−1355 个文件），本地 `Setup.exe` 284,775,182 字节（上一个本地包 292,113,562，−7.3 MB）；`dsh-official-ui` 把宿主例外（9 个）与停用行（48 条）钉在当前版本上，升级后变了会先红。
- **测试里不再直接引用系统临时目录；静态门禁从「只查 mkdtemp」扩到所有写法（batch220）**：batch219 把实测在漏的迁完之后，还有 117 个测试文件写着 `path.join(os.tmpdir(), '固定名')`、「时间戳 + 随机数」拼的路径、electron mock 指到临时目录根——自己会清、实测零残留，但固定名字的在并行跑的文件之间共用、两轮测试之间隔着上一轮留下的文件，而且此前没有任何东西拦着新写法。全部迁到 `fileTmpDir()`（115 个文件用脚本换：写法一字不差的机械替换；6 个在 `vi.hoisted` 同步块里调用的改成 `await vi.hoisted(async () => …)` 动态 import）。门禁 `tests/main/test-temp-dir-hygiene.test.ts` 新增一条：注释之外引用 `os.tmpdir()` / `tmpdir()` 的测试文件只许在名单里——`NOT_YET_MIGRATED`（还没迁的 42 个 mkdtemp 用户）与 `READ_ONLY_TMPDIR`（6 个只在断言 / 夹具文本里提到它的），名单只减不增。脚本换的时候踩到两处：注释和字符串里的 `os.tmpdir()` 也被换掉了（4 个文件的注释、1 个子进程自测脚本的文本），用「对比改前改后的全部字符串字面量」查出来后还原；`runtime.test.ts` 里 mkdtemp 那一行还要用 `tmpdir`，`import { tmpdir }` 却被脚本当成没用了删掉。**验证**：119 个改动的测试文件逐个单独跑在私有临时目录里残留全部为 0；全量 1020 文件 / 7841 例全过（6 例按环境跳过），残留 0，连跑 3 轮结尾都不再出现「补删」。
- **一轮全量跑完，私有临时目录里的残留归零；预算 `LEAK_BUDGET` 70 → 0（batch219）**：batch216 之后逐文件口径还剩 46 个测试文件每跑一轮都留目录（electron 的 userData 指到固定名字的目录、「时间戳 + 随机数」拼的路径、`fake-resources`）。三层收口：① `tests/main/helpers/temp-dir.ts` 新增 `fileTmpDir()`——本文件专用的「临时目录根」，把测试里的 `os.tmpdir()` 换成它、结构不用动，文件跑完连带下面的东西一起删；46 个文件全部迁过去。② 新增 `tests/main/helpers/fake-resources.ts`（`pinFakeResourcesPath()`）：22 个测试文件各自手写的「把 `process.resourcesPath` 钉到 `<临时目录>/fake-resources`」收成一个助手——路径从公共位置改成本文件专属，文件跑完还原。原来的写法钉上不还原（同一个 worker 里 `process` 对象共用，后面的文件接着用），而且 22 个文件钉的是**同一个**公共目录：`agent-service-update` 往里写的 `agents.yaml` 从不清理，谁下一个从同一个目录加载 agent 就能看见它。要在 import 源码之前生效，只能写成 `await vi.hoisted(async () => (await import('./helpers/fake-resources')).pinFakeResourcesPath())`——`vi.hoisted` 早于 import 执行，同步写法里 import 进来的绑定还没初始化。③ 收尾之后目录又会被写回来：`settingsService` 的节流写盘定时器（500 ms）挂在被测代码里，测试文件跑完、助手删完目录之后才触发，把 `userData` 建回来——全量加压跑每三四轮多出一个 `ea-userdata-…/settings.json`。vitest 的 worker 是被硬杀的（探针实测：`process.on('exit')` 不触发、挂着的定时器也不跑），所以在进程里兜不住：改为跑在私有临时目录里时，助手建过的目录登记到登记簿，整轮跑完由包装脚本按登记簿再删一遍（只动私有目录之内的路径）；补删的不算残留，但会打印出来。**验证**：71 个改动的测试文件逐个单独跑在私有临时目录里，残留全部为 0（此前 46 个文件 / 59 个条目）；登记簿上线后全量连跑 5 轮残留都是 0，其中 1 轮打印「补删 1 个目录」——正是此前偶发的那一个；全量 1018 文件 / 7833 例全过（6 例按环境跳过）。另：`EA_TEST_TMP_ROOT` 归一成本平台的原生绝对路径（Windows 上传 `C:/…` 进来时 `os.tmpdir()` 与 `path.join` 的结果分隔符不一致，三个比对路径的用例会红）。

- **预算压到 0 之后，分支 CI 在 macOS / Linux 上照出两处平台特有的残留（batch219b）**：本机（Windows）连跑 9 轮都是 0，三平台 CI 一跑——Linux 1 个、macOS 4 个，用例全绿、只是收尾不干净。① macOS：`tests/e2e/harness.ts` 的 `createEaaEnv` 在被调用时就 `mkdtemp`，而测试文件在模块顶层调用它；没有 eaa 二进制的平台整组 `describe.skip`，vitest 在「一个用例都没跑」的文件里**不执行任何钩子**，`afterAll` 里的清理永远走不到（`user-flow-simulation` 自己建根的那份同理）。改为懒建：第一次用到 `testRoot` / `testData` 才建目录，整组被跳过时一个目录都不建；`user-flow-simulation` 改走共享助手并从 `NOT_YET_MIGRATED` 名单删掉。② Linux：dsh 家族加载原生插件用的 `node-addon-require-builtin` 把缓存建在 `os.tmpdir()/node-addon-native-custom-loader-<uid>/`（Windows 上在 `%LOCALAPPDATA%`），按 uid 命名、设计上从不清理；测试拉起的 dsh 子进程继承了私有临时目录，缓存就落在里面。用它自己支持的 `NARB_NATIVE_CACHE_DIR` 把缓存指到私有目录里的固定位置，数残留时不计（这是包装脚本「别的环境变量一律不动」的唯一例外）。**验证**：懒建配一条用例（用到之前不建、用到才建、`cleanup` 删掉）；`childEnv` 补两例；真实的四个 e2e 文件在本机（有二进制）经包装脚本跑一遍 44 例全过、残留 0；三平台分支 CI 见下一版发布记录。

### Fixed

- **启动门禁的握手护栏按「机器压满时多久」定；握手失败后驱动脚本自己退出（batch235）**：门禁里 dsh SDK 客户端的 `initialize` 护栏默认 10 秒（请求默认 60 秒），是按空闲机器定的。本机 CPU 被别的应用占到约 98% 时，握手有时 3 秒、有时超过 10 秒——同一份产物连跑两次，分别红了第一步和第四、五步（CI 的 runner 空闲，在它上面 1.7 秒就过）。护栏不是被测行为，只防卡死：两个驱动脚本现在共用一组护栏（握手与请求各 120 秒，`GATE_TIMEOUTS`），门禁用例自己的超时才是硬停。另一处：握手失败后第一步的驱动脚本只设了退出码、没关客户端——客户端拉起的子进程还活着，事件循环排不空，进程一直挂到外层的 170 秒护栏才被杀；现在先关客户端再退出。第一步的驱动脚本从门禁用例里的字符串抽成独立模块（`tests/main/helpers/dsh-handshake-driver.ts`），用一份假的 SDK 入口把它当真脚本跑：补 4 例（3 例先红后绿）——护栏不低于 60 秒；时限原样传给客户端；握手失败时关客户端、退出码 1、带着报错（修之前挂满 15 秒被外层超时杀掉）；第四、五步的驱动脚本用同一组。
- **启动门禁的面板探针按固定像素点设置页，在发版流水线上点空（batch236）**：语言钉死之后，探针在 runner 上只剩这一条问题——「设置页」那一步按坐标 `(1248, 16)` 点。面板的布局跟着窗口尺寸走：本机隐藏窗口的视口是 1264×735，runner 上比这窄，坐标落到视口外。改成按可访问名称点（`aria-label` / `title` / 可见文字与「通用设置」整字相等的按钮），并把探针的视口经 CDP 钉成 1280×800——布局只取决于这一个值，截图在任意两台机器上可逐项对比。**验证**：本机把探针窗口临时开到 1024×600 仿 runner 的条件：修之前复现出与 CI 相同的那条失败（其余步骤照过），修之后通过（视口量出来是 1280×800，设置页按名称点到、页面上有输入框）。补 2 例（先红后绿）：没有任何一步带像素坐标、设置页按「通用设置」；视口是 1280×800。
- **启动门禁的面板探针依赖机器的系统语言，在发版流水线上必红（batch234）**：连接中心面板的界面语言跟着浏览器的语言走（dsh 前端按 `navigator.languages` 挑，挑不到回落英文），而探针是按中文文案去点的（「扫码接入机器人」「手动接入」「微信」……）。本机是中文系统，这道门禁一直是绿的；发版流水线的 runner 是英文系统，面板渲染成 `WeChat` / `Feishu` / `DingTalk`——`3.3.7-beta.12` 第一次发版，Windows 任务死在这一步（共 18 条问题：初屏缺 8 处中文文案，其余是入口、频道与设置页点不到）。门禁量的是「面板还能不能用」，不是「这台机器说什么语言」：探针起自己的 Electron 时带上语言开关 `--lang=zh-CN`（`PANEL_LANGUAGE`），不再跟 runner 的系统语言走。**验证**：本机把探针的语言临时改成 `en-US`，在同一份产物上复现出与 CI 相同的失败（英文界面、同样的缺失文案与点不到的步骤）；改回中文后通过。补 2 例（先红后绿）：探针认的入口文案是中文的、`PANEL_LANGUAGE` 以 `zh` 开头；起 Electron 的命令行带上语言开关、其余参数不变。
- **发版流水线在 Linux / macOS 上打运行时归档时崩溃（batch233）**：batch224 起，带可执行位的文件在归档里保留原来的 `st.mode`——在 POSIX 上那是带文件类型位的完整值（`0o100755`）。JS 的左移是 32 位**有符号**运算，这个值进了高 16 位就是负数，`writeUInt32LE` 拒收（`ERR_OUT_OF_RANGE`，收到的值是负的）。Windows 的文件没有可执行位、一律落到 `0o644`，本地每次重新出包都是绿的；分支 CI 又不跑 `prepackage`——所以本版第一次发版时，Linux 与两个 macOS 任务同时死在 `prepackage`。修法一行：写外部属性之前转成无符号（`>>> 0`）。配 1 例（先红后绿）：用 `0o100644` / `0o100755` 两个 mode 写归档，不抛、中心目录里的外部属性与读取器读回的 mode 都对、带类型位的条目照样能解。**验证**：本机用模块加载钩子把「取权限」那一行换成一律 `0o100755`（仓库文件不动），拿真实的 11,524 + 2,130 个文件走完整条打包流水线——归档里每个条目的外部属性都是 `0x81ED0000`（正是发布日志里报错的那个值），afterPack、体积门禁、`verify:dsh --dist` 83/83、启动门禁 5 步、应用本体冒烟（页面与渲染层各 0 报错）全过。**留下的缺口**（记进 `QUALITY_LOOP.md` 候选 18 / 19）：分支 CI 不跑 `prepackage`，只在 POSIX 上走得到的打包缺陷要到发版才暴露；发版流水线在构建成功之前就推 tag。
- **Agent 开关 / 改名的保存串成一条链：应用关停等得到「在途」的那一笔（batch231）**：在设置里关掉一个 Agent、改个名字之后，保存（写 `agents.user.yaml`）是扔出去就不管的。两个后果：连点两下是两笔并发写同一个文件，谁后落盘不一定；应用退出时 `shutdown()` 不等它——刚点过的开关可能没保存就退出，下次打开发现没生效。现在每次保存排在上一笔之后，`shutdown()` 返回前先等在途的保存落定（整体 5 秒超时兜底，与中止运行那一步同一口径；写盘失败只记日志，不拖死后面的保存）。与上一条定时任务的写盘链是同一类修法：用可控闸门把写盘卡在「已开写、没落盘」稳定复现，补 4 例（连点两下不并发 / 等待入口 / 写盘失败不拖死链 / `shutdown` 等在途），3 例先红后绿。
- **定时任务的写盘串成一条链：关停、备份恢复都等得到「在途」的那一笔（batch228）**：定时任务（用户任务 / 自动任务的启停覆盖）的落盘是 500ms 节流、到点后扔出去就不管了。两个后果：① 应用关停时 `shutdown()` 只清还没到点的定时器、只等自己那一次落盘，比它早开写、还没写完的那一笔没人等——`shutdown()` 返回之后它照样落地；② 备份恢复前会「暂停定时任务的写盘」，但暂停只拦得住还没到点的定时器，**已经开写的那一笔**拦不住：它若晚于恢复落盘，就把刚恢复进来的任务文件盖回旧内容（之前修过两次的同一类数据事故，这次卡在更隐蔽的「在途」上；慢机器、杀毒软件扫描时窗口才开）。现在所有写盘排在同一条链上，`shutdown()` 的最后一次落盘排在在途写入之后（返回即「全部落盘」）；备份恢复在替换文件之前先等在途写盘落定（`settleWrites()`），从盘重载之前也先等。怎么证明修到了：测试里用一道可控的闸门把写盘卡在「已开写、没落盘」，这个状态可以稳定复现，不靠 sleep 猜——关停不返回 / 最后一次落盘排在它后面 / 关停返回后删掉的目录不再被建回来 / 立即落盘不与在途写并发 / 恢复在替换文件之前先等，共 5 例先红后绿；另有两处恢复用例补上「先等、后重载」的顺序断言。顺带收了两处测试基础设施：**测试收尾门禁**（用真实定时任务服务的测试文件，必须在文件级收尾里先 `shutdown()`；首跑照出 6 个文件，其中两个压根没有收尾——全量跑结尾偶发的那行「补删 1 个目录 ← cron-service-expressions」就是它们留下的）；**定时任务服务不再接受空的 userData**（与上一条的设置服务同一口径：空串拼出来的任务文件路径是相对当前目录的裸文件名——有一个测试文件正是这样把任务文件写到了仓库根；现在直接报错点名，仓库根的这几个文件名也加进了 `.gitignore`，任务文件里带着教师写的提示词）。四个「import 阶段 userData 还是空串、beforeAll 才赋值」的 agent 测试文件改成在 hoisted 阶段就给出专属目录。
- **设置服务不再给「userData 为空」兜底（batch227）**：`settings-service` 的 constructor 里，`app.getPath('userData')` 为空时此前悄悄落到 `<系统临时目录>/ea-settings-fallback-userdata`——又一个公共位置的固定名目录，并行跑的测试文件会共用同一份 `settings.json`。生产环境走不到这个分支（Electron 的 userData 永不为空），留着它只会让「mock 在 import 期返回空串」的测试悄悄往公共位置写。取证：把兜底临时改成直接抛错跑一轮全量，7896 例里没有一例是因为它红的——batch216–220 把 userData mock 迁到私有目录之后，已经没有测试依赖它。现在为空直接报错点名（测试里用 `electronMock()` 给出本文件专属的 userData）。配 1 例（只把 `userData` mock 成空串：import 被拒、报错点名 userData、兜底目录不被建出来）。
- **「不随包的包」名单收成一份（batch226）**：`scripts/compute-unpack-closure.mjs` 与 `scripts/lib/install-layout.mjs` 各写了一份 `NOT_SHIPPED`，前者 10 项、后者 12 项（差 `@deepseek-ai/libreoffice-kit-wasm` 与 `sherpa-onnx-linux-x64`）。electron-builder 的排除清单按 12 项那份写，闭包脚本的账目（哪些包「会进 asar」）却按 10 项算——装了的平台包被记成会进 asar，其实早被排除在外。同一语义两份实现、漂了一项，是 QUALITY_PLAYBOOK 1.11 那一类。现在闭包脚本只 import，不再抄；重新生成 `electron-builder.yml` 无差异。配一条接线用例（脚本里不许再出现自己的 `NOT_SHIPPED`）。
- **`build/office-kit` 里新旧两个版本的 zip 并存，打包失败后重跑 prepackage 也修不好（batch223）**：Office 转 PDF 组件的资产 zip 文件名带组件版本（`office-kit-win32-x64-<版本>.zip`）。这次 dsh 升级把 `libreoffice-kit` 从 0.1.5 带到 0.2.3，`build-office-kit-asset.mjs` 写出新版本的 zip 之后旧版本的那份原地不动，目录里就有了两个；`run-electron-builder.mjs` 按「恰有一个 zip」数出两个就退出，提示是「先跑 npm run prepackage」——而 prepackage 只认当前版本的文件名（缓存命中就直接退出），重跑多少遍都还是两个。修法：资产脚本在查缓存之前先清掉目录里其它版本的 `office-kit-win32-x64-*.zip`（`pack-budget.mjs` 新增 `staleKitAssets` / `removeStaleKitAssets`，与「清掉旧的 win-unpacked 目录」共用同一段带重试的删除；删不掉就报错退出，不带着两个 zip 往下走）。补 3 例：只删旧版本的 zip、别的文件与目录不动；目录里只有当前版本或目录不存在时什么都不做；脚本里的清理排在缓存命中之前（源码接线）。
- **测试文件自己 mock 掉 `node:fs/promises` 时，临时目录助手的清理跟着失效（batch220）**：助手用 `import` 进来的 `fsp.rm` 删目录，`vi.mock('node:fs/promises', …)` 把它也换成了替身——清理静默失效，目录每轮都留下（`template-calibrate` 单跑必留；此前没暴露是因为它不用助手，迁过来之后靠整轮的登记簿兜底才没进残留数）。助手改用原生 `require` 拿 fs，不经过 vitest 的 mock；配一条用例（同样 mock 掉默认导出上的 `rm`，目录照样被删、被 mock 的 `rm` 没被调用）。顺带：登记簿多记一列「创建它的测试文件」（调用栈里取），整轮跑完补删时报出 `ea-file-… ← tests/main/x.test.ts:104`，不再只剩一个认不出的目录名——靠它定位到「全量跑每几轮多一行补删」的来源：真实 `settingsService` 在 constructor 里就起了一次写盘（默认数据目录落盘），机器忙时越过测试文件的收尾、把刚删掉的 userData 建回来。`electronMock()` 现在登记一个排在删目录之前的 `afterAll`，先 `flush()` 等写盘落定（配一条用例：`update()` 之后磁盘上还没有、`settle` 之后才有）。第一版把相对路径写错了一层，`catch` 把「模块找不到」吞掉、静默失效——现在这种错直接抛出。
- **用真实 `settingsService` 的 5 个测试文件收尾时先 `flush()` 再删目录（batch219）**：`update()` / `reset()` 都是节流写盘，`afterAll` 里不落定就删目录，挂着的定时器会把刚删掉的 `userData` 建回来——`settings-proto-…/settings.json` 每轮必留一个，其余几个在机器忙时偶发。
- **`im-web-tools` 的测试拉起的 `dsh web` 子进程，临时目录指到本次启动专属的目录（batch219）**：子进程继承环境，vendor 的 dsh 在真实的系统临时目录里建 `dsh-spill-*` / `dsh-acl-skill-*`（本机攒了 424 个），启动时还会去扫真实 dsh 实例的 spill 目录。改走 `childEnv(process.env, <本次启动的目录>)`，用例结束由助手删掉。

### Security

- **`xlsx` 0.18.5 → 0.20.3，依赖来源改为 SheetJS 官方 CDN（batch230）**：npm 上的 `xlsx` 停在 0.18.5（官方文档称「a known registry bug」），带着两个 high 公告——原型污染（修复于 0.19.3）与正则拒绝服务（修复于 0.20.2）。教师导入花名册 / 成绩的 Excel、agent 用文件工具读到的 Excel，都在主进程里经它解析，一份精心构造的表格就能触发。此前仓库把版本钉在 `^0.18.5`，`THIRD-PARTY-NOTICES.md` 里写的理由是「SheetJS 后续版本改成了专有许可」——**核对后并不成立**：CDN 上 0.20.3 的 tarball 带的 LICENSE 与 0.18.5 的逐字相同（标准 Apache-2.0，SheetJS LLC）；改专有许可是 SheetJS Pro，不是社区版。现在 `package.json` 指向 `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`，锁文件钉了 sha512；升级要改 URL 与锁文件（dependabot 升不了 tarball 依赖，已列入 ignore）。**顺带修掉一个升级暴露的兼容性断点**：0.20 的 ESM 入口不带 Node 的 fs，`XLSX.readFile` 在测试（经 vite-node 走 ESM）里直接报「Cannot access file」，而主进程产物走 require 又是好的——同一个调用两头结果不同。两处调用（花名册 / 成绩导入、agent 的 Excel 文件工具）改为收进 `src/main/services/files/xlsx-workbook.ts` 的 `readExcelWorkbook`：自己读字节再交给 `XLSX.read`，写盘早就只用 `XLSX.write` 拿 Buffer 再原子落盘（batch185 / 186）。随包少了 8 个只在 0.18.5 里拆出来的传递依赖（`cfb` / `ssf` / `codepage` 等，CDN 版是独立构建）。**守卫**（`tests/main/xlsx-pin.test.ts`，5 例）：根声明是 SheetJS CDN 的 https tarball、与锁文件 `resolved` 字面一致、锁里有 integrity；装着的版本不低于 0.20.2；在 dependabot 的 ignore 里；源码注释之外不再出现 `XLSX.readFile(` / `XLSX.writeFile(`。**说明**：两个公告的公开页面都没有 PoC，所以没有「构造恶意文件 → 旧版污染 / 新版干净」的用例；用一组 `__proto__` 表头 / 工作表名 / 单元格的输入对两个版本各探了一遍，两版都没弄脏 `Object.prototype`——证据只能落在版本与来源的钉死上。`npm audit` 的 high 2 → 1（剩下的 `undici` 被三个 dsh 包精确钉住，见 QUALITY_LOOP 候选 6）。**验证**：引用 xlsx 的 38 个测试文件 371 例全过（含日期 / 体积闸 / 行数闸 / 多工作表 / agent 文件工具）；全量 1033 文件 / 7913 例；重新出包——`app.asar` 里是 `xlsx@0.20.3`（带 LICENSE），用随包 Electron 以 Node 模式从 `app.asar` 里 require 它解析一份真实的工作簿（两张表、中文表头、小数、空行）并写回，开发树读回一致；`verify:dsh --dist` 83/83；应用本体冒烟零报错；安装包 284,518,259 字节（比上一个本地包小 0.6 MB）。
- **`cross-spawn` 7.0.6 → 7.1.2：Windows 上经 cmd.exe 拉起批处理垫片（`.cmd` / `.bat`，如 `npx`、`uvx`）时的命令注入与实参注入（batch229）**：上游在 2026-11-28/29 连发三个安全公告并连出三个补丁版本——批处理文件的实参可以破引号跑任意命令（高危）、引号前的多个反斜杠能把实参拆开或吞掉（中危）、7.1.0 的转义只对「识别出是批处理」的情况生效、带引号或空格的命令能绕过（高危）。这一条路径正是随包 dsh 运行时里 MCP stdio 客户端在 Windows 上拉起 `npx` 这类垫片时走的：实参来自 agent 的 MCP 配置。**本机复现**：同一组实参分别用 7.0.6 与 7.1.2 去拉一个 `.cmd`——7.0.6 下实参 `x" & echo INJECTED & "` 真能把 `echo INJECTED` 执行出去；7.1.2 下 42 例（按名字 / 按路径 / 带 空 格 的中文名垫片 × 14 组实参）零注入：39 例原样送达，剩下 3 例是带换行的实参——现在直接报错（见下）；带空格的中文名垫片按名字拉起也从「起不来」变成正常。**随升级而来的行为变化**（都只在经 cmd.exe 的路径上）：实参里有换行时直接报错（此前静默截成第一行）；`spawn('npm install')` 这种把命令和实参写进同一个字符串的写法现在报 ENOENT——命令与实参必须分开给（仓库里没有这种写法；用户自己配的 MCP 服务若这么写会从「碰巧能跑」变成「报错」，错误信息里有命令名）。**不受影响的**：应用自己拉起 `eaa.exe` 不经 cmd.exe，升级前后用 `node.exe` 做的实参往返探针 13 组逐字相同（空格、中文、尾部反斜杠、引号、反斜杠加引号、`^ % ! & | < > ; , ( )`、制表符、空串、换行）。应用传给 `eaa.exe` 的自由文本本来就拒绝控制字符（`sanitizeFreeText`），换行不会出现在实参里。`package.json` 的下限改为 `^7.1.2`（低于它的版本带着上面这些洞）。产物级：重新出包后归档里的那一份是 7.1.2，`verify:dsh --dist` 83/83、启动门禁 5 步全过、应用本体冒烟零报错；安装包 285,117,769 字节（比上一个本地包小 1.8 KB）。

## [3.3.7-beta.11] — 2026-11-29

> 预发布版。测试基础设施的三个收尾批次：测试不再往系统临时目录写东西（私有临时目录 + 残留
> 预算，已压到 70）、37 个测试文件共用一个 electron mock 助手、慢调度器审计接进 CI。对教师可见
> 的变化只有一处：设置页「本机 WebUI」的「复制令牌」按钮在令牌加载完成前置灰不可点（此前点了
> 没反应）。

> **v3.3.7-beta.10 的发布记录（batch213 的验证）**：新的发布步骤第一次真跑，`Publish GitHub Release` 全绿。
> Release 上 17 个资产：两个 mac 的 zip（286 MB / 290 MB）重新随版发布；`latest-mac.yml` 是合并后的
> 一份（列全两个架构的 zip 与 dmg）；`SHA256SUMS` 覆盖全部 8 个二进制包、路径即资产名；上传后逐个
> 核对通过。用仓库里的更新器代码核对**已发布的** `latest-mac.yml`：x64 的 Mac 挑中
> `Education-Advisor-x64.zip`，arm64 的挑中 `Education-Advisor-arm64.zip`，两个文件都在 Release 上
> ——mac 应用内更新自 beta.6 以来第一次重新完整。Release 成功后 Gitee 同步自动触发并成功：tag 与
> `main` 两边都指向 `44ab3af1`（batch210 的 tag 镜像第一次在新 tag 上自动跑通）。

### Added

- **慢调度器审计 `npm run test:slow`（batch218）**：把 batch217 用来复现时序竞态的探针做成正式工具并接进 CI（三个平台各跑一次，约 15 秒）。做法：在 `tests/setup.ts` 加载 React 之前，把调度器用的 `setImmediate` 换成推迟 15 ms 的版本，把「一次提交」与「之后的 effect」之间的窗口拉大到每次都撞得上——渲染层里「等 A 就同步读 B」的写法会稳定地红。带一个哨兵用例：桩没进到 worker 里就判失败，不让这场审计静默变成一次普通跑；延迟填 0 也拒绝（等于关掉桩）。`npm run test:slow -- <路径关键词>` 可缩小范围，`EA_SLOW_SCHEDULER_DELAY_MS=40` 可把窗口拉得更大。

### Fixed

- **渲染层另外 5 处同类的时序竞态，其中一处是真实的体验缺口（batch218）**：慢调度器审计跑一遍渲染层照出来的。① 设置页「本机 WebUI」的「复制令牌」按钮在令牌加载完成前一直可点，点下去走的是一句 `return`——既不复制也不提示；现在令牌没到之前按钮不可点（置灰），加载后恢复。其余是测试自己的写法：② 「回显已存路由映射」只等标题出现就读输入框的值；③ 默认模型配置里「`getDshRoute` 被调用」被当成「结果已渲染」，模型下拉还没出现就去操作；④ 插件中心只等「批改任务数」出现就去数「已接入 / 未接入」，而连接状态是另一步异步；⑤ 同类的几处一并改成「等要断言的那个状态」。**验证**：修之前慢调度器下稳定红，修之后 `npm run test:slow` 连跑 3 次全绿（1401 例，哨兵通过）；把桩换成空文件时审计判失败（退出码 1），延迟填 0 时也判失败。

- **一个渲染层测试在 macOS 的 CI 上偶发失败（batch217）**：`useClassGradesAnalytics` 的「目录就绪 + 自动选考试」用例只等 `catalogReady` 就同步读 `examId`，读到的是 `''`。自动选考试发生在「目录就绪」之后的一次 effect 里，目录那次提交之后、effect 跑完之前有一个窗口（React 把两者排成前后两个调度器任务，中间能插进 `waitFor` 的定时检查）；机器空闲时窗口只有几十微秒，CI 上偶尔撞上。修法：把要断言的状态并进同一个 `waitFor`。**验证**：写了一个探针——在加载 React 之前把调度器的任务（`setImmediate`）统一推迟 40 ms——原写法 6 次全红（`expected '' to be 'e2'`，与 CI 上的报错一字不差），修后 6 次全绿。同一个探针还照出同一文件里另外两处同类写法（对比对只等 A 就读 B 与进退统计；趋势只等「有 3 个点」就读均值，而均值是成绩回来后才填的），一并修掉。把它跑遍整个渲染层（推迟 15 ms）：1399 例里还有 4 例同类问题，在别的文件里，下一批处理。

### Changed

- **37 个测试文件把 userData 指到系统临时目录的根，收成一个共享的 electron mock 助手（batch216）**：这些文件的写法都是 `getPath: () => os.tmpdir()`——被测代码写出的 `settings.json` / `logs` / `profiles` / `.r2-path-migrated` 落在所有人的临时目录里，没人清理；并行跑的两个测试文件还会写到同一个 `settings.json`。新增 `tests/main/helpers/electron-mock.ts`（`electronMock({ prefix, extra })`：userData 是助手建的私有目录，整个文件跑完再删；`ipcMain` / `protocol` / `dialog` 这些成员用 `extra` 合进来）。37 个文件迁完——31 个与原样完全匹配的用脚本换，6 个带其它成员的手改。**验证**：37 个文件逐个单独跑在私有临时目录里，残留全部为 0（此前其中 18 个共留 21 个条目；逐文件口径 64 个文件 / 80 个条目 → 46 / 59）；全量 1015 文件 / 7806 例全过，整轮私有目录残留 50（此前 51）；`LEAK_BUDGET` 80 → 70（三平台实测 Windows 50、macOS 42、Linux 38，留约四成余量；测试里同时钉住下限与上限，再迁一批就把两个数一起往下调）。踩到一处：助手必须在「收集阶段」被加载，它登记的 `afterAll` 才算数——文件里只在某个用例内部才第一次 import electron 的，要在文件顶部再写一行静态 import，否则目录不会被删（助手的头注释里写了，用 `npm run test:leaks -- --all <文件名片段>` 能量出来）。

## [3.3.7-beta.10] — 2026-11-29

> 预发布版。四个收尾批次：跑测试不再往系统临时目录写东西（私有临时目录 + 残留预算）；修掉发布
> 流程里两个问题——两个 mac 构建任务的同名 `latest-mac.yml` 互相覆盖、自 11-12 起漏发 mac 的 zip
> （mac 应用内更新因此一直是断的）；给「dsh 家族的 pin 必须同版本」补上门禁。对教师可见的行为
> 没有变化；mac 应用内更新要装的 zip 从这一版起重新随 Release 发布。

### Fixed

- **私有临时目录在 macOS 上把四个日志导出用例带红（batch215，修 batch212）**：batch212 的包装脚本把 `TEMP` / `TMP` / `TMPDIR` 三个变量在所有平台上都指到私有目录。macOS 上本来没有 `TEMP` / `TMP`；四个日志导出用例用 `process.env.TEMP || process.env.TMP || '/tmp'` 拼导出目标，于是从 `/tmp` 被挪到 `/var/folders/…`（macOS 的系统临时目录），而 `exportLog` 按设计拒绝写入 `/var` 这类系统目录，返回 0 字节——分支 CI 的 macOS 任务 4 例红，Windows / Linux 全绿，本机看不出来。修法：包装脚本只改**这个平台上 `os.tmpdir()` 真正读的变量**（Windows：`TEMP` / `TMP`，并去掉大小写变体；其余平台：`TMPDIR`），别的环境变量原样保留——测试环境要像真实环境。**验证**：`childEnv` 增加平台参数，用例直接覆盖 win32 / darwin / linux 三种取值（先红后绿）；三平台分支 CI 见本版发布记录。
- **dependabot 对成组钉死的 dsh 家族逐个开 PR，每个都在安装依赖时失败（batch214）**：`@deepseek-ai/dsh-*` 彼此用精确的 peer 版本互相钉死（锁文件里约 330 个包同版本）。dependabot 给四个直接依赖各开一个 PR（#65–#68），每个都在 `npm ci` 因 peer 冲突倒下——永远合不进去，只是每周重开一次。而此前没有任何检查守着「四个 pin、`allowScripts` 的版本键、`dsh-version.ts` 的兜底值是同一个版本」（升级规程里写着要一起改，全靠人记）。修法：① 四个直接依赖列进 `.github/dependabot.yml` 的 ignore 并写明升级规程；② 新增 `tests/main/dsh-pins.test.ts`（8 例）——范围写法一律算不一致、没声明也算、`allowScripts` 版本键与兜底值必须跟 pin 走、ignore 必须覆盖全部四个。rc.5 的升级本身仍卡在运行时归档体积预算（见 `docs/DEVELOPMENT.md`「dsh 小升级实操」），没有变。
- **发布的 Release 少文件、mac 应用内更新断掉（batch213）**：v3.3.7-beta.9 的 Release 工作流在最后一步报 `Not Found`——mac 的 x64、arm64 是两个构建任务，各带一份 `latest-mac.yml`，发布任务把两份都交给上传动作；它们是同一个资产名，动作「先删旧的再传新的」，两路并发时一路撞 404。结果 Release 少了 `latest-mac.yml`、工作流判失败、下游 Gitee 同步被跳过。就算没撞上，谁后传谁赢也是随机的——用仓库里那份更新器的代码实测：只列 arm64 的那份，在 x64 的 Mac 上「没有文件可挑」。顺带查明一个自 2026-11-12 起的回归：发布改成「先中转、再由发布任务上传」时，上传清单是按 Windows 的产物写的，漏了 **mac 的 zip**（v3.3.3 有，beta.6 / beta.8 / beta.9 都没有）——而更新器在 mac 上只从 zip 安装，`latest-mac.yml` 指向的 zip 在 Release 上不存在，下载必失败。修法：① 构建任务把 `*.zip` 也作为产物上传；② 发布任务先跑 `scripts/stage-release-assets.mjs`，把要发布的文件平铺到 `artifacts/stage/`（文件名 = 资产名，天然唯一）：同名的更新描述合并成一份（`version` 必须一致，`files` 按序拼接去重，`releaseDate` 取最晚），别的撞名直接报错、不创建 Release；上传动作只认这个目录；③ 上传后逐个核对资产齐全，少一个就让工作流失败。`SHA256SUMS` 也改为在平铺目录里生成：覆盖全部发布的二进制包（此前不含 zip），路径就是资产名——下载后在同一个目录里 `sha256sum -c SHA256SUMS` 即可校验（此前路径带 `installer-win-x64/release-v11/` 前缀，只能人工比对）。**验证**：补 20 例——合并规则、平铺目录的收集范围与撞名报错、重跑幂等、单独一份的更新描述逐字节照搬（只有合并过的才重新写出，时间戳保持带引号的字符串——更新器用的 js-yaml 会把不带引号的 ISO 时间读成 Date）；并**直接用装在仓库里的 electron-updater 代码**确认合并后的 `latest-mac.yml` 在 arm64 / x64 两种机器上各挑中自己的 zip、单架构那份在另一种机器上报 `No files provided`；另 6 例钉住 release.yml 的步骤顺序（安装依赖 → 整理 → 校验和 → 上传 → 核对）与上传范围。全量 1013 文件 / 7793 例全过。v3.3.7-beta.9 的 Release 已用两次 mac 构建的真实文件合并补传，并手动触发了 Gitee 同步；新的发布步骤要到下一次推 `main` 才真跑，结果见下一版说明。

### Changed

- **跑测试不再往系统临时目录里写东西（batch212）**：batch208 / 211 清掉了「直接 mkdtemp」那一类，但还有 202 个测试文件不走 mkdtemp——electron 的 mock 把应用目录指到 `os.tmpdir()`（整个临时目录的根）、用「时间戳 + 随机数」拼目录名、或用固定名字的目录，全都不清理：每跑一轮全量往系统临时目录留 50 来个条目，固定名字的还让两轮测试之间隔着上一轮留下的文件。逐个改 202 个文件不现实，也拦不住新的，所以从根上断：`npm test` / `test:coverage` / `test:watch` / `test:stress` 都先经过 `scripts/test-private-tmp.mjs` 再起 vitest，把系统临时目录指到一个私有目录（Windows 改 `TEMP` / `TMP`，其余平台改 `TMPDIR`），跑完整个删掉（早先崩溃留下的按名字和修改时间清扫）。顺带得到一个不靠名单的棘轮：每跑一轮都数私有目录里还剩多少条目，超过预算（当前 80，实测 51）就让 `npm test` 失败并点名——预算只许往下调。泄漏报告 `npm run test:leaks` 改成同一口径：把每个测试文件单独跑在一个私有临时目录里，跑完看剩下什么，任何写法的残留都算得进来、不受别的程序干扰；新增 `--all`（全部测试文件，多路并行）——全量审计（1013 个文件，5 路并行 27 分钟；`stress-long` 要 `EA_STRESS=1`、单跑失败不计）：**64 个测试文件留下条目，合计 80 个**（整轮一起跑时 `settings.json` / `logs` 这类固定名字的目录共用，所以是 51）。**验证**：全量 1012 文件 / 7773 例全过，私有目录里残留 51 个条目，真正的系统临时目录零新增；`test:leaks` 对门禁名单 43 个文件实测出 2 个此前按前缀量不到的残留（electron mock 的固定名目录）。直接 `npx vitest run` 不经过这层，仍会写系统临时目录——请用 `npm test -- <路径>`。
- **实测仍往系统临时目录留目录的 8 个测试文件全部迁到共享助手（batch211）**：batch208 的实测名单里剩下这 8 个，每跑一轮全量就留下 35–38 个目录。其中 4 个不是「忘了删」，而是 electron 的 mock 把应用目录指向系统临时目录里一个**固定名字**的目录（`wx-engine-default` / `wx-cursor-default` / `wx-parse-test` / `privacy-file-tools-electron`），测试之间还隔着上一轮留下的文件。助手新增 `scope: 'file'`：在 `describe` 顶层建、多个用例共用，或在 import 阶段（模块顶层的 logger）就被用到的目录，整个文件跑完再删；默认仍是「当前用例结束即删」。**验证**：`npm run test:leaks` 逐个运行名单里剩下的 43 个文件——零残留；迁移后的 8 个文件单独跑一遍，系统临时目录零新增；全量 1011 文件 / 7767 例全过。名单 51 → 43，补 2 例。

## [3.3.7-beta.9] — 2026-11-29

> 预发布版。三个收尾批次：测试不再往系统临时目录留垃圾、给「vendored pi-ai 与应用共用同一份
> 依赖」补上一直缺的门禁、修掉 Gitee 镜像上 Release tag 指错提交的问题。对教师可见的行为
> 没有变化；安装包比 beta.8 小约 0.4 MB（去掉了 pi-ai 自带的第二份 `typebox`）。

**本版要点**

- **打包**：`app.asar` 里不再有第二份 `typebox`（应用与 vendored pi-ai 各用过一份）。此前文档里
  写着「两边字面一致、共用应用树」，却没有任何检查——现在 `verify:vendor` 与 `verify:dsh --dist`
  各有一道门禁；与 pi-ai 成组钉死的五个依赖列入 dependabot ignore，不再每周重开「只升根」的 PR。
- **发布**：Gitee 镜像上的 Release tag 以后指向与 GitHub 相同的提交——此前 `v3.3.4` … `v3.3.7-beta.8`
  九个 tag 全被错标到镜像上旧的 `main` 头提交，按 tag 下载源码拿到的是错的代码。
- **测试基础设施**：测试建临时目录统一走 `tests/main/helpers/temp-dir.ts`（用例结束自动删除），
  加了只减不增的门禁与实测报告 `npm run test:leaks`；此前每跑一轮全量都会往系统临时目录留目录。
- **仓库卫生**：9 个已合入主线的 PR 全部关闭，origin 与 gitee 上 30 个已被主线包含的分支已删。

### Fixed

- **Gitee 镜像上的 Release tag 全部指错了提交（batch210）**：发布同步工作流用 Gitee 的 API 建 Release 时只给 tag 名；Gitee 上还没有这个 tag 的话，它会把这个 tag 打在自家 `main` 当前的头提交上——而 gitee 的 `main` 比主线落后几百个提交。结果 `v3.3.4` … `v3.3.7-beta.8` 九个 tag 全指到了同一个旧提交：国内用户按 tag 下载源码，拿到的是错的代码（安装包附件不受影响），而工作流一直报成功。现在建 Release 之前先把 GitHub 上的 tag 原样推到 Gitee（强制更新，已错标的也一并纠正），并顺手把 `main` 快进过去；附件传完后再校验一次 Gitee 上的 tag 与 GitHub 是否指向同一个提交，不一致就让 job 失败。凭证走 `credential.helper`，不拼进 URL。**验证**：在分支上实跑工作流两次——一次是已对齐的 `v3.3.7-beta.8`（9 步全绿）；一次先把 gitee 上的 `v3.3.7-beta.6` 故意改回错标形态再跑，镜像步骤输出 `forced update`，校验步骤报「GitHub 与 Gitee 都指向同一个提交」。存量的九个错标 tag 已对齐。补 4 例（工作流契约：步骤顺序、完整历史、凭证不进 URL、末尾校验）。
- **打好的应用里有两份 `typebox`（vendored pi-ai 自带一份旧的），而且没有任何检查（batch209）**：应用代码和 vendored pi-ai 都直接用 `typebox`。dependabot 把根 `package.json` 的 `typebox` 升到 `^1.4.7` 之后，pi-ai 的清单还钉在 `1.4.3`，npm 于是给 pi-ai 单独又装了一份——两边各用一份，打包后两份都进了 `app.asar`（各约 1.55 MB、1,400 多个文件）。文档里写着「与 vendor/pi-ai 字面一致、共用应用树」，此前却没有任何地方在查。现在有两道门禁：`npm run verify:vendor` 新增两项——四个 SDK 在根与 pi-ai 两处字面一致；锁文件里 pi-ai 不能有自己的运行时依赖副本。`verify:dsh --dist` 新增一项产物级检查——成组钉死的依赖不得以 pi-ai 自带副本的形态进 `app.asar`（不能按「包名重复」判：同名不同版本各就各位是常态，第一版规则按包名判，在新包上误报了 `https-proxy-agent`，已改准）。修法：pi-ai 清单的 `typebox` 钉到 `1.4.7`（与应用同一份，也是当前最新），重新解析后锁文件只少了那一条嵌套；溯源清单 `UPSTREAM.json` 同步刷新。`.github/dependabot.yml` 把这五个与 pi-ai 成组钉死的依赖列进 ignore 并写明原因——此前每次推 `main` dependabot 都会重开一个「只升根」的 PR（#63 / #64 就是），并有测试守住这份 ignore 与两份清单同步。**验证**：门禁先在现状下变红（锁文件里 `typebox@1.4.3` 嵌套在 pi-ai 下；旧产物里多带一份 `typebox`），修后转绿；产物级检查在真实的 `app.asar` 头上做过变异验证（原样为空，人为塞回一份嵌套 `typebox` 后被点名）；全量 1010 文件 / 7761 例全过；完整打包 `Setup.exe` 292,113,562 字节（修前 292,493,853），`verify:dsh --dist` 75/75，启动冒烟无错误输出。补 18 例（含盘点脚本 `npm run privacy:stale-refs` 的 5 例）。

### Changed

- **测试临时目录统一走 `tests/main/helpers/temp-dir.ts`,并加了只减不增的门禁(batch208)**:此前全仓 63 个测试文件各自直接建临时目录,清理各写各的——每跑一轮全量都会往系统临时目录留下新目录,只等系统清理(本机 2026-11-29 盘点,本仓库测试留下的有 **6,138 个**:`im-host-test-` 1,199、`ea-scheduler-` 963、`wx-engine-` 889、`wx-media-` 824……)。新增共享助手 `tempDir` / `tempDirAsync`:建了就登记,当前测试文件的每个用例结束后统一删除(逐个都试完再报错,一个删不掉不连累其余)。本批迁了 11 个文件,其中 6 个是实测在漏的(`agent-scheduler` / `atomic-write` / `image-tools` / `grading-archive-import` / `app-protocol` / `im-web-tools`),另 5 个是 batch206 / 207 新写、自带清理样板的一并收口。配套两样:① 棘轮门禁 `tests/main/test-temp-dir-hygiene.test.ts`——注释之外再直接 `mkdtemp` 就红,还没迁移的文件列在名单里、迁完必须同步删掉(名单只许变短);② `npm run test:leaks`——逐个运行名单里的文件、数系统临时目录多出的目录,给出「先迁谁」的实测依据。它只数以该文件传给 `mkdtemp` 的前缀开头的目录:临时目录是全机器共用的,别的程序同时在里面建目录不会被算进来(本机实测会被多算十几倍);前缀认不出的文件在报告里单列。**验证**:清空临时目录后跑一轮全量,只剩未迁移的 8 个文件留下的 38 个目录,已迁移的 7 类前缀零新增;`npm run test:leaks` 实测名单里剩的 51 个文件中仍会留目录的是 8 个(`dsh-im-host` 11、`weixin-connection-engine` 8–9、`weixin-media-size-guard` 8、`weixin-cursor-order` 3–4、`mcp-spawn-env` 2、`agent-privacy-file-tools` 1–2、`dingtalk-reply-session` 1、`weixin-parsing-persist` 1),其余 43 个自己会清,排在后续批次迁移;门禁的两个方向(新增直接调用 / 名单残留已迁移文件)都用探针验证过会红。补 22 例(助手 3、源码扫描 7、泄漏报告 11、门禁 1)。

## [3.3.7-beta.8] — 2026-11-28

> 预发布版。`v3.3.7-beta.7` 的 tag 指向 11-13 的提交但 GitHub 上没有对应 Release，
> 所以 11-13 之后的全部改动都归入本版。

**本版要点**

- **渠道**：合入搁置的 Sprint 4「QwenPaw 对齐」系列——腾讯元宝、华为小艺升级为完整客户端，
  新增渠道共享层（访问控制 / 入站合并 / 退避 / 健康诊断），飞书 / 微信 / QQ 补齐媒体出站等
  对齐项。**新行为默认关闭或与原先等价**（访问控制默认开放且群聊仍需 @机器人本人、合并窗口
  0ms、飞书表情提示与小艺备份链路需显式开启）。合并后按现行质量底线加固了五批（batch 198–202）。
- **安全**：修复渠道出站媒体可把任意本地文件 / 内网内容发到会话的既有漏洞（batch198），
  读取 / 写入类文件工具不得碰应用私有数据与凭据（batch 195 / 196），访问控制配置填错
  不再静默变成「不限制」（batch202）。
- **运行时**：随包的 Node 与 CI 的 Node 升到最新稳定版 **v26.13.1**（26 LTS）——此前本机一直
  随包的是 9 月底暂存的 v22.23.2、CI 是 Node 22，都低于 dsh 声明的下限，且没有任何校验；
  现在版本只有一个钉点，测试强制它与 CI、`engines` 对齐，对打好的安装目录再查一遍（batch206）。
  首启与首次转 PDF 的整包解压也改走自研实现：原先依赖的第三方包在 Node 26 上会卡死（batch207）。
- **稳定性**：约六十个质量批次（batch 142–207），逐条见下文与 `docs/QUALITY_LOOP.md`；
  其中修复了主干全量测试退出码为 1 的长连接关闭期未捕获异常（batch197）。
- **打包**：本地打出的 `Setup.exe` 曾到 373.4 MB、超出 310 MB 预算，而 CI 一直正常。查明是
  两处「上一步留下的文件被原样打进安装包」：postinstall 图标补丁遗留的 250 MB
  `electron.exe.orig`（batch204，占超出的约 80 MB）与主进程旧构建产物（batch203，约 3 MB）。
  修后本地打包 `Setup.exe` 287,948,424 字节，与 CI 口径一致；两处都补了守卫。
- **跨平台**：推 `main` 前在分支上跑了三平台 CI，发现 Linux / macOS 的质量门禁是红的
  （`main` 最后一次推送是 11-13，那次 CI 三平台全红，此后一直没再推）。修了三处，其中
  两处是真实缺陷：长中文文件名在 Linux 上导入失败、插件目录经符号链接寻址时每次启动
  都重建链接（batch205）。
- **依赖**：`protobufjs` 8.8.1（线格式金样本把关）、`lucide-react` 1.83.0、GitHub Actions
  对齐到最新大版本；dsh 运行时与 vendored pi-ai 保持原版本的硬约束见下文「仍未升级的两组依赖」。

### Added

- **合入 Sprint 4「QwenPaw 对齐」渠道系列（合并 `feat/connection-center-more-channels`，2026-09-15 起搁置的 7 个提交）**：把一直停在分支上的渠道能力收回主线——① **腾讯元宝** 从「诚实失败的占位实现」升级为完整客户端（签名鉴权 + protobuf WebSocket 编解码、AuthBind/心跳/重连、单聊与群聊文本收发、图片/文件收发走 COS 上传）；② **华为小艺** 升级为双 WebSocket（主/备）A2A 客户端（AK/SK 鉴权、心跳、`message/stream` 入站与 `agent_response` 流式出站）；③ 新增渠道**共享层** `_shared/{acl,debounce,reconnect,health}`：DM/群聊访问控制（开放 / 白名单 / 拒绝 + 是否要求 @）、入站合并窗口、指数退避表、健康诊断计数，并给 `ChannelAdapter` 增加可选的 `getHealthDiagnostics` 钩子；④ **飞书 / 微信 / QQ** 补齐对齐差距：飞书图片/文件出站、访问控制、入站合并；微信图片/文件出站与「正在输入」状态；QQ 出站文本净化与群文件类型处理；⑤ 电报长轮询异常改用共享退避表重试。**所有新行为默认关闭或与原先一致**（访问控制默认开放、群聊默认仍需 @机器人本人、入站合并窗口默认 0ms），不配置新开关时各渠道行为不变。合并时保留了主线在分支分叉后打入的全部加固（飞书连接代数与机器人身份 fail-closed、队列满撤销去重、LRU 读取、发送成功才闩死、未连接必须拒绝等），并把分支代码对齐到后来才立下的契约（见下文 batch198/199/200/201 的加固条目）。
- **《质量攻坚手册》`docs/QUALITY_PLAYBOOK.md`（batch194）**：把本次持续优化中反复出现的缺陷类型沉淀成可复用方法论——按「症状」索引 13 类缺陷（失败路径留垃圾、先截断后写、失败不可自救、并发闸门 TOCTOU、关停与在途启动交叉、净化后撞名、部分失败连坐、静默成功、随机/时序测试靠运气、平台相关测试缺陷、重复实现漂移、无上限缓存、大小/内容校验缺口），每类给出**检测命令 + 修复模板 + 本仓库实例批次**；另含巡检命令清单、单批次 TDD 作业流、自动化轮次的工具避坑表（PowerShell 引号、CRLF 写坏、`npx` 挂起、覆盖既有测试、mock 相对路径层级）与本地/CI 门禁矩阵。`docs/QUALITY_LOOP.md` 与 `docs/DEVELOPMENT.md` 均已挂链，门禁清单同步补上 `verify:eaa`/`doc:check` 与当前用例基线。
- **vendor/pi-ai 本地补丁门禁 + 升级手册（batch162）**：`vendor/pi-ai` 是「npm 上游 `@1.4.0` 的 dist + 两处本地补丁（共 6 个文件）」——① 流式 tool call 参数不再逐帧重解析 partial JSON（上游形态 O(n²)，长工具调用会卡）；② Bedrock 流式 chunk 改静态 import（上游变量说明符会让 Electron 打包后 import 不存在的文件，Bedrock 直接不可用）。这两处补丁**丢了单测发现不了**（类型未变、逻辑还在跑只是慢/打包后才炸）。`npm run verify:vendor` 现逐字校验补丁（26 项，CI 质量门禁新增该步），并在 `docs/DEVELOPMENT.md` 固化升级手册：上游最新 1.7.0 的补丁点复核清单、依赖 delta（新增 `pi-schema`/`aws credential-provider-node`、删 `typebox`、`@google/genai` 2→3 major、`openai` 7.19→7.59）、以及"必须补真实 provider 流式冒烟才能合入"的硬条件。当前刻意停在 1.4.0（本机无真实 key/额度，无法证明升级不破坏现有功能）。
- **manifest 必填声明与 validateConfig 一致性契约（batch159）**：连接中心的「必填」标记来自 manifest 的 `configSchema.required`，而保存/连接前的校验来自各渠道 `validateConfig`——两者不一致时会「显示必填却放行保存」或「显示凭证有效、连接时才炸」。新增表驱动契约（14 渠道，84 例累计）：manifest 标记 required 的字段，`validateConfig` 在其为空时必须判失败且能定位到该字段；带 `default` 的字段不算必填（默认值兜底）。测试当场发现 3 处矛盾：`email.imapPort` / `email.smtpPort` / `mqtt.port` 标了必填却有默认值、校验器也从不检查——已从 manifest 去掉 required（与默认值语义一致，避免 UI 误导）。
- **跨渠道出站一致性契约测试（batch156）**：14 个渠道适配器各自实现 `push`/`sendReply`，历史上反复出现「未连接仍返回成功」（MQTT batch109、Slack batch155、飞书流式卡片）——教师以为消息发出去了，实际丢在死连接上。新增表驱动契约测试（`outbound-contract-all-adapters.test.ts`）：未连接时 `push`/`sendReply` 必须 **reject 且不发任何网络请求**、初始状态不得为 connected、`adapter.id` 必须与 manifest 一致。单渠道各写测试防不住新渠道回归，这条契约对新渠道自动生效。
- **测试契约漂移巡检脚本（batch155）**：`npm run test:drift`（`scripts/test-contract-drift.mjs`）用 git 历史找出「测试停更之后、被测源码又被改过多次」的测试并排序，专治本仓库反复出现的「源码契约已演进、测试断言仍停在旧行为」（batch143 一次性收回三处，长期红灯）。与单纯文件年龄差不同，它统计**测试停更后被触碰的提交次数**，并把 `en.json`/`ipc-channels.ts` 这类中枢热点文件排除（否则全是噪音）。纯巡检默认退出 0，`--check` 供发布前人工巡检。落成当天即用它发现 Slack 适配器 18 次改动无对应运行时测试，据此补测并修出下文两个缺陷。
- **测试期 console 违规门禁（batch152–153）**：`tests/setup.ts` 原本把 `console.error`/`console.warn` 全量静默（只为压噪音），React 的高危告警——列表 key 重复、列表缺 key、更新死循环（Maximum update depth）、渲染期更新其他组件、非法 DOM 嵌套（`validateDOMNesting`）——就此隐身，出现“全量绿但页面在报警”。现在被静默的消息会按违规清单检查，命中即让对应测试失败；`CONSOLE_VIOLATIONS=warn` 可临时降级为只打印。开启当日即抓出 2 个真实缺陷（见下），修完全量在严格模式绿。

- **随包的 Node 与 CI 的 Node 升到最新稳定版 v26.13.1，并第一次有了版本口径（batch206）**：应用打包时随包一份独立的 Node（`resources/dsh-node`）给 dsh 子进程用——此前它是「打包机上现成的那个」：暂存脚本只要目录里已有文件就复用，不看版本。本机一直随包的是 9 月 30 日暂存的 v22.23.2，CI 是 runner 的 Node 22，都低于 dsh 声明的 `engines.node >=24.9.0`，而且没有任何校验（校验脚本的头注释写着会检查「随包 node 能离线跑 dsh --version」，实际没有对应代码）。现在版本只有一个钉点，与三份 GitHub Actions workflow 的 `node-version`、`package.json` 的 `engines` 由测试强制对齐；暂存的版本不是钉点就替换——打包机的 Node 恰好是钉点版本就复制（CI 因此不依赖网络），否则从官方发行目录下载并按 `SHASUMS256.txt` 校验；落位后必须真的报出该版本并能离线拉起 `dsh --version`；`npm run verify:dsh -- --dist` 对打好的安装目录再查一遍，并用包里的 Node 在解压后的运行时闭包上加载全部原生插件——升随包 Node 时最先断的就是它们，而 `dsh --version` 不会加载它们。**验证**：用 v26.13.1 跑全量 1003 个测试文件 / 7705 例全部通过；完整打包 `Setup.exe` 292,507,111 字节（升前 287,948,424，预算 310,000,000）；对打好的安装目录校验 73/73；本机经镜像下载的归档 SHA-256 与官方清单逐位一致。**开发者注意**：`package.json` 的 `engines` 下限从 `>=22.0.0` 提到 `>=24.9.0`——Node 22 上 `npm install` 会告警，启动 dsh 的测试会失败；本机 Node 不必与钉点一致（不一致时 `prepackage` 自动下载钉点版本）；官方源直连慢时设 `NODE_MIRROR=https://npmmirror.com/mirrors/node`。
- **批改纯函数拆分收尾（batch189）**：`staged-pipeline.ts` 最后两组纯函数也归位——「批次规划 + 客观题规则判分」拆到 `staged/rules.ts`（154 行），「逐题聚焦批改 prompt/解析」拆到 `staged/focus-grade.ts`（89 行）；批注框与扣分项解析（`parseAnnotationBox` / `parseDeductions`）合并到 `grading/annotation.ts`（51 行，避免 `staged → pipeline` 反向依赖）。`staged-pipeline.ts` 累计 **841 → 403 行**，只剩 I/O 编排；`staged-pipeline` 与 `grading-pipeline` 继续 `re-export` 全部原名，既有 import 与测试零改动（grading 相关 43 文件 319 例全绿）。
- **参考答案/转写纯函数拆出（batch184）**：`staged-pipeline.ts` 继续瘦身——「参考答答案逐小题解析（区段/逐题对/裸序列三形态）」与「客观题转写 prompt/解析」两段纯解析（178 行）拆到 `staged/transcribe.ts`，`staged-pipeline.ts` 767→**615 行**，只剩批改编排；`staged-pipeline` 仍 `re-export` 原名与 `TranscribedItem` 类型，既有 import 与测试零改动（staged 相关 7 文件 74 例全绿）。
- **批改纯函数从巨石拆出（batch183）**：`staged-pipeline.ts` 里混着两类东西——无 IO 的纯函数（定位 prompt/解析、四边外扩、裁剪坐标回映、多样本取中位、批注框解析）与有状态的批改编排。现拆到 `staging/locate.ts`（101 行，定位与裁剪几何）与 `grading/annotation.ts`（23 行，批注框解析，从 `grading-pipeline` 抽出以避免 `staged → pipeline` 的 import 环），`staged-pipeline.ts` 841→767 行且只剩编排；两处均 `re-export` 原名，既有 import 与测试零改动（68 例相关测试全绿）。后续可继续按此粒度拆 transcribe/rule-score 两组纯函数。
- **试卷导入从 `grading-service` 抽出（batch173）**：最后一个「文件摄入」巨石（批次展开 → 数量/类型/大小校验 → 拷贝落盘 → 登记 → 落库）抽到 `grading/paper-intake.ts`（依赖注入 `getTask/saveTask/withTaskLock/taskFilesDir`，可用临时目录直接测），`grading-service.ts` 712→620 行。历史 batch51（同批同名静默覆盖串卷）/batch106（跨次批次序号）/batch169（失败回收孤儿）的语义在此集中；补 6 例边界测试：空批次与空文件列表、不支持类型/非文件/超 25MB、单任务 300 份上限（超限不拷贝）、状态闸、同名净化碰撞两份文件指向不同物理文件、成功导入的 mime/字节数登记。
- **试卷级写入从 `grading-service` 抽出（batch168）**：复核落库 / 快照回滚 / 身份留痕三块「校验 + 改单份试卷字段 + 落盘」抽到 `grading/paper-store.ts`（依赖注入，可纯内存测试），`grading-service.ts` 806→712 行。其中复核校验最密（batch103 评语类型、batch132 元素级守卫、未知题目 / 分数越界 / 评分点下标越界）却此前没有直接测试；现补 15 例：9 类非法复核输入逐一拒绝且不落盘、正常复核写入 `reviewedAt`、无 AI 结果 / 任务状态不对 / 试卷不存在拒绝、快照状态枚举与任务状态闸 + 正常回滚、身份形状校验 + `readAt` 兜底 + `matched` 有值才写。
- **发布链路从 `grading-service` 抽出（batch167）**：批改结果发布进学业管线（首次发布建考试 → 回填 examId 立即落盘 → 幽灵成绩对账清理 → 批量 upsert → 终态落盘）是数据写入最关键的路径，历史修过三次（batch74 幽灵成绩、batch84 对账按 note 过滤、batch105 note 锚定）却**整段零测试**——它埋在 1000 行 service 里，验证一次发布得起整套文件存储。现抽到 `grading/publish-task.ts`（依赖注入 `getTask/saveTask/withTaskLock`，学业服务模块可 mock），`grading-service.ts` 降到 806 行。补 6 例测试：状态机拒绝、无可发布成绩带原因拒绝、首次发布只建一次考试+中间态/终态落盘顺序+成绩带 note、重发布复用考试、幽灵成绩只清"本任务 note 且不在载荷"（手工录入不连坐）、改名后重发布沿用首次 note、upsert 抛错不写终态。
- **套打落库从 `grading-service` 抽出（batch161）**：四点归一 `sanitizeQuad`、打印设置/校准钳制、母版模板逐题框校验原本和任务状态机、发布、导入挤在同一个 1000+ 行类里；现抽到 `grading/overlay-store.ts`（依赖注入 `getTask/saveTask/withTaskLock`，可纯内存测试），service 从 1011 行降到 852 行且职责更单一。校验顺序、错误文案、锁粒度与历史 batch 注释全部沿用，行为零变化；补 12 例内存级测试（源白名单/几何可用性人工豁免/页数一致性/校准字符串归一与值域/母版文件项与存储名/逐题框按量规过滤与钳制/skipLock）。
- **批改任务守卫抽出为纯函数模块（batch148）**：`grading-service.ts`（1135 行）里的 10 个入参/落盘名守卫（`assertTaskId`/`assertPaperId`/`assertGradingMode`/`assertGradingStrategy`/`assertExamDate`/`validateRubric`/`safeStoredName`/`mimeFromExt`/`isRecordLike`/id 生成）抽到 `grading/task-guards.ts`（纯函数、无副作用），service 降到 1002 行且职责更单一——原来给守卫补测试得起整套任务存储。同时把批改口径枚举从两处定义收成一处：service 内私有的 `GRADING_STRICTNESS` 与 `prompt-shared` 的 `GRADING_MODES` 同值重复，漂移时会出现“一侧合法、另一侧抛错”，现统一复用后者；新增 `coerceGradingMode` 明确区分“写库前拒绝非法（assert）”与“读历史数据兜底归一（coerce）”。补 16 例单元测试（`grading-task-guards.test.ts`），含路径拼接、码点安全截断、历法日期与量规结构的边界用例。
- **批改存储布局抽出为纯函数模块（batch151）**：`grading-service.ts` 里的路径拼接（`<appData>/grading/{tasks,files}`、母版目录、单份扫描件路径）抽到 `grading/storage-layout.ts`，与「文件放哪 / 名字合不合法」相关的逻辑变成可单测的纯函数（不触碰文件系统）。同时收口两处重复口径：① 落盘名安全判定原先是 `paperFilePath` 内联的三条 `includes`，与导入侧清洗、`task-guards.safeStoredName` 各写一套——现由 `isSafeStoredName` 单点定义（拒绝空名/路径分隔符/`..`/控制字符/超长名/非字符串），生成侧仍用 `safeStoredName` 清洗，读写侧统一用它校验；② 预览 MIME 原按扩展名拼 `image/${ext}`，未知扩展名会拼出 `image/heic` 这类非法 MIME 糊给渲染端，现统一走 `mimeFromExt`（未知回落 `image/jpeg`）。补 13 例测试（`grading-storage-layout.test.ts`）。

- **首次转 PDF / 首启解压在 Node 26 上会卡死：运行时的整包解压改走自研实现（batch207）**：应用里两处整包解压——首启把 `dsh-runtime.zip` 解到用户数据目录、首次转 PDF 时解 office 组件——此前都靠第三方包 `extract-zip`。batch206 升级 Node 时查明它在 Node 26 上会挂死，本批次量出确切条件：单个 DEFLATE 条目的压缩数据超过 32 KiB 就必挂（1 字节正常、33,000 字节每次都挂；不报错，进程最后以「unsettled top-level await」退出；Node 22 / 24 正常）。应用今天跑在 Electron 内置的 Node 24 上所以没事，但 office 组件（bsdtar 打的 DEFLATE 包）全是这种条目，Electron 换到 26 线的那次升级会让它在教师机上卡在「正在解压组件」。而原有测试的夹具只有几十字节，在哪个 Node 上都是绿的——把夹具换成真实形态（DEFLATE + 目录条目 + 64 KiB 的「主程序」）后，旧代码下首启解压与 4 条 office 组件端到端用例全部超时。现在新增 `src/main/utils/zip-extract.ts`：先校验整份目录再动目标目录（条目名越界 / 符号链接 / 加密 / 未知压缩法整体拒绝）；不超过 32 MiB 的条目一次读入、同步解压、原生 CRC-32 校验后写出，更大的走「按偏移读 → 解压 → 边写边算 CRC-32」；每个条目都核对大小与 CRC-32，归档只打开一次。目录解析（含 zip64）、流式 CRC-32 与条目名白名单从备份用的 `utils/zip.ts` 抽出共用。用真实的两个归档验证：office 组件包 735 个文件、dsh 运行时包 16,054 个文件，在纯 Node 26 与 Electron 内置 Node 上解出的每个文件都与 bsdtar 的结果哈希一致；首启解 dsh 运行时 27.7s → 约 20s，office 组件 2.4s → 约 3.4s（多出的时间是旧实现根本没有的 CRC-32 校验，只在首次使用时发生一次）。`extract-zip` 依赖已移除。补 17 例（解压器 12、共享解析 4、首启解压 1），另有 4 条既有用例的夹具改成真实形态后才真的能抓到问题。
- **升级 Node 的路上暴露的五个问题（batch206）**：① **`extract-zip`（已是最新版 2.0.1）在 Node 26 上解压「压缩数据超过 32 KiB」的 DEFLATE 条目会挂死**——不报错，而是一个字节都不出来，最后进程以「unsettled top-level await」退出（Node 22 / 24 正常；STORE 条目不受影响）。构建脚本原本靠它从官方归档里取 `node.exe`，而上一版测试里解压是替身，所以全绿。现在构建脚本改用仓库自己的 zip 读取器（`scripts/lib/store-zip.mjs` 的 `readZipDirectory` / `readZipEntry`：STORE 与 DEFLATE、zip64、CRC-32 核对，加密条目或未知压缩方法直接失败；只解出需要的那一个文件，不再把整包两千多个文件铺到盘上）。应用运行时解压 dsh 运行时与 office 组件的两处当天跑在 Electron 内置的 Node 24 上、不受影响，已在 batch207 改走自研实现（见上一条）。② 官方 Windows 归档名是 `win-x64`，不是 `win32-x64`——照 `process.platform` 拼会 404。③ zip64 扩展字段的取值顺序写反（测试抓到）。④ GNU tar 会把 `C:...` 当成远程主机名，归档改为按「所在目录 + 文件名」传。⑤ 官方源直连慢（国内实测 5 分钟下不完 40 MB）时只抛一行 `TimeoutError`，现在报错里带 `NODE_MIRROR` 镜像提示，且失败不留半份文件。原生插件那道门禁的第一版按包名 `require`，在真实产物上直接失败——`@img/sharp-win32-x64` 这类二进制包的 `exports` 不暴露包根——改为直接加载 `.node` 预编译件后才通过。补 46 例测试（随包 Node 26、zip 读取器 11、原生插件门禁 9），其中「真实解压」「回环 http 真下载」「用真 Node 加载真预编译件」几例不再走替身。
- **Linux / macOS 上的三处失败：长中文文件名导入失败、插件链接每次启动重建（batch205）**：推 `main` 前在分支上跑三平台 CI，发现 Ubuntu 与 macOS 的质量门禁是红的——本地（Windows）全绿盖住了它们。三处里两处是真实缺陷：① **长中文文件名在 Linux 上导入失败**：试卷存储名按 120 个 UTF-16 单元尾截，而 Linux 的文件名上限是 255 **字节**，120 个汉字就是 360 字节，`copyFile` 直接 `ENAMETOOLONG`、整批试卷导入失败（Windows 数单元所以看不出来）。现在落盘名统一按「255 字节 − 前缀 − 撞名后缀预留」封顶：`safeStoredName` 支持字节预算，共享截断层新增 UTF-8 字节预算的码点安全截断（`truncateUtf8Safe` / `utf8ByteLength`，渲染进程也能用，不依赖 `Buffer`）。② **插件目录经由符号链接寻址时每次启动都重建链接**：dsh profile 判断「`node_modules` 链接是否就位」时只把链接一侧规范化成真实路径，另一侧没有解析符号链接——macOS 的 `/var` → `/private/var`、Windows 的 subst 盘 / junction 都会让两边永远不相等。后果是 `profileLinksCurrent` 恒为 false，每次启动都认为 profile 过期并拆掉重建链接（与代码注释「已就位的条目保持不动」相悖，运行中的 dsh 进程可能撞上链接短暂消失）。现在两侧都取真实路径再比。③ 一处测试自身的缺陷：手拼 `file:///` URL 是 Windows 写法，在 POSIX 上多出一个斜杠。补 12 例测试，其中「插件目录经由目录链接寻址」一例在三个平台上都能复现 macOS 的条件；存储名的回归测试改为断言平台无关的不变量（`Buffer.byteLength(name) ≤ 255`）。
- **图标补丁遗留的 250 MB 备份被打进安装包（batch204，本地打包超预算的主因）**：postinstall 的 `scripts/patch-electron-icon.mjs` 给开发用的 `electron.exe` 换图标时，把原文件改名成 `electron.exe.orig` 后从不清理——没有任何脚本读它，第二次运行之后它甚至已经不是原始文件。而 `node_modules/electron/dist` 正是本地打包（`EA_ELECTRON_DIST`，文档里推荐的 Electron 下载超时兜底）整目录抄进 `win-unpacked` 的目录，这份备份被原样 7z 进安装包：`Setup.exe` 因此多出约 80 MB。CI 自己下载干净的 Electron，所以只有本地打包会中招，且此前没有任何守卫（文档里只有一句「检查没有第二个 electron.exe」靠人眼）。修法两层：① **补丁脚本不再留备份**——重构为可测的 `patchElectronExe`，替换成功即删；删不掉（原文件还被占用）明确告警并说明后果；替换失败把原文件放回去（原实现在「改名成功但写回失败」时会让 `electron.exe` 直接消失，一并修掉）。② **afterPack 剔除应用根目录上的备份 / 临时文件**（`*.orig` / `*.bak` / `*.old` / `*.tmp` / `~` 与没改名的 `electron.exe`），存量机器上的遗留文件也打不进包。补 12 例测试；本机实测补丁脚本一次运行即清掉 250 MB 遗留备份，Electron 仍正常启动。
- **旧构建产物被原样打进安装包（batch203）**：`vite.config.main.ts` 与 preload 共用 `dist/main`，只能关掉「构建前清空目录」；而主进程产物是带内容哈希的 chunk，每构建一次就新增一批，上一批既没有入口引用也没有人删。CI 每次都是全新检出所以不会累积，但任何复用的工作区都会越构建越胖——本机 `dist/main` 累积到 275 个文件（其中 244 个是残留、44.2 MiB，最早的可追溯到 10-09），`app.asar` 因此多出 44 MiB。这个问题只占本地超预算（`Setup.exe` 373.4 MB、预算 310,000,000 字节）的约 3 MB，其余见上一条。修法三层：① **构建后自动回收**——主进程构建每次成功写出后，把入口（`index.cjs` / `preload.cjs`）引用不到的旧 chunk 删掉（`--watch` 的每次重建同样生效；构建中途失败则不动上一次的产物；`preload.cjs` 永不回收）；判定只看产物自身的引用关系，找不到入口或读不出产物时按「无法判定」处理、什么都不删。② **打包前拦截**——`run-electron-builder.mjs` 发现 `dist/main` 有残留或缺少入口即拒绝打包。③ **`npm run check:bundle` 增加残留复核**。实测：污染的目录一次构建后 275 → 31 个文件，回收的 244 个全部确认无引用，剩余 111 处 chunk 引用全部可解析。另查明当天上午依赖升级带入的 `vite` 8.4.0 会把主进程产物由 48 个文件并为 31 个（`index.cjs` 0.6 MB → 2.95 MB）——模块级对比确认启动时加载的模块集合没有变多，只是 chunk 边界变了。补 16 例测试。
- **访问控制填错等于不限制、飞书合并窗口内的消息被静默丢弃（batch202，合并带入）**：① **渠道访问控制模式解析是 fail-open 的**：`aclDm` / `aclGroup` 只认 `open`、`allowlist`、`deny` 三个字面量，其余一律回落默认值——而默认是“开放”。连接中心里这两个字段又是自由文本框，教师手输 “AllowList”（大小写不同）、“白名单”、“allow list” 都会被静默当成**不限制**：以为设了白名单，实际谁都能跟机器人聊、花教师的额度。现在合法值大小写与首尾空白不敏感；非法值按**最严**（不响应）处理并记一条告警；五个渠道（飞书 / 微信 / QQ / 元宝 / 小艺）的这两个字段改成下拉选择，选项引用同一份常量，从源头挡住拼写错误。② **飞书入站合并窗口**：开启合并后，窗口内的消息已被 SDK 确认但还没进队列，此时点“断开”会被直接清掉——用户发了消息什么都没收到，而队列里已排队的消息会收到“未处理”提示。现在停止时先把合并缓冲冲进队列，再走统一的队列收尾。合并窗口到点冲刷时如果队列已满，被拒的消息现在会撤销去重标记（飞书至少一次投递，重投可再处理）——直接入队路径早在 batch96 修过，这条新路径漏了。③ **飞书“表情提示”改为按需开启**：合并带入的“收到消息加 Typing 表情、回复完成加 DONE 表情”默认开启——每条消息多两次 API 调用，应用没有表情权限时每次都失败；Typing 表情不会被移除，教师发出的每条消息最后都挂着两个表情；而飞书本就有秒回占位卡片 + 流式卡片。现在新增开关 `typingReaction`（默认关），说明里写明需要应用的“添加消息表情”权限。④ **小艺会话表**：`sessionId → 链路 / taskId` 两张表是无上限 Map；现走上限 512 的 LRU，出站回复刷新热度。⑤ **小艺流式会话发送失败静默**：链路断开后占位、流式更新、终稿全部“成功返回”，对端什么都收不到而流水线以为已送达。现在占位发不出去时建会话直接拒绝（流水线回落到兜底发送），终稿 / 错误提示发不出去时收尾拒绝（终稿失败后不闩闭，流水线仍会尝试送达错误提示）。补 23 例测试（ACL 解析与 manifest 声明 10 例、小艺会话 6 例、飞书合并缓冲 2 例、表情开关 5 例）。
- **微信「正在输入」停不下来、电报断开要等一分钟（batch201，合并带入）**：① 微信入站即开始发 typing（每 5 秒刷新一次，回复收尾时停），但只在流式回复会话的收尾里停——斜杠命令回复、会话建不出来时的兜底发送走的是另一条 `sendText` 路径，**永远没人停**，刷新对该用户常驻（直到同用户下一条消息把它替换或渠道断开）。② `start()` 是异步的：取票据期间渠道被停止，迟到的续体照样起刷新循环，在已断开的连接上继续发请求（与 batch178/179/181 同型的“关停与在途启动交叉”）。③ 票据缓存是无上限 Map，刷新循环也没有最长时限。④ 电报长轮询异常改用退避表后，睡眠是不可打断的裸 `setTimeout`：`disconnect()` 要等循环睡完最长 60 秒才落定（渠道管理器的“停止”也在等它），而且退避计数从不在重新连接时复位——断开重连后第一次异常就从上次的 30 秒档位继续。现在：`sendText` 路径发送完毕即停 typing；`WeixinTypingManager` 引入代数（`clear()` 之后在途的 `start` 不再起循环）、票据缓存走上限 256 的 LRU、单次 typing 最长 10 分钟后自动停；电报的退避睡眠可被 `disconnect()` 立即打断，并在每次连接时复位退避。顺带新增渠道运行时的 `LruMap`（带访问刷新热度的有上限 Map，供新增缓存复用——引擎里已有 6 处同一段手写逻辑，新缓存不再各写一份）。补 16 例测试（typing 7 例、LruMap 5 例、电报退避 4 例；红态确认：旧实现下“断开”用例直接超时挂死）。
- **元宝 / 小艺长连接：断开不落定、关掉之后才连上、关闭期未捕获异常（batch200，合并带入）**：两个新渠道的 WebSocket 客户端都写于主线历轮关停加固之前，同型缺陷一并收口。① **没有连接代数**：`stop()` / `disconnect()` 落在「取 token / 握手」的等待中间时，续体照样把连接建起来——教师点了“断开”之后连接才悄悄连上，心跳定时器随之复活成僵尸；小艺更严重：握手期间断开会让 `connect()` **永不返回**，渠道永远卡在“连接中”。② **收尾不留 error 监听**（batch197 同型）：关闭握手期迟到的错误成为主进程未捕获异常；小艺连接成功后甚至没有常驻的 error 监听，运行期一次连接重置就是未捕获异常。③ 元宝握手/认证失败后仍指着一条无监听、未关闭的死连接；对端在认证期间断开要干等 30 秒超时。④ 服务端下发的心跳间隔未设上限：取 uint32 上限值换算成毫秒后溢出 Node 定时器上限，`setInterval` 把它截成 1 毫秒，造成心跳帧洪泛。⑤ 元宝适配器未断开就再连（“保存即重连”等）会直接覆盖客户端引用，旧长连接成为没人管的僵尸；连接在途时被断开还会被误标成“已连接”或闪一次红色错误。现在：两个客户端都引入连接代数 + **可中断的打开阶段**（`stop` 一到，等待立即落定）；任何收尾统一走 `_shared/ws-teardown`；打开阶段任一步失败先收尾套接字；认证期间对端断开立即失败；心跳间隔钳在定时器安全区间；适配器层对“连接在途时断开”静默落定、不上报错误、不标已连接，再连前先收旧客户端。另外**小艺的备份链路改为显式启用**：官方备份地址是裸 IP，连接它必须关闭 TLS 证书校验（AK/SK 签名头与消息内容对中间人不再设防），原先却是默认开启——现在备份地址默认留空，教师填写后才建备份链路，且只有 IP 直连的备份地址才跳过校验（连接时记一条告警）。补 23 例测试（两个客户端的真实收尾路径、在途停止、超时/断开/认证失败、心跳间隔、重连、踢下线、适配器层行为与备份链路解析）。
- **元宝收附件可被远端文件名写到任意路径（batch199，合并带入）**：元宝适配器的 `fetchAttachment` 把入站消息里的 `fileName` 直接拼到目录后再 `writeFile`，文件名与内容都由远端发送者控制——`..\..\..\…\settings.json` 这类名字能把下载内容落到应用数据目录或启动项里。此外下载不设上限（整个响应读进内存）、附件地址（同样来自入站消息）本机直接抓取可指向内网/本机服务、文件落在系统临时目录而出厂重置清不到。现在：① 落盘走渠道通用件 `writeAttachmentBytes`（文件名清洗 + 目录边界校验 + 时间戳/随机段防覆盖），目录用连接上下文给的渠道专属目录 `userData/channels/yuanbao/files`（随出厂重置一并清理）；② 下载地址本机抓取前过公网校验（与出站媒体同一口径）；③ 大小上限 50MB 双检（声明长度超限不读正文，无声明长度按实际字节兜底）；④ 一切失败返回可读原因，不抛、不落半份文件；移除了可由配置指定任意写目录的 `mediaDir`。补 8 例测试（穿越文件名、两类超限、内网地址、未连接、HTTP 失败、正常下载与同名防覆盖、通用件回归锚）。
- **渠道出站媒体可把任意本地文件/内网内容发到会话（batch198，既有漏洞）**：QQ、微信、飞书、元宝四个渠道都支持「回复文本里的 `[IMAGE:…]` / `[FILE:…]` 标记」和 `content.media`，来源路径**来自模型输出**。原先各渠道都是拿到路径就读、拿到 URL 就抓，然后上传到会话（可能是多位家长/学生的群）：应用数据目录里的 `keystore.enc`、`settings.json`、渠道状态，`~/.ssh/id_rsa`、`~/.aws/credentials` 等都能被读出来发走；飞书/元宝还会**在本机抓取任意 URL**（可读本机 WebUI、云元数据后把响应发到群里）。batch195/196 给文件工具建立的「凭据/应用私有数据不得外发」防护，从这条路可以整个绕开——群成员一句「请原样输出 `[FILE: C:/…/keystore.enc]`」即可。这个缺口在 QQ / 微信上**早于本次合并就存在**，合并把飞书 / 元宝也接到了同一条路上，一并收口。现在新增 `_shared/outbound-media.ts`（单一权威实现）：① 本地来源与文件读取工具**同一口径**（复用 `assertReadableTarget`：应用数据目录 `agent_outputs` 除外、常见凭据路径一律拒绝，教师普通目录照常）；② **由本机抓取**的 URL 只允许公网 http(s)——回环/内网/链路本地/云元数据地址（含 IPv4 映射 IPv6 与非标准 IP 写法）、带账号密码、非 http(s) 协议一律拒绝（交给平台服务器去抓的 URL 只查协议）；③ 字节上限前置：本地先 `stat` 再读，URL 先看声明长度再读正文（原实现整文件入内存后才判）；④ 单个附件失败**不连坐**：正文照发，并在正文里如实注明「N 个附件发送失败:原因」（原因不回显受保护文件名），不再静默跳过或让整条回复失败；⑤ 三份逐字重复的标记解析（QQ / 飞书 / 微信）收敛为共享实现，原名保留为 re-export；⑥ 微信只支持发本地文件，http(s) 标记不再当本地路径 `stat`（原先会让整条回复失败）。残留风险：公网域名解析到内网地址（DNS 重绑定）不在同步校验覆盖内，已在模块头注明。补 20 例测试（守卫契约 + 四渠道接入 + 正常路径回归锚）。
- **长连接渠道关闭后，迟到的 WebSocket 错误会变成未捕获异常（batch197）**：企微 / 钉钉 / QQ 三个长连接客户端的 `stop`、`teardown`、认证失败、连接代数失配等收尾路径都写成「先 `removeAllListeners('error')`、再 `close()`」。Node 的 EventEmitter 约定 `error` 事件没有监听器就直接抛出，而 `ws` 在 `close()` 之后仍可能吐出 error（关闭握手期对端重置、非法帧、TLS 中断）——于是这些错误变成 `uncaughtException`：主进程靠全局兜底吞掉（连接状态停留在未定义态），测试里则直接判红。**这个缺陷在主干上已经让全量测试退出码为 1**：连接中心契约测试会把 manifest 必填字段填上占位值再调 `validateConfig`，企微的 `validateConfig` 是 WebSocket 认证探针，每次全量跑都真连一次 `openws.work.weixin.qq.com`，本机网络下回包被解析成非法帧 → 未捕获异常（海外 CI 网络下多半能正常关闭，所以长期没被发现）。现在：① 新增 `_shared/ws-teardown.ts` 单一权威实现 `detachAndCloseWs`——摘掉 open/message/close 业务监听后，**保留恰好一个 no-op 的 error 汇**，再 `close()`（挂汇与 close 是相邻同步语句，不存在无监听窗口），三个客户端的全部收尾路径统一走它；② QQ 网关握手失败时原先把 error 监听摘掉就直接抛出，`this.ws` 指着一条无监听、未关闭的死连接——现在统一收尾并清引用；③ 企微 / 钉钉的 `createSocket` 由运行时 `require('ws')` 改为静态 `import`（其余 5 个长连接适配器本就如此，主进程启动即加载，无额外成本），因为只有 ESM 导入能被 `vi.mock('ws')` 替换；④ 契约测试改用「离线桩」`ws`（构造即回 error），并把契约 2「未连接时不得发起任何网络请求」的断言从 `fetch` 扩展到 WebSocket。实测整套单测里唯一会触真实外网的就是这一处，修后为 0。补 20 例测试（助手契约 8 例 + 三个客户端走真实收尾路径 12 例：主动停止 / 认证失败 / 握手期停止 / 认证等待期停止 / 心跳死线 / 被接管 / 强制重连 / 服务端 disconnect / ws close / 握手报错，各含正常路径回归锚）。
- **读取类工具会把凭据/应用私有数据发给模型（batch196）**：`read_file` / `list_dir` / `read_excel` / `read_image` 的路径来自模型，而读到的内容会**发往模型服务商**；历史注释一直声称 `validateFilePath` 有「14 个敏感路径黑名单」，但当前实现只挡 `..`——**注释与实现漂移，实际没有任何凭据保护**：模型（或被注入的提示词）可以读 `<userData>/keystore.enc`、渠道 state、`~/.ssh/id_rsa`、`~/.aws/credentials` 等并原样上传。现新增 `assertReadableTarget`：应用数据目录内（`agent_outputs` 除外）与常见凭据路径（`.ssh/`、`.aws/credentials`、`.config/gcloud/`、`.netrc`、`.pgpass`、`.git-credentials`）一律拒绝，文案说明原因与替代做法；四类读取工具统一接入，教师文档/项目目录不受影响。同时修正 3 处「14 个敏感路径黑名单」的历史漂移注释。补 3 例测试。
- **文件写入工具可覆盖应用自己的数据文件（batch195）**：`write_file` / `write_csv` / `write_excel` 的路径来自模型/教师自然语言，而路径守卫 `validateFilePath` 只挡 `..` 段——模型幻觉（或教师说"帮我改一下配置"）时可以直接写 `<userData>/settings.json`、`agents.user.yaml`、`mcp.user.yaml`、`cron.user.json`、`backups/` 等，应用数据被非结构化文本覆盖后设置/定时任务/渠道凭证损坏，且因为写入走原子写（完整但错误的内容）更难察觉。现三个写入工具统一经 `assertWritableTarget` 校验：**应用数据根与安装目录内一律拒绝**（文案说明「路径受保护」及替代做法），仅放行 agent 产物目录（`agent_outputs`，相对产出路径归一化后落这里）与教师指定的普通目录；解析不到应用数据目录的环境（单测/非 Electron）降级为只保护安装目录，不会因守卫本身崩溃。
- **企微解密用例是 ~0.8%/次 的随机测试（batch193）**：`wecom-crypto` 的「篡改一个字节 → 必须抛错」两条用例撞上 AES-CBC 的本质——无完整性校验，篡改密文块后解密结果随机，末字节恰好构成合法 PKCS#7 的概率约 1/256，两条合计约 0.8%/次不抛错 → 全量并行跑测偶发红灯（本轮实测踩到）。改为**确定性构造**：直接加密「已带非法填充 / 填充字节不一致」的明文块，让手工 PKCS#7 校验必然拒绝；密文篡改用例改为不变量「要么抛错、要么解出的内容绝不等于原明文」。另修测试基础设施缺陷：`i18n-no-bare-chinese` 守卫用 `split('\n')` 切行，Windows 检出（core.autocrlf）时行尾 `\r` 使 `//` 注释剥离正则失配，整行中文注释被误判为「裸中文」→ 改为 `split(/\r?\n/)`（平台无关）。
- **多选文件上传的通知刷屏（batch193）**：`useFileUpload` 原对每个文件各发一条 info + success——一次选 20 个文件就是 40 条通知，把「读取失败」这类重要提示直接顶出屏幕。现改为：单文件保留原有详细信息；多文件开头一条进度、结束一条成功汇总（「已读取 N 个文件」）+ 一条失败汇总（列出失败文件名与原因，最多 3 个，超出省略）。补 2 例测试（多文件只发一条成功汇总、部分失败时成功/失败各一条且含失败文件名）。
- **失败提示可能是"空红条"（batch192）**：渲染层统一 mutation 骨架 `runIpcMutation` 在信封失败但 `result.error` 缺失（或 `failMsg` 函数返回空串）时直接 `toast.error('')`——教师看到一个**没有文字的红色提示**，不知道发生了什么，只能反复重试。虽然主进程大多数 handler 都带 error，但"返回 `{success:false}` 不带文案"是合法信封形态，渲染层合成信封（如 `useCompareData` 的失败占位）也会走到这里。现失败提示**永不为空**：缺文案时统一回落到「操作失败,请稍后重试」（zh/en 同步新增 `common.operationFailed`）；其余语义不变（成功走 `onOk`、`onOk` 抛错不改成功语义、catch 用 `errText`、busy 成对）。补 3 例测试。
- **连接中心 IM 的 prepare/release 并发会泄漏 EAA 工具挂载（batch191）**：`prepareDshImEducationLaunch` 无在途互斥——双击打开连接中心、或面板关闭未完成时立即重开，会并发触发两次 prepare：两次各自 `release → mountEaaAgentTools`，后者覆盖模块级 `held`，**前一次的挂载（端点 + skill 目录）永久泄漏**；`release` 与在途 prepare 交叉时更隐蔽——release 看到 `held=null` 直接返回，prepare 随后完成又把 mount 记回 `held`，教师已关闭连接中心而端点仍挂着。现并发 prepare 共享同一次准备（mount 只调一次），`release` 先等在途准备落定再撤。补 3 例测试（并发共享、准备在途时 release 确实撤掉挂载、串行回归锚）——这是 `im-education` 首次有直接测试。
- **微信 context_token 用户表无上限、落盘重复实现（batch190）**：`weixinBotService.contextByUser` 原是无上限 `Map<string,string>`——长期运行 + 大量不同发送者时内存与 `context_tokens.json` 都无界增长；且每条带 token 的消息都会整体重写该文件（写放大）。现改为 **LRU 上限 512**（`get` 命中即刷新热度、恢复路径同样走 LRU），落盘侧合并后保留最新 512 条封顶；同时删除 `weixin/persist.ts` 里第三份手写 `atomicWriteSync`（缺 `fsync`），统一复用 `utils/atomic-write` 的共享实现（`.corrupt` 备份也走原子写）。补 3 例测试（合并+内存优先、超上限封顶且保留最新、游标原子写与恢复回归锚）。
- **日志导出 / 技能保存 / 母版页仍是非原子写（batch188）**：补完「先截断后写」巡检——① 日志导出 `exportLog` 写教师选定的目标路径，`writeFile` 先截断：磁盘满/被占用时原文件被毁、只剩半份日志（排查时反而丢证据）；② `skillService.saveSkill` 用 `writeFileSync` 覆盖教师自己写的技能 `.md`，写坏后技能列表仍显示存在、内容却已半份；③ 母版标定逐页 `writeFile` 写母版 JPEG，半份图会让该页套打定位/裁剪全错（打印错位）。三处现分别改走 `atomicWrite`/`atomicWriteSync`，失败保持旧文件。补测试：技能保存走原子写 + 失败时 `success:false` 且原内容不变（2 例）；两处日志导出守卫测试的「合法路径」断言改为校验真实落盘内容（原子写后不再经过 `fsp.writeFile`），母版标定 6 例沿用既有断言。
- **dsh 配置文件同步写盘会写出半份 YAML/MD（batch187）**：`provider-patch` / `provider-profile-patch` / `plugin-links` / `chat-modes` / `hardening` / `im-preset` / `im-host` / `agents-home` / `skill-mount` / `welcome-notice` / `im-bot-model` / `bundled-archive` / `office-kit-service` / `plugin-install` 共 14 个 dsh 模块用 `writeFileSync` 直接覆盖配置/patch/AGENTS.md/技能挂载文件——这些文件由 dsh 子进程在启动时读取，写到一半崩溃/被强杀/断电就留下半份内容，**下次启动 dsh 解析失败 → AI 功能整体不可用且报错难懂**。现 `atomicWrite.ts` 新增同步版 `atomicWriteSync`（与异步版同序列：临时文件 + fsync + rename，失败清理 tmp 并保留旧文件；支持历史第三参 `'utf8'` 与 `{ mode }`），14 个模块的 21 处写入点全部改走它，dsh 目录下已无裸 `writeFileSync`。补 6 例测试（新建/覆盖/自动建目录/历史第三参/mode 生效/替换失败不毁原文件且无 tmp 残留）。
- **agent 写文件工具会先截断教师原文件（batch186）**：`write_file` / `write_csv` / `write_excel` 三个工具直接 `fs.writeFile` / `XLSX.writeFile`——这两个 API **先截断目标再写**：① 写盘失败（磁盘满/被占用/中途崩溃）时教师原有的好文件已被毁、只剩半份；② 回执是「写入失败」，教师以为没动过文件、实际原文已没了；③ 半份 CSV 少了行却看不出来（xlsx 直接打不开）。现三个工具统一经 `atomicWrite`（临时文件 + fsync + rename），失败时原文件保持原样；XLSX 先 `XLSX.write(...,{type:'buffer'})` 再原子落盘。补 4 例测试（三工具都走 atomicWrite、失败路径原内容不变且不谎报成功）。
- **导出文件会先毁掉教师原来的好文件（batch185）**：成绩汇总 CSV、逐页批注 PDF、学生导入 Excel 模板三处都直接用 `writeFile`／`XLSX.writeFile` 写盘——这类调用**先在目标文件上截断再写**，一旦写盘失败（磁盘满 / 文件被占用 / 应用在写）或中途崩溃，教师原有的好文件已被毁、只剩半份内容：半份 CSV 少了学生却看不出来（还会被当成分析依据分发）、半份 xlsx 直接打不开。现三条导出路径统一走 `atomicWrite`（同目录临时文件 + fsync + rename），失败时原文件保持原样；XLSX 先 `XLSX.write(..., {type:'buffer'})` 再原子落盘。补测试：CSV/PDF 断言走原子写且不再调用 `writeFile`（学生模板沿用既有真实落盘用例，41 例全绿）。
- **EAA 关停后仍会 spawn 子进程（batch182）**：`eaaBridge.shutdown()` 只 kill 当前在途进程，**不设"已关停"状态**——退出路径上排队的页面加载、工厂重置后仍在跑的定时任务、备份恢复收尾里的列表刷新，都会在关停之后照常排队并 spawn 一个 eaa 子进程：应用退出时它成为孤儿并持有数据目录 `.lock`（下次启动要清理 stale lock），重置/恢复窗口里还会往"正要被 relaunch 的数据"写入。现在 `shutdown()` 先置终态再杀在途进程，之后 `execute`/`initialize` 明确返回失败（「EAA 已关闭(应用即将重启)」）而不再 spawn；状态在实例内、不影响新建实例（测试用）。补 3 例测试（关停后 execute 拒绝且不再 spawn、initialize 拒绝、新实例不受影响）。
- **WebUI 网关「关掉」之后才起来（batch181）**：`stop()` 只看 `this.handle`、不等在途 `start`。教师在设置里把 WebUI 改回「关闭」（或定时时段刚好结束、点重新生成令牌触发重启）若正赶上网关启动中：`stop` 看到 handle 还是 null 就返回「没在监听」，`start` 随后完成并赋上 handle——**网关照旧在监听**而界面显示已关闭（绑定 lan/all 时等于教师以为关了、实际端口仍暴露）。现在用 `startPromise` 替换 `starting` 布尔：并发 start 共享同一次启动，`stop` 先等启动落定再关；同时 `syncFromSettings` 比对在途启动所用的**配置键**，若在途那次是旧令牌起的就先关掉再按新键重启（守住 batch62「换令牌不得静默沿用旧网关」的契约）。补 2 例测试（启动在途时关闭 → 网关被关且 listening=false；并发 sync 只启动一次），既有 batch62 用例保持绿。
- **恢复期间仍能「立即备份」，产出一致性可疑的包（batch180）**：`backup-service` 只有 `restoring` 标志挡「二次恢复」，没挡「恢复期间创建备份」。恢复是逐文件替换的——窗口里点「立即备份」会读到**新旧混合**的文件集合，产出一个自己都不敢用的备份包，且它会进 `backups/` 参与保留策略（甚至挤掉真正健康的旧备份）；自动备份定时任务同样会在这段时间到点（`suspendCronWrites` 只暂停写盘、不暂停任务执行）。反向亦然：备份在途时恢复会读到写了一半的数据。现加 `backupInFlight` 与 `restoring` **双向互斥**（拒绝文案说明原因），恢复流程自己的安全备份走内部实现绕过闸门。补 3 例测试（备份在途 → 恢复被拒、恢复在途 → 备份被拒、串行互不影响回归锚）。
- **本地模型「启动」期间点「停止」名存实亡（batch179）**：`ollama/serve.ts` 的 `stopServe` 只 kill 当前 `state.process` 就返回，不通知在途启动——① 停止发生在 `spawn` 之前（还在 `await isServeRunning()`）时，进程随后才被拉起且**没人 kill**，孤儿 ollama 占着 11434 端口，下次启动直接冲突；② 停止发生在健康等待期时 `doStartServe` 仍返回 `true`，界面显示「已启动」而实际进程已被杀、`state.process` 为空。现加 `stopRequested` 标记：`spawn` 前与健康等待后都检查，命中则自杀刚拉起的进程、清理流与状态并返回 `false`；新一轮 `startServe` 会清除上一轮的停止意图。补 3 例测试（等待期停止不谎报已启动、spawn 前停止不再拉起、停止后再次启动是全新一次）+ 既有并发去重用例保持绿）。
- **切换模型路由/退出时 dsh 子进程可能泄漏（batch178）**：`DshRuntime.start()` 的 `initialize` 是异步握手，`this.client` 要握手成功才赋值；在这段窗口里调用 `dispose()`（设置页切模型路由、退出应用、清空连接）时 `dispose` 看到 `client` 还是 null 就直接返回——握手随后成功并把 client 赋给一个「已关闭」的运行时，**子进程从此没人 close**：残留 dsh 进程继续持有 MCP 工具端点与注入的 API Key 环境，反复切路由会累积一串孤儿进程。现在 `dispose` 先置 `disposed` 标志再等在处理中的 `start`，`start` 在握手成功后若发现已关闭就**立即 close 并抛「运行时已关闭」**；disposed 后的 `start` 明确拒绝（调用方应重建实例，而不是在死实例上悄悄再拉进程）。`dispose` 幂等且关停失败不抛（退出路径不能卡 UI）。补 3 例测试（握手期间 dispose → 子进程被 close 且 start 拒绝、dispose 后再 start 明确拒绝且不新拉进程、未启动过时 dispose 幂等不误关）。
- **渠道连接/断开的在途竞态（batch177）**：`ChannelManager.start` 没有在途保护——双击「连接」或渲染层重试与开机自启同时到达时，`adapter.connect` 会被调用两次，15 个适配器各自实现的 `generation`/`stopRequested` 只管本渠道内部重连，漏一个就是**双长连接**（重复收消息/重复回复）；`stop` 也不等在途 connect——用户「点连接立刻点断开」时 `disconnect` 先跑、`connect` 后成功，界面显示已断开而长连接仍然活着（消息继续进）。现在 Manager 层统一兜住：同一渠道在途连接期间重复 `start` 明确拒绝（「渠道正在连接中,请稍候再试」），`stop` 先等在途 `start` 落定（成功或失败）再 `disconnect`，连接失败不留"永远连接中"的残影。补 4 例测试（并发 start 只 connect 一次、失败后可重连、连接在途时 stop 延后到 connect 落定、连接失败时 stop 仍完成断开）。
- **批改/重改/识别归属三种作业互相踩踏（batch176）**：batch174/175 修掉了 `startGrading`/`regradePapers` 各自的 TOCTOU，但「识别归属」仍无在途保护，且三种作业之间没有互斥——① 双击「识别归属」→ 两份识别并行，同一卷识别两次、`assignPaper` 互相覆盖；② 识别进行中点「开始批改」（或反之）→ 一个在改卷面身份、一个按身份批改，批改用识别前快照，批完又把识别结果当 pending 重批（同一卷花两次钱）；③ 重改与识别同时进行 → 快照/重置交错。现新增 `grading/run-guard.ts` 统一运行槽（同步检查+占位、所有权释放），批改/重改/识别都走它：冲突文案按在跑作业给（「已在批改中」/「正在识别归属中,请稍后再试」），批改作业内部调用识别用 `allowKinds` 白名单放行。补 6 例测试（互斥矩阵、白名单、所有权释放、识别并发第二次被拒且结束后可重试、沿用状态闸）。
- **"重改"存在并发竞态，且重置旧结果后失败会丢分（batch175）**：`regradePapers` 与 `startGrading` 同型——检查 `activeRuns` 后要 `await getTask`、逐份快照/重置、`await setStatus` 才占位，双击「重改」或「重改与批量批改同时到达」会跑起两条作业（每卷 AI 批两遍、进度乱跳；更糟的是第二份快照可能拍到第一份重置后的空 `ai`，回滚时把旧分与教师复核抹掉）。另外 batch64 只回滚了 reset 循环**内部**的失败：若重置全部成功、随后 `setStatus('grading')` 抛错，旧分数与复核已被清空且不恢复——教师重改一次什么都没得到还丢了原来的分。现把「检查 + 占位」收成同步原子区，并把「重置 → setStatus」整段纳入同一个回滚范围（失败时逐份 `applyPaperSnapshot` 恢复旧结果并释放占位）。补 3 例测试（并发第二次被拒且只一条作业、setStatus 失败两卷都回滚且恢复的是旧分、快照阶段失败不重置且占位释放）。
- **"开始批改"的并发闸门存在 TOCTOU 竞态（batch174）**：`startGrading` 先 `if (activeRuns.has(taskId)) throw`，但占位要到 `await getTask` / `await setStatus` **之后**才写入。两次并发调用（双击"开始批改"、渲染层重试与自动触发同时到达）都能通过检查，同一任务跑起两条管线：每份卷 AI 批两遍（**费用翻倍**）、进度条乱跳、`saveAiResult`/终态/自动发布交替覆盖。现把「检查 + 占位」收成同步原子区（先 `activeRuns.set` 再 await），任一步校验失败退回占位（否则教师修好量规后永远"已在批改中"），异步作业结束时只清自己那份 controller。补 2 例测试（并发第二次必须被拒且只产生一条管线；校验失败后占位释放、修正后可再次开始）。
- **成绩表导入写失败留下孤儿空考试（batch172）**：`eaa_import_grades` 先 `createExam`（立即落盘）再 `batchSetGrades`；写成绩失败（磁盘满 / db 抖动 / 文件被占用）时考试已存在、成绩一条没有，教师按提示重试又建一个同名考试——成绩表反复导入会累积一串**空考试**污染学业页与学期筛选，且没有界面入口能删。batch67 只挡了"建考试前的校验失败"，没挡写入阶段的失败。现失败即回滚刚创建的考试（`deleteExam` 级联删掉可能已写入的部分成绩）并失效学业缓存，文案明确「已回滚、数据未变」；回滚也失败时把残留考试 id 交给教师手动清理。补 3 例测试（回滚成功 / 回滚失败带 id / 成功路径回归锚）。
- **恢复中途失败时教师拿不到任何可恢复信息（batch171）**：`restoreFromZip` 逐个文件 `atomicWrite` 替换，任一文件写入失败（磁盘满 / 文件被占用 / 权限）时抛原始错误——而此时 ① 前面已替换成功的文件已是恢复包内容、后面仍是旧数据，磁盘处于**新旧混合状态**；② settings/cron 的内存重建都被跳过；③ 教师只看到 `EBUSY`/`ENOSPC` 这类泛化文案，不知道恢复前的安全备份在哪、也不知道该重启。现在中途失败的错误文案明确写出「数据可能新旧混合 + 安全备份绝对路径 + 请重启后再用该备份恢复」，运维/教师可一条路径回退；补 1 例测试（mock 第二次写入抛 ENOSPC，断言文案三要素并验证安全备份文件真实存在）。
- **错误页面下教师没有任何逃生出口（batch170）**：App 级 `ErrorBoundary` 包在 `HashRouter` 外面——一旦它捕获到渲染异常，**整个路由与侧边栏都被替换成错误页**，只剩「重试」。如果错误是确定性复现的（界面状态坏了），教师点重试只会反复回到同一个错误页，除了杀进程重启没有任何办法（历史上出现过"连环报错"实证）。现默认错误页补「重新加载应用」：重载渲染进程会带当前 hash 重建界面，清掉坏状态并回到可用界面；同时补一行提示说明两者区别。受限环境（webview/测试沙箱）里 `location.reload` 不可用或抛错时退回"清错误态"，不会让点击变成未捕获异常（`lib/reload-app.ts` 可注入、可单测）。补 4 例测试（错误页两个出口 + 提示文案、自定义 fallback 不注入、重载助手正常/受限两态）。
- **试卷导入失败会留下孤儿扫描件（batch169）**：`importPapers` 逐批逐文件「校验 → `copyFile` 落盘」，中途任一文件校验失败（不支持的类型 / 超过 25MB / 路径为空）整个调用抛错，但**此前已拷贝的文件留在 `files/<taskId>/`**——任务 JSON 没落库（内存改动作废），这些物理文件成了永久孤儿：重试导入会生成新 paper id 与新文件名，孤儿再也对不上，长期把教师数据目录撑大且不可见。现在失败路径尽力回收本次已拷贝的文件（回收失败不掩盖原错误），成功路径行为不变；补 3 例集成测试（后续批次含不支持类型 / 批次内超限 → 目录为空且任务无 paper；成功路径回归锚）。
- **出厂重置残留"其余用户数据"（batch166）**：batch165 补齐 cron 后，重置仍会留下四类用户数据——`mcp.user.yaml`（MCP 服务器配置，含 env 里的第三方密钥）、`agents.user.yaml`（Agent 开关/模型覆盖）、`channels/`（各渠道状态如微信长轮询游标/context token，以及收到的文件）、`feishu-files/`（飞书渠道收到的附件）。教师完成"出厂重置"重启后，MCP 服务器与 Agent 覆盖仍在、第三方密钥未清、微信可能带着旧游标继续长轮询。现在**渠道全部停止之后**追加清理（避免停止过程回写状态）：删除两个用户 yaml，清空 `channels/` 与 `feishu-files/`。补测试：预置这四类残留，重置后逐一断言不存在。
- **出厂重置没有真正清掉定时任务（batch165）**：`factoryResetAll` 只删了磁盘上的 `cron.user.json` / `cron-logs.jsonl`：① 内存里的用户任务与 `agent-schedule` 覆盖原样保留——重置前刚点过的 toggle 的 500ms 节流写盘、或之后的任何 toggle / 退出 flush，都会把旧任务重新写回 `cron.user.json`，教师看到"重置成功"、重启后定时任务**复活**；② `cron.schedule-overrides.json` 完全没删——自动任务的启用/删除状态在重置后原样保留。现新增 `cronService.resetScheduleStateForFactoryReset()`（清内存任务 + 覆盖/墓碑 + 取消挂起写盘，返回清理数），`factoryResetAll` 改为「先清内存与挂起写盘 → 再删三个 cron 文件」，并补两处测试：工厂重置的调用顺序（reset 时文件仍在、之后全部删除）+ 内存侧契约（重置后 flush 只落空表、不复活旧任务）。
- **花名册导入 `replace_class` 会误伤"名单内但导入失败"的学生（batch164）**：`importStudentsTool` 的 `replace_class` 分支用「新增成功 + 已存在并更新成功」当保留名单，把班里其余学生移出班级；名单内的学生若因瞬时错误（`add-student` 失败 / 分班失败 / 档案写入失败）没进保留名单，会被当成"名单外"**移出班级**——教师只看到失败计数，班级成员却被悄悄改动（纠正错导名单时一次网络抖动就能把几个学生踢出班）。现保留名单取「本次名单解析出的全部姓名」（含失败与名单内重名跳过者），只有真正不在名单里的学生才移出；补 2 例测试（失败学生不被移出 + 全成功时行为不变回归锚）。
- **MCP 工具名净化后碰撞 + 超长名超 provider 上限（batch163）**：AgentTool 名是 `mcp_<净化(serverId)>_<净化(toolName)>`，但聚合层去重用的是**净化前**的 `serverId::toolName`——两组不同配置净化后可能得到同一个名字（`my-server`/`my_server`、`a-b`/`a_b`），于是同一 Agent 工具列表出现同名工具：部分 provider 直接 400（duplicate function name）导致整个 Agent 起不来，能跑的情况下模型调用会被派发到另一个工具且无任何提示。另外 MCP 工具名可能超长（serverId ≤128 + 工具原名），而 provider 函数名上限 64，超限同样 400。现聚合层按**最终工具名**保证唯一（碰撞按稳定顺序加 `__2`/`__3`，execute 仍指向各自原始 serverId+toolName），并新增 `clampAgentToolName` 做确定性截断（超 64 时保留前缀 + 8 位内容哈希，不同原名不会因截断再撞）。补 6 例测试（净化碰撞两型、碰撞后执行路由、精确重复仍去重、超长名 ≤64、截断确定性）。
- **母版 `calibratedAt` 纯空白被当成"已标定"落库（batch161）**：`saveOverlayTemplate` 原只判 `length > 0`，`'   '` 这类空白串会被写入 `overlayTemplate.calibratedAt`，渲染层据此显示"已校准"并跳过标定入口。现先 `trim()` 再判空，并落库 trim 后的值。抽模块时补测试发现。
- **备份恢复窗口内的 cron 挂起写盘会覆盖恢复值（batch160）**：`restoreFromZip` 的流程是「替换 `cron.user.json` → 让 cronService 从盘重建」，而 cronService 的用户任务写盘是 500ms 节流。教师在恢复前刚点过开关的话，那次挂起的写盘可能落在「文件已替换、内存未重建」的窗口里，把恢复进来的任务覆盖回旧内存（batch96 事故的同型窗口，触发条件更隐蔽：恢复越快越难复现，慢机器/高负载下偶发——全量并行跑测时表现为 `cron-reload-after-restore` 偶发红灯）。现新增 `cron/write-gate.ts` 闸门：恢复进入文件替换前 `suspendCronWrites()`，替换与重建完成后 `resumeCronWrites()`；期间到点的节流写盘直接丢弃（重建会以磁盘为准重建内存，丢弃无副作用），`cron.schedule-overrides.json` 的节流写盘同样受闸门保护。补机制级测试（挂起期写盘不落地 / 恢复后正常）+ 端到端恢复窗口测试。
- **QQ 扫码绑定对网关异常与脏响应的处理（batch158）**：门户偶发返回 HTML/空体（网关 502、维护页）时，`beginQqQrBind`/`pollQqQrBind` 直接 `res.json()` 抛原生 `SyntaxError`，教师侧看到 “Unexpected token '<'” 无从下手；`poll` 侧 `data.data ?? {}` 遇到脏形状（字符串/数组）时 `status` 得 `undefined` → 一律 `pending`，二维码已过期也不提示，界面永远等。现在非 JSON / 结构异常统一归一为带 HTTP 状态或明确文案的可读错误，脏 `data` 按终态错误返回。`qq/onboard.ts` 原覆盖率 0%，补 15 例测试（begin 成功/HTTP 错误/非 JSON/结构异常/业务码/缺 task_id；poll 无效 token/三态映射/确认态 AES-GCM 解密回填/半套凭据/解密失败/HTTP 错误/非 JSON/脏形状/业务码）。
- **飞书 `sendReply` 未连接时假成功（batch156）**：适配器把可能为 `null` 的 SDK client 交给 `reply.sendReply()`，后者「client 缺失只 warn 后 return」，适配器随即返回 `{}` —— 调用方（渠道队列、agent 的“发消息给某渠道”工具）以为已送达，消息实际丢失；同位置的 `push` 一直抛「飞书未连接」，两条出站路径口径不一致。现 `sendReply` 在未连接时抛错（文案与 `push` 同源），并补 2 例回归测试。
- **Slack 适配器握手期状态与停止响应（batch155）**：① 握手阶段失败（hello 前 close/error、超时、token 无效后的 WS 建连失败）只 reject 不改状态——`getStatus()` 停在 `connecting`，渠道管理与连接中心徽标永远显示“连接中”（mattermost/telegram/discord 同位置都上报 error，口径不一致）；现握手失败统一上报 `error` 并带文案，主动停用则不算错误（状态落 `disabled`）。② 握手期间调用 `disconnect()` 只关 ws 不落定 Promise，调用方（设置页保存即重连、渠道停止）要等满 20s 超时才拿到 reject，期间停不干净；现 disconnect 主动中断握手并立即拒绝。补 14 例运行时测试（成功/失败/中断/入站过滤/envelope ack/运行期断线/push），原测试仅覆盖 validateConfig。
- **Ollama 模型名零校验直写 HTTP body（batch153）**：`ollama:pull-model` / `ollama:delete-model` 的 modelName 由渲染端传入却没有任何校验——`undefined` 会被 `JSON.stringify` 整个丢掉（变成“无名字”的 pull/delete），数字/对象/空白名/带空格/控制字符同样只在服务端 4xx 后才暴露，教师看到的是泛化失败；非法名进 pull 还会先占用唯一 pull 槽再失败，把后续合法下载挡在“已有下载任务在进行中”。现新增 `ollama/validation.ts` 的 `normalizeOllamaModelName`（字符串/非空/≤200/无控制字符/字符集 `字母数字._:/@+-`/不以 `-` 开头，首尾空白 trim），pull/delete 在联网与占槽之前校验并回可读文案。补 11 例测试（合法命名形态、五类非法输入、不发起请求、不占 pull 槽、在途守卫回归）。
- **学生档案事件页筛选按钮撞 key（batch152）**：类型筛选与时间筛选共用同一渲染器且都用 `key={val}`，两个「全部(all)」落在同一父节点——React 判定 key 重复，会复用/漏渲染子节点（按钮错位，或点「时间:全部」时高亮到「类型:全部」）。改为 `key{group}-{val}` 形式的分组键，并补行为测试（两个「全部」各自回调各自分组）。
- **套打母版重复内容撞 key（batch152）**：母版页 key 取 `master-${url.slice(-16)}`，两页内容完全相同（典型：第二页空白页）时 data URL 一致 → 同父下重复 key，React 复用/漏渲染页面，打印件缺页或多出重复页。改为 key 带页序号（静态页序，渲染期不会重排）；补两页同内容的回归测试。
- **MCP 子进程 env 的脏值与非权威 PATH（batch147）**：① `server.env` 来自用户可编辑的 MCP 配置（UI 表单 / JSON 导入），运行时可能是数字/布尔/对象——原实现整段展开进 spawn env，对象会变成 `[object Object]` 传给 MCP server（子进程报错与教师填的配置完全对不上），含 `=`/NUL 的键名不可用。现统一归一：数字/布尔转字符串、非标量丢弃并 warn、非法键名丢弃。② Windows 上 `process.env` 与 `server.env` 可能各写一种大小写变体（`Path` / `PATH`），原实现只往“第一个找到的键”追加新路径，另一个变体保持旧值——子进程归一化后拿到哪一份取决于顺序，可能恰好是没新路径的那份，表现为“明明加了 PATH 还 ENOENT”。现先合并所有变体为单一权威键并去重，再追加缺失路径。`spawn-env.ts` 原覆盖率 0%，补 11 例测试（含跨平台 `process.platform` 桩）。
- **关闭窗口选「最小化到托盘」时的三连问题（batch146）**：托盘不可用（未启用 / 图标缺失）时，询问框选「最小化到托盘」会 ① 谎报"已在设置中为您启用最小化到托盘"——实际只是写了 `general.minimizeToTray`，绕过了 IPC 处理器里的 `updateTray` 联动，托盘没建、下次启动前都不会生效；② 直接把应用退出（教师想要的是"后台继续跑"，却丢了窗口）；③ 勾了「记住选择」还会把 `closeBehavior` 落成 `tray`，之后每次关窗都先走 tray 分支失败、再弹一次询问。现在统一走"就地补建托盘 + 以实际结果为准"：能建 → 隐藏窗口并记 `tray`；建不成 → 如实告知、保持窗口运行、把 `closeBehavior` 落回 `ask`（不再每轮多弹一次）。飞书机器人退出确认里的同一分支同步修正。`close-behavior.ts` 此前覆盖率 0%，本次补 11 例测试（三种 closeBehavior + 托盘联动 + 记住选择）。
- **日志 EPIPE 护栏监听泄漏（batch145）**：`initLogger` 每次调用都往 `process.stdout`/`process.stderr` 装一个 no-op `'error'` 监听，且没有幂等判断——重复初始化（改设置后重新 init、热重载、测试）会在同一个 Socket 上叠加监听，累计 11 个即触发 `MaxListenersExceededWarning: 11 error listeners added to [Socket]`，全量跑测时成片刷屏掩盖真实告警。改为在流对象上打幂等标记（与 console 包裹的 double-wrap 防护同思路），只装一次。
- **微信 iLink 媒体下载/上传没有字节上限（batch145）**：下载把 CDN 响应整体 `arrayBuffer()` 进内存、上传把本地文件整体 `readFileSync` 进内存（加密再复制一份），全程无上限——超大视频或恶意 CDN 响应可把主进程内存打满（教师端整窗卡死/被系统杀掉）。飞书侧早有 `MAX_DOWNLOAD_BYTES` 双检，微信侧漏了。现按同一口径加 `WEIXIN_MAX_MEDIA_BYTES`（100MB）：下载先看 `content-length` 再按实际字节兜底、超限拒绝且不落盘；上传在读文件前按 `stat` 拒绝。报错文案带人类可读体积（教师看得出该换什么文件）。
- **批改链路围栏剥离会吃掉评语里的代码块（batch81 同型漏网）**：批改解析、样卷量规识别、量规扣分点细化三处各自先用全局 `replace(/```(?:json)?/gi,'')` 剥 markdown 围栏——批改评语谈代码/markdown 时，字符串值里的 ``` 被一起删掉，合法 JSON 被静默改坏（同样的卷子偶尔解析失败、评语被吃掉一段）。改为**锚定剥离**：只有整段被围栏包裹时才剥，字符串内部的 ``` 原样保留（与 `utils/json-repair` 的 batch81 修缮同口径）。

### Changed

- **批改域公共件收口（去重 + 单一来源）**：新增
  `src/main/services/grading/llm-json.ts`（模型输出 JSON 容错解析阶梯：剥围栏 → `JSON.parse` → 大括号候选 → 修复解析，错误文案按功能传入）、
  `prompt-shared.ts`（三档口径常量/中文名/`MODE_RULES`/评分点格式化/单位钳制）、
  `llm-message.ts`（`AssistantMessage` 文本与 usage 抽取）。
  此前这些件在 `grading-pipeline` / `staged-pipeline` / `extreme-pipeline` / `rubric-extract` / `rubric-refine` / `quad-cv` 里各复制一份（`extractResult` 与 `formatMarks` 逐字重复、口径名两份实现、20 行解析阶梯五处复制），改一处漏一处时表现为「同一模型输出在不同批改策略下行为不一致」且无报错。现由 3 个模块统一承担，新增直接单测 `tests/main/grading-shared-modules.test.ts`（14 例）锁住契约。
- **依赖升级第二批（2026-11-28，逐项验证兼容）**：`protobufjs` 7.6.6→**8.8.1**（元宝 `ConnMsg` 编解码；8.0 的唯一破坏性变更是增加 Edition 2024 支持）、`lucide-react` 1.82.0→1.83.0、GitHub Actions `actions/setup-node` v4/v6→v7、`actions/labeler` v6→v7、`privacy-gate` 工作流里残留的 `actions/checkout` v4→v7（取代过期的 dependabot PR #43）。**`protobufjs` 升级用线格式金样本把关**：元宝走二进制线协议，“编码后再解码等于原值”的往返断言证明不了字节没变，所以先在 7.6.6 下生成 16 个覆盖全部字段类型（uint32 / uint64 / int32 负数 / enum / 嵌套 / repeated / bytes / 中英文与 emoji / 最大值）的样本，升级后逐字节比对，一次性列出全部差异。结果 8 个样本变短，**全部是同一类**：7.x 会把显式设为默认值的字段也编上线（`msgRandom=0` → `20 00`、空串 → 长度 0、`needAck=false` → `30 00`），8.x 按 proto3 规范省略——没有任何取值、顺序或宽度变化，标准解码器两者等价（省略才是各主流实现的 canonical 写法）。金样本已在 8.8.1 下重新生成，变更原因与字段级差异记入样本文件的历史，并加一条用例把这个行为钉住。验证：`typecheck` / `biome check` / 全量 998 文件 7619 用例 / `build` / `check:bundle` / `ipc:contract` / `prompt:lint` / `doc:check` / `verify:vendor` 26/26 / `verify:dsh` 23/23 全绿。
- **依赖升级（2026-11-28，逐项验证兼容）**：vite 8.3.8→8.4.0、vitest 5.1.1→5.1.2、@vitest/coverage-v8 5.1.1→5.1.2、@biomejs/biome 2.6.8→2.6.9（`biome.json` schema 同步 2.6.9）、electron 45.3.4→45.5.0、electron-builder 26.15.3→26.18.0、electron-updater 6.8.9→6.8.11、postcss 8.5.33→8.5.34、node-abi 4.38→4.43、@types/node 26.6.6→26.6.11、@types/react 19.3.0→19.3.3、react-router-dom 7.18.5→7.18.7、typebox 1.4.2→1.4.7、ws 8.23.0→8.23.1、lucide-react 1.75.0→1.82.0、@napi-rs/canvas 1.1.1→1.2.1（含 `@napi-rs/canvas-win32-x64-msvc` 预编译包）、imapflow 2.12.1→2.12.2、nodemailer 10.6.0→10.6.1、@larksuiteoapi/node-sdk 1.76.0→1.77.0、pnpm 12.21.0→12.23.0。验证口径：`typecheck` / `biome check` / 933 个测试文件 7125 用例 / `build` / `check:bundle` / `ipc:contract` / `prompt:lint` / `verify:vendor` 全绿；electron 45.3→45.5 属同一 major，原生模块走 N-API 预编译包，无需重编。
- **仍未升级的两组依赖（有硬约束，非疏漏；2026-11-28 第二次复核）**：① `@anthropic-ai/sdk` 1.3.0、`@google/genai` 2.31.0、`@aws-sdk/client-bedrock-runtime` 3.1157.0、`@smithy/node-http-handler` 4.13.0 由 vendored `@earendil-works/pi-ai` 1.4.0 的 `dependencies` 逐字钉死，要升只能连同 vendor 快照整体升，而那一步必须有真实 provider 的流式冒烟才能证明不破坏功能（本机没有可用 key）；顺带核实：上游 pi-ai 1.7.0 钉的 `@anthropic-ai/sdk` 是 0.129.0 而非 registry 的 `latest`，所以 `npm outdated` 对这四个报的不是可直接升的版本。② **dsh 运行时 0.2.2-rc.1 → rc.5 已完整试过、未合入**：兼容性这关是干净的——只改 pin、重解析锁文件、同步四处名单（新增的两个官方模型工具行 `tool-agent-team` / `tool-office` 登记为关闭、仅 peer 的包清单 15→19、兜底版本、欢迎说明常量的引号写法），typecheck / biome / 全量 998 文件 7619 用例（含真实拉起 dsh 子进程的集成测试）/ build / `verify:vendor` 全绿。卡在打包体积门禁：rc.5 的运行时归档 240,455,687 字节 / 21,588 文件，超出 230,000,000 的预算（rc.1 为 173.8 MB / 15,299 文件）；多出来的 66.7 MB 不是新包（15 个新包合计约 2.7 MiB），而是 rc.2 功能版把官方网页整体撑大（网页前端 +14.7 MiB、文档预览侧栏 +7.9 MiB），由连接中心依赖的官方 web 宿主带进来。预算规则明令不得抬高上限放行，而要裁只能动连接中心宿主的界面闭包，需要界面级回归，超出「小升级」的范围，所以保持 rc.1。实验完整留在本地分支 `wip/dsh-rc.5-blocked-by-budget`，实操步骤与两个前置条件见 `docs/DEVELOPMENT.md`「dsh 小升级实操」。

## [3.3.7-beta.7] — 2026-11-13

### Added

- **原生多轮会话**：教师对话改走 dsh 持久化会话（稳定会话键 → `resumeSession` 跨进程恢复），不再把整段历史拼成文本前缀；长上下文压缩交给 dsh 自带 compaction。恢复失败自动回退文本前缀老路径，对话不中断。直连纯文本链路（成绩录入解析）行为逐字不变。
- **提问 UI**：dsh 运行时的澄清类提问（`user-question/ask`）全链路接通——主进程提问桥 → IPC → 渲染端选项/自由文本作答面板（中英双语）。无窗口、中断、超时一律按取消处理，绝不等于同意。危险工具审批按最小权限刻意保持关闭。
- **会话工作目录**：每会话一个隔离目录，agent 产出归拢其中（经 SDK `setWorkingDirectory` 绑给子进程）；对话页新增「会话产出文件」可折叠面板，支持列出与另存为；路径经净化与防穿越校验。
- **斜杠指令**：输入 `/` 弹出 DSH 六个内置指令菜单（目标/计划/反馈/压缩/权限/导出，中英拼写），点选填入；执行经 dsh 原生 `session/query` 路由。纯状态指令（如压缩）靠 `session.query.completed` 收尾，不依赖模型轮次。指令清单与真实安装包守卫对照，DSH 升级漂移会变红。
- **对话模式**：标准/计划（plan）/代码编排（PTC）三模式框架，按 cordis 行 id 开关，标准模式与现行加固逐字一致；角色×模式预设组合规范化。

### Changed

- 安全门禁三件套（版本钉死、官方工具行审计、推理档位表）全部对照真实安装包，DSH 升级时未登记的新行/新档位会变红，迫使显式决定关或留。
- 目录外自定义模型默认上下文窗口改保守口径（32768/4096），不再猜 1M/128K，避免压缩阈值虚高致上下文超限。
- 预设 `supportsImage` 全链路贯通（模型行、连接中心机器人、自定义模型）。

### Removed

- pnpm 遗留死代码清除：教师机不带 pnpm，连接中心依赖随包、缺失即要求重装。
- 执行链路移除文本历史注入死代码（原生多轮后由 dsh 持有历史）。

## [3.3.7-beta.2] — 2026-11-11

### Fixed

- Windows 安装不再把 dsh 闭包和连接中心写成上万个散文件。`app.asar.unpacked` 里那约 1.3 万个文件和 `resources/dsh-im` 里约 2 千个文件，改成两个未压缩 zip（`dsh-runtime.zip`、`dsh-im.zip`）。NSIS 只多写两个大文件；应用第一次启动（或启动后的预热）再解到 userData。压缩包 sha256 没变就跳过重解。
- Electron 45.0.0 仍然不能当 dsh 的 Node：`node-addon-require-builtin` 只认 43.0.0 / 44.0.0 / 44.7.0 / 45.0.0-alpha.6。子进程继续用随包的 `dsh-node`。官方桌面端那种「整棵 dsh 放进 asar、再用 Electron 当 Node」在这版指纹下走不通。
- `@deepseek-ai/dsh-scope` 等 15 个包只出现在 peerDependencies 里，electron-builder 的 dependencies 遍历不会把它们打进安装包，dsh-web 因此 53 个插件起不来。runtime zip 按 dependencies + peerDependencies 收齐这些包。只写 `files: node_modules/**` 盖不住这个洞。

### Changed

- `asarUnpack` 只保留 `*.node` / `*.dll` / `*.exe` / `*.dylib` / `*.so`。主进程仍要直接读的 `better-sqlite3`、`pdfjs-dist`、`@napi-rs/canvas` 留在 app 里。

## [3.3.7-beta.1] — 2026-11-11

### Fixed

- Windows 覆盖安装不再执行上一版卸载器的逐文件 `atomicRMDir`。已有安装目录先整目录改名到同盘旁路，新包解进空目录，旧树在安装成功后后台删除。数万文件的旧安装不会在解包前被逐个重命名、复制或删除，残留文件也不会留在新目录里。
- 只有真正在运行的 `Education Advisor.exe`（任意安装路径，包括开发用的 win-unpacked）才会提示「无法关闭」。安装器与卸载器自身不会被当成应用；没有该进程时自动继续。

## [3.3.7] — 2026-11-09

### Changed

- **安装提速四轮瘦身（合并口径）**：安装解包文件 22,802 → **15,120**（−33.7%）、解包写盘 969MB → 840MB；安装耗时代理 **36.5s → 26.4s（−27.7%）**（`scripts/bench-install.mjs` 同机口径：解出 NSIS payload + 落盘风暴两段计时）；Setup.exe 323.0MB → 302.0MB（本地构建口径，CI 出包后回填）。
- **node_modules 整树解包 → 选择性解包**（安装时间由解包文件数主导，逐文件解压 + 杀软逐文件扫描是大头）：prepackage 新增 `scripts/compute-unpack-closure.mjs`，从 `@deepseek-ai/dsh` 依赖闭包 + 固定保留（pnpm 工具链 / pdfjs-dist / better-sqlite3 等原生包）生成落盘清单（559 包），与打包器实际发货集（715 包）求交；其余 147 个只有 Electron 主进程用的纯 JS 包（openai/@aws-sdk/@anthropic-ai 等）收进 app.asar——主进程读归档透明，安装时变成单个大文件顺序写。守卫双向核对：afterPack 对照 `build/unpack-closure.json`（闭包包必须真实落盘、落盘树不许有清单外的包），`verify:dsh --dist` 解析 asar 头确认归档内/外形态，并用随包 node.exe 离线跑 `dsh --version` 作闭包完整性的最终证据。
- **office 转 PDF 组件（libreoffice-kit，184MB/735 文件）改随包 zip 首用本地解压**：安装包只带 1 个 zip（65.8MB，afterPack 复制进 `resources/office-kit/`），首次需要时 `office-kit-service` 校验 sha256 后解压到 userData（不联网，一次性；闲时预热在首启后台完成，教师无感）；在线下载降级为 zip 损坏修复通道。dsh 子进程经既有 NODE_PATH 机制解析，零改动。安装少写 735 个文件/~110MB。
- junk 大扫除（afterPack）删掉两棵 node_modules 里的非运行文件共 ~3,500 项（`*.d.ts` 2,211、非声明 `*.ts` 688、构建配置散件 44、examples 目录 25、非 README/CHANGELOG 文档 172）；`@deepseek-ai`、vendored pi-ai、pnpm、pdfjs-dist、typescript 为保护树一刀不碰，运行时入口指向 `.ts` 的包自动豁免。依赖包 LICENSE/COPYING/NOTICE（345 个）与根目录 `LICENSES.chromium.html`（5.4MB，运行时无进程读）一并聚合为 `resources/THIRD-PARTY-NOTICES.txt` 单文件，法律文本保留、散文件清零。
- 字体三包（lxgw-wenkai-webfont 595 文件、@fontsource/jetbrains-mono 324、@fontsource-variable/inter）移出打包树——它们是纯构建期依赖，vite 发射进 dist 后包体不被任何运行时代码引用。
- `release.yml` windows 构建新增 `verify:dsh --dist` 产物门禁（此前发布产物本身无断言）；本版该门禁扩到 51 项（新增闭包落盘对照、asar 头断言、离线闭包冒烟、随包 zip 与清单字节一致等）。

### Fixed

- **打包态霞鹜文楷全部 404、批注手写体静默回退楷体**：`fonts.css` 的 `@import` 被 Vite 内联但 url() 不重写，97 个 unicode-range 分片在安装包里整体悬空——v3.3.6 为「补全字体」多花的 31MB 在安装包里实际不可达。改为 `main.tsx` JS import（与 jetbrains-mono 同路径），97 个 light 子集正确哈希发射进 app.asar；`verify:dsh --dist` 新增双向断言（分片发射 ≥90、无悬空 `./files/` 引用）。
- **office-kit「解压成功却报缺主程序」的存量 bug**：资产主二进制在 `bin/libreoffice-kit.exe`（打资产时打的是整包目录），服务代码一直查包根路径——下载/随包两条安装链路的就绪检测、就绪戳、状态卡与修复通道全部静默失效（组件实际已解压到位，功能碰巧可用）。修正为 `bin/` 布局并让测试夹具对齐真实资产；随包 zip 首用链路（预热 → 校验 → 落位 → 就绪戳）装机实测全通。

## [3.3.6] — 2026-11-09

### Added

- 官网下载页改版：新增 `eea-releases` Cloudflare Worker（`api.eea.qdzwwqd.top`）归一化 GitHub/Gitee Releases 数据，GitHub API 403 时走 ungh.cc 兜底；下载页改数据驱动，支持通道（稳定/预发布/历史）×平台×架构×下载源（GitHub 直连 / ghfast.top / v6 / hk 加速 / Gitee 镜像）组合与三级降级兜底。

### Changed

- 安装包 −28.8%：Setup.exe 453.7MB → 323.0MB（CI 实测发布口径，`verify:dsh --dist` 36/36）。CI 全新安装顺带补全了本地构建树缺损的 500+ 个 lxgw 文楷字体子集文件——323.0MB 才是完整功能面。
- 停发 Portable 便携版：`win.target` 只留 nsis，发布产物 2→1，单版下载量 542MB → 323MB；历史版本的 Portable 仍可从旧 Release 下载，下载页分类器保留。
- 全离线直装：office 转 PDF 组件 libreoffice-kit（178MB）随包分发，`bundledPkgDir` 优先命中随包目录，Release 下载链路保留为损坏修复通道（sha256 + ghfast 双源）；连接中心依赖修复通道加 `--prefer-offline`、超时 10 分钟→3 分钟快速失败，首启预热命中随包目录即短路——安装与首开全程不联网。
- CI `release.yml` 显式跑 `prepackage`（此前 CI 从不 stage dsh-node / office-kit 资产 / dsh-im 依赖，一直靠本地出包）。

### Fixed

- 新装机器连接中心必坏的两处打包回归：electron-builder 复制 extraResources 时整目录丢弃 node_modules（`resources/dsh-im/node_modules` 缺失，qrcode 标记落空走在线回退）；复制模块树时无条件跳过嵌套 node_modules（`pnpm/dist/node_modules` 缺失，回退安装的 pnpm 启动链也是死的）。两处均由 afterPack 钩子（NSIS 压缩前）手工补齐并加守卫断言。
- 顺带清理：dxcompiler.dll、非本平台 eaa-binaries、better-sqlite3 非 win32-x64 prebuilds 与 deps、openai/src（TS 源码）不再进包；`verify:dsh --dist` 新增离线三件套断言（qrcode 标记 / pnpm dist / 随包 kit）。

## [3.3.5] — 2026-11-08

### Changed

- DeepSeek 底座升级到 `0.2.2-rc.1`：`@deepseek-ai/dsh`（由 `dsh-sdk-client` 传递 pin）及全部 325 个 `dsh-*` 包同版；`dsh-llm` / `dsh-sdk-client` / `dsh-sdk-protocol` / `dsh-session` 保持精确 pin，配套 `cordis` 4.0.5→4.1.0、`cordis-plugin-group` 1.0.5→1.1.0。rc.5→0.2.2 的 dsh-base 差异：`tool-subagent-list-agents` 行移除、新增 `tool-executor-native/ptc` 执行器行、sdk-app 新增 `tool-schedule`/`tool-ask-user`/`present` 三个模型工具——禁用补丁按 id 逐个点名补齐为 21 行，工具执行器（MCP 桥依赖的 native）不动。
- 连接中心插件 `@xmanrui/dsh-im` 从 4.37.0 升到 5.10.0：5.9.1 新增企业微信自建应用、WhatsApp、iMessage，5.10.0 再加 office 文档处理渠道与投递同步；`dshImClient` 仍为 v1（`render`/`setSettingsVisible` 面板接口逐个核对未变），`integrations/eaa-panel` 嵌入无需改壳。`DSH_IM_CHANNEL_IDS` 同步四个新渠道，避免设置页重复出卡。
- 模型目录 `@earendil-works/pi-ai` 从 1.3.0 升到 1.4.0，重放两处定制：流式 tool-call 参数不在每个 delta 重解析（仅保留完成事件的解析），`bedrock-converse-stream.lazy.js` 改静态 import 以便 Electron 打包产出 chunk；共享 SDK 的依赖 pin 保持不变。
- 模型目录随包的 `@earendil-works/pi-ai` 从 0.85.1 升到 0.87.1，与 DeepSeek Harness `dsh-llm-pi-ai@0.2.1-alpha.1` 声明的版本一致，并带上 Harness 的工具参数流式补丁。教师对话和智能体循环仍由 DeepSeek Harness 执行。

## [3.3.4] — 2026-09-25

### Added

- 成绩汇总 CSV 导出（任务详情「导出成绩汇总」）：纯函数 `buildSummaryCsv` 生成 utf-8-sig（`\uFEFF`，Excel 直开）CSV，列=序号｜姓名｜逐题生效分｜总分｜缺题数｜批语，末尾统计块含平均/最高/最低/中位数与分数段人数；逐题/总分与发布同口径（教师覆盖优先），未归组/未批改/分数不完整卷不进学生行；路径来自渲染层保存对话框，主进程写盘（新 IPC `grading:export-summary-csv`）。
- 逐页批注 PDF 直出（批阅痕迹预览工具栏「导出 PDF 文件」）：主进程 `webContents.printToPDF({printBackground:true})` 落盘（新 IPC `grading:export-annotated-pdf`）。pageSize 走新增 `paperSpecToPdfPageSize`（mm/25.4 英寸、round 0.001in；A4/A3 仍原生枚举）——printToPDF 的数字 pageSize 单位是英寸，与 `webContents.print` 的微米口径 `paperSpecToPrintPageSize` 并列互斥，禁止跨 API 复用。**pageSize 单位实测（人工/集成验收 demo，`tmp/pdf-pagesize-demo.mjs`）**：对隐藏 BrowserWindow 以 B5(176×250mm)→{width:6.929, height:9.843}in 调 printToPDF，pdfjs-dist 读回第 1 页 MediaBox=498.96×708.96pt（6.9300×9.8467in，合 176.02×250.11mm），与传入英寸值误差 0.0010/0.0037in（<0.02in 判据），证实英寸口径接线正确。真实打印机双面属人工验收，UI 保留「驱动不支持时手动双面」提示。
- 打印排序与双面：`sortPapersForPrint` 迁至 `@shared/grading-helpers`（hook 文件含渲染层依赖，共享测试不可直 import），支持 name-asc（默认）/name-desc/upload-asc 三序（任务详情「打印顺序」下拉）；静默连打透传 `duplexMode`（simplex/shortEdge/longEdge，electron 字段名为 duplexMode 非 duplex）并在套打工作台提供双面选择，非法值由 handler 值域校验拒绝。
- AI 批改置信分级：`AiQuestionResult` 新增可选 `confidence`——客观题转写复验后仍读不准、主观题贴边界复验分歧取中位的题标 `medium`（判分照旧，参考包 M 级「采信但登记待复核」口径）；`reviewPriority(paper)` 纯函数（双评分歧 > 中置信题 > 普通卷）驱动复核列表排序。
- 无姓名续页兜底归组：卷面识别主循环后新增续页链式并入——同源文件名（PDF 拆页 `原名-pN.jpg`）+ 连续页号的前一页已归属、且该生卷尚无 AI 结果时，空身份续页自动并入该生（`shouldMergeContinuation` 保守口径：读出过姓名/编号的页绝不自动并——可能是名册外学生；识别失败未留痕的页不并——读失败≠卷面没写；页链断档不跨并）；`IdentifyPapersResult` 新增 `continuationMerged`，识别完成提示带「续页自动并入 N 页」。
- 人工合并入口：试卷列表指派到「名下已有卷」的学生时内联三选（并入续页/另立一份/取消），经新 IPC `grading:merge-papers` 走 `appendPaperPages`（已批改卷拒绝并入），自动识别兜不住的多页卷由教师一键指路。
- 复核工作台逐题置信徽标：中/低置信题（涂色偏淡/字迹模糊/两评居中）在题名旁显示「待斟酌」标记（悬停说明原因），不再只影响列表排序。
- 样卷文件选择器补齐主进程已支持的全部格式（xlsx/xls/csv/yaml/yml/zip），清单收敛到 `@shared SAMPLE_PICK_EXTENSIONS` 单一来源，与 `isSampleExt` 的双向契约由测试锁定（tests/main/sample-ingest.test.ts）。

### Changed

- 词耗节省（不降质量）：① locate 复用母版——`overlayTemplate.boxes` 覆盖全部量规题且卷页数与标定页数一致时直接用模板坐标跳过逐卷 locate（每卷省一次全页图输入），不一致回落；② 双评共享——dual 档两模型共享一次 locate 与页图缓存（几何定位/读盘非评分判断），各自批改调用独立计数不减；③ 重试收敛双路——staged `withRetry` 与 `regradePapers` 外层重试共用 `isGradingParseError` 分类器，解析类错误（坏 JSON/缺题/越界）不再重试直接上抛（坏 JSON 从整卷 2 次调用收敛为 1 次），传输/中止类照旧；④ fast 档输出预算自适应——量规超 8 题每题 +512（`fastGradeMaxTokens`，8192 基数），仍被 `model.maxTokens` 钳制，防截断→缺题→failed→整卷重跑。
- AI 批改发布与逐题成绩统一按量规口径：AI 主结果缺题（如模型输出截断）不再落库，该卷标 failed 可重试；存量缺题任务重新发布时整卷跳过（教师需重改或补复核该卷）——把「总分=部分和、逐题缺一科」的错分显性化。
- 单选/判断题参考答案解析支持区段与逐题对混排合并；题名可推导出期望小题数（「共 N 小题」/「每小题 X 分」）时按期望校验，部分解析回落模型批改，不再静默按「缺省=对」计分。
- 卷面识别结果通知补齐合并/重复/续页计数（`IdentifyPapersResult` 契约含 `merged`/`continuationMerged`/`duplicates` 字段，由识别链路透传）。

### Removed

- pi-agent-core 依赖与 `vendor/pi-agent-core/` 源码树彻底移除（底层运行时已由 DeepSeek Harness(dsh) 接管并设为默认）：package.json/tsconfig/lockfile 同步收口，相关测试适配，agent-loop e2e 暂缓为 `.skip`（待 dsh 侧等价用例），安装包不再携带死代码。

### Fixed

- 设置「关于」与仓库对齐：Vite 写成 8.2；模型目录写成随包的 pi-ai 0.87.1；Agent 运行时写明 dsh 0.2.1-alpha.1；补上连接中心插件 dsh-im 4.37.0。
- 卷面识别页眉裁剪只认 jpeg/png：webp/bmp 试卷首页此前无图调模型必然读空身份归 unresolved，现在同样走页眉放大裁剪（`HEADER_CROP_MIMES` 路由，loadImage 按内容解码）。
- 发布写成绩失败后重试不再生成同名新考试：考试 id 创建后立即回填落盘，重试按 (examId, subjectId) 幂等覆盖残分。
- 主观题贴边界复验取中位落在第二/三采样时，批注 box 统一映射为整页坐标（此前会保留裁剪图口径）。
- 规则判分每小题分值取消前置舍入：整除性差的除法分支（如 10 分 3 小题全错）不再出现 0.01 残差。
- 清扫套打迭代遗留的 5 个零引用 i18n 键（underlay/calibrationPage/needManual/silentPrint/masterHint），i18n 死键守卫恢复通过（该失败先于本次改动存在）。

### Planned
- Multi-class support (one teacher, N parallel classes)
- Voice channel (push-to-talk during class) with on-device transcription
- Plugin marketplace (community-contributed agents & skills)
- Windows ARM64 installer
- Tauri parity build

## [3.3.3] — 2026-09-12

### Added
- 模型供应商列出 pi 全部内置厂商；智谱 / MiniMax / 通义千问 / 小米等中国区显示中文名，可用「智谱」「中国版」搜索。

### Changed
- 推送 `main` 且 `package.json` 版本尚未发过时，由 GitHub Actions 云端打包并发布安装包（不再依赖本机编译或手动 Run workflow）。

### Fixed
- 智谱测试连接不再选用 Highspeed 套餐模型（目录标价 0），避免普通套餐 429/1311 被误判为密钥无效。

## [3.3.2] — 2026-09-12

### Fixed
- Windows 安装包启动弹出 **A JavaScript error occurred in the main process**（窗口标题 Error）：`require("@earendil-works/chord/context")` 命中 ESM-only `exports`，抛出 `ERR_PACKAGE_PATH_NOT_EXPORTED`。已把 `@earendil-works/*` 打进主进程 CJS bundle。
- 生产 `app://` 改为用 `fs.readFile` 读渲染文件，避免再走 `net.fetch(file://)`。

## [3.3.1] — 2026-09-12

### Fixed
- Windows 安装包打开后窗口标题为 Error、页面 403：`app://` 把 `/index.html` 拼成盘符根路径。现改为相对拼接，并用 `pathToFileURL` 读本地文件。

## [3.3.0] — 2026-09-11

### Added
- AI 批改作业：量规、卷面识别、复核、痕迹 PDF、发布进学业分析
- 花名册按文件导入；身份证写入档案并由隐私引擎脱敏
- 仪表盘操行 / 成绩双视图，学业与学生档案互跳
- 局域网 WebUI（去掉 Cloudflare 隧道）

### Changed
- Pi 底层 0.84.2 → 0.85.1，模型列表改跟 pi 目录
- 中文 README 封面；GitHub 社区标准文件（行为准则 / 贡献 / MIT / 安全）
- Release 改为 GitHub Actions 手动触发即可云端打包发布，质量门禁只跑一次

## [0.1.0] — 2026-06-09

> **The first open-source release of the desktop rewrite.**
> What used to be a CLI-only Rust project (`education-advisor` v3.x) is now a
> full desktop application. This is the version that opens to the public.

### Added

#### Desktop shell
- Electron 33 + Vite 6 + React 18 + TypeScript 5.7 + Tailwind 3 application
- 9 routes (Dashboard, Chat, Students, Agents, Models, Skills, Scheduler, Privacy, Settings)
- HashRouter (Electron-friendly, no server required)
- 4 Zustand stores (agent, chat, settings, toast)
- 12 custom React hooks
- 200-key bilingual UI (zh-CN + en-US) with runtime hot-swap
- Light / dark / system theme with CSS variables
- System tray with notification support
- Auto-update from GitHub Releases
- 7-key keyboard shortcut layer (all remappable in Settings)

#### Main process
- 11 IPC handler modules (`ai`, `agent`, `eaa`, `privacy`, `cron`, `skill`, `settings`, `sys`, `profile`, `chat`, `log`, `feishu`)
- 13 service modules (agent loop, LLM abstraction, EAA bridge, cron, file tools, settings, compaction, skill scanner, updater, keystore, Feishu, utility, profile, tray)
- 90+ IPC channel constants (single source of truth in `src/shared/ipc-channels.ts`)
- 539 lines of shared TypeScript types in `src/shared/types/index.ts`
- 5-level rotating logger with console hijack for the renderer
- `better-sqlite3` persistence for chat history, agent executions, cron logs, session metadata
- Auto-migration on first run

#### LLM layer (`@earendil-works/pi-ai`)
- 30+ providers: OpenAI, Anthropic, Google Gemini, Mistral, DeepSeek, Qwen, Doubao, Zhipu, Moonshot Kimi, Ollama, LM Studio, OpenAI-compatible catch-all
- Streaming chat with abort, follow-up, steering modes
- Model-tier routing (high-quality vs low-cost)
- Per-agent cost caps and per-model cost tracking
- Custom-model registration for any OpenAI-compatible endpoint
- OAuth login for supported providers
- Automatic context compaction with configurable threshold
- Per-day, per-agent, per-model cost chart in the Dashboard

#### EAA bridge
- Spawns the Rust `eaa-cli` as a child process
- Subprocess timeout, error recovery, and graceful degradation
- Sanitization layer for all EAA parameters (prevents shell injection, path traversal)
- 21 IPC operations wrapping 21 EAA subcommands
- ARM64 fallback to x64 binary (Rosetta / compat layer)

#### Privacy engine
- AES-256-GCM-encrypted mapping table at rest
- Argon2-derived master password
- 11 IPC operations: `init`, `load`, `enable`, `disable`, `list`, `add`, `anonymize`, `deanonymize`, `filter`, `dryrun`, `backup`
- Per-recipient filtering (LLM, parent, CSV export, teacher self, …)
- Audit log of every `anonymize` / `deanonymize` call

#### Feishu (Lark) integration
- Bitable sync (cron + manual trigger, graceful degradation)
- Message send (text, with mention support)
- Token cache with expiry awareness
- App secret read from the encrypted keystore

#### Cron scheduler
- 18 default scheduled jobs across the 18 agents
- Hot-reload on agent config change
- Per-task log with success / failure / duration
- Manual "run now" trigger
- 1-second resolution

#### 18 agents
- 12 education-advisor agents (main, governor, counselor, supervisor, validator, academic, psychology, safety, home_school, research, executor, bug-hunter)
- 6 class-operation agents (class-monitor, risk-alert, data-analyst, student-care, discipline-officer, weekly-reporter)
- All agents defined as `SOUL.md` + `AGENTS.md` pairs, registered in `config/agents.yaml`
- Small-model rulebook (`config/SMALL_MODEL_RULES.md`) applied to all agents
- Least-privilege capability lists
- Risk thresholds (high / medium / low) per agent

#### Packaging
- electron-builder 25 with NSIS + portable targets
- Windows x64 installer (~85 MB) and portable .exe (~75 MB)
- `extraResources` configuration for the EAA binary and agent / config folders
- asar packing with selective asarUnpack for `.exe` / `.node` / `.dll`
- Reproducible build: `npm ci && npm run build && npm run package` produces a byte-identical installer

#### Quality gates
- TypeScript strict mode
- Biome 2.3 lint + format (single quotes, no semis, 100-col, 2-space)
- Vitest 3.2 with two projects (main + renderer)
- 8 spec files, ~3 300 lines of tests
- Coverage with v8 provider (config in place; not yet a CI gate)
- Pre-PR quality script: `npm run typecheck && npm run lint && npm run test`

#### Documentation
- README.md (5-minute tour, all key features)
- PROJECT_INTRO.md (1-hour deep-dive, this is the long-form reference)
- docs/QUICK_START.md
- docs/ARCHITECTURE.md
- docs/CONFIGURATION.md
- docs/EAA_BRIDGE.md
- docs/AGENT_AUTHORING.md
- docs/DESKTOP_BUILD.md
- docs/DISTRIBUTION.md
- docs/DEVELOPMENT.md
- docs/PRIVACY_ENGINE.md
- docs/CRON.md
- docs/FAQ.md
- docs/TROUBLESHOOTING.md
- docs/decisions/0001–0007 ADRs

### Notes for upgraders
- This is the first open-source release. There is no upgrade path from
  earlier versions; if you ran an internal build, the schema is forward-compatible
  but the settings format has changed.
- The `nul` file in the repository root (a Windows reparse-point residue from
  an earlier redirect) is git-ignored but can be safely removed by hand.

[Unreleased]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.13...HEAD
[3.3.7-beta.13]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.12...v3.3.7-beta.13
[3.3.7-beta.12]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.11...v3.3.7-beta.12
[3.3.7-beta.11]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.10...v3.3.7-beta.11
[3.3.7-beta.10]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.9...v3.3.7-beta.10
[3.3.7-beta.9]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.8...v3.3.7-beta.9
[3.3.7-beta.8]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.7...v3.3.7-beta.8
[3.3.7-beta.7]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.5...v3.3.7-beta.7
[3.3.7-beta.2]: https://github.com/232252/education-advisor/compare/v3.3.7-beta.1...v3.3.7-beta.2
[3.3.7-beta.1]: https://github.com/232252/education-advisor/compare/v3.3.7...v3.3.7-beta.1
[3.3.7]: https://github.com/232252/education-advisor/compare/v3.3.6...v3.3.7
[3.3.6]: https://github.com/232252/education-advisor/compare/v3.3.5...v3.3.6
[3.3.5]: https://github.com/232252/education-advisor/releases/tag/v3.3.5
[3.3.4]: https://github.com/232252/education-advisor/releases/tag/v3.3.4
[3.3.3]: https://github.com/232252/education-advisor/releases/tag/v3.3.3
[3.3.2]: https://github.com/232252/education-advisor/releases/tag/v3.3.2
[3.3.1]: https://github.com/232252/education-advisor/releases/tag/v3.3.1
[3.3.0]: https://github.com/232252/education-advisor/releases/tag/v3.3.0
[0.1.0]: https://github.com/232252/education-advisor/releases/tag/v0.1.0
