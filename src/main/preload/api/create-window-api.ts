// =============================================================
// WindowAPI 对象聚合 — Electron preload 与浏览器 WebUI 共用
// =============================================================

import { academicApi } from './academic'
import { agentApi } from './agent'
import { agentQuestionApi } from './agent-question'
import { aiApi } from './ai'
import { backupApi } from './backup'
import { channelsApi } from './channels'
import { chatApi } from './chat'
import { classApi } from './class'
import { cronApi } from './cron'
import { dshImApi } from './dsh-im'
import { eaaApi } from './eaa'
import { feishuApi } from './feishu'
import { gradingApi } from './grading'
import { labApi } from './lab'
import { logApi } from './log'
import { mcpApi } from './mcp'
import { memoryApi } from './memory'
import { officeKitApi } from './office-kit'
import { ollamaApi } from './ollama'
import { privacyApi } from './privacy'
import { profileApi } from './profile'
import { remoteAccessEventsApi } from './remote-access'
import { reportsApi } from './reports'
import { settingsApi } from './settings'
import { skillApi } from './skill'
import { studentsApi } from './students'
import { sysApi } from './sys'
import { teacherConfirmApi } from './teacher-confirm'
import { workspaceApi } from './workspace'

export function createWindowApi() {
  return {
    ai: aiApi,
    ollama: ollamaApi,
    agent: agentApi,
    eaa: eaaApi,
    privacy: privacyApi,
    cron: cronApi,
    skill: skillApi,
    settings: settingsApi,
    mcp: mcpApi,
    sys: sysApi,
    profile: profileApi,
    academic: academicApi,
    class: classApi,
    students: studentsApi,
    chat: chatApi,
    log: logApi,
    feishu: feishuApi,
    channels: channelsApi,
    dshIm: dshImApi,
    officeKit: officeKitApi,
    backup: backupApi,
    reports: reportsApi,
    grading: gradingApi,
    lab: labApi,
    memory: memoryApi,
    teacherConfirm: teacherConfirmApi,
    remoteAccessEvents: remoteAccessEventsApi,
    agentQuestion: agentQuestionApi,
    workspace: workspaceApi,
  }
}
