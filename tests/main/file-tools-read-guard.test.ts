// =============================================================
// batch 196 — 读取类工具会把「凭据/应用私有数据」发给模型
//
// 缺陷:read_file / list_dir / read_excel / read_image 的路径来自模型,读到的内容
// 会**发往模型服务商**。历史注释一直声称 validateFilePath 有「14 个敏感路径
// 黑名单」,但当前实现只挡 `..` —— 注释与实现漂移,实际没有任何凭据保护:
// 模型(或被注入的提示词)可以读 <userData>/keystore.enc、渠道 state、
// ~/.ssh/id_rsa、~/.aws/credentials 等并原样上传。
//
// 契约:
//   1) 应用数据目录内(agent_outputs 除外)→ 拒绝;
//   2) 常见凭据文件/目录(.ssh / .aws/credentials / .netrc / .pgpass /
//      .git-credentials / .config/gcloud)→ 拒绝;
//   3) 教师文档/临时目录等普通路径照常可读;四类工具统一口径。
// =============================================================

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const root = `${tmpBase}${sep}read-guard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    root,
    userData: `${root}${sep}userData`,
    docs: `${root}${sep}documents`,
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return mocks.userData
      throw new Error(`Unexpected path: ${name}`)
    },
    isPackaged: false,
  },
}))
vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
// 图片解码不在本用例范围:只验证守卫在读取前拦截
vi.mock('../../../src/main/services/grading/media-prep', () => ({
  downscaleToAiJpeg: async () => new Uint8Array([1, 2, 3]),
}))

const { readFileTool, listDirTool, readExcelTool, readImageTool } = await import(
  '../../../src/main/services/file-tools'
)
const { assertReadableTarget } = await import('../../../src/main/services/files/security')

beforeAll(() => {
  mkdirSync(mocks.userData, { recursive: true })
  mkdirSync(mocks.docs, { recursive: true })
  // 造一个"应用私有数据"文件与一个普通教师文档
  writeFileSync(path.join(mocks.userData, 'keystore.enc'), 'secret')
  writeFileSync(path.join(mocks.docs, 'report.md'), '# report')
})
afterAll(() => {
  rmSync(mocks.root, { recursive: true, force: true })
})

describe('读取工具 — 凭据/应用私有数据保护', () => {
  it('read_file 读应用数据目录 → 拒绝;读教师文档 → 正常', async () => {
    await expect(
      readFileTool.execute('r1', { path: path.join(mocks.userData, 'keystore.enc') }),
    ).rejects.toThrow(/受保护/)

    const ok = await readFileTool.execute('r2', { path: path.join(mocks.docs, 'report.md') })
    expect(String((ok.content[0] as { text: string }).text)).toContain('# report')
  })

  it('list_dir / read_excel / read_image 同口径拒绝应用数据目录', async () => {
    await expect(listDirTool.execute('r3', { path: mocks.userData })).rejects.toThrow(/受保护/)

    const xlsx = path.join(mocks.userData, 'x.xlsx')
    writeFileSync(xlsx, 'x')
    await expect(readExcelTool.execute('r4', { path: xlsx })).rejects.toThrow(/受保护/)

    const png = path.join(mocks.userData, 'x.png')
    writeFileSync(png, 'x')
    await expect(readImageTool.execute('r5', { path: png })).rejects.toThrow(/受保护/)
  })

  it('常见凭据路径(.ssh / .aws/credentials / .netrc)拒绝', () => {
    const home = os.homedir()
    expect(() => assertReadableTarget(path.join(home, '.ssh', 'id_rsa'))).toThrow(/凭据/)
    expect(() => assertReadableTarget(path.join(home, '.aws', 'credentials'))).toThrow(/凭据/)
    expect(() => assertReadableTarget(path.join(home, '.netrc'))).toThrow(/凭据/)
    // 普通 home 文件不受影响(回归锚)
    expect(() => assertReadableTarget(path.join(home, 'Desktop', 'lesson.md'))).not.toThrow()
  })
})
