# apps/browser-extension/test/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `page.test.ts`：CDP 替身验证元素身份、导航失效、暂停恢复和文档等待。
- `page.browser.mjs`：真实 Chrome 验证自定义菜单、装饰图标、快照预算、引用失效、同进程 iframe、OOPIF 与 Shadow DOM 祖先状态。
- `downloads.test.ts`：Chrome API 替身验证下载归属、权限、撤权取消与重启回收。
- `locales.test.ts`：每种语言定义默认语言的全部消息、清单引用的消息都在、中文各目录同文；缺默认语言消息 Chrome 会拒绝加载。
- `protocol.test.ts`：共享协议参数、URL、分块和能力协商回归；Agent 工具不含 visible 参数或面板可见性控制，旧调用被拒绝。

运行 `pnpm --filter @monkeyai/browser-extension test`。
浏览器回归运行 `pnpm --filter @monkeyai/browser-extension test:browser`。
浏览器回归使用工作区的 Playwright 和本机 Chrome。
可用 `MONKEYAI_BROWSER_EXECUTABLE` 指定 Chromium 路径。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
