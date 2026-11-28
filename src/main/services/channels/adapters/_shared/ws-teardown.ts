// =============================================================
// _shared/ws-teardown — 长连接 WebSocket 的统一收尾(单一权威实现)
// =============================================================
// Node 的 EventEmitter 约定:'error' 事件没有监听器 → 直接抛出(未捕获异常)。
// ws 在 close() 之后仍可能吐 error(关闭握手期对端重置 / 非法帧 / TLS 中断):
// 长连接客户端若「removeAllListeners('error') 再 close()」,关闭期错误就成了
// uncaughtException —— 主进程靠全局兜底吞掉(状态未定义),vitest 直接判红
// (本机网络下全量随机红、海外 CI 却绿,极难复现)。
//
// 收尾顺序:摘业务监听(open / message / close)→ 把 error 监听换成**单个**
// no-op 汇 → close。挂汇与 close 是相邻的同步语句,而 I/O 事件只在事件循环
// 里派发,所以不存在「无 error 监听」的窗口。

/** 可被统一收尾的最小 WebSocket 形状(ws、各适配器的 WsLike、测试假实现均满足) */
export interface WsTeardownTarget {
  on(event: 'error', fn: (err: Error) => void): unknown
  /** 实现不支持时跳过摘监听(仍会挂 error 汇) */
  removeAllListeners?(event?: string): unknown
  close(code?: number, reason?: string): void
}

/** 各长连接客户端会挂的业务事件(其余事件无人监听) */
const BUSINESS_EVENTS = ['open', 'message', 'close'] as const

const swallowError = (): void => {
  /* 关闭期的迟到错误:socket 已废弃,无需处理,只需要有人接住 */
}

/** 保证 socket 上恰有一个 no-op error 汇(替换掉已有业务 error 处理器;幂等) */
export function ensureWsErrorSink(ws: WsTeardownTarget): void {
  try {
    ws.removeAllListeners?.('error')
  } catch {
    /* 实现不支持摘监听:只追加,多一个汇不影响正确性 */
  }
  try {
    ws.on('error', swallowError)
  } catch {
    /* 实现连 on 都失败:无从兜底,交调用方 close 的 try/catch */
  }
}

/**
 * 摘掉全部业务监听并关闭 socket;之后到达的任何事件都不抛、不触发业务回调。
 * close() 抛错(已断开)被吞。
 */
export function detachAndCloseWs(ws: WsTeardownTarget, code = 1000, reason = 'teardown'): void {
  // 按事件名逐个清理:无参 removeAllListeners() 在「子类覆写签名后把显式
  // undefined 传给 super」的实现上不清空监听器(钉钉 batch80 实测)
  for (const event of BUSINESS_EVENTS) {
    try {
      ws.removeAllListeners?.(event)
    } catch {
      /* 实现不支持摘监听 */
    }
  }
  ensureWsErrorSink(ws)
  try {
    ws.close(code, reason)
  } catch {
    /* 已断开 */
  }
}
