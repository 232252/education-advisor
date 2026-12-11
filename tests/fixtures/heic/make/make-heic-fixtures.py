# 生成 HEIC 测试夹具的底图（要本机有 Python 3 与 pillow-heif：`pip install pillow-heif`；CI 不跑这个脚本，
# 夹具已经生成好放在上一级目录里）。
#
# 内容是自己画的：四色块（左上红、右上蓝、左下绿、右下黄），顶边一个黑三角当「上」的记号。
# 不含任何第三方素材。
#
# 用法（在这个目录里跑）：
#   python make-heic-fixtures.py ..                 生成 quadrant.heic、quadrant-alpha.heic 与 quadrant-exif2..8.heic
#   python make-heic-fixtures.py .. --only-alpha    只生成 quadrant-alpha.heic（不动别的夹具）
#   node make-heic-exifonly.cjs ..                  生成 quadrant-exifonly2..8.heic
#   node make-heic-iloc1.cjs ..                     生成 quadrant*-iloc1.heic
#
# 四类夹具：
#   quadrant.heic          不带方向信息，64×96，解出来就是正的——其余夹具都和它逐像素比。
#   quadrant-alpha.heic    带透明通道（左半边透明、其中一块半透明）：转成 JPEG 时透明处要合成成白色。
#   quadrant-exifN.heic    带 Exif 方向 N（2–8）。pillow-heif 存的时候会同时写旋转变换属性（irot / imir）与
#                          Exif 标签，存的是转过的 96×64——和 iPhone 原图是同一种结构，解码库自己会转正。
#   quadrant-exifonlyN.heic 由上一类去掉旋转变换属性得来，只剩 Exif 方向——解码库原样输出横图，
#                          要按 Exif 方向自己转像素才正。
#   quadrant*-iloc1.heic   上面三类里各一份，iloc 改写成版本 1（真实 iPhone 照片的布局）。
import os
import sys

import pillow_heif
from PIL import Image, ImageDraw

pillow_heif.register_heif_opener()


def upright(w=64, h=96):
    img = Image.new("RGB", (w, h), (255, 255, 255))
    d = ImageDraw.Draw(img)
    half_w, half_h = w // 2, h // 2
    d.rectangle([0, 0, half_w - 1, half_h - 1], fill=(220, 30, 30))
    d.rectangle([half_w, 0, w - 1, half_h - 1], fill=(30, 120, 220))
    d.rectangle([0, half_h, half_w - 1, h - 1], fill=(30, 160, 60))
    d.rectangle([half_w, half_h, w - 1, h - 1], fill=(240, 200, 20))
    d.polygon([(w // 2 - 8, 2), (w // 2 + 8, 2), (w // 2, 14)], fill=(0, 0, 0))
    return img


def with_alpha(w=64, h=96):
    """带透明通道的一张：左半边全透明（只有 (8,40)–(24,56) 一块半透明的黑，alpha=128），右半边不透明（上蓝、下黄）。
    JPEG 没有透明通道，转码时要合成到白底——透明处应该是纸的颜色，不是黑。"""
    img = upright(w, h).convert("RGBA")
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, w // 2 - 1, h - 1], fill=(0, 0, 0, 0))
    d.rectangle([8, 40, 24, 56], fill=(0, 0, 0, 128))
    d.rectangle([w // 2, 0, w - 1, h - 1], fill=(30, 120, 220, 255))
    d.rectangle([w // 2, h // 2, w - 1, h - 1], fill=(240, 200, 20, 255))
    return img


# Exif Orientation -> 显示时要做的变换（PIL ImageOps.exif_transpose 的表）
DISPLAY = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}
# 各变换的逆（自身成逆的保持不变；顺时针 90 与逆时针 90 互逆）
INVERSE = {
    Image.Transpose.FLIP_LEFT_RIGHT: Image.Transpose.FLIP_LEFT_RIGHT,
    Image.Transpose.ROTATE_180: Image.Transpose.ROTATE_180,
    Image.Transpose.FLIP_TOP_BOTTOM: Image.Transpose.FLIP_TOP_BOTTOM,
    Image.Transpose.TRANSPOSE: Image.Transpose.TRANSPOSE,
    Image.Transpose.ROTATE_270: Image.Transpose.ROTATE_90,
    Image.Transpose.TRANSVERSE: Image.Transpose.TRANSVERSE,
    Image.Transpose.ROTATE_90: Image.Transpose.ROTATE_270,
}


def save(img, path, orientation=None, quality=60):
    exif = Image.Exif()
    if orientation is not None:
        exif[0x0112] = orientation
    pillow_heif.from_pillow(img).save(
        path, quality=quality, exif=None if orientation is None else exif.tobytes()
    )


def main():
    out_dir = next((arg for arg in sys.argv[1:] if not arg.startswith("--")), "..")
    os.makedirs(out_dir, exist_ok=True)
    if "--only-alpha" in sys.argv[1:]:
        save(with_alpha(), os.path.join(out_dir, "quadrant-alpha.heic"))
        print("written to", os.path.abspath(out_dir))
        return
    base = upright()
    save(base, os.path.join(out_dir, "quadrant.heic"))
    save(with_alpha(), os.path.join(out_dir, "quadrant-alpha.heic"))
    for orientation in range(2, 9):
        # 存进文件的是「正的图」经过显示变换的逆——读出来按 Orientation N 转回去才是正的
        stored = base.transpose(INVERSE[DISPLAY[orientation]])
        save(stored, os.path.join(out_dir, f"quadrant-exif{orientation}.heic"), orientation)
    print("written to", os.path.abspath(out_dir))


main()
