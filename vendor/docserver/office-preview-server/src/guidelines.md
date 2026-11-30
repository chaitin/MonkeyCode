# vendor/docserver/office-preview-server/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- lib.rs 暴露转换、事件、HTTP 服务和会话模块。
- bin/office-preview-server.rs 监听回环地址，向桌面宿主报告端口并定期回收会话。
- convert.rs 调用转换库并选择字体。生成的工作簿接收外壳传入的读屏名称。
- events.rs 将会话阶段、进度、文档地址和诊断序列化为 SSE。
- server.rs 校验会话凭据，接收文件、返回预览页和随包脚本，支持按范围读取转换产物。
- session.rs 保存转换状态与临时文件，按显式释放或空闲超时回收。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
