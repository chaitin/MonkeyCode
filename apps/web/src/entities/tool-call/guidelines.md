# apps/web/src/entities/tool-call/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `types.ts`：工具调用的共享展示契约，区分输出预览和全文。
- `presentation.ts`：工具描述、路径和输出结构的纯转换，不改变原始数据。
- `output.ts`：按需取得全文；远程读取使用数据通道，本机使用 ACP。
- `ToolDetails.tsx`：通用工具详情、输入输出与复制入口，按需加载完整输出。
- `BrowserToolDetails.tsx`：浏览器操作、页面与产物展示，按需读取快照和截图。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
