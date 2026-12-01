// Trusted print-document serializer. Only the main process constructs this model;
// renderer HTML/JavaScript never crosses the IPC boundary.

export interface PrintTextElement {
  kind: 'text'
  text: string
  xMm: number
  yMm: number
  widthMm: number
  fontSizePt: number
  color?: string
  bold?: boolean
  lineHeight?: number
  whiteSpace?: 'normal' | 'pre-wrap' | 'nowrap'
}

export interface PrintImageElement {
  kind: 'image'
  /** Main-process generated raster data URL. SVG and remote URLs are rejected. */
  dataUrl: string
  xMm: number
  yMm: number
  widthMm: number
  heightMm: number
  objectFit?: 'fill' | 'contain'
}

export interface PrintRuleElement {
  kind: 'rule'
  xMm: number
  yMm: number
  widthMm: number
  color?: string
  thicknessMm?: number
}

export type PrintElement = PrintTextElement | PrintImageElement | PrintRuleElement

export interface PrintPageModel {
  widthMm: number
  heightMm: number
  elements: PrintElement[]
}

export interface PrintDocumentModel {
  title: string
  pages: PrintPageModel[]
}

export function escapePrintHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function finiteNumber(value: number | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function color(value: string | undefined, fallback: string): string {
  return value && /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback
}

function rasterDataUrl(value: string): string {
  if (!/^data:image\/(?:png|jpeg|jpg|webp|bmp);base64,[a-z0-9+/=\s]+$/i.test(value)) {
    throw new Error('打印文档只接受主进程生成的位图 data URL')
  }
  return value.replace(/\s+/g, '')
}

function renderElement(element: PrintElement): string {
  if (element.kind === 'text') {
    const whiteSpace = element.whiteSpace ?? 'pre-wrap'
    return `<div style="position:absolute;left:${finiteNumber(element.xMm)}mm;top:${finiteNumber(element.yMm)}mm;width:${finiteNumber(element.widthMm)}mm;font-size:${finiteNumber(element.fontSizePt, 10)}pt;line-height:${finiteNumber(element.lineHeight, 1.3)};color:${color(element.color, '#111827')};font-weight:${element.bold ? 700 : 400};white-space:${whiteSpace};overflow-wrap:anywhere;">${escapePrintHtml(element.text)}</div>`
  }
  if (element.kind === 'image') {
    const fit = element.objectFit === 'contain' ? 'contain' : 'fill'
    return `<img alt="" src="${rasterDataUrl(element.dataUrl)}" style="position:absolute;left:${finiteNumber(element.xMm)}mm;top:${finiteNumber(element.yMm)}mm;width:${finiteNumber(element.widthMm)}mm;height:${finiteNumber(element.heightMm)}mm;object-fit:${fit};" />`
  }
  return `<div style="position:absolute;left:${finiteNumber(element.xMm)}mm;top:${finiteNumber(element.yMm)}mm;width:${finiteNumber(element.widthMm)}mm;height:${finiteNumber(element.thicknessMm, 0.2)}mm;background:${color(element.color, '#111827')};"></div>`
}

/** Serialize the closed typed model into a CSP-locked, script-free document. */
export function buildPrintDocumentHtml(model: PrintDocumentModel): string {
  if (!model || !Array.isArray(model.pages) || model.pages.length === 0) {
    throw new Error('打印文档至少需要一页')
  }
  if (model.pages.length > 1000) throw new Error('打印文档页数超过上限')
  const pages = model.pages
    .map((page) => {
      if (
        !Number.isFinite(page.widthMm) ||
        !Number.isFinite(page.heightMm) ||
        page.widthMm <= 0 ||
        page.heightMm <= 0 ||
        !Array.isArray(page.elements)
      ) {
        throw new Error('打印文档页面尺寸非法')
      }
      const body = page.elements.map(renderElement).join('')
      return `<section class="page" style="width:${page.widthMm}mm;height:${page.heightMm}mm;"><div class="sheet" style="width:${page.widthMm}mm;height:${page.heightMm}mm;">${body}</div></section>`
    })
    .join('')
  const title = escapePrintHtml(model.title)
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>
    :root{color-scheme:light}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;color:#111;font-family:"Microsoft YaHei","Noto Sans CJK SC",Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .page{position:relative;overflow:hidden;break-after:page;page-break-after:always}.page:last-child{break-after:auto;page-break-after:auto}.sheet{position:relative;overflow:hidden}img{display:block}
    @page{margin:0}@media print{html,body{width:auto;height:auto}.page{margin:0}}
  </style></head><body>${pages}</body></html>`
}
