"""生成 TIFF 测试夹具（自制的小图，不含任何第三方素材）。

用法（要本机有 Python 3 与 Pillow；CI 不跑）:
    python -I make-tiff-fixtures.py ..            # 输出到上一级目录

为什么不用 sharp 现生成: sharp 的 create 只能造 3 / 4 通道的图, palette 选项写不出调色板 TIFF,
多页拼接会把每页补成一样大。扫描仪常见的黑白二值 + G4 压缩、JPEG 压缩、调色板、16 位灰度、
每页尺寸不同, 这几样只有 Pillow 造得出来。

压缩名要用 Pillow 的全名（tiff_lzw / tiff_adobe_deflate）: 这里写 'lzw' 实际存的是不压缩的。
"""

import hashlib
import os
import sys

from PIL import Image, ImageDraw

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

MARK = 8  # 角上黑方块的边长
CORNERS = ("tl", "tr", "br")


def marked(size, corner, bg, fg):
    """一张底色为 bg 的图, 在指定的角上画一个 fg 的方块。"""
    image = Image.new("RGB", size, bg)
    draw = ImageDraw.Draw(image)
    w, h = size
    x, y = {"tl": (0, 0), "tr": (w - MARK, 0), "br": (w - MARK, h - MARK)}[corner]
    draw.rectangle([x, y, x + MARK - 1, y + MARK - 1], fill=fg)
    return image


def save(name, pages, **options):
    path = os.path.join(OUT, name)
    pages[0].save(path, save_all=True, append_images=pages[1:], **options)
    with open(path, "rb") as handle:
        print(f"{name:28s} {os.path.getsize(path):5d} B  sha256 {hashlib.sha256(handle.read()).hexdigest()[:16]}")


# 1. 每页尺寸不一样的多页 (RGB, LZW): 12×8 红 / 10×14 蓝 / 9×9 绿
save(
    "multipage-sized.tif",
    [
        Image.new("RGB", (12, 8), (220, 30, 30)),
        Image.new("RGB", (10, 14), (30, 120, 220)),
        Image.new("RGB", (9, 9), (30, 160, 96)),
    ],
    compression="tiff_lzw",
)

# 2 / 3 / 4. 扫描仪形态的三页: 120×160、200 dpi, 黑方块依次在左上 / 右上 / 右下
scanned = [marked((120, 160), corner, (255, 255, 255), (0, 0, 0)) for corner in CORNERS]
save("scan-gray-multipage.tif", [page.convert("L") for page in scanned], compression="tiff_lzw", dpi=(200, 200))
save("scan-bitonal-g4.tif", [page.convert("1") for page in scanned], compression="group4", dpi=(200, 200))
save("scan-jpeg.tif", [page.convert("L") for page in scanned], compression="jpeg", quality=75, dpi=(200, 200))

# 5. 调色板: 16×16 蓝
save("palette.tif", [Image.new("RGB", (16, 16), (30, 120, 220)).convert("P", palette=Image.ADAPTIVE)], compression="tiff_lzw")

# 6. 16 位灰度: 16×16 中灰 (deflate 压缩)
save("gray16.tif", [Image.new("I;16", (16, 16), 32768)], compression="tiff_adobe_deflate")
