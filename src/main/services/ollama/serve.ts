// =============================================================
// Ollama serve 启停管理 — 后台子进程生命周期
//
// 启动 ollama serve(后台子进程,绑定 127.0.0.1:11434),
// 设计参照 eaa-bridge.ts 的原生二进制管理模式。
// =============================================================

import { spawn } from 'node:child_process'
import { log } from '../../utils/logger'
import { SERVE_WAIT_MS } from './constants'
import { isServeRunning, resolveBinaryPath } from './detection'

/** serve 子进程状态 */
export interface ServeState {
  /** 当前 serve 子进程(仅跟踪本服务启动的进程) */
  process: ReturnType<typeof spawn> | null
}

/** in-flight 启动锁: 检查-启动间无锁时并发调用各自 spawn,首个进程成孤儿。
 *  并发 startServe 共享同一次启动。 */
let startingPromise: Promise<boolean> | null = null
/**
 * batch179: 在途启动期间的"用户已点停止"标记。
 * 原实现 stop 只 kill 当前 state.process 就返回:若停止发生在 spawn 之前(还在
 * await isServeRunning()),进程随后才被拉起且没人 kill(孤儿占 11434);若发生
 * 在健康等待期,doStartServe 仍会返回 true —— 界面显示"已启动"、实际已停。
 * doStartServe 在 spawn 前与健康等待后都检查该标记,命中则自杀进程并返回 false。
 */
let stopRequested = false

/**
 * 启动 ollama serve(后台子进程)。
 * 如果 serve 已在运行,直接返回。
 * @returns 是否成功启动
 */
export async function startServe(state: ServeState): Promise<boolean> {
  // 防呆: 已有启动在途 → 共享同一次启动,不重复 spawn
  if (startingPromise) return startingPromise
  // batch179: 新一轮启动清除上一轮的停止意图
  stopRequested = false
  startingPromise = doStartServe(state).finally(() => {
    startingPromise = null
  })
  return startingPromise
}

async function doStartServe(state: ServeState): Promise<boolean> {
  // 已在运行
  if (await isServeRunning()) {
    log('info', 'ollama', 'serve already running')
    return true
  }

  const binPath = resolveBinaryPath()
  if (!binPath) {
    log('warn', 'ollama', 'no ollama binary found, cannot start serve')
    return false
  }
  // batch179: 在 await isServeRunning() 期间用户已点停止 → 不拉起进程
  if (stopRequested) {
    log('info', 'ollama', 'serve start cancelled before spawn')
    return false
  }

  // 启动 serve,设置环境变量
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OLLAMA_HOST: '127.0.0.1:11434',
    OLLAMA_ORIGINS: '*',
  }
  try {
    const serveProcess = spawn(binPath, ['serve'], {
      stdio: 'pipe',
      env,
      detached: false,
      windowsHide: true,
    })
    state.process = serveProcess
    // 消费 stdout/stderr 防止管道缓冲区满导致子进程挂起
    serveProcess.stdout?.on('data', () => {})
    serveProcess.stderr?.on('data', (d) => {
      log('debug', 'ollama', `serve stderr: ${d.toString().trim()}`)
    })
    serveProcess.on('error', (err) => {
      log('error', 'ollama', `serve process error: ${err.message}`)
      state.process = null
    })
    serveProcess.on('exit', (code) => {
      log('info', 'ollama', `serve process exited with code ${code}`)
      state.process = null
    })
    // 等待 serve 就绪
    await new Promise((r) => setTimeout(r, SERVE_WAIT_MS))
    // batch179: 等待期间用户点了停止 → 立刻杀掉刚拉起的进程,不谎报"已启动"
    if (stopRequested) {
      try {
        serveProcess.kill()
      } catch {
        // 已经退出/kill 失败都不影响"本次启动已取消"的结论
      }
      serveProcess.stdout?.destroy()
      serveProcess.stderr?.destroy()
      if (state.process === serveProcess) state.process = null
      log('info', 'ollama', 'serve start cancelled during wait')
      return false
    }
    const ready = await isServeRunning()
    if (ready) {
      log('info', 'ollama', 'serve started successfully')
    } else {
      log('warn', 'ollama', 'serve started but health check failed')
    }
    return ready
  } catch (err) {
    log('error', 'ollama', `failed to start serve: ${err}`)
    return false
  }
}

/** 停止 ollama serve(仅停止我们启动的子进程) */
export function stopServe(state: ServeState): void {
  // batch179: 让在途 doStartServe 感知停止(它可能在 spawn 前或健康等待中)
  stopRequested = true
  if (state.process && !state.process.killed) {
    // L-2 修复: 检查 kill() 返回值,失败时记录警告(可能权限不足或进程已退出)
    const killed = state.process.kill()
    if (killed) {
      log('info', 'ollama', 'serve stopped')
    } else {
      log('warn', 'ollama', 'failed to kill serve process (may require manual cleanup)')
    }
    // 销毁 stdout/stderr 流释放资源
    state.process.stdout?.destroy()
    state.process.stderr?.destroy()
  }
  state.process = null
}
