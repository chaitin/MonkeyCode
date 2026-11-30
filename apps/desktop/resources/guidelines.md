# apps/desktop/resources/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `linux-desktop-entry.json`：DEB、AppImage 与用户级桌面入口共用的十语简介和中文品牌名。英语来自 Linux 安装包描述，XDG 按桌面语言选用其余文本。
- `icon-mac.png`：1024px macOS 图标源图；透明画布内居中放置品牌图。
- `icon-mac.icns`：上一项的 ICNS 产物，`electron-builder.yml` 的 `mac.icon` 直接指向它。
  打包时不做现场转换，因此不下载 `icons@*` 工具集——华为云镜像缺 `icons@1.2.3` 会让 macOS 打包 404 失败。
  图标改动后必须重新生成，步骤见本文件末尾。
- `icon-mac-smile.png`：1024px 备选 macOS 图标源图；当前打包配置未引用。
- `icon.png`：1024px Windows 图标源图；同时复制到 Resources 供 Linux 窗口读取。
- `icon-linux.png`：256px Linux 安装包（deb、AppImage）图标源图；electron-builder 只切不超过源图的档位，所以 hicolor 最高 256，不产出 512/1024。

子模块：

- [mac/guidelines.md](mac/guidelines.md)：macOS 摄像头、麦克风用途与中文显示名。
- [tray/guidelines.md](tray/guidelines.md)：托盘普通与 Retina 分辨率资源。

`scripts/brand.mjs` 派生当前图标源图和托盘图。
`bin/` 保存按平台、架构生成的运行时二进制，Git 忽略此目录。
`scripts/package-icons.mjs` 校验产物 ICNS 的小尺寸兼容帧。
二进制图片的契约记在本清单，不向图片写入注释。

## 重新生成 icon-mac.icns

改过 `icon-mac.png`（含重跑 `scripts/brand.mjs`）之后，在这个目录执行：

```sh
S=icon-mac.png
rm -rf /tmp/icon.iconset && mkdir -p /tmp/icon.iconset
for s in 16 32 128 256 512; do
  sips -z $s $s "$S" --out "/tmp/icon.iconset/icon_${s}x${s}.png"
  d=$((s * 2))
  sips -z $d $d "$S" --out "/tmp/icon.iconset/icon_${s}x${s}@2x.png"
done
iconutil -c icns /tmp/icon.iconset -o icon-mac.icns
```

`iconutil` 产出的是 ARGB 帧（`ic04`/`ic05`）加 PNG 大图，正好满足
`scripts/package-icons.mjs` 的 `macIconProblems` 检查：它拒绝 PNG 编码的
`icp4`/`icp5`/`icp6`，并要求 16/32px 及两者 Retina 帧齐全。
生成后可用同一函数自检：

```sh
node --input-type=module -e "import { readFileSync } from 'node:fs'; import { macIconProblems } from '../../../scripts/package-icons.mjs'; console.log(macIconProblems(readFileSync('icon-mac.icns')))"
```

输出空数组即通过；打包后的 `verifyMacIcon` 还会再从产物里核对一次。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
