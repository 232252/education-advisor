import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'
import {
  FILE_REFERENCE_TTL_MS,
  newFileId,
  registerSessionFile,
  registerUploadedFile,
  resolveFileReference,
  resolveUploadedFile,
} from '../../src/main/services/webui/file-plane'

const root = path.join(fileTmpDir(), `file-plane-${Date.now()}`)
const uploads = path.join(root, 'uploads')
const workspace = path.join(root, 'workspace')
const file = path.join(uploads, 'notes.txt')

beforeAll(async () => {
  await fsp.mkdir(uploads, { recursive: true })
  await fsp.mkdir(workspace, { recursive: true })
  await fsp.writeFile(file, 'hello')
  await fsp.writeFile(path.join(workspace, 'result.csv'), 'a,b\n1,2\n')
})

afterAll(async () => {
  vi.useRealTimers()
  await fsp.rm(root, { recursive: true, force: true })
})

describe('WebUI file plane', () => {
  it('上传只以 opaque fileId 解析，且校验 owner 与上传根', async () => {
    const fileId = newFileId()
    await registerUploadedFile({ fileId, absolutePath: file, ownerClientId: 'client-a', uploadsDir: uploads })
    await expect(
      resolveUploadedFile(fileId, { ownerClientId: 'client-a', uploadsDir: uploads }),
    ).resolves.toMatchObject({ path: await fsp.realpath(file), name: 'notes.txt', size: 5 })
    await expect(
      resolveUploadedFile(fileId, { ownerClientId: 'client-b', uploadsDir: uploads }),
    ).rejects.toThrow('access denied')
    await expect(
      resolveUploadedFile(fileId, { ownerClientId: 'client-a', uploadsDir: workspace }),
    ).rejects.toThrow('root mismatch')
  })

  it('会话文件注册后只能由同一客户端解析', async () => {
    const fileId = newFileId()
    const sessionFile = path.join(workspace, 'result.csv')
    await registerSessionFile({
      fileId,
      absolutePath: sessionFile,
      rootDir: workspace,
      ownerClientId: 'client-a',
    })
    await expect(resolveFileReference(fileId, { ownerClientId: 'client-a' })).resolves.toMatchObject({
      kind: 'session',
      path: await fsp.realpath(sessionFile),
    })
    await expect(resolveFileReference(fileId, { ownerClientId: 'client-b' })).rejects.toThrow(
      'access denied',
    )
  })

  it('拒绝上传根外注册与过期 fileId', async () => {
    const outside = path.join(root, 'outside.txt')
    await fsp.writeFile(outside, 'secret')
    await expect(
      registerUploadedFile({
        fileId: newFileId(),
        absolutePath: outside,
        ownerClientId: 'client-a',
        uploadsDir: uploads,
      }),
    ).rejects.toThrow('outside')

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const fileId = newFileId()
    await registerUploadedFile({ fileId, absolutePath: file, ownerClientId: 'client-a', uploadsDir: uploads })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z').getTime() + FILE_REFERENCE_TTL_MS + 1)
    await expect(
      resolveUploadedFile(fileId, { ownerClientId: 'client-a', uploadsDir: uploads }),
    ).rejects.toThrow('expired')
  })

  it('拒绝看起来像 fileId 的任意字符串', async () => {
    await expect(
      resolveFileReference('C:\\secret\\notes.txt', { ownerClientId: 'client-a' }),
    ).rejects.toThrow('invalid fileId')
  })
})
