# apps/desktop-win7/src/adapters/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `update-signature.ts`：用 PowerShell 2.0 校验签名、发布者与 feed 摘要；锁内等待运行时退出再启动安装。
- `publisher-dn.mts`：更新与打包共用的 ESM 发布者校验；公司名比对 CN，DN 按配置属性匹配，拒绝重复属性与歧义。
- `update-file-lock.ts`：锁住安装文件和每一级父目录，拒绝重解析点、写入与重命名。

- `platform.ts`：BrowserView、导航和固定宿主身份；把 ws 构造器交给 runtime。
- `install.ts`：在共享业务求值前安装 Win7 平台。
- `fetch.ts`：文件响应与 Electron HTTP 请求；保留 MIME、取消、缓存控制和凭据选项。
- `protocol.ts`：将业务 Request/Response 转成旧版 stream 协议；流关闭时中止信号。
- `frames.ts`：每个 session 合并 contentsId 规则；HTML 拒绝外部 frame，Office 按来源放行。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
