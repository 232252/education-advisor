// =============================================================
// grading/transcode/pixel-orientation — 按 Exif 方向转像素 + 透明合成到白底 (ADR 0026 第 3 条)
//
// HEIC 解码库只应用文件自带的旋转变换属性 (irot / imir), 不看 Exif 方向。文件只有 Exif 方向时,
// 解出来是横的, 要在这里转正。纯函数、零依赖; 用例拿 sharp 的旋转 / 翻转当参照物, 八种方向逐一钉住
// (原型里 6 / 8 写反过)。
// =============================================================

export interface RgbaImage {
  data: Uint8ClampedArray | Buffer
  width: number
  height: number
}

/**
 * 按 Exif Orientation (2–8) 把 RGBA 像素转正。5–8 换宽高。方向是 1 或不认识的值时原样返回 (不拷贝)。
 * 输入是一行接一行的 RGBA; 输出是新分配的。
 */
export function applyExifOrientation(
  data: Uint8ClampedArray | Buffer,
  width: number,
  height: number,
  orientation: number,
): RgbaImage {
  const transformed =
    Number.isInteger(orientation) && orientation >= 2 && orientation <= 8 ? orientation : 1
  if (transformed === 1) return { data, width, height }
  if (data.length < width * height * 4) {
    throw new Error(`像素长度与宽高对不上: ${data.length} < ${width}×${height}×4`)
  }
  const swap = transformed >= 5
  const outWidth = swap ? height : width
  const outHeight = swap ? width : height
  const out = new Uint8ClampedArray(outWidth * outHeight * 4)
  // 输出图的 (x, y) 取输入图的 (sx, sy)
  const source = (x: number, y: number): [number, number] => {
    switch (transformed) {
      case 2:
        return [width - 1 - x, y]
      case 3:
        return [width - 1 - x, height - 1 - y]
      case 4:
        return [x, height - 1 - y]
      case 5:
        return [y, x]
      case 6:
        // 顺时针 90°: 输出的第 y 行是输入的第 y 列 (自下而上)
        return [y, height - 1 - x]
      case 7:
        return [width - 1 - y, height - 1 - x]
      default:
        // 逆时针 90°: 输出的第 y 行是输入的倒数第 y+1 列 (自上而下)
        return [width - 1 - y, x]
    }
  }
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const [sx, sy] = source(x, y)
      const from = (sy * width + sx) * 4
      const to = (y * outWidth + x) * 4
      out[to] = data[from]
      out[to + 1] = data[from + 1]
      out[to + 2] = data[from + 2]
      out[to + 3] = data[from + 3]
    }
  }
  return { data: out, width: outWidth, height: outHeight }
}

/**
 * 把透明合成到白底 (原地改)。JPEG 没有透明通道, 直接丢掉 Alpha 透明处会变黑——卷面照片透明处应该是纸的颜色。
 */
export function flattenAlphaOntoWhite(data: Uint8ClampedArray | Buffer): void {
  for (let at = 0; at + 3 < data.length; at += 4) {
    const alpha = data[at + 3]
    if (alpha === 255) continue
    // color × a + 白 × (1 − a)
    data[at] = Math.round((data[at] * alpha + 255 * (255 - alpha)) / 255)
    data[at + 1] = Math.round((data[at + 1] * alpha + 255 * (255 - alpha)) / 255)
    data[at + 2] = Math.round((data[at + 2] * alpha + 255 * (255 - alpha)) / 255)
    data[at + 3] = 255
  }
}
