# Third-Party Notices

Education Advisor is distributed under the [MIT License](./LICENSE).

This project bundles or links the third-party components listed below. Each entry
records the version, license, and where the full license text lives. Vendored
code keeps its license and copyright notice, and those notices must ship with
every copy of this software (including packaged builds). `vendor/pi-ai` is the
published 1.4.0 tarball plus one documented patch; other vendored trees are
unmodified upstream files.

If you believe a component is listed incorrectly or is missing, please open an
issue.

---

## Vendored source code (redistributed verbatim)

These directories contain third-party code committed directly into this
repository under `vendor/`. Each carries its own license file and an
`UPSTREAM.json` provenance manifest (repo, version, and a SHA-256 for every
file) so drift can be detected.

### `@earendil-works/pi-ai` — MIT

- **Version**: 1.4.0
- **License file**: [`vendor/pi-ai/LICENSE`](./vendor/pi-ai/LICENSE)
- **Provenance**: [`vendor/pi-ai/UPSTREAM.json`](./vendor/pi-ai/UPSTREAM.json)
- **Upstream**: <https://github.com/earendil-works/pi> (`packages/ai`)
- **Copyright**: Copyright (c) 2025 Mario Zechner
- **Modification**: `scripts/patches/earendil-works__pi-ai@1.4.0.dsh-toolcall.patch` (from DeepSeek Harness) stops re-parsing streamed tool-call arguments on every delta. The final parse at the end of the call is unchanged. `dist/api/bedrock-converse-stream.lazy.js` uses a static import so the desktop bundle actually emits the Bedrock module.
- **Used by**: the model catalog consumed by DeepSeek Harness (`@deepseek-ai/dsh-llm-pi-ai`) and by connection tests, grading, and model selection.

### Submitty SQL schema — BSD-3-Clause

- **License file**: [`vendor/submitty/LICENSE.md`](./vendor/submitty/LICENSE.md)
- **Provenance**: [`vendor/submitty/UPSTREAM.json`](./vendor/submitty/UPSTREAM.json)
- **Upstream**: <https://github.com/Submitty/Submitty>
- **Copyright**: Copyright (c) 2014-2026, Submitty team. All rights reserved.
- **Used by**: reference schema for the grading subsystem (`vendor/submitty/sql/`)

BSD-3-Clause is compatible with MIT redistribution. The full notice and
disclaimer are reproduced below.

<details>
<summary>Submitty BSD 3-Clause License (full text)</summary>

```
BSD 3-Clause License

Copyright (c) 2014-2026, [Submitty team](AUTHORS.md)
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

</details>

---

## Derived code (ported from third-party projects)

Unlike `vendor/`, the code below is **not** a verbatim copy: protocol and
parity logic was studied from the upstream project and rewritten in
TypeScript for this codebase. It is still a derivative work of the
upstream, so the upstream license and attribution travel with it. The
license text is committed byte-for-byte under `THIRD-PARTY-LICENSES/`, and
`scripts/lib/repo-notices.mjs` folds it into the installer's
`resources/THIRD-PARTY-NOTICES.txt`. The build fails if that file is missing
or its SHA-256 no longer matches the value registered in the script.

### QwenPaw channel logic — Apache-2.0

- **Upstream**: <https://github.com/agentscope-ai/QwenPaw>
- **Copyright**: Copyright 2025 The QwenPaw Authors
- **License file**: [`THIRD-PARTY-LICENSES/QwenPaw/LICENSE`](./THIRD-PARTY-LICENSES/QwenPaw/LICENSE)
  — verbatim copy of the upstream `LICENSE`, SHA-256
  `5906ce05514e804061d128a8b8cfb2c4743b62c934fa580f795fffd1efe96c49`.
- **Used by**: `src/main/services/channels/adapters/_shared/` (`acl.ts`,
  `debounce.ts`, `reconnect.ts`, `health.ts`) and the `yuanbao/`, `xiaoyi/`,
  `feishu/`, `qq/` and `weixin/` adapters.
- **Derived from**: the upstream channel `BaseChannel` helpers (ACL gate,
  inbound debounce, reconnect backoff, health diagnostics); `yuanbao/`
  (protobuf descriptors under `proto/`, `ConnMsg` codec, sign-token auth,
  COS media upload); `xiaoyi/` (A2A dual-WebSocket client, AK/SK headers);
  `media.py`-style send-image / send-file parity for Feishu, QQ text
  sanitising, and the WeChat typing-ticket flow.
- **Modifications**: rewritten in TypeScript; the protobuf descriptors are
  kept as JSON descriptor files. Lifecycle hardening added in this
  repository: connection generations and an interruptible open phase,
  shared socket teardown, outbound-media source guards, fail-closed ACL
  parsing, bounded session caches, and opt-in defaults for new behaviour
  (see `docs/QUALITY_LOOP.md`, batches 198–202).

---

## Go remote-access dependencies (statically linked into `ea-remote`)

The optional remote-access Agent bundles the Go modules locked in
[`server/go.mod`](./server/go.mod). Their upstream license texts are reproduced
with module/version headings and trailing whitespace normalized in
[`THIRD-PARTY-LICENSES/go/REMOTE_ACCESS_LICENSES.txt`](./THIRD-PARTY-LICENSES/go/REMOTE_ACCESS_LICENSES.txt).
The packaging notice gate pins that file's SHA-256.

| License | Modules |
| --- | --- |
| MIT | `github.com/coder/websocket`, all `github.com/pion/*` modules, `github.com/xtaci/smux` |
| BSD-3-Clause | `github.com/google/uuid`, `github.com/wlynxg/anet`, `golang.org/x/crypto`, `golang.org/x/net`, `golang.org/x/sys`, `golang.org/x/time` |
| Apache-2.0 | `github.com/puzpuzpuz/xsync/v4` |

No RustDesk, noVNC or websockify code is included.

---

## npm dependencies

Installed via npm; license texts are available in each package under
`node_modules/<name>/LICENSE`. Grouped by declared license:

### Permissive (no special obligations beyond notice retention)

| License | Packages |
| --- | --- |
| MIT | `@deepseek-ai/dsh-sdk-client`, `@larksuiteoapi/node-sdk`, `better-sqlite3`, `cross-spawn`, `electron-updater`, `imapflow`, `lxgw-wenkai-webfont`, `mqtt`, `pinyin-pro`, `selfsigned`, `typebox`, `uqr`, `ws`, `react`, `react-dom`, `react-router-dom`, `@napi-rs/canvas`, and build tooling (46 total) |
| Apache-2.0 | `pdfjs-dist`, `xlsx`, `echarts`, `sharp`, `typescript` (5 total) |
| BSD-2-Clause | `mammoth` |
| BSD-3-Clause | `protobufjs` (yuanbao `ConnMsg` codec) |
| ISC | `node-cron`, `yaml`, `lucide-react` |
| MIT-0 | `nodemailer` |
| BlueOak-1.0.0 | `rimraf` |
| MIT OR Apache-2.0 | `@biomejs/biome` (dual-licensed; used under MIT) |

**`xlsx` is Apache-2.0 (SheetJS Community Edition, © SheetJS LLC).** npm's copy
stopped at 0.18.5, which carries two high-severity advisories; since batch230 this
project installs the SheetJS CDN tarball
(`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`, pinned in `package-lock.json`
with its hash). The LICENSE shipped in that tarball is byte-identical to 0.18.5's.
(An earlier note here said later releases had moved to a proprietary license; that
applies to SheetJS Pro, not to the Community Edition.)

### Fonts — SIL Open Font License 1.1

Bundled webfonts are redistributed under the OFL-1.1, which permits bundling
provided the fonts are not sold by themselves and any derivative keeps the
reserved font name.

| Package | Font | License |
| --- | --- | --- |
| `@fontsource/jetbrains-mono` | JetBrains Mono | OFL-1.1 |
| `@fontsource-variable/inter` | Inter | OFL-1.1 |
| `lxgw-wenkai-webfont` | LXGW WenKai | MIT (per package metadata) |

### Build-only / platform binaries

These are used to build or package the app and are not part of the shipped
application logic:

- `electron`, `electron-builder`, `@electron/rebuild`, `rcedit` — MIT
- `vite`, `vitest`, `@vitest/coverage-v8` — MIT
- `typescript` — Apache-2.0
- `@biomejs/biome` — MIT OR Apache-2.0
- `tailwindcss`, `@tailwindcss/postcss`, `postcss` — MIT
- `jsdom`, `@testing-library/*` — MIT
- `@napi-rs/canvas` and `@napi-rs/canvas-win32-x64-msvc` — MIT
- `rimraf` — BlueOak-1.0.0

---

## Rust dependencies (`core/eaa-cli`)

The EAA data engine is compiled from source in this repository
(`core/eaa-cli`). Its dependency tree is pinned by `Cargo.lock`; all crates are
used under permissive licenses (MIT / Apache-2.0 / BSD / ISC). Run
`cargo license` inside `core/eaa-cli` for a full inventory. Because the engine
is compiled from first-party source at build time, no third-party Rust binary
is redistributed here.

---

## Verification

```bash
npm run verify:vendor                       # vendored packages + provenance
node scripts/update-vendor-pi-provenance.mjs --check   # vendored file hashes
node -e "import('./scripts/lib/repo-notices.mjs').then(m => m.collectRepoNotices(process.cwd()))"
                                           # derived-code license text (QwenPaw): present + SHA-256 matches
```
