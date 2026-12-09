// =============================================================
// 对话附件的 fileId → 上传暂存文件的真实路径
//
// 走 Web 桥的界面(手机、局域网浏览器、同样走桥的桌面主窗口)上，对话页的回形针选出来的文件
// 先上传，渲染层拿到的只是一个不透明 fileId（file-plane.ts）。渲染层把它写在「绝对路径: …」后面
// 交给模型——模型拿它看不了图，也交给不了要路径的工具（建批改任务、读 Excel）。
// 这里在把对话交给模型运行之前，把**属于这次调用**的 fileId 换成暂存文件的真实路径：
//   - 只认这次调用的连接上传、且登记在这次调用的暂存目录里的 fileId（归属、根目录与 TTL 都由
//     file-plane 校验）；
//   - 认不出的一律不换，并在文字末尾加一句说明，让模型告诉教师重新选文件、不要猜路径。
// 主机路径只进给模型的文字，不进任何 IPC / HTTP 响应。
// =============================================================

import { resolveUploadedFile } from './file-plane'

export interface UploadRefContext {
  /** 发起这次调用的连接（网关分配的稳定 ID）；没有就不解析 */
  clientId?: string
  /** 这次调用的上传暂存目录；没有就不解析 */
  uploadsDir?: string
}

export interface MaterializedUploadRefs {
  text: string
  /** 换成了路径的附件 */
  resolved: Array<{ fileId: string; path: string; name: string }>
  /** 认不出的 fileId（没登记过 / 过期 / 不是这次调用上传的 / 登记在别的目录） */
  unresolved: string[]
}

/**
 * 给模型看的说明，后面紧跟着认不出的 fileId。
 * 「不要猜路径」是重点：不说的话模型会拿这串编号当路径去调工具，再自己编一个「找不到」的理由。
 */
export const UNAVAILABLE_UPLOAD_NOTE =
  '【附件读不到】下面这些附件引用已经失效，或者不是这次对话所在的设备上传的，读不到文件。请告诉教师在对话里重新选择文件，不要猜测或编造路径：'

// 与 file-plane 的 newFileId 同形：f_ + 24 个随机字节的 base64url（32 个字符）。
// 前后都不能再接编号字符——夹在长标识符里的 f_… 不算；长度按真实形态写死，
// newFileId 改了形态时 tests/main/webui-upload-refs.test.ts 里「认得出真实形态的」那条会红。
const UPLOAD_ID_SOURCE = /(?<![A-Za-z0-9_-])f_[A-Za-z0-9_-]{32}(?![A-Za-z0-9_-])/g

/** 一段文字里所有真实形态的 fileId，按出现的先后、每个只算一次 */
export function findUploadIds(text: string): string[] {
  return [...new Set(text.match(UPLOAD_ID_SOURCE) ?? [])]
}

async function resolveOwnedUpload(
  fileId: string,
  context: Required<UploadRefContext>,
  now: (() => number) | undefined,
): Promise<{ path: string; name: string } | undefined> {
  try {
    return await resolveUploadedFile(fileId, {
      ownerClientId: context.clientId,
      uploadsDir: context.uploadsDir,
      ...(now ? { now } : {}),
    })
  } catch {
    // 没登记过 / 过期 / 不是这次调用上传的 / 登记根不一样：一律当作认不出
    return undefined
  }
}

/**
 * 把文字里属于这次调用的 fileId 换成暂存文件的真实路径。
 * 不改动原文字的其它任何部分；没有连接身份或暂存目录（定时任务、渠道消息）时只加说明、不解析。
 */
export async function materializeUploadRefs(
  text: string,
  context: UploadRefContext,
  options: { now?: () => number } = {},
): Promise<MaterializedUploadRefs> {
  const ids = findUploadIds(text)
  const resolved: MaterializedUploadRefs['resolved'] = []
  const unresolved: string[] = []
  if (ids.length === 0) return { text, resolved, unresolved }

  const owner =
    context.clientId && context.uploadsDir
      ? { clientId: context.clientId, uploadsDir: context.uploadsDir }
      : undefined
  let out = text
  for (const fileId of ids) {
    const file = owner ? await resolveOwnedUpload(fileId, owner, options.now) : undefined
    if (!file) {
      unresolved.push(fileId)
      continue
    }
    out = out.split(fileId).join(file.path)
    resolved.push({ fileId, path: file.path, name: file.name })
  }
  if (unresolved.length > 0) {
    out = `${out}\n\n${UNAVAILABLE_UPLOAD_NOTE}${unresolved.join('、')}`
  }
  return { text: out, resolved, unresolved }
}
