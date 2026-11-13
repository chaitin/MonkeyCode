# apps/web/src/services/design/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：设计界面的 MCP 调用和事件订阅；音视频块直接作为二进制 HTTP 请求体经 runtimeFetch 携当前凭据发送，支持取消/超时并验证确认偏移，不重试追加、不触碰共享 MCP 客户端；远程窗口在调用前拒绝设计交互，普通会话的执行端媒体工具不经过此入口。

- `image-features.ts`：先订阅再查询图片状态，以查询代次、实例和 revision 排除迟到结果；capabilities 拦截旧客户端通知，同一实例重连仍可恢复；旧服务缺接口时保持未知。

index 订阅 design/features 通知并解包 features；该状态来自目标设计进程。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
