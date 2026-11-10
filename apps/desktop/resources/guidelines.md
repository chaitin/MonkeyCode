# apps/desktop/resources/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `icon-mac.png`：1024px macOS 图标源图；透明画布内居中放置品牌图，electron-builder 转换为 ICNS。
- `icon-mac-smile.png`：1024px 备选 macOS 图标源图；当前打包配置未引用。
- `icon.png`：1024px Windows 图标源图；同时复制到 Resources 供 Linux 窗口读取。
- `icon-linux.png`：256px Linux 安装包（deb、AppImage）图标源图；electron-builder 只切不超过源图的档位，所以 hicolor 最高 256，不产出 512/1024。

子模块：

- [mac/guidelines.md](mac/guidelines.md)：macOS 简繁中文显示名资源与语言回退。
- [tray/guidelines.md](tray/guidelines.md)：托盘普通与 Retina 分辨率资源。

`scripts/brand.mjs` 派生当前图标源图和托盘图。
`bin/` 保存按平台、架构生成的运行时二进制，Git 忽略此目录。
`scripts/package-icons.mjs` 校验产物 ICNS 的小尺寸兼容帧。
二进制图片的契约记在本清单，不向图片写入注释。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
