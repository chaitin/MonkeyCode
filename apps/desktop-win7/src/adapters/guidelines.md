# apps/desktop-win7/src/adapters/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `publisher-dn.mts`：打包校验用的 ESM 发布者比对（verify-win7-package.mjs 核对签名者与 app-update.yml 的 publisherName）；公司名比对 CN，DN 按配置属性匹配，拒绝重复属性与歧义。客户端不再在 Win7 上核对更新包签名。

- `platform.ts`：图片剪贴板将 PNG 解码为 NativeImage 后同步 writeImage，对共享业务返回完成 Promise；BrowserView 工作台分组、跨窗口移动、导航和固定宿主身份；setBackgroundColor 与现代宿主共用透明批注浮层；截图作用域成对增减 Electron 22 捕获计数，调用方须先拒绝隐藏宿主；捕获计数不能恢复 Windows 隐藏窗口的合成器。原生标题栏按钮选择主题实色，避免旧图层透明合成为黑块；本机 runtime 的 ws 帧上限为 256 MiB，覆盖原件的 Base64 回执。
- `install.ts`：在共享业务求值前安装 Win7 平台。
- `browser-preview.ts`：构建时替换独立截图通道，明确返回当前宿主不支持；保留原截图方式，不打入 Node 20 浏览器驱动与现代图像原生库。
- `pptx-export.ts`：构建时替换共享 PPTX 导出，保存与只写工作区两类入口均保留类型签名并返回现有不可用错误码；阻断未随兼容包提供的设计技能与 sharp 依赖。
- `fetch.ts`：文件响应保留 MIME 与取消；HTTP 委托共享 platform/network，接受 URL 或 Request 及独立 session。
- `protocol.ts`：转接旧版请求上传数据与业务响应；HTTP 开发入口使用拦截，响应流关闭时中止信号。
- `frames.ts`：每个 session 合并 contentsId 规则；HTML 拒绝外部 frame，Office 按来源放行。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
