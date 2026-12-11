# TIFF 测试夹具（自制）

这里 6 个 `.tif` 都是**自己画的**小图，不含任何第三方素材。

| 文件 | 存的是什么 | 页数 |
| --- | --- | --- |
| `multipage-sized.tif` | RGB、LZW；三页尺寸各不相同（12×8 红 / 10×14 蓝 / 9×9 绿） | 3 |
| `scan-gray-multipage.tif` | 扫描仪形态：8 位灰度、LZW、200 dpi；黑方块依次在左上 / 右上 / 右下 | 3 |
| `scan-bitonal-g4.tif` | 同上，但是黑白二值 + G4 压缩（扫描文字稿最常见的形态） | 3 |
| `scan-jpeg.tif` | 同上，但是 JPEG 压缩（质量 75） | 3 |
| `palette.tif` | 调色板（8 位 + 色表），16×16 蓝 | 1 |
| `gray16.tif` | 16 位灰度 + deflate 压缩，16×16 中灰 | 1 |

`make/make-tiff-fixtures.py` 是生成脚本（要本机有 Python 3 与 Pillow；CI 不跑）：

```sh
cd tests/fixtures/tiff/make
python -I make-tiff-fixtures.py ..
```

为什么不用 sharp 现生成（单页的用例是现生成的）：sharp 的 `create` 只能造 3 / 4 通道的图，
`palette` 选项写不出调色板 TIFF，多页拼接会把每页补成一样大。这几样只有 Pillow 造得出来。

用例在 `tests/main/tiff-decoder.test.ts`：每种压缩都逐页断言「记号在自己的角上、其余三角是白的」。
