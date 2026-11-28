// =============================================================
// batch 158 — QQ 门户扫码绑定(onboard 原覆盖率 0%)
//
// 缺陷:begin/poll 直接 `res.json()`,门户偶发返回 HTML/空体(网关 502、维护页)
// 时抛原生 SyntaxError("Unexpected token '<'"),教师侧无从下手;poll 侧
// `data.data ?? {}` 遇到脏形状(字符串/数组)时 status 得 undefined → 一律
// pending,二维码已过期也不提示,教师对着界面永远等。
// 契约:非 JSON / 结构异常 → 可读错误(带 HTTP 状态或明确文案),不抛原生解析错;
//      业务状态 2/3/1/0 → confirmed/expired/scanned/pending,凭据缺失即 error。
// =============================================================

import { createCipheriv, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { beginQqQrBind, pollQqQrBind } from '../../../src/main/services/channels/adapters/qq/onboard'
import {
  decodePollToken,
  encodePollToken,
} from '../../../src/main/services/channels/adapters/qq/crypto-bind'

/** 造一个最小 Response 桩 */
function res(opts: {
  ok?: boolean
  status?: number
  json?: unknown
  raw?: string
}): Response {
  return {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    json: async () => {
      if (opts.raw !== undefined) return JSON.parse(opts.raw) // 故意抛,模拟 HTML
      return opts.json
    },
    text: async () => opts.raw ?? JSON.stringify(opts.json ?? null),
  } as unknown as Response
}

/** 按门户格式加密 secret:base64(iv[12] || ciphertext+tag) */
function encryptBindSecret(secret: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, ct, tag]).toString('base64')
}

/** 从 begin 返回的 pollToken 里取回 aesKey(测试构造密文用) */
function aesKeyOf(pollToken: string): string {
  return decodePollToken(pollToken).aesKey
}

describe('beginQqQrBind', () => {
  it('成功:返回带 task_id/source 的扫码地址 + 可解码的 pollToken', async () => {
    const fetchImpl = vi.fn(async () =>
      res({ json: { retcode: 0, data: { task_id: 'task-9' } } }),
    ) as unknown as typeof fetch
    const r = await beginQqQrBind(fetchImpl)
    expect(r.scanUrl).toContain('task_id=task-9')
    expect(r.scanUrl).toContain('source=')
    expect(decodePollToken(r.pollToken).taskId).toBe('task-9')
  })

  it('HTTP 非 2xx:抛带状态码的错误', async () => {
    const fetchImpl = vi.fn(async () =>
      res({ ok: false, status: 502, json: {} }),
    ) as unknown as typeof fetch
    await expect(beginQqQrBind(fetchImpl)).rejects.toThrow('HTTP 502')
  })

  it('非 JSON 响应:抛可读错误(不再是 Native SyntaxError)', async () => {
    const fetchImpl = vi.fn(async () =>
      res({ status: 200, raw: '<html>维护中</html>' }),
    ) as unknown as typeof fetch
    await expect(beginQqQrBind(fetchImpl)).rejects.toThrow('返回的不是 JSON')
  })

  it('结构异常(数组):抛可读错误', async () => {
    const fetchImpl = vi.fn(async () => res({ json: [] })) as unknown as typeof fetch
    await expect(beginQqQrBind(fetchImpl)).rejects.toThrow('返回结构异常')
  })

  it('业务 retcode 非 0:带门户文案', async () => {
    const fetchImpl = vi.fn(async () =>
      res({ json: { retcode: 4001, msg: 'rate limited' } }),
    ) as unknown as typeof fetch
    await expect(beginQqQrBind(fetchImpl)).rejects.toThrow('rate limited')
  })

  it('缺 task_id:明确报错', async () => {
    const fetchImpl = vi.fn(async () =>
      res({ json: { retcode: 0, data: {} } }),
    ) as unknown as typeof fetch
    await expect(beginQqQrBind(fetchImpl)).rejects.toThrow('empty task_id')
  })
})

describe('pollQqQrBind', () => {
  const tokenOf = (taskId = 'task-9', key = randomBytes(32).toString('base64')) =>
    encodePollToken(taskId, key)

  it('无效 pollToken:返回 error 而不是抛错', async () => {
    const r = await pollQqQrBind('not-a-token', (async () => res({ json: {} })) as typeof fetch)
    expect(r).toEqual({ status: 'error', message: '无效的登录会话' })
  })

  it('待扫码/已扫码/已过期三态映射', async () => {
    const mk = (status: number) =>
      (async () => res({ json: { retcode: 0, data: { status } } })) as typeof fetch
    expect((await pollQqQrBind(tokenOf(), mk(0))).status).toBe('pending')
    expect((await pollQqQrBind(tokenOf(), mk(1))).status).toBe('scanned')
    expect((await pollQqQrBind(tokenOf(), mk(3))).status).toBe('expired')
  })

  it('确认态:解密 secret 并回填 appId/clientSecret/userOpenId', async () => {
    const aesKey = randomBytes(32).toString('base64')
    const token = encodePollToken('task-9', aesKey)
    const secret = 'sec-abcdef'
    const fetchImpl = (async () =>
      res({
        json: {
          retcode: 0,
          data: {
            status: 2,
            bot_appid: 102000000,
            bot_encrypt_secret: encryptBindSecret(secret, aesKey),
            user_openid: 'openid-1',
          },
        },
      })) as typeof fetch
    const r = await pollQqQrBind(token, fetchImpl)
    expect(r.status).toBe('confirmed')
    if (r.status !== 'confirmed') throw new Error('unreachable')
    expect(r.credentials).toEqual({
      appId: '102000000',
      clientSecret: secret,
      userOpenId: 'openid-1',
    })
    // 顺带锁 aesKey 解析链路
    expect(aesKeyOf(token)).toBe(aesKey)
  })

  it('确认态但缺 appid/secret → error(不把半套凭据写进 keystore)', async () => {
    const aesKey = randomBytes(32).toString('base64')
    const fetchImpl = (async () =>
      res({ json: { retcode: 0, data: { status: 2, bot_appid: 1 } } })) as typeof fetch
    const r = await pollQqQrBind(encodePollToken('t', aesKey), fetchImpl)
    expect(r).toEqual({ status: 'error', message: 'Missing app_id or secret' })
  })

  it('密文无法解密(密钥不匹配)→ error 而非抛错', async () => {
    const otherKey = randomBytes(32).toString('base64')
    const fetchImpl = (async () =>
      res({
        json: {
          retcode: 0,
          data: { status: 2, bot_appid: 1, bot_encrypt_secret: encryptBindSecret('x', otherKey) },
        },
      })) as typeof fetch
    const r = await pollQqQrBind(encodePollToken('t', randomBytes(32).toString('base64')), fetchImpl)
    expect(r).toEqual({ status: 'error', message: 'Secret decryption failed' })
  })

  it('HTTP 非 2xx:带状态的 error', async () => {
    const fetchImpl = (async () => res({ ok: false, status: 503, json: {} })) as typeof fetch
    const r = await pollQqQrBind(tokenOf(), fetchImpl)
    expect(r).toEqual({ status: 'error', message: 'poll_bind_result HTTP 503' })
  })

  it('非 JSON 响应:可读 error(不再抛原生解析错)', async () => {
    const fetchImpl = (async () =>
      res({ status: 200, raw: '<html>502 Bad Gateway</html>' })) as typeof fetch
    const r = await pollQqQrBind(tokenOf(), fetchImpl)
    expect(r.status).toBe('error')
    expect((r as { message?: string }).message).toContain('返回的不是 JSON')
  })

  it('data 脏形状(字符串/数组)→ error,不静默停在 pending', async () => {
    for (const dirty of ['oops', [1, 2]]) {
      const fetchImpl = (async () =>
        res({ json: { retcode: 0, data: dirty } })) as typeof fetch
      const r = await pollQqQrBind(tokenOf(), fetchImpl)
      expect(r).toEqual({ status: 'error', message: 'poll_bind_result 返回结构异常' })
    }
  })

  it('业务 retcode 非 0:带门户文案', async () => {
    const fetchImpl = (async () =>
      res({ json: { retcode: 4003, msg: 'task not found' } })) as typeof fetch
    const r = await pollQqQrBind(tokenOf(), fetchImpl)
    expect(r).toEqual({ status: 'error', message: 'task not found' })
  })
})
