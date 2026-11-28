// scripts/stage-dsh-node.mjs
// =============================================================
// 暂存随包的独立 Node:打包后 dsh 子进程用它启动(dsh 拒绝 Electron 内置运行时的指纹)。
// 版本口径、下载与校验都在 scripts/lib/node-runtime.mjs,这里只做三件事:
//   1. 钉住的 Node 必须满足已安装 dsh 的 engines.node —— 不满足直接失败,不带病打包;
//   2. 暂存到 vendor/dsh-node(已暂存且版本一致则不动;版本不同则替换);
//   3. 暂存好的 Node 必须能离线拉起 dsh --version(此前没有任何地方真正验证过这一点)。
// 此前只要 vendor/dsh-node 里已有 node 就「already staged」:本机那份是 09-30 暂存的
// v22.23.2,之后一直被原样打进每个本地包。
// =============================================================

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DSH_NODE_VERSION,
  bootsDsh,
  probeNodeVersion,
  satisfiesNodeRange,
  stageNodeRuntime,
} from './lib/node-runtime.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dshDir = join(root, 'node_modules', '@deepseek-ai', 'dsh')
const dsh = JSON.parse(readFileSync(join(dshDir, 'package.json'), 'utf8'))
const engines = dsh.engines?.node
if (typeof engines !== 'string') {
  console.error(`[node-runtime] @deepseek-ai/dsh@${dsh.version} 没有声明 engines.node,无法校验随包 Node`)
  process.exit(1)
}
if (!satisfiesNodeRange(`v${DSH_NODE_VERSION}`, engines)) {
  console.error(
    `[node-runtime] 随包 Node ${DSH_NODE_VERSION} 不满足 dsh ${dsh.version} 的 engines.node ${engines}。` +
      '升 scripts/lib/node-runtime.mjs 里的 DSH_NODE_VERSION(与 .github/workflows 的 node-version 同步)。',
  )
  process.exit(1)
}

const result = await stageNodeRuntime({
  destDir: join(root, 'vendor', 'dsh-node'),
  cacheDir: join(root, 'build', 'node-runtime'),
})

const binRel = typeof dsh.bin === 'object' && dsh.bin ? dsh.bin.dsh : dsh.bin
const dshReported = bootsDsh(result.binary, join(dshDir, binRel))
console.log(
  `[node-runtime] dsh ${dsh.version} 要求 node ${engines};随包 node ${probeNodeVersion(result.binary)}(${result.source})可离线拉起 dsh --version → ${dshReported}`,
)
