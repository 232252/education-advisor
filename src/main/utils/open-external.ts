// =============================================================
// openExternalUrl — 外链打开白名单(https/mailto 放行,其余拒绝)
// 渲染层任意 href 经 setWindowOpenHandler 到达这里;不带白名单直开
// 会把 file://、javascript:、smb:// 等交给系统处理(协议 handler 攻击面)
//
// batch247:两个函数都返回「有没有真的打开」——以前返回 void,调用方无从知道被白名单
// 拒了:WebUI 选 HTTP 协议时「在浏览器打开」点了没反应,却报成功。
// =============================================================

import { shell } from 'electron'

const EXTERNAL_PROTOCOL_ALLOW = new Set(['https:', 'mailto:'])

/** 解析失败返回 null */
function parse(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

async function handOver(url: string): Promise<boolean> {
  try {
    await shell.openExternal(url)
    return true
  } catch {
    // 系统没有对应的处理程序等:调用方都是 void 调用,不往外抛
    return false
  }
}

/** 渲染层给的外链:白名单内交给系统打开并返回 true;白名单外 / 非法 URL / 打开失败返回 false(调用点无需 try) */
export async function openExternalUrl(url: string): Promise<boolean> {
  const parsed = parse(url)
  if (!parsed || !EXTERNAL_PROTOCOL_ALLOW.has(parsed.protocol)) return false
  return handOver(url)
}

/** IP 字面量或 localhost(IPv4 点分;IPv6 在 URL 里带方括号) */
function isLocalHostname(hostname: string): boolean {
  if (hostname === 'localhost') return true
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)
}

/**
 * 应用自己拼出来的本地地址(batch247):目前只有 WebUI 的访问地址——主进程按监听地址拼的,
 * 不是渲染层给的 href。http 也放行(教师选了 HTTP 协议时,「在浏览器打开」此前静默无效)。
 * 仍然只认 http / https、主机是 IP 字面量或 localhost、不带用户名密码;别拿它开别的东西。
 */
export async function openAppUrl(url: string): Promise<boolean> {
  const parsed = parse(url)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return false
  if (parsed.username || parsed.password) return false
  if (!isLocalHostname(parsed.hostname)) return false
  return handOver(url)
}
