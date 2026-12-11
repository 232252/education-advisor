# HEIC 测试夹具（自制）

这里 20 个 `.heic` 都是**自己画的**：64×96 的小图，四色块（左上红、右上蓝、左下绿、右下黄），
顶边一个黑三角当「上」的记号。每个约 1KB，不含任何第三方素材或照片。

| 文件 | 存的是什么 | 解码库（libheif-js）解出来 |
| --- | --- | --- |
| `quadrant.heic` | 正的图，不带方向信息 | 就是它（其余夹具都和它逐像素比） |
| `quadrant-alpha.heic` | 带透明通道：左半边透明（其中一块半透明）、右半边不透明（上蓝、下黄） | 透明处要合成成白色（JPEG 没有透明通道），不是黑 |
| `quadrant-exifN.heic`（N = 2–8） | 转过的 96×64 + 旋转变换属性（`irot` / `imir`）+ Exif 方向 N——和 iPhone 原图同一种结构 | 解码库自己转正（不需要再动） |
| `quadrant-exifonlyN.heic`（N = 2–8） | 同上，但去掉了旋转变换属性，只剩 Exif 方向 N | 原样输出横图；要按 Exif 方向转像素才正 |
| `quadrant*-iloc1.heic`（4 个） | 同上几种里的各一份，但 `iloc` 改写成了**版本 1**——真实 iPhone 照片的布局（自己生成的小图都是版本 0） | 与没改写的那一份逐像素相同 |

`make/` 里是生成脚本（CI 不跑；第一个要本机有 Python 3 与 `pillow-heif`）：

```sh
cd tests/fixtures/heic/make
python make-heic-fixtures.py ..              # quadrant.heic、quadrant-alpha.heic 与 quadrant-exifN.heic
python make-heic-fixtures.py .. --only-alpha # 只重做 quadrant-alpha.heic（不动别的夹具）
node make-heic-exifonly.cjs ..               # quadrant-exifonlyN.heic
node make-heic-iloc1.cjs ..                  # quadrant*-iloc1.heic（把上面几份的 iloc 改写成版本 1）
```

重做前两步会让 `quadrant*.heic` 的字节变（pillow-heif 版本不同就不同），后两步是从它们改写出来的——要重做就四步一起做，
别只重做中间的。

改了方向处理的代码之后，八种方向都要过（`tests/main/heic-decode-core.test.ts`）：
原型阶段 6 / 8 两个方向的像素公式写反过，就是这组夹具照出来的。
解析容器的代码（`heif-container.ts`）除了这 20 份，还有两种用例：在内存里把 `iloc` 改成「不带 `data_reference_index`」的写法再读；
用例里现拼的 HEIF（大端 Exif、方向写在 Exif 子目录、数据分几段、放在 `idat` 里、64 位长度的 box——pillow-heif 写不出这几种）
（都在 `tests/main/heif-container.test.ts`）。
