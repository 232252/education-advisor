// =============================================================
// QQ media/api — file URL 解码 + msg_seq 单调性
//
// 缺陷1: file:///C:/x 仅剥前缀,win32 path.resolve('/C:/x') 得
//        C:\C:\x → 本地媒体上传误报"文件不存在"。
// 缺陷2: nextMsgSeq 键数>1000 淘汰 500 键,被逐键序号归 1,
//        同 msgId 回复窗口内再发 seq 撞旧值被 QQ 判重丢弃。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { nextMsgSeq } from '../../src/main/services/channels/adapters/qq/api'
import { readLocalFileForUpload } from '../../src/main/services/channels/adapters/qq/media'

const tmpDir = path.join(fileTmpDir(), `qq-media-seq-${Date.now()}`)

afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('readLocalFileForUpload — file URL', () => {
  it('file:///  URL(含盘符)正确解码并读取', async () => {
    await fsp.mkdir(tmpDir, { recursive: true })
    const file = path.join(tmpDir, 'photo.jpg')
    await fsp.writeFile(file, Buffer.from([0xff, 0xd8, 0xff]))
    const url = pathToFileURL(file).href // file:///C:/.../photo.jpg
    const out = readLocalFileForUpload(url)
    expect(out.fileName).toBe('photo.jpg')
    expect(out.bytes.length).toBe(3)
  })

  it('裸绝对路径仍可读(不回归)', async () => {
    await fsp.mkdir(tmpDir, { recursive: true })
    const file = path.join(tmpDir, 'plain.bin')
    await fsp.writeFile(file, 'abc')
    const out = readLocalFileForUpload(file)
    expect(out.bytes.toString()).toBe('abc')
  })
})

describe('nextMsgSeq — 单调性', () => {
  it('同键序号严格递增', () => {
    const a = nextMsgSeq('seq-test-key')
    const b = nextMsgSeq('seq-test-key')
    expect(b).toBeGreaterThan(a)
  })

  it('大量键淘汰后,活跃键序号不回退到已用过的值', () => {
    const key = 'seq-survivor'
    const before = nextMsgSeq(key)
    // 制造 >1000 键触发淘汰
    for (let i = 0; i < 1100; i++) nextMsgSeq(`seq-flood-${i}`)
    const after = nextMsgSeq(key)
    expect(after).toBeGreaterThan(before)
  })
})