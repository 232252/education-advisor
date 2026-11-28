import { defineConfig, type Plugin } from 'vite'
import { resolve } from 'path'
import { collectOrphans } from './scripts/lib/dist-orphans.mjs'

// 主进程是 dist/main 里唯一产出带哈希 chunk 的构建,回收责任跟着它走:每次成功写出后,
// 把入口已经引用不到的旧 chunk 删掉(--watch 的每次重建同样生效)。
// 放在 writeBundle 而不是构建前清目录:构建中途失败时上一次的产物还在;preload.cjs 是
// 入口,永远不会被回收。判定规则见 scripts/lib/dist-orphans.mjs。
function gcMainOutdir(): Plugin {
  return {
    name: 'ea:gc-main-outdir',
    apply: 'build',
    writeBundle(options) {
      const dir = options.dir
      if (!dir) return
      const { removed, skipped, errors, undecidable } = collectOrphans(dir)
      if (removed.length > 0) {
        const bytes = removed.reduce((sum, item) => sum + item.bytes, 0)
        this.info(`[gc-main-outdir] 回收 ${removed.length} 个上一次构建的残留产物(${(bytes / 1048576).toFixed(1)} MiB)`)
      }
      for (const name of skipped) this.warn(`[gc-main-outdir] ${name} 比所有产物都新,疑似别的构建正在写,未回收`)
      for (const error of errors) this.warn(`[gc-main-outdir] 未能回收 ${error};打包前的 dist-orphans 门禁会拦下`)
      if (undecidable) this.warn('[gc-main-outdir] 找不到入口 index.cjs / preload.cjs,本次不回收任何产物')
    },
  }
}

// 主进程 Vite 配置
// 将 TypeScript 编译为 Node.js 可执行的 JS
// 适配 Electron 45 (Node.js 24.22 / Chromium 156)
export default defineConfig({
  plugins: [gcMainOutdir()],
  build: {
    ssr: true,
    outDir: 'dist/main',
    // 与 preload 共用 dist/main。清空目录会删掉 preload.cjs,窗口直接起不来。
    // 代价是带哈希的 chunk 只增不减——由上面的 gcMainOutdir 在每次写出后回收。
    emptyOutDir: false,
    lib: {
      entry: {
        index: resolve(import.meta.dirname, 'src/main/index.ts'),
        // preload 移至 vite.config.preload.ts 独立单文件内联构建
        // (sandboxed preload 的 require 只允许 'electron',不能有共享 chunk)
      },
      formats: ['cjs'],
    },
    rollupOptions: {
      external: [
        'electron',
        'better-sqlite3',
        'node-cron',
        'cross-spawn',
        'ws',
        'selfsigned',
        // PDF 栅格化运行时依赖(ssr 模式默认已 external,此处显式声明意图):
        // pdfjs-dist 子路径(legacy/build/pdf.mjs)经动态 import 引入
        /^pdfjs-dist(\/|$)/,
        /^@napi-rs\/canvas(\/|$)/,
      ],
    },
    target: 'node24',
    minify: false,
    // Sourcemaps reference files outside the app dir (../pi/packages/*/dist)
    // which electron-builder's asar check rejects. Disabled for packaging.
    // The CI build with `npm run build` (no electron-builder) keeps sourcemaps
    // via the --sourcemap flag below.
    sourcemap: false,
  },
  ssr: {
    // 主进程 ssr 模式 rollup 默认 external 所有依赖
    // noExternal 强制 rollup 把包内联到 bundle
    // - typebox: 1.x 是 ESM-only (package.json `type: "module"` + 所有 .mjs)，
    //   必须在 CJS 产物中由 rollup 转译
    // - @earendil-works/* (chord / pi-telemetry / pi-ai …): exports 只有
    //   "import" 没有 "require"/"default"。CJS 主进程 `require("@earendil-works/chord/context")`
    //   会抛 ERR_PACKAGE_PATH_NOT_EXPORTED，安装包启动只剩 Error 对话框。
    noExternal: [
      'typebox',
      /^@earendil-works\//,
      // pi-ai 0.87 的代理 Agent 是 ESM 9.x，仓库里其它包仍用能被 require 的 7.x。
      // 打进主进程包，避免运行时解析到旧版本。
      'http-proxy-agent',
      'https-proxy-agent',
      'agent-base',
    ],
  },
  resolve: {
    alias: {
      '@main': resolve(import.meta.dirname, 'src/main'),
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      // The @earendil-works/* packages are resolved through node_modules
      // (Junction links to ../pi/packages/*) — we intentionally do NOT
      // alias to ../pi/.../dist/index.js here, because electron-builder's
      // asar packer rejects files outside the app dir.
    },
  },
})
