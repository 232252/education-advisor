// 假的 dsh-sdk-client 入口：dsh-handshake-driver 的用例在子进程里把驱动脚本接到它上面。
//
// 行为由环境变量 EA_FAKE_SDK_MODE 定：ok（握手成功）/ reject（握手失败）。
// 构造时收到的选项逐行追加到 EA_FAKE_SDK_OPTIONS 指的文件 —— 用例据此看驱动脚本传了什么。
// 构造时起一个没人清的定时器：事件循环因此不会自己排空，只有 close() 被调用才会清。
// 驱动脚本握手失败后若不关客户端，进程就不会退出 —— 这正是 batch235 要钉住的那一点。
import { appendFileSync } from 'node:fs'

export class HarnessClient {
  constructor(options) {
    appendFileSync(process.env.EA_FAKE_SDK_OPTIONS, `${JSON.stringify(options)}\n`)
    this.keepAlive = setInterval(() => {}, 1000)
  }

  async initialize() {
    if (process.env.EA_FAKE_SDK_MODE === 'reject') throw new Error('fake: initialize timed out')
    return { serverInfo: { name: 'fake-runtime', version: '0.0.0' } }
  }

  async close() {
    clearInterval(this.keepAlive)
  }
}
