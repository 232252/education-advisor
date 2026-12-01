import { describe, expect, it } from 'vitest'
import { buildPrintDocumentHtml, type PrintDocumentModel } from '../../src/main/services/print-document'

const image = 'data:image/png;base64,aGVsbG8='

function model(): PrintDocumentModel {
  return {
    title: '<script>alert(1)</script>',
    pages: [
      {
        widthMm: 176,
        heightMm: 250,
        elements: [
          { kind: 'text', text: '<img src=x onerror=alert(1)> & 安全', xMm: 1, yMm: 2, widthMm: 30, fontSizePt: 10 },
          { kind: 'image', dataUrl: image, xMm: 0, yMm: 0, widthMm: 176, heightMm: 250 },
        ],
      },
    ],
  }
}

describe('print-document trusted serializer', () => {
  it('escapes title/text and emits script-free CSP document', () => {
    const html = buildPrintDocumentHtml(model())
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; 安全')
    expect(html).not.toContain('<script>')
    expect(html).toContain("script-src 'none'")
    expect(html).toContain('width:176mm;height:250mm')
    expect(html).toContain('@page{margin:0}')
  })

  it('rejects SVG/remote image sources and empty documents', () => {
    const svg = model()
    svg.pages[0].elements[1] = { kind: 'image', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=', xMm: 0, yMm: 0, widthMm: 1, heightMm: 1 }
    expect(() => buildPrintDocumentHtml(svg)).toThrow('位图')
    const remote = model()
    remote.pages[0].elements[1] = { kind: 'image', dataUrl: 'https://evil.example/x.png', xMm: 0, yMm: 0, widthMm: 1, heightMm: 1 }
    expect(() => buildPrintDocumentHtml(remote)).toThrow('位图')
    expect(() => buildPrintDocumentHtml({ title: 'x', pages: [] })).toThrow('至少需要一页')
  })
})
