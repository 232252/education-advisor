// =============================================================
// shared/image-formats — 改卷认得的图片格式
//
// 零依赖: 渲染层(选择文件的框、「这是不是图片」的判断)与主进程(白名单)都从这里取,
// 别再各处手写一份(ADR 0026 第 6 条)。
// =============================================================

/** 直接入库的位图: 浏览器能直接显示, 模型接口也能直接收。 */
export const PAPER_IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'bmp'] as const

/**
 * 手机原图(HEIC)与扫描件(TIFF): 浏览器与模型接口都不收, 导入时在主进程转成 JPEG 再入库。
 * 顺序就是报错文案里列出的顺序。
 */
export const CONVERTIBLE_IMAGE_EXTENSIONS = ['heic', 'heif', 'tif', 'tiff'] as const

/** 导入时展开成图片的归档 / 文档(PDF 每页一批, zip 散图按文件名归组)。 */
export const PAPER_ARCHIVE_EXTENSIONS = ['pdf', 'zip'] as const

/** 试卷导入认得的全部扩展名(小写、不带点)——选择文件的框用它。 */
export const PAPER_IMPORT_EXTENSIONS = [
  ...PAPER_IMAGE_EXTENSIONS,
  ...CONVERTIBLE_IMAGE_EXTENSIONS,
  ...PAPER_ARCHIVE_EXTENSIONS,
] as const

/** 文件名的扩展名: 小写、带点; 没有扩展名回空串。路径两种分隔符都认。 */
export function fileExt(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

/** 这张图要不要先转成 JPEG 才能入库(HEIC / HEIF / TIFF)。 */
export function isConvertibleImageName(name: string): boolean {
  const ext = fileExt(name)
  return (CONVERTIBLE_IMAGE_EXTENSIONS as readonly string[]).some(
    (candidate) => `.${candidate}` === ext,
  )
}
