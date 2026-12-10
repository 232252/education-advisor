// =============================================================
// 输入区 (composer) — 已上传文件列表 + 自动增高输入框 + 发送/停止
// 拖进来 / 粘贴进来的文件(ADR 0023): 这里只接住事件、交给 useFileUpload(上传与读取在那里)。
// =============================================================

import { Paperclip } from 'lucide-react'
import { memo, type RefObject, useCallback, useEffect, useState } from 'react'
import { Button } from '../../../components/Button'
import { useT } from '../../../i18n'
import { cn } from '../../../lib/ui-utils'
import type { UploadedFile } from '../lib/chat-message'
import {
  type DropPayload,
  type PendingUpload,
  pendingFromClipboard,
  pendingFromDataTransfer,
} from '../lib/dropped-files'
import { SlashCommandMenu } from './SlashCommandMenu'

interface ComposerProps {
  input: string
  onInputChange: (v: string) => void
  inputRef: RefObject<HTMLTextAreaElement | null>
  onKeyDown: (e: React.KeyboardEvent) => void
  placeholder: string
  isStreaming: boolean
  canSend: boolean
  uploadedFiles: UploadedFile[]
  onUpload: () => void
  onRemoveFile: (idx: number) => void
  onSend: () => void
  onStop: () => void
  /** P2-7: 排队待发消息数(运行中发送时入队) */
  queuedCount: number
  /** 紧凑布局：左右留白收窄（外面还有顶栏与底部标签栏） */
  compact?: boolean
  /** 把文件拖到输入区松手(收下的文件 + 没法收的文件夹) */
  onDropFiles?: (payload: DropPayload) => void
  /** 往输入框里粘贴图片或文件 */
  onPasteFiles?: (items: PendingUpload[]) => void
}

/** 底部输入区：文件上传 + 多行输入 + 发送/停止按钮 */
export const Composer = memo(function Composer({
  input,
  onInputChange,
  inputRef,
  onKeyDown,
  placeholder,
  isStreaming,
  canSend,
  uploadedFiles,
  onUpload,
  onRemoveFile,
  onSend,
  onStop,
  queuedCount,
  compact = false,
  onDropFiles,
  onPasteFiles,
}: ComposerProps) {
  const { t } = useT()
  const [dragging, setDragging] = useState(false)

  // 输入框自动增高：1→6 行平滑增长，超过 6 行才滚动（发送后清空也会复位）
  // input 作为触发器依赖：内容变化(含发送后 setInput(''))时重新调整高度
  // biome-ignore lint/correctness/useExhaustiveDependencies: input 是有意触发器，effect 体内通过 inputRef 读取 DOM
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [input])

  // 拖着东西经过输入区: 不拦的话浏览器会离开应用、自己打开这个文件
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setDragging(true)
  }, [])
  // 在输入区内部的子元素之间移动也会触发 dragleave: 只在真的离开输入区时收掉提示
  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragging(false)
  }, [])
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      // 同上; 没接拖放的调用方也不让浏览器把文件打开
      e.preventDefault()
      setDragging(false)
      onDropFiles?.(pendingFromDataTransfer(e.dataTransfer))
    },
    [onDropFiles],
  )
  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (!onPasteFiles) return
      const items = pendingFromClipboard(e.clipboardData)
      if (items.length === 0) return
      // 剪贴板里同时有文字(从别的软件里连图带字复制)时让文字照常粘进去, 只把文件接走;
      // 只有文件时拦掉默认行为 —— 否则浏览器会把文件名当文字贴进输入框
      if (!e.clipboardData.getData('text/plain')) e.preventDefault()
      onPasteFiles(items)
    },
    [onPasteFiles],
  )

  return (
    <div
      className={cn(
        'border-t border-gray-200/60 dark:border-white/[0.06] bg-white/80 dark:bg-surface-tertiary/80 backdrop-blur-sm',
        compact ? 'px-3 py-2' : 'px-6 py-4',
      )}
    >
      {!canSend && (
        <div className="text-xs text-amber-500 dark:text-amber-400 mb-2 text-center">
          {t('page.chat.composer.loadingAgents', '正在加载 Agent 列表...')}
        </div>
      )}
      <div className="flex gap-3">
        <div
          data-drop-zone=""
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            'relative flex-1 flex flex-col gap-2 bg-white border border-gray-300 dark:bg-surface-elevated dark:border-white/[0.08] rounded-xl px-3 py-2 focus-within:border-blue-500 dark:focus-within:border-blue-400/60 focus-within:ring-2 focus-within:ring-blue-500/15 dark:focus-within:ring-blue-400/10 transition-all duration-200 shadow-sm',
            dragging && 'border-blue-400 dark:border-blue-400/60',
          )}
        >
          {dragging && (
            <div
              data-testid="composer-drop-hint"
              className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-blue-400 bg-blue-50/95 dark:bg-blue-500/10 text-sm text-blue-800 dark:text-blue-200"
            >
              {t('page.chat.composer.dropHint', '松开即可添加附件')}
            </div>
          )}
          <SlashCommandMenu
            input={input}
            onSelect={(line) => {
              onInputChange(line)
              inputRef.current?.focus()
            }}
          />
          {/* 已上传文件列表 */}
          {uploadedFiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-1">
              {uploadedFiles.map((f, idx) => (
                <div
                  key={f.path || `${f.name}-${idx}`}
                  className="flex items-center gap-1.5 bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 rounded-md px-2 py-1 text-[11px]"
                >
                  <Paperclip size={14} className="flex-shrink-0" />
                  <span className="truncate max-w-[160px]" title={f.path}>
                    {f.name}
                  </span>
                  <span className="text-[10px] opacity-70">{(f.size / 1024).toFixed(1)}KB</span>
                  <button
                    type="button"
                    onClick={() => onRemoveFile(idx)}
                    className="text-blue-500 hover:text-blue-700 dark:hover:text-blue-200 ml-0.5"
                    title={t('common.remove', '移除')}
                    aria-label={t('page.chat.composer.removeFile', '移除文件')}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <Button
              variant="secondary"
              onClick={onUpload}
              className="flex-shrink-0"
              aria-label={t('page.chat.composer.upload', '上传文件')}
              title={t(
                'page.chat.composer.uploadTitle',
                '上传文件 (文本/代码/图片/表格/PDF/zip 试卷包)',
              )}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="w-5 h-5"
                role="img"
                aria-label={t('page.chat.composer.upload', '上传文件')}
              >
                <title>{t('page.chat.composer.upload', '上传文件')}</title>
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
              </svg>
            </Button>
            <textarea
              value={input}
              onChange={(e) => onInputChange(e.target.value)}
              onKeyDown={onKeyDown}
              onPaste={handlePaste}
              placeholder={placeholder}
              rows={1}
              ref={inputRef}
              enterKeyHint="send"
              className="flex-1 bg-transparent border-0 text-sm leading-relaxed focus:outline-none placeholder-gray-400 dark:placeholder-gray-500 resize-none max-h-40 overflow-y-auto py-1 transition-[height] duration-100"
              disabled={!canSend}
            />
          </div>
        </div>
        {/* P2-7: 运行中可输入可排队 — 停止按钮常驻,有输入时排队发送按钮并排 */}
        <div className="flex gap-2 self-end">
          {queuedCount > 0 && (
            <span className="self-center mr-1 text-[11px] text-blue-500 dark:text-blue-400 whitespace-nowrap">
              {t('page.chat.queuedBadge', '已排队')} {queuedCount}
            </span>
          )}
          {isStreaming && input.trim() && (
            <Button
              variant="primary"
              onClick={onSend}
              className="px-6 py-3"
              disabled={!canSend}
              aria-label={t('page.chat.composer.queueSend', '排队发送')}
              title={t(
                'page.chat.composer.queueSendTitle',
                '这轮正常结束后按引导模式发送。点停止会先留着',
              )}
            >
              {t('page.chat.composer.queueSend', '排队发送')}
            </Button>
          )}
          {isStreaming ? (
            <Button
              variant="danger"
              onClick={onStop}
              className="px-6 py-3"
              aria-label={t('page.chat.composer.stop', '停止')}
            >
              {t('page.chat.composer.stop', '停止')}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={onSend}
              className="px-6 py-3"
              disabled={(!input.trim() && queuedCount === 0) || !canSend}
              aria-label={
                !input.trim() && queuedCount > 0
                  ? t('page.chat.composer.sendQueued', '发送排队')
                  : t('page.chat.send', '发送')
              }
            >
              {!input.trim() && queuedCount > 0
                ? t('page.chat.composer.sendQueued', '发送排队')
                : t('page.chat.send', '发送')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
})
