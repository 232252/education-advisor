// =============================================================
// adapters/mqtt — MQTT 薄客户端骨架(mqtt.js;配置齐则可连)
// =============================================================

import type {
  ChannelConfigValidation,
  ChannelRunStatus,
  InboundMessage,
  OutboundContent,
  PushTarget,
} from '@shared/types'
import { log } from '../../../../utils/logger'
import type { ChannelAdapter, ChannelRuntimeContext } from '../../types'
import { MQTT_MANIFEST_ID, mqttManifest } from './manifest'

type MqttClientLike = {
  on(event: string, cb: (...args: unknown[]) => void): void
  subscribe(topic: string): void
  publish(topic: string, payload: string, cb?: (err?: Error | null) => void): void
  end(force: boolean, opts: Record<string, unknown>, cb?: () => void): void
}

/** batch143: 发布回调上限。mqtt.js 在离线队列(queueQoSZero)下不回调,
 *  broker 不回 PUBACK 时也不回调;无上限则 sendReply/push 永挂,
 *  通道停止/重连时整条回复管线被死连接拖住。 */
export const MQTT_PUBLISH_TIMEOUT_MS = 10_000

export class MqttChannelAdapter implements ChannelAdapter {
  readonly id = MQTT_MANIFEST_ID
  readonly manifest = mqttManifest
  private client: MqttClientLike | null = null
  private status: ChannelRunStatus = 'disabled'
  private detail?: string
  private connectedAt?: number
  private lastMessageAt?: number
  private publishTopic = ''

  async validateConfig(
    ctx: Pick<ChannelRuntimeContext, 'config' | 'getSecret'>,
  ): Promise<ChannelConfigValidation> {
    const host = String(ctx.config.host ?? '').trim()
    if (!host) return { ok: false, message: 'Broker 主机未填写', field: 'host' }
    const sub = String(ctx.config.subscribeTopic ?? '').trim()
    if (!sub) return { ok: false, message: '订阅 Topic 未填写', field: 'subscribeTopic' }
    const pub = String(ctx.config.publishTopic ?? '').trim()
    if (!pub) return { ok: false, message: '发布 Topic 未填写', field: 'publishTopic' }
    return { ok: true }
  }

  async connect(ctx: ChannelRuntimeContext): Promise<void> {
    const host = String(ctx.config.host ?? '').trim()
    const port = Number(ctx.config.port ?? 1883)
    const username = String(ctx.config.username ?? '').trim() || undefined
    const password = ((await ctx.getSecret('password')) ?? '').trim() || undefined
    const tls = ctx.config.tls === true
    const subscribeTopic = String(ctx.config.subscribeTopic ?? '').trim()
    this.publishTopic = String(ctx.config.publishTopic ?? '').trim()
    const protocol = tls ? 'mqtts' : 'mqtt'
    const url = `${protocol}://${host}:${port}`

    ctx.bridge.onStatus({ status: 'connecting' })
    this.status = 'connecting'

    let mqttMod: { connect: (url: string, opts?: Record<string, unknown>) => MqttClientLike }
    try {
      mqttMod = (await import('mqtt')) as unknown as {
        connect: (url: string, opts?: Record<string, unknown>) => MqttClientLike
      }
    } catch {
      this.status = 'error'
      this.detail = '未安装 mqtt 依赖:请执行 npm i mqtt'
      ctx.bridge.onStatus({ status: 'error', detail: this.detail, lastErrorAt: Date.now() })
      throw new Error(this.detail)
    }

    await new Promise<void>((resolve, reject) => {
      const client = mqttMod.connect(url, {
        username,
        password,
        reconnectPeriod: 0,
        connectTimeout: 10_000,
      })
      this.client = client
      // batch56: 失败路径统一清理 — 原 error/超时只 clearTimeout,不 end
      // 客户端、不清 this.client → 重试累积活套接字,disconnect 后仍转发幽灵消息。
      const failConnect = (err: Error): void => {
        cleanup()
        if (this.client === client) this.client = null
        try {
          client.end(true, {})
        } catch {
          /* ignore */
        }
        reject(err)
      }
      const timer = setTimeout(() => {
        failConnect(new Error('MQTT 连接超时'))
      }, 12_000)
      const cleanup = () => clearTimeout(timer)
      client.on('connect', () => {
        cleanup()
        try {
          client.subscribe(subscribeTopic)
        } catch (err) {
          failConnect(err instanceof Error ? err : new Error(String(err)))
          return
        }
        this.status = 'connected'
        this.connectedAt = Date.now()
        this.detail = undefined
        ctx.bridge.onStatus({ status: 'connected', connectedAt: this.connectedAt })
        resolve()
      })
      client.on('error', (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        this.status = 'error'
        this.detail = msg
        ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
        failConnect(new Error(msg))
      })
      // batch73: 运行期断线 — broker 断开只发 close/offline(不一定发 error),
      // reconnectPeriod:0 不自动重连。原实现无监听 → status 停留 connected、
      // client 非空,sendReply/push 向死客户端 publish 返回 {} 假成功丢回复。
      const handleRuntimeDisconnect = (): void => {
        // 仅处理当前活跃客户端的运行期断线;disconnect 已清引用/失败已清理的跳过
        if (this.client !== client) return
        cleanup()
        this.client = null
        this.status = 'error'
        this.detail = 'MQTT 连接已断开'
        this.connectedAt = undefined
        ctx.bridge.onStatus({ status: 'error', detail: this.detail, lastErrorAt: Date.now() })
        try {
          client.end(true, {})
        } catch {
          /* ignore */
        }
      }
      client.on('close', handleRuntimeDisconnect)
      client.on('offline', handleRuntimeDisconnect)
      client.on('message', (topic: unknown, payload: unknown) => {
        // batch56: disconnect/失败后 this.client 已清,迟到消息不再转发(防幽灵入站)
        if (this.client !== client) return
        this.lastMessageAt = Date.now()
        const text =
          typeof payload === 'string'
            ? payload
            : Buffer.isBuffer(payload)
              ? payload.toString('utf8')
              : String(payload ?? '')
        const msg: InboundMessage = {
          channel: this.id,
          providerMessageId: `mqtt:${String(topic)}:${Date.now()}`,
          chat: { id: String(topic), type: 'p2p' },
          sender: { id: String(topic) },
          text,
          attachments: [],
          receivedAt: Date.now(),
        }
        ctx.bridge.onMessage(msg)
        ctx.bridge.onStatus({
          status: 'connected',
          connectedAt: this.connectedAt,
          lastMessageAt: this.lastMessageAt,
        })
      })
    })
    log('info', 'mqtt', `connected ${url} sub=${subscribeTopic}`)
  }

  async disconnect(): Promise<void> {
    const client = this.client
    this.client = null
    if (client) {
      await new Promise<void>((resolve) => {
        try {
          client.end(true, {}, () => resolve())
        } catch {
          resolve()
        }
      })
    }
    this.status = 'disabled'
  }

  getStatus() {
    return {
      status: this.status,
      detail: this.detail,
      connectedAt: this.connectedAt,
      lastMessageAt: this.lastMessageAt,
    }
  }

  /** batch109: 等发布回调 — 原 publish 后直接返回 {},broker 拒发/断线
   *  竞态窗口内发布失败异步走 error 事件,回复已报成功但实际丢失。
   *  batch143: 回调可能永不发生(离线排队 / 无 PUBACK / 客户端已死),
   *  无上限会永挂;超时即拒绝,并保证只落定一次。 */
  private publishChecked(topic: string, text: string): Promise<void> {
    const client = this.client
    if (!client) return Promise.reject(new Error('MQTT 未连接'))
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (err?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (err) reject(err)
        else resolve()
      }
      const timer = setTimeout(() => {
        finish(new Error('MQTT 发布超时'))
      }, MQTT_PUBLISH_TIMEOUT_MS)
      try {
        client.publish(topic, text, (err) => {
          finish(err ? (err instanceof Error ? err : new Error(String(err))) : undefined)
        })
      } catch (err) {
        // 同步抛出(客户端已销毁/参数非法)同样落定,不留给超时兜底
        finish(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async sendReply(_msg: InboundMessage, content: OutboundContent): Promise<{ messageId?: string }> {
    if (!this.client || !this.publishTopic) throw new Error('MQTT 未连接')
    await this.publishChecked(this.publishTopic, content.text)
    return {}
  }

  async push(target: PushTarget, content: OutboundContent): Promise<{ messageId?: string }> {
    if (!this.client) throw new Error('MQTT 未连接')
    const topic = target.chatId || this.publishTopic
    if (!topic) throw new Error('缺少发布 Topic')
    await this.publishChecked(topic, content.text)
    return {}
  }
}

export function createMqttAdapter(): ChannelAdapter {
  return new MqttChannelAdapter()
}

export { MQTT_MANIFEST_ID, mqttManifest }
