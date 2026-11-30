# apps/browser-extension/test/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `page.test.ts`：CDP 替身验证元素身份、导航失效、暂停恢复和文档等待；截图覆盖文档变化的有界重试、迟到导航事件、旧引用失效与权限/取消边界。
- `popup.browser.mjs`：验证桌面语言切换后的乱序回执不会改写弹窗语言、方向或下载操作；断连跟随浏览器语言，重连后核对实际权限。
- `page.browser.mjs`：真实 Chrome 验证密码和结构化表单、平台组合键、脚本弹窗与暂停恢复、键鼠事件、分页正文、脚本、搜索提取、快照预算、iframe/OOPIF 与 Shadow DOM 状态。
- `downloads.test.ts`：Chrome API 替身验证下载归属、权限、撤权取消与重启回收。
- `locales.test.ts`：每种语言定义默认语言的全部消息、清单引用的消息都在、中文各目录同文；缺默认语言消息 Chrome 会拒绝加载。
- `protocol.test.ts`：等待必填条件与文字/网址目标、截图无元素引用与只重试观察的摘要指引；共享参数、搜索 queries 数组及 query 拒绝、返回 id 到必填 tabId 的映射及无默认页、下载必填参数与文件名边界、脚本工具必填参数与真实页面来源指引、标题读取示例及旧参数拒绝、路径上传、长输入、原生版本同步、完整中文查询编码后的 URL、分块和能力协商回归；Agent 工具不含 visible 参数或面板可见性控制，旧调用被拒绝。

运行 `pnpm --filter @monkeyai/browser-extension test`。
浏览器回归运行 `pnpm --filter @monkeyai/browser-extension test:browser`。
浏览器回归使用工作区的 Playwright 和本机 Chrome。
可用 `MONKEYAI_BROWSER_EXECUTABLE` 指定 Chromium 路径。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
