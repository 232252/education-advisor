// =============================================================
// vendored pi-ai 与应用共用同一份依赖(batch209)
//
// 缺陷形态:vendor/pi-ai 是以 file: 链接进来的本地包,它声明的依赖由 npm 单独解析。
// 根 package.json 里同一个包一旦升到它的声明之外,npm 就在 vendor/pi-ai/node_modules
// 下再装一份:应用与 pi-ai 各用一份 SDK(类型 / 运行时行为分叉),打包后两份都进
// app.asar(本机实测 typebox:根 1.4.7、pi-ai 自己一份 1.4.3,各约 1.55 MB / 1,400 个文件)。
// 文档里写着「字面一致」「共用应用树」,但此前没有任何检查 —— dependabot 只升根就漂了。
//
// 契约:
//   - SDK_PINS:必须与 vendor/pi-ai 字面一致的四个 SDK(应用代码也直接 import、与 pi-ai 共享类型);
//   - sdkPinMismatches(rootPkg, vendorPkg):四个 SDK 两边声明不一致的项;
//   - nestedRuntimeDeps(lock, vendorDir):锁文件里 vendor 自己的 node_modules 下的运行时依赖
//     (devDependencies 不算,它们不进产物);
//   - asarNestedPackages(asarHeader, packageDir):app.asar 头里某个包目录下嵌套的 node_modules
//     里有哪些包;asarCoPinnedNested:其中属于「成组钉死」的那些 —— pi-ai 在用自己的一份,
//     这才是产物上要拦的(其余嵌套是打包器按版本就近放置,正常);
//   - coPinnedWithVendor / dependabotIgnoredNames:两边都声明的依赖必须列进 dependabot 的 ignore
//     (dependabot 只会升根),否则它每周都会开一个「只升根」的 PR。
// =============================================================

/** 应用代码直接 import、又与 vendored pi-ai 共享类型的四个 SDK */
export const SDK_PINS = [
  '@anthropic-ai/sdk',
  '@aws-sdk/client-bedrock-runtime',
  '@google/genai',
  '@smithy/node-http-handler',
]

const declared = (pkg) => ({ ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) })

/** 四个 SDK 在根 package.json 与 vendor/pi-ai/package.json 里的声明是否字面一致。 */
export function sdkPinMismatches(rootPkg, vendorPkg, names = SDK_PINS) {
  const root = declared(rootPkg)
  const vendor = declared(vendorPkg)
  return names.flatMap((name) => {
    const a = root[name]
    const b = vendor[name]
    if (a !== undefined && a === b) return []
    const reason =
      a === undefined && b === undefined
        ? '两边都没声明'
        : a === undefined
          ? '根 package.json 没声明'
          : b === undefined
            ? 'vendor/pi-ai 没声明'
            : '两边声明不一致'
    return [{ name, root: a ?? null, vendor: b ?? null, reason }]
  })
}

/**
 * 锁文件里 vendor 自己的 node_modules 下的运行时依赖(即 npm 给它单独装的那一份)。
 * 没有这样的条目 → 空数组(它与根共用同一份)。
 */
export function nestedRuntimeDeps(lock, vendorDir = 'vendor/pi-ai') {
  const prefix = `${vendorDir}/node_modules/`
  return Object.entries(lock?.packages ?? {})
    .filter(([path, entry]) => path.startsWith(prefix) && !entry.dev && !entry.link)
    .map(([path, entry]) => ({ name: path.slice(prefix.length), version: entry.version ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * 根 package.json 与 vendor/pi-ai 两边都声明的运行时依赖:dependabot 只会升根,升了就会各装一份。
 * 只看 vendor 的 dependencies —— 它的 devDependencies(类型包、测试框架)不进产物,各用各的没关系。
 */
export function coPinnedWithVendor(rootPkg, vendorPkg) {
  const root = declared(rootPkg)
  return Object.keys(vendorPkg?.dependencies ?? {})
    .filter((name) => name in root)
    .sort()
}

/** .github/dependabot.yml 的 ignore 里列出的依赖名。 */
export function dependabotIgnoredNames(yamlText) {
  return new Set(
    [...String(yamlText).matchAll(/^\s*-\s*dependency-name:\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/gm)].map((match) => match[1]),
  )
}

/** asar 头里沿路径取节点;链接节点跟到目标(node_modules/@earendil-works/pi-ai → ../../vendor/pi-ai)。 */
export function asarNodeAt(header, segments) {
  // 链接目标是相对 asar 根的路径(形如 ../../vendor/pi-ai);目标总在包内,去掉回退段即可
  const targetOf = (node) => node.link.split('/').filter((part) => part && part !== '.' && part !== '..')
  const follow = (node, hops = 0) => {
    if (!node?.link || hops >= 8) return node
    return asarNodeAt(header, targetOf(node))
  }
  let node = follow(header)
  for (const segment of segments) {
    node = follow(node?.files?.[segment])
    if (!node) return null
  }
  return node
}

/** app.asar 头里,packageDir(如 node_modules/@earendil-works/pi-ai)下嵌套的 node_modules 里的包。 */
export function asarNestedPackages(header, packageDir) {
  const nested = asarNodeAt(header, [...packageDir.split('/').filter(Boolean), 'node_modules'])
  if (!nested?.files) return []
  const names = []
  for (const [first, node] of Object.entries(nested.files)) {
    if (!first.startsWith('@')) {
      names.push(first)
      continue
    }
    // scope 目录:下面每个子目录是一个包
    for (const name of Object.keys(node?.files ?? {})) names.push(`${first}/${name}`)
  }
  return names.sort()
}

/**
 * 成组钉死的依赖里,在 app.asar 中被嵌套到 packageDir(如 node_modules/@earendil-works/pi-ai)下的那些。
 * 这才是产物上要拦的:根与 pi-ai 两边都声明的包,pi-ai 却用了自己的一份。
 * 不能按「名字重复」判 —— 同一个包的不同版本各就各位是 node_modules 的常态
 * (electron-builder 打出的包里 https-proxy-agent 就有 9.1.0 / 7.0.6 / 5.0.1 三份,分属 pi-ai / gaxios / axios)。
 */
export function asarCoPinnedNested(header, rootPkg, vendorPkg, packageDir) {
  const coPinned = new Set(coPinnedWithVendor(rootPkg, vendorPkg))
  return asarNestedPackages(header, packageDir).filter((name) => coPinned.has(name))
}
