# packages/host-bridge/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `branding.ts`：无凭据读取公开品牌根对象；禁用 HTTP 缓存，限制响应与超时，错误响应取消后返回 null；按语言给默认品牌（zh 开头为「百智办公」，其余 MonkeyAI，同一语言复用同一对象）；服务器产品名留空原样返回空串，由界面按语言兜底。
- `browser-control.ts`：定义系统浏览器连接、授权、控制与状态订阅接口。
- `browser-url.ts`：校验浏览器目标 URL，拒绝非网页协议。
- `hotkeys.ts`：以物理键位规范化快捷键；宿主与前端共用匹配规则。
- `index.ts`：导出 HostApi、可选宿主能力范围、账号、原生文件保存、原生视口诊断与数据存储位置契约；saveFile 等待用户选址和二进制写入完成，取消返回 saved:false，浏览器版不支持；提供浏览器降级宿主，品牌查询共用 branding.ts；迁移确认只回传主进程签发的 token。
- `workspace.ts`：定义浏览器、HTML/Office 预览与终端接口，以及视图边界、状态和结构化遮挡诊断。

公开品牌使用 `GET /api/auth/v1/branding`。
响应字段为 `product_name` 和 `workspace_name`。
Electron 由主进程请求，渲染进程只经 HostApi 查询。
该接口不依赖账号、OAuth 或运行时。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
