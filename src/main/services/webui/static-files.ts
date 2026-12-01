import path from 'node:path'

const MIME_BY_EXT: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

export function mimeForPath(filePath: string): string {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

/** 将 URL pathname 约束在 root 内；Windows 盘符/大小写/.. 都不能逃逸。 */
export function resolveWithinRoot(root: string, pathname: string): string | null {
  const relative = pathname.replace(/^[/\\]+/, '')
  const rootNorm = path.normalize(root)
  const resolved = path.normalize(path.join(rootNorm, relative))
  if (resolved === rootNorm || resolved === rootNorm + path.sep) return rootNorm
  return resolved.startsWith(rootNorm + path.sep) ? resolved : null
}
