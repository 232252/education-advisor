// =============================================================
// 对话工具的教师点击确认。挂在 App 根上，离开对话页也还在。
// 极致 AI 复用批改页的 ExtremeAiConfirmDialog。
// 每种确认类型各配一套文案;类型与 cancelledMessage(src/main/services/teacher-confirm.ts)同步。
// =============================================================

import type { TeacherConfirmRequest } from '@shared/api/teacher-confirm'
import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { getAPI } from '../lib/ipc-client'
import { ExtremeAiConfirmDialog } from '../pages/Grading/components/ExtremeAiConfirm'
import { ConfirmDialog } from './ConfirmDialog'

export function TeacherConfirmHost() {
  const { t } = useT()
  const [queue, setQueue] = useState<TeacherConfirmRequest[]>([])

  useEffect(() => {
    return getAPI().teacherConfirm.onRequest((req) => {
      setQueue((prev) => [...prev, req])
    })
  }, [])

  const current = queue[0]
  const answer = (accepted: boolean) => {
    if (!current) return
    const id = current.id
    setQueue((prev) => prev.filter((item) => item.id !== id))
    void getAPI().teacherConfirm.respond(id, accepted)
  }

  if (!current) return null

  if (current.kind === 'lab-write') {
    const message = t(
      'chat.confirm.labWrite.message',
      '此操作将修改实验室台账。请核对操作内容后确认；取消不会更改台账。',
    )
    return (
      <ConfirmDialog
        open
        title={t('chat.confirm.labWrite.title', '实验室台账写入')}
        message={current.detail ? `${message}\n${current.detail}` : message}
        confirmText={t('chat.confirm.labWrite.action', '确认写入')}
        cancelText={t('chat.confirm.labWrite.cancel', '取消，不修改台账')}
        onConfirm={() => answer(true)}
        onCancel={() => answer(false)}
      />
    )
  }

  if (current.kind === 'settings-write') {
    const message = t(
      'chat.confirm.settingsWrite.message',
      '对话里的 AI 请求修改一项应用设置。请核对要改的设置与新值；取消不会更改任何设置。',
    )
    return (
      <ConfirmDialog
        open
        title={t('chat.confirm.settingsWrite.title', '修改应用设置？')}
        message={current.detail ? `${message}\n${current.detail}` : message}
        confirmText={t('chat.confirm.settingsWrite.action', '确认修改')}
        cancelText={t('chat.confirm.settingsWrite.cancel', '取消，不修改')}
        onConfirm={() => answer(true)}
        onCancel={() => answer(false)}
      />
    )
  }

  if (current.kind === 'remote-control') {
    const message = t(
      'chat.confirm.remoteControl.message',
      '对话里的 AI 请求对远程访问做一项操作。请核对后确认；取消不会做任何更改。',
    )
    return (
      <ConfirmDialog
        open
        title={t('chat.confirm.remoteControl.title', '远程访问操作？')}
        message={current.detail ? `${message}\n${current.detail}` : message}
        confirmText={t('chat.confirm.remoteControl.action', '确认执行')}
        cancelText={t('chat.confirm.remoteControl.cancel', '取消，不执行')}
        onConfirm={() => answer(true)}
        onCancel={() => answer(false)}
      />
    )
  }

  if (current.kind === 'extreme-grading') {
    return (
      <ExtremeAiConfirmDialog
        open
        detail={current.detail}
        onConfirm={() => answer(true)}
        onCancel={() => answer(false)}
      />
    )
  }

  if (current.kind === 'delete-exam') {
    const message = t('chat.confirm.deleteExam.message', '将删除这场考试及其全部成绩，且不能撤销。')
    return (
      <ConfirmDialog
        open
        variant="danger"
        title={t('chat.confirm.deleteExam.title', '删除这场考试？')}
        message={current.detail ? `${message}\n${current.detail}` : message}
        confirmText={t('chat.confirm.deleteExam.action', '确认删除')}
        cancelText={t('common.cancel', '取消')}
        onConfirm={() => answer(true)}
        onCancel={() => answer(false)}
      />
    )
  }

  // 兜底:以后新增的确认类型还没在这里配文案时,给一个中性对话框。
  // 不能落成「删除考试」那一套 —— 那会把一件不相干的事说成不可撤销的删除。
  return (
    <ConfirmDialog
      open
      title={t('chat.confirm.generic.title', '确认这项操作？')}
      message={
        current.detail ?? t('chat.confirm.generic.message', '对话里的 AI 请求执行一项操作。')
      }
      confirmText={t('common.confirm', '确认')}
      cancelText={t('common.cancel', '取消')}
      onConfirm={() => answer(true)}
      onCancel={() => answer(false)}
    />
  )
}
