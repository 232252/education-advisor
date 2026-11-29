// =============================================================
// dsh 家族的 pin 对齐(batch214)
//
// @deepseek-ai/dsh-* 是一组用精确 peer 版本互相钉死的包:四个直接依赖、npm 的安装脚本白名单
// (allowScripts)里的版本键、dsh-version.ts 的兜底值必须写同一个版本,否则要么 npm ci 解析失败,
// 要么安装脚本被白名单挡住,要么教师端提示文案报错版本。
// dependabot 只会逐个升,所以这四个直接依赖列在 .github/dependabot.yml 的 ignore 里;
// 升级规程见 docs/DEVELOPMENT.md「dsh 小升级实操」。
//
// 契约:
//   - DSH_DIRECT:根 package.json 里直接声明的四个 dsh 包;
//   - dshDirectPins(pkg):[{ name, version }];
//   - dshPinMismatches(pkg):与第一个成员版本不同的那些(没声明、或写成范围,都算不同);
//   - allowScriptVersions(pkg, name):allowScripts 里某个包的版本键。
// =============================================================

/** 根 package.json 直接声明的 dsh 包 */
export const DSH_DIRECT = [
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-sdk-client',
  '@deepseek-ai/dsh-sdk-protocol',
  '@deepseek-ai/dsh-session',
]

const declared = (pkg) => ({ ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) })

/** @returns {{ name: string, version: string | undefined }[]} */
export function dshDirectPins(pkg) {
  const deps = declared(pkg)
  return DSH_DIRECT.map((name) => ({ name, version: deps[name] }))
}

/** 精确版本:1.2.3、1.2.3-rc.1、1.2.3+build.1 —— 没有 ^ ~ * 空格这些交给解析器的写法 */
const isExact = (version) => typeof version === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)

/**
 * 与基准版本(第一个精确版本)不同的直接依赖:没声明、写成范围、或版本不同。
 * 只接受精确版本:这组包彼此的 peer 依赖写的是精确版本,根里写范围等于把一致性交给解析器猜。
 * @returns {{ name: string, version: string | undefined, expected: string | undefined }[]}
 */
export function dshPinMismatches(pkg) {
  const pins = dshDirectPins(pkg)
  const expected = pins.find((pin) => isExact(pin.version))?.version
  return pins.filter((pin) => !isExact(pin.version) || pin.version !== expected).map((pin) => ({ ...pin, expected }))
}

/**
 * npm 安装脚本白名单(pkg.allowScripts,形如 { "@deepseek-ai/dsh-subprocess-local@0.2.2-rc.5": true })
 * 里 name 的版本键。
 * @returns {string[]}
 */
export function allowScriptVersions(pkg, name) {
  const prefix = `${name}@`
  return Object.keys(pkg?.allowScripts ?? {})
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length))
    .sort()
}
