import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'
import { buildRemoteAgent } from '../../scripts/build-remote-agent.mjs'

describe('build-remote-agent', () => {
  it('以 CGO_ENABLED=0 构建当前平台，并清除其他平台残留', () => {
    const root = path.join(fileTmpDir(), 'remote-build')
    mkdirSync(path.join(root, 'server'), { recursive: true })
    writeFileSync(path.join(root, 'server', 'go.mod'), 'module example\n')
    const outputDir = path.join(root, 'resources', 'ea-remote')
    mkdirSync(outputDir, { recursive: true })
    writeFileSync(path.join(outputDir, 'ea-remote.exe'), 'stale windows')
    writeFileSync(path.join(outputDir, 'ea-remote'), 'stale unix')

    const run = vi.fn((_command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      const output = args[args.indexOf('-o') + 1]
      writeFileSync(output, 'binary')
      return { status: 0 }
    })
    const result = buildRemoteAgent({
      root,
      platform: 'linux',
      arch: 'x64',
      env: {},
      run,
    })

    expect(run).toHaveBeenCalledWith(
      'go',
      ['build', '-trimpath', '-ldflags', '-s -w', '-o', result.output, './cmd/ea-remote'],
      expect.objectContaining({
        cwd: path.join(root, 'server'),
        shell: false,
        env: expect.objectContaining({ CGO_ENABLED: '0', GOOS: 'linux', GOARCH: 'amd64' }),
      }),
    )
    expect(result.bytes).toBe(6)
    expect(path.basename(result.output)).toBe('ea-remote')
    expect(readdirSync(outputDir)).toEqual(['ea-remote'])
  })
})
