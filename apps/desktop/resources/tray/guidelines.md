# apps/desktop/resources/tray/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `tray.png`：18px 普通分辨率托盘图；桌面主进程通过 nativeImage 读取。
- `tray@2x.png`：36px Retina 托盘图；使用 Electron 的同名倍率资源约定。

`scripts/brand.mjs` 从同一品牌源图生成两种尺寸。
electron-builder 将本目录的 PNG 复制到 Resources/tray。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
