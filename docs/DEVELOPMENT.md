# Development

> **How to set up your dev environment and start hacking on the
> codebase.** This document is for contributors — if you only want
> to use the app, see [QUICK_START.md](./QUICK_START.md) instead.

## Table of contents

- [Prerequisites](#prerequisites)
- [The repository layout](#the-repository-layout)
- [Initial setup](#initial-setup)
- [Daily development loop](#daily-development-loop)
- [Project structure](#project-structure)
- [Coding standards](#coding-standards)
- [TypeScript aliases](#typescript-aliases)
- [The EAA data engine (Rust)](#the-eaa-data-engine-rust)
- [The vendored pi-ai package](#the-vendored-pi-ai-package)
- [The dsh agent runtime](#the-dsh-agent-runtime)
- [The vendored Submitty schema reference](#the-vendored-submitty-schema-reference)
- [Running tests](#running-tests)
- [Linting and formatting](#linting-and-formatting)
- [Debugging tips](#debugging-tips)
- [Common tasks](#common-tasks)
- [Contributing a change](#contributing-a-change)

---

## Prerequisites

- **Node.js 26 LTS** (the version CI and the bundled runtime are pinned to;
  the floor in `package.json` is 24.9, what dsh requires). Check with
  `node -v`.
- **npm 11.x** (`npm -v`). The vendored `file:./vendor/pi-ai`
  dependency tree (its devDeps carry a `canvas` optional peer)
  crashes npm 10.9.x Arborist with `Cannot read properties of null
  (reading 'edgesOut')` during `install`/`update`. If your bundled
  npm is 10.x, run installs through `npx -y npm@latest install`.
  npm 11 also gates dependency lifecycle scripts: approved
  first-party/native packages are pinned in `package.json`
  (`npm.allowScripts`); after approving a new one, run
  `npx -y npm@latest rebuild <pkg>` so already-extracted packages
  run their install scripts (pnpm 12.15 without this leaves broken
  Windows `.bin` shims).
- **Git 2.30+**.
- **A working C++ toolchain** (for `better-sqlite3`):
  - **Windows**: Visual Studio 2019/2022 Build Tools with the
    "Desktop development with C++" workload.
  - **macOS**: `xcode-select --install`.
  - **Linux**: `apt install build-essential python3` (Debian /
    Ubuntu) or equivalent.
- **A code editor** with TypeScript + React + Biome support.
  We recommend VS Code with the Biome extension.

For full-stack work that also touches the Rust CLI:

- **Rust 1.78+** (`rustup install stable`)
- **The EAA CLI (`core/eaa-cli/`)** (see below).

---

## The repository layout

This is a **single monorepo** containing all the source code needed
to build and run the project end-to-end:

| Sub-tree | What it is |
| --- | --- |
| `src/main/`, `src/renderer/`, `src/shared/` | Electron + React + TypeScript desktop client |
| `core/eaa-cli/` | Rust data engine — the EAA CLI (4 sub-crates: `eaa`, `eaa-core`, `eaa-crypto`, `eaa-sqlite`) |
| `vendor/pi-ai/` | Vendored `@earendil-works/pi-ai` 1.3.0 — the provider/model catalog and LLM API surface, from the published npm tarball plus one local patch (see below) |
| `vendor/dsh-im/` | Official DeepSeek connection-center plugin (`@xmanrui/dsh-im` 5.9.1) — linked into the `dsh web` profile |
| `vendor/dsh-node/` | Gitignored; a stock Node binary at the pinned version (`DSH_NODE_VERSION`), staged at package time by `scripts/stage-dsh-node.mjs` — the dsh subprocess cannot run under Electron's own exe |
| `vendor/eaa-tools/`, `vendor/eaa-roster/`, `vendor/eaa-grades/`, `vendor/eaa-grading/` | The education cordis plugins (conduct events / roster / grades / AI grading) mounted into the dsh profiles |
| `vendor/submitty/` | Pinned Submitty PostgreSQL schema dumps — the blueprint + drift guard for the built-in AI grading subsystem (see below) |
| `resources/` | Bundled assets (icon, eaa binary, locale data) |
| `docs/` | All documentation (architecture, agent authoring, EAA bridge, etc.) |
| `.github/` | CI workflows, issue templates, CODEOWNERS |
| `config/`, `agents/`, `policies/` | Shipped agent manifests and example configs |

A single `git clone` of this repo gives you everything you need.
There are **no sibling checkouts** to fetch.

---

## Initial setup

### 1. Fork and clone

```bash
# Fork on GitHub first
git clone https://github.com/<your-username>/education-advisor.git
cd education-advisor
git remote add upstream https://github.com/232252/education-advisor.git
```

### 2. Install dependencies

```bash
npm ci
```

This is the same as `npm install` but uses the committed
`package-lock.json` for reproducible installs.

### 3. Fetch (or build) the EAA binary

```bash
# Option A — download the prebuilt binary for your platform
npm run build:eaa

# Option B — build it from source (requires Rust 1.78+)
cd core/eaa-cli
cargo build --release
# then copy target/release/eaa(.exe) into resources/eaa-binaries/<platform>/
cd ../..
```

See [`EAA_BRIDGE.md`](./EAA_BRIDGE.md#manual-install) for the
manual install if both of these fail.

### 4. Verify

```bash
# Type-check should be 0 errors
npm run typecheck

# Lint should be 0 errors
npm run lint

# Tests should all pass
npm run test

# Build should succeed
npm run build
```

### 测试里的 console 违规门禁（batch152）

`tests/setup.ts` 会把测试期间的 `console.error` / `console.warn` 静默掉（避免噪音），
但**不是丢掉**：被静默的消息会按违规清单检查，命中即让对应测试失败。清单目前包含
React 的四类高危告警——列表 key 重复、列表缺 key、更新死循环（Maximum update
depth）、渲染期更新其他组件。这些告警以前被全局静默，导致"全量绿但页面在报警"
（历史问题就是这样漏掉的）。

- 新增要拦截的告警：在 `tests/setup.ts` 的 `VIOLATION_PATTERNS` 加一条正则 + 中文标签；
- 临时排查大批历史告警：`CONSOLE_VIOLATIONS=warn npx vitest run <路径>`，降级为只打印不失败；
- 确实属于预期行为的告警（如 ErrorBoundary 用例主动触发错误）：改用
  `console.error('SUPPRESS: …')` 或对该用例局部 mock，别把清单改宽。

If all four pass, you're good to go. Four more gates cover the
vendored / subprocess layers — run them when you touch those areas:

```bash
npm run verify:vendor   # vendored package pins (pi-ai, submitty)
npm run verify:dsh      # dsh backend assembly (SDK in dependencies, runtime deps present)
npm run verify:eaa      # EAA engine functional check (real binary round-trip)
npm run ipc:contract    # IPC contract, static mode (also runs in CI)
```

---

## 依赖升级策略

**原则：能升到最新的都升，但每次升级都必须用同一套门禁证明没有破坏现有功能。**

### 升级后的验证顺序（缺一不可）

```bash
npm install                 # 或 npm update（区间内）；改钉死版本时直接编辑 package.json 再 install
npm run typecheck           # 类型契约（@types/* 与 SDK 类型升级的主要暴露面）
npm run lint                # biome；大版本升级时先跑 biome migrate（schema 版本要对齐 CLI）
npm run test                # 全量 1000 个测试文件 / 7600+ 用例
npm run build               # 三进程产物（vite/rolldown 升级的主要暴露面）
npm run check:bundle        # 懒加载分割 / entry 体积 / dist 残留产物三道守卫
npm run ipc:contract        # preload ↔ ipcMain 对账（SDK/IPC 层升级）
npm run prompt:lint         # agent prompt 规则
npm run verify:vendor       # vendored 包版本与 API 可导入性
npm run verify:dsh          # dsh 运行时闭包完整性（dsh 相关升级必跑）
```

任何一项变红：先判断是**升级引入的回归**还是**门禁自身的期望值需要同步**
（例如 `doc-stats`/bundle 体积上限随代码增长漂移）。前者回滚该包并在
PR/提交说明里写清原因，后者更新守卫常量，两者都不要"顺手放过"。

### 五组必须成组升级、不能单独升的依赖

| 依赖组 | 钉死位置 | 为什么不能单独升 |
| --- | --- | --- |
| `sharp` | 根 `package.json`（精确版本） | 与 `@deepseek-ai/dsh-attachment-local` 声明的 `sharp` **字面一致**（dsh 0.2.2-rc.5 钉 `0.35.5`），整棵树共用一份——连同它的原生二进制。根单独升上去（`npm outdated` 会提示、dependabot 每周会开 PR），npm 就在 dsh-attachment-local 下面再装一份旧版，两份都进产物（batch209 的 `typebox` 同型）。`npm update sharp` 反而不会动它（有一方精确钉着，取不到共同可升的版本），所以更隐蔽。要升就等 dsh 把钉点挪走，两处一起改；`tests/main/sharp-pin.test.ts` 守着根、锁文件、dependabot ignore 三处一致。同型的还有 `undici`（三个 dsh 包精确钉 8.11.2，见 `docs/QUALITY_LOOP.md` 候选 6）。 |
| `@anthropic-ai/sdk` `@google/genai` `@aws-sdk/client-bedrock-runtime` `@smithy/node-http-handler` `typebox` | 根 `package.json` 与 `vendor/pi-ai/package.json`：前四个**字面一致**；`typebox` 的 pi-ai 钉点必须落在根的区间内 | 这些是 vendored pi-ai 1.4.0 自己的运行时 `dependencies`，由 npm **单独解析**：根里同一个包一旦升到 pi-ai 的声明之外，npm 就在 `vendor/pi-ai/node_modules/` 下再装一份——应用与 pi-ai 各用一份，打包后两份都进 `app.asar`（batch209 查实 `typebox` 就这么漂过：根 `^1.4.7`、pi-ai 一份 `1.4.3`）。`npm run verify:vendor` 把关：四个 SDK 两边字面一致、锁文件里 pi-ai 下没有运行时依赖副本；`verify:dsh --dist` 再查一遍产物。要升就一起升两份清单 → `npm install` → `node scripts/update-vendor-pi-provenance.mjs`，重跑 `verify:vendor` + 全量测试 + `verify:dsh`。这五个依赖列在 `.github/dependabot.yml` 的 ignore 里（dependabot 只会升根），`tests/main/vendor-pins.test.ts` 守住 ignore 与两份清单同步。 |
| `@deepseek-ai/dsh-*` `@deepseek-ai/cordis-plugin-group` | 根 `package.json` | 必须与随包 dsh 运行时（`dsh-runtime.zip`）同版本；版本漂移由 `verify:dsh` 与安全门禁三件套守卫。四个直接依赖彼此用精确的 peer 版本钉死：`tests/main/dsh-pins.test.ts` 守住「四个 pin、`allowScripts` 的版本键、`dsh-version.ts` 的兜底值是同一个版本」。这四个列在 `.github/dependabot.yml` 的 ignore 里——dependabot 逐个升，每个 PR 都在 `npm ci` 因 peer 冲突倒下；升级按下面的「dsh 小升级实操」整组走。 |

### 只在厂商 CDN 上的依赖：`xlsx`

npm 上的 `xlsx` 停在 0.18.5（两个 high 公告：原型污染、ReDoS），SheetJS 社区版的新版本只发布在
`https://cdn.sheetjs.com/`（官方文档称 npm 停更是「a known registry bug」）。根 `package.json` 里写的是
tarball 的 https 地址，锁文件记 `resolved` + sha512 `integrity`。升级：把 `package.json` 里的 URL 换成新版本
的地址 → `npm install` → 重跑门禁；
dependabot 升不了 tarball 依赖，`xlsx` 在它的 ignore 里。CDN tarball 带的 LICENSE 是标准 Apache-2.0
（0.20.3 与 0.18.5 的逐字相同——`diff` 过）。`tests/main/xlsx-pin.test.ts` 守着：来源与锁文件一致、
版本不低于 0.20.2、在 dependabot 的 ignore 里、源码不调 `XLSX.readFile` / `XLSX.writeFile`
（0.20 的 ESM 入口不带 Node 的 fs：测试里走 ESM 直接报错，主进程产物走 require 又是好的——
读盘一律自己读字节再交给 `XLSX.read`，见 `src/main/services/files/xlsx-workbook.ts`）。
| `better-sqlite3` `@napi-rs/canvas` `sharp` 等原生包 | 根 `package.json` | 升级后需要重新验证原生二进制可加载（N-API 预编译包通常免重编，但 `electron-rebuild` 路径要在打包机验证）。 |
| `electron` | 根 `package.json` + `allowScripts` | 同 major 内升级（如 45.3→45.5）ABI 不变；跨 major 必须重跑 `npm run rebuild` 与真机收发冒烟。`allowScripts` 里的版本键要同步改，否则安装脚本被门禁挡住（症状：`node_modules/electron/dist` 缺失、`patch-electron-icon` 报 electron.exe not found）。 |

### dsh 小升级实操（2026-11-28 实验到 0.2.2-rc.5；batch222 拆掉预算卡点后，batch223 已合入）

规程见 [DSH_CORE_RUNTIME.md §4](./DSH_CORE_RUNTIME.md)。rc.1 → rc.5 这一次分两步走完：
2026-11-28 的实验证明**兼容性这关是干净的，卡在打包体积预算**（rc.5 把官方网页整层撑大，
归档 240.5 MB > 230 MB）；batch222 把连接中心宿主的官方界面层裁掉之后预算回到线内，
batch223 在新分支上按下表重做并合入（实验分支的内容全部并入，分支已删）。下一次小升级照这张表走，
「体积」一行是这次新加的前置。

| 步骤 | 实测情况 |
| --- | --- |
| 改 pin | `package.json` 四个 `dsh-*` + `allowScripts` 键 + `dsh-version.ts` 的 `FALLBACK_VERSION`。 |
| 解析锁文件 | **直接 `npm install` 会 `ERESOLVE`**：这组包彼此用 peer 依赖锁死，解析器会把现有 `node_modules` 里的旧版当成候选，与新版冲突（报错形如 `Found: dsh-sdk-client@旧版 … Conflicting peer dependency`）。`--package-lock-only` 同样会撞。**解法**：从旧锁里删掉整个 `node_modules/@deepseek-ai/dsh*` 家族的条目，再 `npm install --package-lock-only` 让 npm 只重解析这一族；不要删掉整份锁从零解析——那会顺带把 100 多个无关传递依赖升到区间内最新（包括 vendored pi-ai 的 `pi-telemetry`）。之后 `npm install` 增量同步即可。**解析完要对账**：拿改前的锁跑一遍差异（`tmp/lockdiff.mjs` 那样按包比版本），家族之外只许出现被家族逐字钉死的传递依赖（这次是 `zod` 4.4.3 → 4.6.6）和随家族升的组件（这次是 `@deepseek-ai/libreoffice-kit*` 0.1.5 → 0.2.3）；多出别的就是解析范围漏了，回头查。 |
| 名单同步 | 守卫测试会指出全部要改的地方，都是「名单 / pin」类：`dsh-tool-row-audit`（新增的模型可见官方工具行必须显式关或留）、`LIVE_MISSING_PEERS`（仅 peer 的包集合随版本变）、`dsh-version-pin` / `sys-runtime-versions`（兜底版本）、`welcome-notice`（官方常量的引号写法）。batch222 之后还有 `dsh-official-ui` 的两份名单（宿主例外、停用行）——它们钉的是「在真实浏览器里验证过的那一版」，**先在新产物上跑绿 `npm run verify:dsh:boot`，再按实测重钉**，顺序不能反。 |
| 组件跟着升 | dsh 家族升级可能把 `libreoffice-kit` 一起带走：`build-office-kit` 里旧版本的资产 zip 由 `build-office-kit-asset.mjs` 自己清掉（batch223 修；此前新旧并存，打包报「先跑 npm run prepackage」而重跑修不好）。 |
| 验证 | 开发树：typecheck、biome、全量测试（含真实拉起 dsh 子进程的 `sdk-integration` / `im-web-tools`）、build、`verify:vendor`。产物（本地 `npm run package:installer` 之后）：`npm run verify:dsh -- --dist release-v11/win-unpacked`、`npm run verify:dsh:boot -- release-v11/win-unpacked`（握手 / 宿主 / 面板探针三步），再用开发态宿主（`node_modules` 里的完整官方界面）跑一次同样的面板探针，与产物的探针结果逐步对照（页面文字、输入框数、报错数）——名单重钉的依据就是这一份对照。 |
| **体积** | 先看 `prepackage` 打出的 `dsh-runtime.zip`（预算 230 MB，见 [INSTALLER_PACKING.md](./INSTALLER_PACKING.md)）。rc.5：整层界面时 240,455,687 字节 / 21,588 文件（超）；界面裁掉后 **191,634,012 / 17,807**（rc.1 瘦身后是 149,310,193）。多出来的 42 MB 主要是官方前端外壳 `dsh-web-frontend` 5.6 MB → 21.0 MB（面板跑在它里面，裁不得），其次是启动器与新增的工具包。超预算时不要抬上限：先按 `DSH_CORE_RUNTIME.md` §3.2 的排除规则看还有哪一层该裁。 |

当时体积卡住时考虑过两条路，走的是 (a)：

- (a) **连接中心宿主瘦身（已落地，batch222）**：官方界面包 `dsh-client-ui-*` 按前缀只留 IM 面板
  声明的依赖闭包里的 9 个，其余的不随包、对应的行在宿主启动时停用（规则、名单与验证见
  [DSH_CORE_RUNTIME.md §3.2](./DSH_CORE_RUNTIME.md)）。rc.5 上裁 53 个、停用 50 行，归档回到预算内；
- (b) 重新核定运行时预算，并在 [INSTALLER_PACKING.md](./INSTALLER_PACKING.md) 写明理由——不走这条：
  预算是防「整树原样打包」的棘轮，不为了绿灯放宽。

#### 随包的 Node 与 CI 的 Node

两者由同一个钉点决定（batch206）：`scripts/lib/node-runtime.mjs` 的 `DSH_NODE_VERSION`
（当前 26.13.1）必须与 `.github/workflows/*.yml` 里的每个 `node-version` 相等，
`tests/main/node-runtime.test.ts` 守着这一点。`prepackage` 里的 `scripts/stage-dsh-node.mjs`
做三件事：

1. 钉点必须满足已装 dsh 的 `engines.node`，不满足直接失败（dsh 的 `engines` 变了就会拦住）；
2. `vendor/dsh-node` 里的 Node 版本不等于钉点就替换——打包机的 Node 恰好是钉点就复制
   （CI 走这条，不依赖网络），否则从官方发行目录下载并按 `SHASUMS256.txt` 校验；
3. 落位后必须真的能离线拉起 `dsh --version`。

`npm run verify:dsh -- --dist <win-unpacked>` 对打包产物里的 Node 再查一遍同样的内容，
并用包里的 Node 在解压后的运行时闭包上加载本平台全部 `.node` 预编译件（原生插件是
升随包 Node 时最先断的部分，`dsh --version` 不会加载它们）。
官方源直连慢（国内实测 5 分钟下不完 40 MB）时设
`NODE_MIRROR=https://npmmirror.com/mirrors/node`。

升级随包的 Node 只改两处——`DSH_NODE_VERSION` 与 workflows 里的 `node-version`——然后
`node scripts/stage-dsh-node.mjs`、全量测试、完整打包各跑一遍。

`npm run verify:dsh:boot -- <win-unpacked>` 是打包产物的 **dsh 启动门禁**（batch221 + batch222 + batch225）：
`verify:dsh --dist` 只跑 `dsh --version` 与原生插件加载，证明不了面板起得来。它照首启的
装配路径真拉起一次——用生产的 `ensureExtractedArchive` 解压两个归档，随包 Node 从解压后的
`dsh-sdk-client` 完成 `initialize` 握手，再由生产的 `DshImWebHost` 拿到带 token 的本机地址并把根页面
取回来；然后用仓库里的 Electron 开一个隐藏窗口打开连接中心，按 `scripts/lib/im-panel-probe.mjs`
的路径把面板点一遍（入口 / 手动接入 / 每个频道 / 设置页），页面文字与零报错才判过（探针自己的浏览器
语言钉成中文——`PANEL_LANGUAGE`，起 Electron 时带 `--lang`：面板的界面语言跟着浏览器的语言走，而探针认的
文案是中文的，发版流水线的 runner 却是英文系统，batch234；步骤一律按可访问名称 / 可见文字点、不按像素
坐标，视口经 CDP 钉死 1280×800——runner 上的隐藏窗口比本机窄，batch236）；最后在解压后的
运行时上真发 prompt（batch225）：模型指向门禁自己起的本地假服务（`scripts/lib/fake-model-server.mjs`，
OpenAI 兼容、只听回环、不联网、不耗 token），纯文本一轮，再让假模型点一个随包的技能一轮
（`scripts/lib/dsh-agent-turn-driver.cjs` 收事件并判定）——教师对话那条路只有在产物上真跑过才算数。
整条约 2 分钟，已接进 `release.yml`（Windows 打包任务，排在 `verify:dsh --dist` 之后）。动 dsh 的 pin、
运行时闭包的任何装配脚本、归档的裁剪规则之后都要跑它。**它的用例在 `npm test` 里默认跳过**
（要给产物目录），在那里是绿的不代表验过；产物不完整时命令直接失败，不会以「跳过」收场。
要留着面板每一步的截图看：`EA_PANEL_PROBE_OUT=<目录>`。
前两步的边界（变异验证，逐个拿掉解压后闭包里的包）：只有 7 个包拿掉会红——`dsh-app-boot`、
`dsh-sdk-app`、`dsh-sdk-client`、`dsh-sdk-jsonrpc-server`、`dsh-sdk-protocol`（握手失败）与
`dsh-web-app`、`dsh-web-frontend`（宿主起不来）；60 个 `dsh-client-ui-*` 逐个拿掉全部照样绿。
界面那一层只有第三步看得见，而它也只能盖住走到的路径——面板改了入口文字要先更新 `PANEL_STEPS`。

### 线格式类依赖升级用金样本把关

`protobufjs` 这类负责**线上字节**的库，「编码后再解码等于原值」的往返断言证明不了字节没变
（写法变了往返照样成立）。做法：升级前先用旧版生成覆盖全部字段类型的样本并钉住
（`tests/main/channels/__fixtures__/yuanbao-wire-golden.json`），升级后逐字节比对，并一次性
列出**全部**不一致样本的字段级差异（遇到第一个就停会漏看后面的）。`protobufjs` 7→8 的实测：
16 个样本里 8 个变短，全部是「7.x 把显式默认值也编上线、8.x 按 proto3 省略」——语义等价，
省略才是 canonical 写法；差异原因记在样本文件的 `history` 里。

### 构建工具链升级要看产物形状（vite 8.4.0 实测）

升 vite / rolldown 这类 bundler，门禁全绿只说明「能构建、能跑」，还要再看一眼**产物形状**
变了没有，否则后面排查体积问题时会被它带偏：

- **文件数与入口大小会骗人**。vite 8.3.8 → 8.4.0（rolldown 1.2.19 → 1.3.4）之后主进程产物
  从 48 个文件并成 31 个，`dist/main/index.cjs` 从 0.6 MB 变成 2.95 MB——看着像「入口暴涨」，
  其实只是静态 chunk 的切分边界变了。
- **要比就比模块集合**。产物里每个模块前面都有一行 `// <模块路径>` 横幅，把升级前后
  **入口静态闭包**里的横幅集合按目录 / 按包聚合再比：自有模块 `services` / `ipc` / `utils`
  逐目录数量一致、第三方只少不多（pi-ai 201 → 168，proxy-agent 三个包不再进闭包），
  才能下「启动时加载的内容没有变多」的结论。
- **比较前先让产物目录干净**。`dist/main` 由 main 与 preload 共用，Vite 不清空；旧的带哈希
  chunk 由主进程构建在每次写出后回收（`ea:gc-main-outdir`，见
  [QUALITY_PLAYBOOK 1.20](./QUALITY_PLAYBOOK.md)），所以务必在 `npm run build` **之后**再比。
- 构建日志里的 `INEFFECTIVE_DYNAMIC_IMPORT`（既被动态 import 又被静态 import）条数也记一笔：
  它每多一条，就有一处懒加载失效，是后续「启动闭包瘦身」的现成清单。

### 国内网络的两个已知坑

- **Electron 二进制**：`node_modules/electron/install.js` 走 GitHub
  Releases，失败时先把镜像指到 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`
  再跑 `node node_modules/electron/install.js`，然后重跑
  `node scripts/patch-electron-icon.mjs`（替换成功即删备份）。旧版本脚本会把原文件留成
  250 MB 的 `electron.exe.orig` 且从不清理，本地用 `EA_ELECTRON_DIST` 打包时被整目录带走、
  `Setup.exe` 多出约 80 MB（batch204）——存量机器上这份文件可直接删，打包时 afterPack 也会剔除。
- **`npm update` 全树重解析慢/超时**：dsh 依赖树很大，`npm update` 会逐包
  拉 manifest（个别包 `FETCH_ERROR` 后重试）。更稳的做法是**显式把
  `package.json` 里的版本改成目标版本再 `npm install`**，只解析变化的包；
  `--prefer-offline` 可能拿到过期 packument 报 `ETARGET`，此时改用
  `--prefer-online`。

### 测试契约漂移巡检（batch155）

```bash
npm run test:drift          # 纯巡检:列出"测试停更后被測源码被改过多次"的测试
npm run test:drift:check    # 同上,发现任何超阈条目即退出码 1(发布前人工巡检用)
```

本仓库多次出现「源码契约已演进、测试断言仍停在旧行为」（batch143 一次性收回三处，
长期红灯）。全量跑测能发现红灯，但发现不了"测试仍然绿、却已不再覆盖新契约"的
隐性漂移。`scripts/test-contract-drift.mjs` 用 git 历史统计**测试停更之后、它
import 的源码被提交了多少次**，按次数排序，并排除 `en.json` / `ipc-channels.ts`
这类中枢热点文件（否则全是噪音：这些文件被无关批次反复改，不代表契约变化）。

用法要点：

- 这是**巡检工具，不是硬门禁**——高漂移只代表"该复核"，不代表测试已失效；
- 逐条确认后，确属陈旧断言的按 batch143 方式先写红再改绿；
- 调参：`--min-commits 8`（提高阈值）、`--top 50`（多看几条）、
  `--hub-threshold 40`（放宽热点文件判定）。

### vendor/pi-ai 的本地补丁清单与升级手册（batch162）

`vendor/pi-ai` **不是纯上游快照**：它是 npm 上 `@earendil-works/pi-ai@1.4.0` 的
`dist/` 加上两处本地补丁（共 6 个文件），此外 `package.json` 的依赖版本也按当时
最新重钉过。`npm run verify:vendor` 会逐字校验这两处补丁（CI 也跑），**丢了会红**。

| 补丁 | 触及文件 | 为什么必须有 |
| --- | --- | --- |
| 流式 tool call 参数不再逐帧重解析 | `dist/api/anthropic-messages.js`、`bedrock-converse-stream.js`、`mistral-conversations.js`、`openai-completions.js`、`openai-responses-shared.js`（各删 1 行 delta 帧里的 `x.arguments = parseStreamingJson(x.partialJson)`） | 上游在**每个 delta** 都把不断变长的 partial JSON 整段重解析，长工具调用是 O(n²)，教师端表现为工具调用越长越卡；完成帧（done）里的解析必须保留 |
| Bedrock 流式 chunk 静态导入 | `dist/api/bedrock-converse-stream.lazy.js` | 上游用变量说明符（`importNodeOnlyApi("./bedrock-converse-stream.ts")`）隐藏模块，Electron 打包时 bundler 无法 emit 该 chunk，打包版 import 一个不存在的文件 → Bedrock 渠道直接不可用。改成静态 `import("./bedrock-converse-stream.js")` 让桌面构建把 chunk 落在主包旁边 |

**升级步骤（未验证真实 provider 前不要盲跳）**

1. 取目标版本 tarball 并解开：`npm pack @earendil-works/pi-ai@<ver>`。
2. 用 `diff -r` 对照当前 `vendor/pi-ai/dist` 与旧版上游 `dist`，确认补丁点仍然
   存在（上游可能已自行修复，也可能挪位置）；逐条重新打上面两处补丁。
3. 同步 `vendor/pi-ai/package.json` 的 `version` 与 `dependencies`（上游会变：
   1.4.0→1.7.0 就新增了 `@earendil-works/pi-schema`、`@aws-sdk/credential-provider-node`，
   删掉了 `typebox`，并把 `@google/genai` 2→**3**(major)、`openai` 7.19→7.59、
   `pi-telemetry` 1.4→1.7），再同步根 `package.json` 里一一对应的钉死版本。
   成组钉死的依赖变了（新增 / 删除）时同步 `.github/dependabot.yml` 的 ignore——
   `tests/main/vendor-pins.test.ts` 会点名漏掉的那个。
4. `npm install` → `node scripts/update-vendor-pi-provenance.mjs`（清单 `package.json` 的哈希变了）
   → `npm run verify:vendor`（含「pi-ai 与应用共用同一份依赖」两项）→ `npm run typecheck`
   → `npm run test` → `npm run build` → `npm run check:bundle` → `npm run verify:dsh`
   → 打包后 `npm run verify:dsh -- --dist <win-unpacked>`（产物里 pi-ai 不得对成组钉死的依赖用自己的一份）。
5. **必须补一步真机冒烟**（否则不要合入）：至少对 Anthropic / OpenAI / Google /
   Bedrock 各跑一次真实流式对话 + 工具调用，确认 tool call 参数与增量输出正常。
   1.4.0→1.7.0 涉及 `@google/genai` major 升级，单测全打桩，覆盖不到真实流式解码。

> 当前状态（2026-11-28 复核）：上游最新 1.7.0，仓库停在 1.4.0。**刻意不升级** ——
> 升级需要上表第 5 步的真实 provider 冒烟，本机没有可用 key/额度，无法证明"升级不
> 破坏现有功能"。补丁清单与依赖 delta 已在此固化，具备条件时按手册执行即可。
> 注意 1.7.0 自己钉的 `@anthropic-ai/sdk` 是 0.129.0（不是 registry 的 `latest` 1.14.0）、
> `@smithy/node-http-handler` 4.12.1 与 `@aws-sdk/client-bedrock-runtime` 3.1127.0 都比根
> 现在的版本旧：这四个 SDK 的「最新」以 vendored pi-ai 的声明为准，`npm outdated` 对它们
> 报的不是可直接升的版本。

---

## Quality gates & defect playbook

提交前门禁（本地与 CI 一致）：

```bash
npm run typecheck && npm run lint && npm run test && npm run build \
  && npm run check:bundle && npm run ipc:contract && npm run prompt:lint \
  && npm run verify:vendor && npm run verify:dsh && npm run verify:eaa \
  && npm run doc:check
```

修缺陷/做巡检前先读 **[QUALITY_PLAYBOOK.md](./QUALITY_PLAYBOOK.md)**：
按「症状」索引缺陷类型（失败留垃圾、先截断后写、并发闸门、关停竞态、
静默成功、随机测试……），每种都给了检测命令、修复模板与本仓库实例批次。
循环轮次记录见 **[QUALITY_LOOP.md](./QUALITY_LOOP.md)**。
## Daily development loop

```bash
# Terminal 1: dev servers (auto-rebuild on change)
npm run dev

# Terminal 2: launch the Electron shell
npm run dev:electron
```

The dev servers watch the source and rebuild on change. The
Electron shell loads the renderer from `http://localhost:5173`
(with HMR) and the main process from the freshly-built
`dist/main/index.cjs`.

### What to expect

- **Edits to `src/renderer/**`** — HMR, the window updates in
  < 1 second without losing state.
- **Edits to `src/main/**`** — the main process rebuilds and the
  window reloads in 1–3 seconds.
- **Edits to `src/shared/**`** — both processes rebuild, the
  window reloads.
- **Edits to `agents/**`** — you need to click "Reload agents" in
  the Agents page (or restart).
- **Edits to `config/**`** — same as `agents/**`, plus the app
  re-reads the config on next agent load.

### Hot-reload limitations

- **Changes to `package.json`** — you need to restart `npm run dev`
  (or `npm ci` if the deps changed).
- **Changes to `vite.config.*.ts`** — restart `npm run dev`.
- **Changes to `electron-builder.yml`** — restart `npm run dev`
  (and the electron shell).
- **Changes to `biome.json`** — restart your editor (Biome needs
  to reload its config).

---

## Project structure

```
src/
├── main/                # Electron main process (Electron's embedded Node)
│   ├── ipc/             # IPC handler modules — one entry file per domain, handleIpc skeleton by default
│   ├── services/        # Service modules — incl. dsh/ (agent runtime), pi-ai/ (provider catalog), channels/
│   ├── preload/         # contextBridge bridge
│   ├── utils/           # logger etc.
│   └── index.ts         # main entry
├── renderer/            # React 19 renderer
│   ├── pages/           # page modules
│   ├── components/      # shared UI
│   ├── hooks/           # shared hooks (loading / confirm / mount-guard, ...)
│   ├── stores/          # Zustand stores
│   ├── i18n/            # zh-CN + en-US
│   ├── lib/             # typed IPC client
│   └── main.tsx         # renderer entry
└── shared/              # code shared by main + renderer
    ├── ipc-channels.ts  # IPC channel constants
    └── types/           # shared type modules
```

Exact counts (pages, routes, IPC channels, service files, stores, …)
are auto-generated — see the repository-scale table at the top of
[`ARCHITECTURE.md`](./ARCHITECTURE.md) (`npm run doc:stats`).

See [`ARCHITECTURE.md`](./ARCHITECTURE.md#where-to-read-the-code)
for a 30-minute reading order.

---

## Coding standards

### TypeScript

- **Strict mode** is on. `any` is allowed only at module
  boundaries (the IPC bridge can use `unknown` and validate with
  TypeBox).
- **Path aliases**: `@main/*`, `@renderer/*`, `@shared/*`.
- **No default exports** for modules with multiple exports; use
  named exports.
- **No circular dependencies** between `src/main/` and
  `src/renderer/`.
- All public functions have a JSDoc comment explaining the
  contract.

### React

- **Function components** only (no class components).
- **Hooks** follow the
  [rules of hooks](https://react.dev/reference/rules/rules-of-hooks).
- **No inline styles** for anything that needs to be themable;
  use the Tailwind utility classes or the CSS variables in
  `src/renderer/styles/globals.css`.
- **No hand-written `useEffect` + `setState` data loading** — use the
  shared hooks: `useIpcQuery` (single-source IPC load, stale-guarded),
  `useMultiLoader` (multi-source parallel load), or a Zustand store
  (`stores/lib/create-shared-list-store.ts` for list domains). The
  typed IPC client (`lib/ipc-client.ts`) is what those hooks call.

### Linting

- **Biome 2.3** is the source of truth. Run `npm run lint:fix` to
  auto-fix the safe ones.
- The custom a11y rules (`useButtonType`, `noLabelWithoutControl`,
  …) are `warn`, not `error`, but please address them in new
  code.

### File size

- Soft cap at **500 lines per file**. The current exception is
  `src/main/services/agent-service.ts` (1 031 lines) — it's on
  the refactor list.

### Naming

- Files: `kebab-case.ts` for non-component files; `PascalCase.tsx`
  for React components.
- Classes / types: `PascalCase`.
- Functions / variables: `camelCase`.
- Constants: `UPPER_SNAKE_CASE` for IPC channel names, `camelCase`
  for the rest.

### Error handling

- Never `catch` an error and ignore it. Either re-throw, log, or
  surface to the user via the toast store.
- Use `unknown` and narrow with `instanceof Error` or a type
  guard.
- The privacy engine and the EAA bridge are the two places where
  errors **must** be human-readable. Every other layer can be
  technical.

### i18n

- Every user-facing string in the renderer goes through `useT()`
  from `src/renderer/i18n/index.ts`.
- Add the new key to **both** `zh.json` and `en.json` in the same
  PR.
- The key naming convention is `domain.subdomain.label`, e.g.
  `agents.class-monitor.description`.

### Security

- Never log a real API key, a real student name, or a real phone
  number.
- The privacy engine is **always on** by default. If you need to
  disable it for a specific call, document the reason in a
  comment.
- The renderer **never** touches `fs`, `path`, `child_process`,
  or `ipcRenderer` directly. Everything goes through the preload
  bridge.

---

## TypeScript aliases

The project uses three path aliases:

| Alias | Maps to | Used in |
| --- | --- | --- |
| `@main/*` | `src/main/*` | Main process imports |
| `@renderer/*` | `src/renderer/*` | Renderer imports |
| `@shared/*` | `src/shared/*` | Both |

Defined in `tsconfig.json`:

```json
"paths": {
  "@main/*": ["src/main/*"],
  "@renderer/*": ["src/renderer/*"],
  "@shared/*": ["src/shared/*"]
}
```

The Vite configs (`vite.config.main.ts` and
`vite.config.renderer.ts`) re-define these aliases for the
bundler. If you add a new alias, update both `tsconfig.json` and
the relevant Vite config.

---

## The vendored pi-ai package

One `@earendil-works/*` package is still referenced as a local `file:`
dependency:

```json
"dependencies": {
  "@earendil-works/pi-ai": "file:./vendor/pi-ai"
},
"overrides": {
  "@earendil-works/pi-ai": "file:./vendor/pi-ai"
}
```

`pi-agent-core` is gone — the agent loop runs in a dsh subprocess (see
[The dsh agent runtime](#the-dsh-agent-runtime)). `pi-ai` stays because
the app reuses its provider/model catalog and LLM API surface, and
because dsh's own LLM adapter (`dsh-llm-pi-ai`) is built against it.

Provenance model:

- `vendor/pi-ai/dist/` and `package.json` come from the **published npm
  tarball** of `@earendil-works/pi-ai` 1.3.0. The vendored copy has no
  `src/` — you cannot edit provider sources in place.
- The one local modification ships as
  `scripts/patches/earendil-works__pi-ai@1.4.0.dsh-toolcall.patch`
  (DeepSeek Harness: removes per-delta re-parsing of streamed tool-call
  arguments).
- After touching anything in `vendor/pi-ai/`, run
  `node scripts/update-vendor-pi-provenance.mjs` to refresh
  `vendor/pi-ai/UPSTREAM.json` — the per-file sha256 manifest that lets
  `verify:vendor` and the drift tests do tamper detection
  (`--check` is the CI mode; it fails when the manifest no longer
  matches the tree).
- `npm run verify:vendor` (`scripts/verify-vendor.mjs`) validates the
  pin itself: version, `dist/` entry points, and that the key exports
  still import.

This means `git clone && npm ci` still works without any sibling
checkouts, and every deviation from upstream is either the recorded
patch or a `UPSTREAM.json` sha256 mismatch away from being caught.

---

## The dsh agent runtime

Model calls no longer run inside the Electron main process. The agent
loop talks to a **dsh subprocess** (`@deepseek-ai/dsh` 0.2.2-rc.5)
through `@deepseek-ai/dsh-sdk-client`, and the code owning that
conversation lives in `src/main/services/dsh/`:

| File | Responsibility |
| --- | --- |
| `runtime.ts` | Subprocess lifecycle: loads the ESM-only SDK client at runtime (hidden dynamic import), spawns `dsh --profile sdk`, JSONRPC `initialize` / `prompt` / `subscribe`, retires and respawns the subprocess when the provider/model route changes |
| `agent-facade.ts` | The Agent-shaped facade `agent/execution.ts` consumes: projects dsh turn events into `AgentEvent` and releases idle at turn end |
| `stream-mapper.ts` | dsh `SessionEvent` → renderer `StreamEvent` (the same event contract IPC pushes and the renderer already speak) |
| `tool-bridge.ts` | Per-run tool mounting: dsh has no tool-registration API, so each run gets its own MCP endpoint (served in-process by `eaa-mcp-server.ts` on `127.0.0.1`, Bearer-token protected) plus a one-endpoint cordis patch — that is what makes per-role least privilege possible |
| `im-host.ts` | The connection center: runs `dsh web` in its own `DSH_HOME` with `vendor/dsh-im` and the education plugins linked into the web profile (see [`ARCHITECTURE.md`](./ARCHITECTURE.md#the-connection-center-dsh-im)) |
| `skill-mount.ts` | Copies only the current role's skills into a dsh-discoverable directory and pins it with a `skill-filesystem` patch |

Two more files you will meet along the way: `hardening.ts` (the cordis
patch that turns off dsh's bundled harness tools — bash, file, web,
subagents, … — so a role only ever sees its own tool set) and
`dsh-node.ts` (the spawn hook that launches dsh with a stock Node
binary instead of Electron's own exe — dsh 0.2.1 rejects Electron
43.2.0's runtime fingerprint, and the packaged app ships that Node
binary in `vendor/dsh-node/`).

When you change anything under `src/main/services/dsh/`, run its test
suite:

```bash
npx vitest --run src/main/services/dsh
```

### Prepackage staging

`npm run prepackage` is the pack staging chain. npm runs it
automatically only before the script named `package`.
`package:installer` calls it explicitly (there is no
`prepackage:installer` hook, so this runs the chain once, not twice).
CI runs the chain once on every platform at the end of the
`quality-gates` job, then `verify:dsh` again, so a POSIX-only break in
the archives fails on a branch instead of at release time (batch 240;
`tests/main/ci-runtime-archives.test.ts` keeps that wiring). The steps are
`prebuild-check`, `stage-dsh-node`, `build-office-kit-asset`,
`compute-unpack-closure`, `stage-dsh-im-deps`, and
`build-dsh-archives` (the two STORE zips). The teacher pack does not
ship pnpm. Budgets, the retry rule, and the full pipeline are in
[INSTALLER_PACKING.md](./INSTALLER_PACKING.md).

`stage-dsh-node` skips only when `vendor/dsh-node/` already holds the
pinned Node version; any other version is replaced — copied from the
running Node when that is the pin (the CI path, no network), else
downloaded from the official dist and checked against
`SHASUMS256.txt` (`NODE_MIRROR` selects a mirror). `stage-dsh-im-deps`
skips when its output is already present. The runtime zip is rewritten
every time. Re-stage the connection-center dependencies by deleting
`vendor/dsh-im/node_modules/`. Deleting `vendor/dsh-node/` is no longer
needed: bump the pin and the next `prepackage` replaces the binary.

### Startup profile

`npm run startup:profile` launches the built app from the dev tree (a
temporary user data dir, a window flashes), hooks `Module._load` in the
main process, and reports how long the entry bundle took to load plus
every npm package loaded during startup and who required each one. It
then checks that the packages listed in
`scripts/lib/startup-lazy-externals.mjs` (`selfsigned`,
`@larksuiteoapi/node-sdk`, `xlsx`, `pinyin-pro`, `electron-updater`)
were **not** loaded at startup and exits non-zero otherwise
(`--assert-not none` to only look; `--wait <ms>` on a slow machine). Run
`npm run build` first. It also splits the packages loaded during startup
into those loaded **while the entry bundle was evaluating** (with each
one's inclusive cost, i.e. including the packages it pulled in) and
those loaded only afterwards: only the first group costs entry-bundle
time, so only those are worth making lazy. "Loaded during startup" is
not the same as "loaded by the entry bundle" — `cross-spawn`, for
example, is loaded by the `doctor` probe that `eaaBridge.initialize()`
fires, so making it lazy only moves its cost to the first spawn (this
was tried and reverted, see QUALITY_LOOP candidate 10). This is
local-only; CI keeps the source-level guard in
`tests/main/startup-lazy-externals.test.ts` (under `src/main` those
packages may only be loaded inside a function, never at module top
level). Before adding a package to the list, measure with the profile
that it really is loaded at startup, that the startup path does not
need it, and that the profile still passes afterwards.

### Lazy imports of npm packages: names read off the namespace

`tests/main/lazy-import-interop.test.ts` scans `src/main` for every
`await import('<package>')` of an npm package, requires each package to
be registered in its `LAZY_IMPORTS` table together with the names the
source reads off the namespace (plus the ones the scan derives), and
then loads every package **for real, in a clean Node child process with
native `import()`**, asserting those names are not `undefined`. Native
`import()` of a CommonJS package only exposes the named exports Node's
static analysis can recognise; `electron-updater`'s `autoUpdater` is a
lazily-constructing getter and is **not** among them, so
`services/updater-lazy.ts` reads `default.autoUpdater` instead
(`module.exports` is always reachable as `default`). Two things this
guard exists because they are invisible elsewhere:

- a `vi.mock('pkg', () => ({ name }))` factory returns whatever names
  the test asks for, so mocked tests pass even when the real namespace
  has no such name — mock the real shape (`{ default: { … } }` for a
  name read via `default`);
- inside the vitest process `import()` of a CommonJS package yields a
  namespace with all `module.exports` properties, so measuring there
  cannot show a missing named export.

When you add a `await import()` of an npm package under `src/main`, the
guard fails until the package is in the table; if a name is not visible
natively, read it through `default` and list it under `viaDefault`.

---

## The vendored Submitty schema reference

`vendor/submitty/` holds a small, pinned subset of the upstream
[Submitty](https://github.com/Submitty/Submitty) project (BSD-3-Clause):
the two authoritative PostgreSQL schema dumps
(`migration/migrator/data/{course_tables,submitty_db}.sql`) plus the
upstream `LICENSE.md`, recorded in `UPSTREAM.json` (tag / commit /
per-file sha256).

It is **not** the upstream application — the upstream PHP server is
never executed. The dumps are the **data-model blueprint** for the
built-in AI grading subsystem (「批改作业」 page): the native model in
`src/main/services/grading/` mirrors Submitty's grading chain
(`gradeable → gradeable_component → gradeable_component_mark →
grade_override`, with `autograding_testcase` as the per-item scoring
analogue of AI per-question grading).

Guard rails:

- `tests/main/submitty-vendor-drift.test.ts` fails when upstream
  renames/removes a table or column our native model maps from —
  pull a new reference, then update the mapping.
- `npm run verify:vendor` validates the pin (existence + sha256).
- `npm run rollback:vendor` also restores this directory.

Updating (upstream releases monthly, `vYY.MM.NN`):

```bash
npm run update:vendor:submitty                  # latest release tag
npm run update:vendor:submitty -- --tag v26.08.01
```

Then run the drift test; if red, update the native mapping before
committing. See `vendor/submitty/README.md` for details.

---

## Running tests

```bash
# Run all tests
npm run test

# Watch mode
npm run test:watch

# Run a specific file
npx vitest --run eaa-tools

# Run with coverage
npx vitest --run --coverage
```

The Vitest config has two projects:

- `renderer` (jsdom env) — tests under
  `src/renderer/**/__tests__/`
- `main` (node env) — tests under `src/main/**/__tests__/` and
  `tests/main/**`, plus the e2e tests under `tests/e2e/`

The e2e test exercises the full agent loop without spawning a
real Electron process. It's a good integration check.

### Conventions

- One test file per source file. `foo.ts` → `foo.test.ts`.
- One `describe` per exported function, one `it` per behavior.
- Test names read as sentences: `it('returns null when the
  student does not exist')`.
- Use real SQLite (in-memory or `node:os.tmpdir()`) for DB
  tests, not mocks.
- Temp dirs in tests come from `tests/main/helpers/temp-dir.ts`
  (`tempDir` / `tempDirAsync`); they are removed after each test.
  A dir shared by the whole file — created at `describe` level or
  reached during import (the `electron` mock's `getPath`) — uses
  `{ scope: 'file' }` and is removed after the last test.
  For the pattern `path.join(os.tmpdir(), 'some-fixed-name')` (an
  app dir, a per-test scratch dir) use `path.join(fileTmpDir(), …)`
  instead: `fileTmpDir()` is a per-file temp root, removed with
  everything under it when the file ends, so fixed names no longer
  sit in the shared system temp dir and no longer carry state from
  one run to the next. Inside `vi.hoisted` — which runs before every
  import — the imported helper is not initialised yet; write
  `await vi.hoisted(async () => { const { fileTmpDir } = await
  import('./helpers/temp-dir'); … })` and vitest waits for it before
  running the imports.
  Do not call `mkdtemp` directly, and do not reference
  `os.tmpdir()` in a test at all (neither call is allowed outside
  the allowlists) — `tests/main/test-temp-dir-hygiene.test.ts`
  fails on both, and its allowlists may only shrink
  (`NOT_YET_MIGRATED`: files still calling `mkdtemp`;
  `READ_ONLY_TMPDIR`: files that only mention the temp dir in an
  assertion or a fixture string). `npm run test:leaks` (optionally
  with a path keyword, or `-- --all` for every test file) runs
  the files one by one, each in its own private temp dir, and
  reports which leave entries behind.
- Source that reads `process.resourcesPath` at import time
  (`AgentService` and everything that pulls it in) needs the value
  pinned before the source is imported:
  `await vi.hoisted(async () => (await import('./helpers/fake-resources')).pinFakeResourcesPath())`.
  It pins a per-file dir (removed with the file) and restores the
  previous value afterwards. Do not hand-write
  `Object.defineProperty(process, 'resourcesPath', …)` with a shared
  path, and do not rely on "set only if unset": a value leaked by an
  earlier file in the same worker would be picked up silently.
- When a test uses the real `settingsService` (not a mock of it),
  `await settingsService.flush()` in `afterAll` **before** removing
  its dirs: `update()` / `reset()` save on a 500 ms throttle, and a
  timer still pending at teardown recreates the dir after the helper
  removed it. The same applies to any service that writes from a
  timer. As a last resort the helpers' dirs are tracked in the
  private temp dir and swept again when the whole run ends
  (`npm test` prints how many it had to re-sweep; they do not count
  as leftovers).
- Run tests through the npm scripts. `npm test`, `test:watch`,
  `test:coverage` and `test:stress` start vitest through
  `scripts/test-private-tmp.mjs`: the variable `os.tmpdir()` reads on
  that platform (`TEMP` / `TMP` on Windows, `TMPDIR` elsewhere)
  points at a private dir that is removed when the run ends, and
  whatever is left there is counted against `LEAK_BUDGET` (0 — a
  full run leaves nothing on Windows; macOS / Linux are held to the
  same by CI) and printed by name. `EA_TEST_TMP_ROOT=<dir>` keeps
  the private dir for inspection (the path is normalised to a native
  absolute path however you spell it). No other variable is
  touched — the environment stays as the real one, with one
  exception: the cache dir of the native-addon loader the `dsh`
  family uses (`NARB_NATIVE_CACHE_DIR`) is pointed into the private
  dir, since it would otherwise sit under `os.tmpdir()` forever and
  never clean itself up.
  A bare `npx vitest run` skips that and writes into the real
  system temp dir.
- A test suite that may be skipped on some platform (e.g. the e2e
  files, skipped where the `eaa` binary is missing) must not create
  its dirs at module level: vitest runs no hooks at all — not even a
  file-level `afterAll` — in a file where every test was skipped, so
  the dirs would never be cleaned. Create them lazily on first use
  (`createEaaEnv` in `tests/e2e/harness.ts`) or behind the same
  condition as the skip.
- When a test mocks `electron`, go through
  `tests/main/helpers/electron-mock.ts` instead of pointing `getPath`
  at the temp dir: `vi.mock('electron', async () => (await
  import('./helpers/electron-mock')).electronMock())`, with other
  members (`ipcMain`, `protocol`, `dialog`, …) passed as `extra`.
  `userData` is then a private dir removed when the file ends — after
  waiting for the real `settingsService` to finish any write it
  started (it persists the default data dir in its constructor; a
  write still in flight at teardown would recreate the dir).
- Renderer tests: wait for the state you assert on. `await
  waitFor(A)` followed by a synchronous read of B is a race
  whenever B is written by an effect or a later async step;
  `npm run test:slow` runs the renderer suite with every
  scheduler task delayed by 15 ms, which makes such races fail
  on nearly every run (CI runs it on all three platforms).
- Use `vi.fn()` for LLM / network mocks, but only at the IPC
  boundary, not deep in the service layer.

### Local gotcha: file-recycle layer vs. single-process vitest

On machines where the assistant shell wraps file deletes in a
recycle layer, running many test files in **one** vitest process
can exhaust that layer mid-run. The symptom is a startup crash —
`failed to load config … QWEN_RECYCLE_STOPPED` — **not** an
assertion failure. It is environmental, unrelated to your change,
and typically hits the tail of a long run.

Reliable pattern: **one fresh vitest process per test file**. The
repo ships a runner for the DSH/teacher regression set:

```bash
# Each file gets its own process; any real failure fails the run.
node tmp/run-dsh-regression.mjs

# "Test it three times" gate — three consecutive full rounds.
node tmp/run-regression-3x.mjs
```

The runner auto-retries a file **once** when (and only when) the
failure is the recycle-layer startup crash; genuine assertion
failures are never masked. If a whole round dies with
`QWEN_RECYCLE_STOPPED`, wait for the layer to recover and re-run
the affected files individually — they pass in isolation.

---

## Linting and formatting

```bash
# Lint (check only)
npm run lint

# Lint with auto-fix
npm run lint:fix

# Format (Biome's built-in)
npx biome format --write src/
```

Biome 2.3 enforces:

- 2-space indentation
- 100-character line width
- Single quotes for strings
- No semicolons (except where required)
- Trailing newline at end of file
- LF line endings (the `.editorconfig` will convert CRLF
  automatically on save)

The custom rules (`noExplicitAny: warn`, six a11y rules) are
also enforced.

---

## Debugging tips

### The main process

The main process logs go to:

- **DevTools console** (you can open it via View → Toggle
  Developer Tools in the Electron window)
- **Files in `userData/logs/main-*.log`** (5-level rotating,
  capped at 20 MB total)

To debug a specific issue:

1. Set the log level to `debug` in Settings → General.
2. Reproduce the issue.
3. Open the Logs page in Settings.
4. Filter by the relevant agent / handler.

### The renderer

The renderer is a normal Chromium devtools instance. Open
DevTools (View → Toggle Developer Tools or `Ctrl+Shift+I`) and
you have the full Chrome devtools.

The renderer console messages are also forwarded to the main
process logs (see `useForwardConsole` in
`src/renderer/hooks/useForwardConsole.ts`). Look for
`[Renderer N]` prefixed lines.

### The EAA bridge

The bridge logs every request and response at `debug` level.
See [`EAA_BRIDGE.md#debugging`](./EAA_BRIDGE.md#debugging) for
the full debug guide.

### The privacy engine

The privacy engine writes to `userData/eaa-data/privacy/audit.log`.
This is a separate file from the main log; it's append-only and
is the authoritative record of every `anonymize` /
`deanonymize` call.

---

## Common tasks

### Add a new IPC channel

1. Add the constant to `src/shared/ipc-channels.ts`.
2. Add the handler in the relevant
   `src/main/ipc/<domain>-handlers.ts` file.
3. Expose the method on `window.api` in
   `src/main/preload/index.ts`.
4. Add the method to the typed client in
   `src/renderer/lib/ipc-client.ts`.
5. Add a test in `tests/main/`.
6. Update the documentation (`docs/` and the relevant JSDoc).

### Add a new agent

See [`AGENT_AUTHORING.md`](./AGENT_AUTHORING.md) — it's a
5-minute process.

### Add a new page

1. Create the directory `src/renderer/pages/MyPage/`.
2. Create `MyPage.tsx` exporting the component.
3. Add the route to `src/renderer/App.tsx`.
4. Add the sidebar link in `src/renderer/layouts/MainLayout.tsx`.
5. Add the i18n keys to both `src/renderer/i18n/zh.json` and
   `en.json`.
6. Add a test in `src/renderer/pages/MyPage/__tests__/`.

### Update the bundled EAA binary

1. Bump the version in `core/eaa-cli/Cargo.toml`.
2. Bump the version in `core/eaa-cli/VERSION_HISTORY.md` (if it
   exists).
3. Build a release: `npm run build:eaa` (compiles from `core/eaa-cli/`
   source via `scripts/build-eaa.mjs`; requires the Rust toolchain).
4. Commit the new binary in
   `resources/eaa-binaries/<platform>/`.
5. Update the root `CHANGELOG.md`.

### Add a new LLM provider

There is no provider list in this repo to edit: `vendor/pi-ai` contains
only the built `dist/` of the published npm package — there is no
`src/` to drop a new provider file into. The chain today:

1. **Catalog data** — `builtinProviders()` from
   `@earendil-works/pi-ai/providers/all` (the vendored package) is the
   single source of provider + model metadata.
2. **Main-process consumers** —
   `src/main/services/pi-ai/providers.ts` (provider list, OAuth flags,
   display names) and `pi-ai/model-utils.ts` / `pi-ai/provider-models.ts`
   (model lists: static catalog + online fetch + user custom models).
3. **dsh subprocess routing** —
   `src/main/services/dsh/provider-patch.ts` declares a dsh route for
   every provider the app holds a key for (route names resolved by
   `route-names.ts`, including the built-in
   `deepseek → deepseek-official` alias and user renames under
   `settings.models.dshRoutes`). The API key itself never enters the
   patch file — only an env-var name; the value is injected into the
   subprocess environment at launch.

So adding a provider means:

1. Contribute the provider upstream in
   [`earendil-works/pi`](https://github.com/earendil-works/pi).
2. Once it ships in a published `pi-ai` release, upgrade the vendored
   copy (new tarball `dist/` + provenance refresh — see
   [The vendored pi-ai package](#the-vendored-pi-ai-package)).
3. If the provider needs custom endpoint or credential handling on the
   dsh side, extend `profile-overrides.ts` / `provider-patch.ts`
   accordingly.

---

## Contributing a change

See [`CONTRIBUTING.md`](../CONTRIBUTING.md) for the full
workflow. The short version:

```bash
# 1. Branch
git checkout -b feat/my-change main

# 2. Make the change
# ... edit files ...

# 3. Run the quality gates
npm run typecheck
npm run lint
npm run test

# 4. Commit
git add -A
git commit -m "feat(agents): add my new agent"

# 5. Push
git push origin feat/my-change

# 6. Open a PR
gh pr create --fill
```

CI runs the same four quality gates on every PR. Local green is
the contract.

### IPC contract checks

Two complementary modes (both must pass before pushing):

```bash
# Static — pure text parsing, no Electron needed (also runs in CI):
npm run ipc:contract

# Runtime — deep test against a LIVE app: invokes ~20 key window.api
# methods and validates return shapes against the contract.
# Needs the app running with CDP enabled:
ENABLE_CDP=1 EA_CDP_PORT=9444 npx electron .
EA_CDP_PORT=9444 npm run ipc:runtime
```

The runtime mode catches gaps static parsing cannot see (e.g. a
preload method removed while its channel constant survives, or a
handler returning an unexpected envelope).

A machine-readable snapshot of the preload surface also lives in
[`docs/ipc-api-dump.json`](./ipc-api-dump.json) — captured from a live
app over CDP (`capturedAt` 2026-09-06). After adding or changing a
preload API, regenerate it: launch the app with `ENABLE_CDP=1`, then
run `EA_CDP_PORT=9444 node scripts/devtools-cdp/cdp-api-dump.mjs`.

---

## Next steps

- [ARCHITECTURE.md](./ARCHITECTURE.md) — the big picture.
- [EAA_BRIDGE.md](./EAA_BRIDGE.md) — the bridge to the Rust
  backend.
- [AGENT_AUTHORING.md](./AGENT_AUTHORING.md) — how to write
  agents.
- [CONTRIBUTING.md](../CONTRIBUTING.md) — the contributor
  workflow.
