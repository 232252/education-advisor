// =============================================================
// 文件上传 hook — 选择文件 → 读取内容 → 维护已上传列表
// 拖进来 / 粘贴进来的文件(ADR 0023)先经与回形针相同的上传通道拿到 fileId, 之后走同一条路。
// =============================================================

import { useCallback, useState } from 'react'
import { tr, useT } from '../../../i18n'
import { type PickedFileRef, pickFileRefs, uploadBrowserFiles } from '../../../lib/dialog'
import { errText, getAPI } from '../../../lib/ipc-client'
import { toast } from '../../../stores/toastStore'
import type { UploadedFile } from '../lib/chat-message'
import type { DropPayload, PendingUpload } from '../lib/dropped-files'

/** 只取大小、不读内容的: 扫描件 / 照片(含 iPhone 原图 heic、扫描件 tif) / 压缩包, 以及二进制的工作簿(发给模型的只有路径) */
const BINARY_OR_SHEET = /\.(pdf|zip|jpe?g|png|webp|bmp|heic|heif|tiff?|xlsx|xls)$/i

/**
 * 读一个文本/代码文件。调用本身抛错(通道没了 / 预加载坏了)时转成失败信封 ——
 * 与主进程 handler 报错的形状一致,逐文件的循环里按「这一个文件失败」处理。
 */
async function readTextFile(filePath: string) {
  try {
    return await getAPI().sys.readFile(filePath)
  } catch (err) {
    return { success: false as const, error: errText(err) }
  }
}

function mimeOf(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'zip') return 'application/zip'
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'bmp') return 'image/bmp'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'heic' || ext === 'heif') return 'image/heic'
  if (ext === 'tif' || ext === 'tiff') return 'image/tiff'
  return 'application/octet-stream'
}

/** 已上传文件列表状态 + 上传/移除操作 */
export function useFileUpload() {
  const { t } = useT()
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([])

  /**
   * 选出来 / 拖进来 / 粘贴进来的文件引用走同一条路: 按原文件名判类型, 二进制只取大小, 文本读内容。
   * 回形针给的是 pickFileRefs 的结果, 另两种是上传通道(uploadBrowserFiles)的结果, 形状相同。
   */
  const ingest = useCallback(
    async (picked: PickedFileRef[]) => {
      // 类型按原文件名判断; 交给主进程的定位符原样留着 —— 桌面(不走桥)是 { name, path } 的 path,
      // 走 Web 桥(手机、局域网浏览器、同样走桥的桌面主窗口)是 { name, fileId } 的 fileId。
      // 主进程在把对话交给模型之前把 fileId 换成上传暂存文件的真实路径(services/webui/upload-refs.ts)。
      // 以前这里拿 pickFiles 的返回值当路径: 桌面主窗口走桥之后它其实是 fileId —— 按它判断类型
      // (没有扩展名, 全走了文本分支)、当文件名写进提示、整张图按文本读进内存, 超过 10MB 的照片直接报「读取失败」。
      const files = picked.map((ref) => ({
        name: ref.name,
        locator: 'path' in ref ? ref.path : ref.fileId,
      }))
      // batch193: 多选文件时聚合提示 —— 原实现对每个文件各发一条 info/success,
      // 挑 20 个文件就是 40 条通知,把"读取失败"这种重要提示直接顶出屏幕。
      // 现改为:开头一条进度(仅多文件),结束一条成功汇总 + 一条失败汇总。
      const many = files.length > 1
      if (!many) {
        toast.info(`${t('toast.chat.readingFile', '正在读取')}: ${files[0]?.name ?? ''}`)
      }
      if (many) {
        toast.info(
          tr('toast.chat.readingFiles', {
            n: String(files.length),
          }),
        )
      }
      const readOk: UploadedFile[] = []
      const failed: Array<{ name: string; reason: string }> = []
      for (const file of files) {
        if (BINARY_OR_SHEET.test(file.name)) {
          // P0-3(09-13 深查 C1): 二进制附件只取元信息(真实大小),不读内容。
          // 此前 size 硬编码 0 → 发给模型的附件标注 "(0.0KB)",模型不信任
          // 元信息满盘找文件(实测 20+ 次 list_dir,回复拖慢 4 分钟)。
          let size = 0
          try {
            const meta = await getAPI().sys.readFile(file.locator, { metaOnly: true })
            if (meta?.success && typeof meta.size === 'number') size = meta.size
          } catch {
            /* 元信息失败降级 0,不阻断上传 */
          }
          const uploaded: UploadedFile = {
            name: file.name,
            path: file.locator,
            size,
            content: '',
            mimeType: mimeOf(file.name),
          }
          setUploadedFiles((prev) => [...prev, uploaded])
          readOk.push(uploaded)
          continue
        }
        // batch262: 以前这一句抛错会被最外层 catch 接走 —— 后面的文件全不读,
        // 已经读进列表的文件没有汇总,提示说的还是「选择文件失败」
        const fileResult = await readTextFile(file.locator)
        if (!fileResult.success || !fileResult.content) {
          failed.push({
            name: file.name,
            reason: fileResult.error || t('error.unknown', '未知错误'),
          })
          continue
        }
        const uploaded: UploadedFile = {
          name: fileResult.name || file.name,
          path: file.locator,
          size: fileResult.size || 0,
          content: fileResult.content,
          mimeType: fileResult.mimeType || 'application/octet-stream',
        }
        setUploadedFiles((prev) => [...prev, uploaded])
        readOk.push(uploaded)
      }
      // 汇总:单文件保留原有详细信息;多文件给"成功 N 个 + 失败 N 个"摘要,
      // 失败原因合并成一条(最多列 3 个),不再刷屏。
      if (readOk.length === 1 && !many) {
        const one = readOk[0] as UploadedFile
        toast.success(
          `${t('toast.chat.readSuccess', '已读取')}: ${one.name} (${(one.size / 1024).toFixed(1)}KB, ${one.mimeType})`,
        )
      } else if (readOk.length > 0) {
        toast.success(
          tr('toast.chat.readSuccessMany', {
            n: String(readOk.length),
          }),
        )
      }
      if (failed.length === 1 && !many) {
        const only = failed[0] as { name: string; reason: string }
        toast.error(`${t('toast.chat.readFailed', '读取失败')}: ${only.name} (${only.reason})`)
      } else if (failed.length > 0) {
        const detail = failed
          .slice(0, 3)
          .map((f) => `${f.name}(${f.reason})`)
          .join('; ')
        const more = failed.length > 3 ? '…' : ''
        toast.error(
          tr('toast.chat.readFailedMany', {
            n: String(failed.length),
            detail: detail + more,
          }),
        )
      }
    },
    [t],
  )

  // 选文件并读取内容（文本/代码读内容; PDF/zip/照片/工作簿只取大小,不灌进上下文）
  const handleUpload = useCallback(async () => {
    try {
      const picked = await pickFileRefs({
        filters: [
          {
            name: t('page.chat.upload.filterName', '文本/代码/图片/表格/试卷'),
            extensions: [
              'txt',
              'md',
              'json',
              'yaml',
              'yml',
              'csv',
              'xlsx',
              'xls',
              'html',
              'xml',
              'js',
              'ts',
              'tsx',
              'jsx',
              'py',
              'rs',
              'go',
              'java',
              'c',
              'cpp',
              'h',
              'sh',
              'sql',
              'log',
              'png',
              'jpg',
              'jpeg',
              'gif',
              'svg',
              'webp',
              'bmp',
              'heic',
              'heif',
              'tif',
              'tiff',
              'pdf',
              'zip',
            ],
          },
          { name: t('page.chat.upload.allFiles', '所有文件'), extensions: ['*'] },
        ],
      })
      if (picked.length === 0) return
      await ingest(picked)
    } catch (err) {
      console.error('[Chat] File upload failed:', err)
      toast.error(t('toast.chat.fileSelectFailed'))
    }
  }, [ingest, t])

  /**
   * 拖进来 / 粘贴进来的文件: 先经与回形针相同的上传通道拿到 fileId(页面上的文件只有内容、没有主机路径),
   * 之后与选出来的文件完全一样 —— 主进程在交给模型之前把 fileId 换成暂存路径(ADR 0022)。
   */
  const addDroppedFiles = useCallback(
    async (items: PendingUpload[]) => {
      if (items.length === 0) return
      try {
        await ingest(await uploadBrowserFiles(items))
      } catch (err) {
        console.error('[Chat] Dropped file upload failed:', err)
        toast.error(`${t('toast.chat.addAttachmentFailed', '添加附件失败')}: ${errText(err)}`)
      }
    },
    [ingest, t],
  )

  /** 松手: 文件夹拖不进来, 先说清楚怎么处理, 再上传收下的文件 */
  const handleDrop = useCallback(
    (payload: DropPayload) => {
      if (payload.skippedFolders.length > 0) {
        toast.info(
          tr(
            'toast.chat.dropFolderSkipped',
            { names: payload.skippedFolders.join('、') },
            '拖进来的文件夹没法直接添加：{names}。请压缩成 zip，或在电脑上用回形针选',
          ),
        )
      }
      return addDroppedFiles(payload.uploads)
    },
    [addDroppedFiles],
  )

  // 移除已上传文件（按索引）
  const removeFile = (idx: number) => {
    setUploadedFiles((prev) => prev.filter((_, i) => i !== idx))
  }

  return {
    uploadedFiles,
    setUploadedFiles,
    handleUpload,
    handleDrop,
    addDroppedFiles,
    removeFile,
  }
}
