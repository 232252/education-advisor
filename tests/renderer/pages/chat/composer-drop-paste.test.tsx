// =============================================================
// Composer — 拖进来 / 粘贴进来的文件(ADR 0023 决策 9)
//
// 契约: 输入区接住拖拽(不让浏览器自己打开文件), 把文件交给 onDropFiles;
//       粘贴的图片交给 onPasteFiles, 不把文件名当文字粘进输入框;
//       只粘文字、或文字和文件一起粘时, 文字照常进输入框。
//       上传与读取在 useFileUpload 里(见 use-file-upload 测试)。
// =============================================================

import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../../../../src/renderer/pages/Chat/components/Composer'

const image = (name = 'image.png') => new File(['bytes'], name, { type: 'image/png' })
const transfer = (files: File[], types = files.length > 0 ? ['Files'] : []) =>
  ({ files, items: [], types }) as unknown as DataTransfer

function renderComposer(over: Record<string, unknown> = {}) {
  const inputRef = createRef<HTMLTextAreaElement>()
  const onDropFiles = vi.fn()
  const onPasteFiles = vi.fn()
  const onSend = vi.fn()
  const onInputChange = vi.fn()
  render(
    <Composer
      input=""
      onInputChange={onInputChange}
      inputRef={inputRef}
      onKeyDown={() => {}}
      placeholder="发送指令..."
      isStreaming={false}
      canSend
      uploadedFiles={[]}
      onUpload={() => {}}
      onRemoveFile={() => {}}
      onSend={onSend}
      onStop={() => {}}
      queuedCount={0}
      onDropFiles={onDropFiles}
      onPasteFiles={onPasteFiles}
      {...over}
    />,
  )
  const textarea = screen.getByRole('textbox')
  const zone = textarea.closest('[data-drop-zone]')
  if (!zone) throw new Error('Composer 没有拖放区')
  return { zone: zone as HTMLElement, textarea, onDropFiles, onPasteFiles, onSend, onInputChange }
}

const fire = (type: 'dragOver' | 'dragLeave' | 'drop', node: HTMLElement, dataTransfer: DataTransfer) => {
  const evt = createEvent[type](node, { dataTransfer })
  fireEvent(node, evt)
  return evt
}

afterEach(cleanup)

describe('Composer — 拖进来', () => {
  it('拖着东西经过输入区: 不让浏览器自己打开文件, 并提示「松开即可添加附件」', () => {
    const { zone } = renderComposer()
    const evt = fire('dragOver', zone, transfer([image()]))
    expect(evt.defaultPrevented).toBe(true)
    expect(screen.getByTestId('composer-drop-hint').textContent).toContain('松开即可添加附件')
  })

  it('拖离开: 提示消失', () => {
    const { zone } = renderComposer()
    fire('dragOver', zone, transfer([image()]))
    fire('dragLeave', zone, transfer([]))
    expect(screen.queryByTestId('composer-drop-hint')).toBeNull()
  })

  it('松手: 文件交给 onDropFiles, 不让浏览器打开文件, 也不会当成发送', () => {
    const { zone, onDropFiles, onSend } = renderComposer()
    const a = image('作业1.jpg')
    const b = new File(['t'], '笔记.txt', { type: 'text/plain' })
    // 先拖着经过(提示已经出来), 再松手
    fire('dragOver', zone, transfer([a, b]))
    expect(screen.getByTestId('composer-drop-hint')).toBeTruthy()
    const evt = fire('drop', zone, transfer([a, b]))
    expect(evt.defaultPrevented).toBe(true)
    expect(onDropFiles).toHaveBeenCalledTimes(1)
    const [payload] = onDropFiles.mock.calls[0] as [{ uploads: Array<{ file: File; name: string }>; skippedFolders: string[] }]
    expect(payload.uploads.map((item) => item.name)).toEqual(['作业1.jpg', '笔记.txt'])
    expect(payload.skippedFolders).toEqual([])
    expect(onSend).not.toHaveBeenCalled()
    // 松手之后提示收掉
    expect(screen.queryByTestId('composer-drop-hint')).toBeNull()
  })

  it('调用方没接拖放(老用法): 照样不让浏览器打开文件', () => {
    const { zone } = renderComposer({ onDropFiles: undefined })
    const evt = fire('drop', zone, transfer([image()]))
    expect(evt.defaultPrevented).toBe(true)
  })
})

describe('Composer — 粘贴', () => {
  const paste = (node: HTMLElement, clipboardData: Record<string, unknown>) => {
    const evt = createEvent.paste(node, { clipboardData })
    fireEvent(node, evt)
    return evt
  }

  it('粘贴图片: 交给 onPasteFiles, 不把文件名当文字粘进输入框', () => {
    const { textarea, onPasteFiles } = renderComposer()
    const pic = image()
    const evt = paste(textarea, { files: [pic], items: [], types: ['Files'], getData: () => '' })
    expect(evt.defaultPrevented).toBe(true)
    expect(onPasteFiles).toHaveBeenCalledTimes(1)
    const [uploads] = onPasteFiles.mock.calls[0] as [{ file: File; name: string }[]]
    expect(uploads.map((item) => [item.name, item.file])).toEqual([['粘贴图片-1.png', pic]])
  })

  it('只粘文字: 不交给 onPasteFiles, 也不拦着', () => {
    const { textarea, onPasteFiles } = renderComposer()
    const evt = paste(textarea, { files: [], items: [], types: ['text/plain'], getData: () => '你好' })
    expect(evt.defaultPrevented).toBe(false)
    expect(onPasteFiles).not.toHaveBeenCalled()
  })

  it('文字和文件一起粘(从别的软件里复制): 文件交给 onPasteFiles, 文字照常进输入框', () => {
    const { textarea, onPasteFiles } = renderComposer()
    const pic = image()
    const evt = paste(textarea, { files: [pic], items: [], types: ['text/plain', 'Files'], getData: () => '一段说明' })
    expect(evt.defaultPrevented).toBe(false)
    expect(onPasteFiles).toHaveBeenCalledTimes(1)
  })

  it('调用方没接粘贴(老用法): 不处理, 也不拦着', () => {
    const { textarea, onPasteFiles } = renderComposer({ onPasteFiles: undefined })
    const evt = paste(textarea, { files: [image()], items: [], types: ['Files'], getData: () => '' })
    expect(evt.defaultPrevented).toBe(false)
    expect(onPasteFiles).not.toHaveBeenCalled()
  })
})
