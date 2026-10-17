# apps/desktop-win7/src/compat/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `http.ts`：为 Node 16 记录 HTTP 连接并补齐关闭接口，跳过已升级连接。
- `install.ts`：先于业务安装 Fetch 家族、Web Streams、组合取消与 URL/流转换缺失接口。
- `streams.ts`：Node/Web 流双向转换，保留背压、取消和错误。
- `abort.ts`：组合取消信号；避免输入监听强引用无人使用的输出。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
