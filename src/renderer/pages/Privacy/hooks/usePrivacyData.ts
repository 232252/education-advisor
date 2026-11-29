// =============================================================
// usePrivacyData — 隐私控制中心数据加载与动作 handlers
// 安全模型:
//   - 密码仅在 init/load 时通过 IPC 传输一次,主进程在内存中保留
//   - 渲染进程随后清空自身密码状态,避免长期持有
//   - 后续操作(list/anonymize/...)不传密码,使用主进程内存中的缓存
// 状态与逻辑自 PrivacyPage.tsx 逐字搬移,行为不变
// =============================================================

import { useEffect, useState } from 'react'
import { tr, useT } from '../../../i18n'
import { saveAs } from '../../../lib/dialog'
import { getAPI, getErrorMessage } from '../../../lib/ipc-client'
import { runIpcMutation } from '../../../lib/mutation'
import { toast } from '../../../stores/toastStore'
import {
  isDuplicateEntity,
  type PrivacyMapping,
  parsePrivacyMappings,
} from '../lib/privacy-mappings'

export function usePrivacyData() {
  const { t } = useT()
  const [password, setPassword] = useState('')
  const [mappings, setMappings] = useState<PrivacyMapping[]>([])
  const [previewInput, setPreviewInput] = useState('')
  const [previewResult, setPreviewResult] = useState('')
  const [isLoaded, setIsLoaded] = useState(false)
  const [isInitialized, setIsInitialized] = useState(false)
  const [initPassword, setInitPassword] = useState('')
  const [unlocked, setUnlocked] = useState(false)
  // 添加实体表单状态
  const [showAddForm, setShowAddForm] = useState(false)
  const [newEntityType, setNewEntityType] = useState('person')
  const [newEntityName, setNewEntityName] = useState('')
  const [adding, setAdding] = useState(false)

  // 查询主进程隐私引擎状态(是否已在内存中加载密码)
  useEffect(() => {
    let cancelled = false
    const checkStatus = async () => {
      try {
        const result = await getAPI().privacy.status()
        if (!cancelled) {
          setUnlocked(result.unlocked)
          if (result.unlocked) {
            // 主进程已持有密码,标记为已初始化
            setIsInitialized(true)
          }
        }
      } catch (err) {
        console.warn('[Privacy] Status check failed:', err)
      }
    }
    checkStatus()
    return () => {
      cancelled = true
    }
  }, [])

  const handleInit = () => {
    if (!initPassword || initPassword.length < 4) {
      toast.warning(t('toast.privacy.passwordTooShort'))
      return
    }
    return runIpcMutation(() => getAPI().privacy.init(initPassword, true), {
      failMsg: (r) => tr('privacy.initFailed', { err: getErrorMessage(r) }),
      onOk: () => {
        setIsInitialized(true)
        setUnlocked(true)
        // 立即清空渲染进程中的密码状态(主进程已缓存)
        setInitPassword('')
        toast.success(t('status.success'))
      },
      catchMsg: t('status.failed'),
      catchLog: '[Privacy] Init failed:',
    })
  }

  const handleLoad = () => {
    if (!password) return
    // C-1 修复: 移除自动 init 回退 - 错误密码触发的 init 会覆盖已有隐私库,导致数据永久丢失
    // 现在 load 失败时只提示错误,让用户主动决定是否重新初始化
    return runIpcMutation(() => getAPI().privacy.load(password), {
      failMsg: (r) => tr('privacy.loadFailedPwd', { err: getErrorMessage(r) }),
      onOk: async () => {
        setUnlocked(true)
        setIsInitialized(true)
        // 立即清空渲染进程中的密码状态(主进程已缓存)
        setPassword('')
        // 后续 list 调用不传密码,使用主进程内存中的缓存
        const listResult = await getAPI().privacy.list()
        if (listResult.success) {
          setMappings(parsePrivacyMappings(listResult.data))
          setIsLoaded(true)
        } else {
          // batch254:解锁成了、映射表却拉不下来,要说 —— 以前这一步静默,页面显示已解锁却没有表
          toast.error(tr('privacy.mapListFailed', { err: getErrorMessage(listResult) }))
        }
      },
      catchMsg: t('toast.privacy.loadMapFailed'),
      catchLog: '[Privacy] Failed to load:',
    })
  }

  // 锁定隐私引擎(清空主进程内存中的密码)
  const handleLock = async () => {
    try {
      // batch109: 查信封 — lock 异常经 handleIpc 转 {success:false} 不抛错,
      // 原实现失败仍报「已锁定」并清空 UI,主进程内存密码实际未清(安全)。
      const res = await getAPI().privacy.lock()
      if (!res.success) {
        toast.error(t('toast.privacy.lockFailed'))
        return
      }
      setUnlocked(false)
      setIsLoaded(false)
      setIsInitialized(false)
      setMappings([])
      toast.success(t('toast.privacy.locked'))
    } catch (err) {
      console.error('[Privacy] Lock failed:', err)
      toast.error(t('toast.privacy.lockFailed'))
    }
  }

  const handlePreview = async () => {
    if (!previewInput) return
    try {
      const result = await getAPI().privacy.dryrun(previewInput)
      if (result.success) {
        setPreviewResult(JSON.stringify(result.data, null, 2))
      } else {
        // H-10 修复: result.success === false 时也要给用户反馈。
        // privacy 域失败信封是 {success:false, data: 文案}(锁定态等),
        // 此前读不存在的 error 字段 → 锁定时永远显示 "unknown reason",
        // 用户无从得知需先初始化/解锁。统一走 getErrorMessage(data/stderr + 翻译)。
        const errMsg = getErrorMessage(
          result as { data?: unknown; stderr?: string },
          tr('privacy.previewFailed', {}),
        )
        toast.error(errMsg)
        setPreviewResult(tr('privacy.previewError', { err: errMsg }))
      }
    } catch (err) {
      console.error('[Privacy] Preview failed:', err)
      toast.error(t('toast.privacy.previewFailed'))
    }
  }

  const handleBackup = async () => {
    try {
      // C-2 修复: saveDialog 返回 {canceled, filePath} 对象,而非字符串
      // 之前把对象当作字符串传递,且 !filePath 永远为 false(对象 truthy)
      const filePath = await saveAs({
        title: t('privacy.backupDialogTitle'),
        defaultPath: 'privacy-backup.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (filePath === null) return
      await runIpcMutation(() => getAPI().privacy.backup(filePath), {
        failMsg: (r) => tr('privacy.backupFailedMsg', { err: getErrorMessage(r) }),
        onOk: () => toast.success(t('toast.privacy.backupSuccess')),
        catchMsg: t('toast.privacy.backupFailed'),
        catchLog: '[Privacy] Backup failed:',
      })
    } catch (err) {
      // saveAs 对话框本身失败(非 IPC 信封)仍在此兜底
      console.error('[Privacy] Backup failed:', err)
      toast.error(t('toast.privacy.backupFailed'))
    }
  }

  // 添加隐私实体 — 调用主进程 IPC_PRIVACY_ADD,成功后刷新映射表
  const handleAddEntity = () => {
    const name = newEntityName.trim()
    if (!name) {
      toast.warning(t('toast.privacy.enterEntityName'))
      return
    }
    if (isDuplicateEntity(mappings, newEntityType, name)) {
      toast.warning(tr('privacy.entityExists', { type: newEntityType, name }))
      return
    }
    return runIpcMutation(() => getAPI().privacy.add(newEntityType, name), {
      failMsg: (r) => tr('privacy.addFailed', { err: getErrorMessage(r) }),
      onOk: async () => {
        toast.success(t('toast.privacy.entityAdded'))
        setNewEntityName('')
        setNewEntityType('person') // CONCERN 修复: 成功后重置类型为默认值
        // LOW 修复: 不关闭表单,允许用户连续添加多个实体。
        // 用户完成添加后可点击"取消"按钮关闭表单。
        // 刷新映射表(复用防御性解析逻辑)
        const listResult = await getAPI().privacy.list()
        if (listResult.success) {
          setMappings(parsePrivacyMappings(listResult.data))
        } else {
          // batch254:实体加进去了,但刷新后的表拉不下来 —— 成功照报,这件事也要说
          toast.error(tr('privacy.mapListFailed', { err: getErrorMessage(listResult) }))
        }
      },
      catchMsg: t('toast.privacy.addEntityFailed'),
      catchLog: '[Privacy] Add entity failed:',
      setBusy: setAdding,
    })
  }

  return {
    password,
    setPassword,
    mappings,
    previewInput,
    setPreviewInput,
    previewResult,
    isLoaded,
    isInitialized,
    initPassword,
    setInitPassword,
    unlocked,
    showAddForm,
    setShowAddForm,
    newEntityType,
    setNewEntityType,
    newEntityName,
    setNewEntityName,
    adding,
    handleInit,
    handleLoad,
    handleLock,
    handlePreview,
    handleBackup,
    handleAddEntity,
  }
}
