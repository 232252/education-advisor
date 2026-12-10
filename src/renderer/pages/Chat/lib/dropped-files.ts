// =============================================================
// 对话页拖进来 / 粘贴进来的文件(ADR 0023 决策 9)
//
// 这里只做「DataTransfer → 待上传的文件 + 显示名」这一步整理(纯函数, 不碰网络):
//   - 文件夹拖不进来: 跳过并报上名字(整包作业请压缩成 zip, 或在电脑上用回形针选文件夹);
//   - 粘贴的图片浏览器一律命名为 image.png: 按顺序起名「粘贴图片-N」, 扩展名跟着实际类型;
//   - 一次拖很多时最多收 50 个。
// 上传走与回形针相同的通道(lib/dialog 的 uploadBrowserFiles), 之后与选出来的文件完全一样。
// =============================================================

import { tr } from '../../../i18n'

/** 待上传的文件: file 是内容, name 是显示名(列表里显示的、提示里写的都是它) */
export interface PendingUpload {
  file: File
  name: string
}

export interface DropPayload {
  uploads: PendingUpload[]
  /** 拖进来但没法收的文件夹名 */
  skippedFolders: string[]
}

/** 一次最多收的文件数:再多多半是拖错了地方 */
export const MAX_DROPPED_FILES = 50

/** 浏览器给剪贴板里的图片起的通用名(image.png / image.jpeg…) */
const GENERIC_IMAGE_NAME = /^image\.(png|jpe?g|gif|webp|bmp)$/i

const MIME_EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
}

type EntryLike = { isDirectory?: boolean; name?: string } | null | undefined
type ItemLike = { webkitGetAsEntry?: () => EntryLike }
type TransferLike = {
  files?: ArrayLike<File> | null
  items?: ArrayLike<ItemLike> | null
}

function listOf<T>(value: ArrayLike<T> | null | undefined): T[] {
  if (!value) return []
  return Array.from(value as ArrayLike<T>)
}

function fileName(file: File, index: number): string {
  if (file.name && !GENERIC_IMAGE_NAME.test(file.name)) return file.name
  const ext = MIME_EXTENSION[file.type] ?? file.name.split('.').pop()?.toLowerCase() ?? 'png'
  return `${tr('page.chat.pastedImageName', { n: String(index + 1) }, '粘贴图片-{n}')}.${ext}`
}

/** 拖进来的: 文件收下, 文件夹跳过并报名字 */
export function pendingFromDataTransfer(data: TransferLike | null | undefined): DropPayload {
  const folderNames = new Set<string>()
  for (const item of listOf(data?.items)) {
    const entry = item.webkitGetAsEntry?.()
    if (entry?.isDirectory && entry.name) folderNames.add(entry.name)
  }
  const uploads: PendingUpload[] = []
  for (const file of listOf(data?.files)) {
    // 浏览器把拖进来的文件夹也列在文件清单里(没有内容的空壳), 按条目认出来的文件夹名排掉
    if (folderNames.has(file.name)) continue
    if (uploads.length >= MAX_DROPPED_FILES) break
    uploads.push({ file, name: file.name })
  }
  return { uploads, skippedFolders: [...folderNames] }
}

/** 粘贴进来的文件(图片、从文件管理器里复制的文件); 剪贴板里只有文字时返回空 */
export function pendingFromClipboard(data: TransferLike | null | undefined): PendingUpload[] {
  return listOf(data?.files)
    .slice(0, MAX_DROPPED_FILES)
    .map((file, index) => ({ file, name: fileName(file, index) }))
}
