# apps/web/src/entities/tool-call/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `types.ts`：工具调用的共享展示契约，区分输出预览和全文。
- `presentation.ts`：命令摘要优先真实命令；MCP 身份与首项参数分开，保留原始名称和参数键，不推测翻译；ExecuteCode 用独立动作名，右侧只展示已收到的批次小结，没有小结时留空，不回显程序正文或旧标题，输出按 output/error 拆分；路径和输出结构的纯转换不改变原始数据；仅从真实输入提取工作区内路径与 HTTP(S) 网址作为导航目标，不把标题回退或搜索模式猜成链接。
- `output.ts`：按需取得全文；远程读取使用数据通道，本机使用 ACP。
- `ToolDetails.tsx`：结果优先的通用详情，命令和输出合成一个区域；调用详情默认收起，MCP 参数保留全部键和值；审批直接显示命令与工作目录，包括后台命令；ExecuteCode 分开显示程序代码、程序输出和错误，完整原始 JSON 收在可折叠区排错。按需加载完整输出。
- `ToolName.tsx` / `tool-name.css`：会话和目录共用的单行工具名；长名中间省略，保留操作尾部；完整名称可悬停查看或单行横向滚动。
- `ToolCopyButton.tsx`：复制完整值，提供成功和失败的可访问反馈。
- `ToolCatalogItem.tsx`：单行目录项，展开后查看完整原名、复制和原始说明。
- `BrowserToolDetails.tsx`：浏览器操作、页面与产物展示，按需读取快照和截图；ToolDetails 同时识别 monkey_browser 与历史 monkeyai_browser 前缀。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
