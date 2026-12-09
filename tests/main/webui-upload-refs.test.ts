// =============================================================
// 对话附件的 fileId → 上传暂存文件的真实路径
//
// 走 Web 桥的界面（手机、局域网浏览器，以及同样走桥的桌面主窗口）上，对话页的回形针选出来的文件
// 先上传、拿到的只是一个不透明 fileId。渲染层把它写在「绝对路径: …」后面交给模型，模型拿它看不了图、
// 也交给不了建批改任务的工具（beta.24–beta.28 的回归）。主进程在把对话交给模型运行之前，
// 把**属于这次调用**的 fileId 换成上传暂存文件的真实路径；认不出的一律不换。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { newFileId, registerUploadedFile } from '../../src/main/services/webui/file-plane'
import { UNAVAILABLE_UPLOAD_NOTE, findUploadIds, materializeUploadRefs } from '../../src/main/services/webui/upload-refs'
import { tempDirAsync } from './helpers/temp-dir'

/** 真实形态的 fileId: f_ + 32 个 base64url 字符 */
const idBody = (char: string) => `f_${char.repeat(32)}`

/**
 * 登记一个上传文件。resolvedPath 是解析出来会得到的那个路径: 文件平面解析时会做 realpath,
 * 与登记时的写法可以不一样——Windows 的 CI 上临时目录是 8.3 短名(RUNNER~1), macOS 上 /var 是 /private/var 的链接。
 */
async function stageUpload(ownerClientId: string, name = '作业1.jpg') {
  const root = await tempDirAsync('ea-upload-refs-')
  const uploadsDir = path.join(root, 'uploads')
  await fsp.mkdir(uploadsDir, { recursive: true })
  const absolutePath = path.join(uploadsDir, name)
  await fsp.writeFile(absolutePath, 'not-a-real-jpeg')
  const fileId = newFileId()
  await registerUploadedFile({ fileId, absolutePath, ownerClientId, uploadsDir, name })
  return { fileId, absolutePath, resolvedPath: await fsp.realpath(absolutePath), uploadsDir }
}

const ctx = (uploadsDir: string, clientId = 'c1') => ({ clientId, uploadsDir })

describe('findUploadIds — 从一段对话文字里认出 fileId', () => {
  it('认得出真实形态的(f_ + 32 个字符), 同一个只算一次', async () => {
    const a = newFileId()
    const b = newFileId()
    expect(findUploadIds(`绝对路径: ${a}\n另一个 ${b}\n又是 ${a}`)).toEqual([a, b])
  })

  it('短的、形状不对的、普通词里带 f_ 的都不算', () => {
    expect(findUploadIds('f_abc f_1234567890123456789x! of_foo f_中文中文中文中文中文中文中文')).toEqual([])
    expect(findUploadIds('')).toEqual([])
  })

  it('夹在长标识符中间的不算: 前面紧挨着字母数字的、后面还接着编号字符的', () => {
    // 前面紧挨一个字符 → 那个 f_ 不是开头
    expect(findUploadIds(`xf_${'A'.repeat(32)}`)).toEqual([])
    // 后面还接一个编号字符 → 长度就不是 32 了
    expect(findUploadIds(`f_${'A'.repeat(32)}x`)).toEqual([])
    // 两头被空白、标点、中文、换行包着才算
    const id = idBody('A')
    expect(findUploadIds(`路径:${id}，\n（见 ${id}）`)).toEqual([id])
  })
})

describe('materializeUploadRefs — 属于这次调用的 fileId 换成真实路径', () => {
  it('换掉全部出现的地方; resolved 带上路径与原文件名', async () => {
    const up = await stageUpload('c1')
    const out = await materializeUploadRefs(
      `帮我改了\n--- 文件: 作业1.jpg ---\n绝对路径: ${up.fileId}\n再说一次 ${up.fileId}`,
      ctx(up.uploadsDir),
    )
    expect(out.text).toBe(
      `帮我改了\n--- 文件: 作业1.jpg ---\n绝对路径: ${up.resolvedPath}\n再说一次 ${up.resolvedPath}`,
    )
    expect(out.resolved).toEqual([{ fileId: up.fileId, path: up.resolvedPath, name: '作业1.jpg' }])
    expect(out.unresolved).toEqual([])
  })

  it('不是这个连接上传的: 不换、不泄露路径, 原样留着并在末尾说明', async () => {
    const up = await stageUpload('someone-else')
    const out = await materializeUploadRefs(`绝对路径: ${up.fileId}`, ctx(up.uploadsDir))
    expect(out.text).toBe(`绝对路径: ${up.fileId}\n\n${UNAVAILABLE_UPLOAD_NOTE}${up.fileId}`)
    expect(out.text).not.toContain(up.absolutePath)
    expect(out.text).not.toContain(up.resolvedPath)
    expect(out.resolved).toEqual([])
    expect(out.unresolved).toEqual([up.fileId])
  })

  it('注册根不一样(别的界面的暂存目录): 不换', async () => {
    const up = await stageUpload('c1')
    const other = await tempDirAsync('ea-upload-refs-other-')
    const out = await materializeUploadRefs(`绝对路径: ${up.fileId}`, ctx(other))
    expect(out.resolved).toEqual([])
    expect(out.unresolved).toEqual([up.fileId])
  })

  it('没有连接身份或暂存目录(定时任务、渠道消息): 什么都不解析, 原样留着并说明', async () => {
    const up = await stageUpload('c1')
    const out = await materializeUploadRefs(`绝对路径: ${up.fileId}`, { clientId: undefined, uploadsDir: up.uploadsDir })
    expect(out.text).toContain(`绝对路径: ${up.fileId}`)
    expect(out.text).toContain(UNAVAILABLE_UPLOAD_NOTE)
    expect(out.text).not.toContain(up.absolutePath)
  })

  it('没登记过的 / 已过期的 fileId: 不换, 说明里列出来', async () => {
    const up = await stageUpload('c1')
    const ghost = newFileId()
    const out = await materializeUploadRefs(
      `A ${up.fileId}\nB ${ghost}`,
      ctx(up.uploadsDir),
      { now: () => Date.now() + 8 * 24 * 60 * 60 * 1000 },
    )
    // 7 天的 TTL 一到, 登记过的那个也认不出了
    expect(out.resolved).toEqual([])
    expect(out.unresolved).toEqual([up.fileId, ghost])
    expect(out.text.startsWith(`A ${up.fileId}\nB ${ghost}`)).toBe(true)
  })

  it('文字里没有 fileId: 一字不改', async () => {
    const out = await materializeUploadRefs('你好，帮我看看这份作业', { clientId: 'c1', uploadsDir: 'C:/x' })
    expect(out).toEqual({ text: '你好，帮我看看这份作业', resolved: [], unresolved: [] })
  })

  it('说明里让模型告诉教师重新选文件, 不要猜路径', () => {
    expect(UNAVAILABLE_UPLOAD_NOTE).toContain('重新选择文件')
    expect(UNAVAILABLE_UPLOAD_NOTE).toContain('不要')
  })
})
