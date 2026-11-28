// 给 fake-resources-helper.test.ts 用:模拟「源码在 import 期就读 process.resourcesPath」的那些模块
// (AgentService 的 constructor 就是这么钉配置目录的)。
export const resourcesPathAtImport = process.resourcesPath
