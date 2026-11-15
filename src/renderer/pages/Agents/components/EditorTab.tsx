// =============================================================
// 编辑器 Tab — SOUL.md / AGENTS.md 内容编辑与保存
// =============================================================

import { useEffect, useRef, useState } from 'react'
import { useT } from '../../../i18n'
import { btnStyle } from '../../../lib/ui-utils'

interface EditorTabProps {
  content: string
  placeholder: string
  onSave: (content: string) => Promise<void>
}

export function EditorTab({ content, placeholder, onSave }: EditorTabProps) {
  const { t } = useT()
  const [text, setText] = useState(content)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)

  // batch48: snapshot of the last saved content. A prop change equal to the
  // snapshot is a post-save refresh — keep any in-flight edits made while the
  // save was pending; a different value means agent switch → reset.
  const savedContentRef = useRef(content)
  // latest text for post-await comparisons (handleSave closure would be stale);
  // updated synchronously in onChange, not via effect (ordering-independent)
  const textRef = useRef(text)
  useEffect(() => {
    if (content !== savedContentRef.current) {
      savedContentRef.current = content
      setText(content)
      setDirty(false)
    }
  }, [content])

  const handleSave = async () => {
    setSaving(true)
    const submitted = text
    try {
      await onSave(submitted)
      savedContentRef.current = submitted
      // edits made while the save was pending stay dirty and in the textarea
      setDirty(textRef.current !== submitted)
    } catch (err) {
      // H-4 修复: 保存失败时不能让 saving 永久卡住
      console.warn('[AgentsPage] EditorTab save failed:', err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between px-4 py-2 border-b border-gray-200 dark:border-white/[0.06]">
        <span className="text-xs text-gray-400 dark:text-gray-500">
          {dirty
            ? t('page.agents.editor.unsaved', '未保存')
            : t('page.agents.editor.saved', '已保存')}
        </span>
        <button
          type="button"
          onClick={handleSave}
          disabled={!dirty || saving}
          className={btnStyle('secondary')}
        >
          {saving ? t('page.agents.editor.saving', '保存中...') : t('common.save', '保存')}
        </button>
      </div>
      <textarea
        value={text}
        onChange={(e) => {
          textRef.current = e.target.value
          setText(e.target.value)
          setDirty(true)
        }}
        placeholder={placeholder}
        className="flex-1 w-full bg-white text-gray-700 dark:bg-surface-tertiary dark:text-gray-300 p-4 text-sm font-mono resize-none
          focus:outline-none placeholder:text-gray-400 dark:placeholder:text-gray-600"
      />
    </div>
  )
}
