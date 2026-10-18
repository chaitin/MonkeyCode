# apps/runtime/internal/terminal/vt/assets/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `headless.js`：固定版本 xterm 无界面内核，由 scripts/terminal-vt.mjs 校验和复制。
- `unicode.js`：与浏览器一致的 Unicode 字素提供方，由同一脚本校验和复制。
- `LICENSE.xterm`：xterm.js 上游 MIT 许可。

来源、版本和摘要见 build/toolchains/terminal-vt.lock.json。
第三方压缩产物不手工修改，升级必须重跑 Go 与浏览器对照用例。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
