# apps/web/src/services/design/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：二进制上传在 Chromium 108 上也保留取消和 60 秒超时，失败含 HTTP 状态或确认偏移原因。设计界面的 MCP 调用和事件订阅；音视频块经 runtimeFetch 携当前凭据发送，支持取消/超时并验证确认偏移，追加结果未知时查询偏移，只重发确认未写入的块；按协商将读/临时工具送入 MCP，将写工具送入持久命令，确认后补读画布；进度绑定本次 operationId，命令保留上传前的观察版本。连接代次变化阻止旧调用继续上传、提交或刷新缓存。 带导入工具的媒体上传先核对工具，再申请槽位。

- `image-features.ts`：先订阅再查询图片状态，以查询代次、实例和 revision 排除迟到结果；capabilities 拦截旧客户端通知，同一实例重连仍可恢复；旧服务缺接口时保持未知。

index 订阅 design/features 通知并解包 features；该状态来自目标设计进程。

- `availability.ts`：供菜单和页面订阅设计准入，不触发 ACP 建连；旧 runtime 和不完整权限保留历史入口。断线保留此前协商通过的画布布局和草稿，实际调用仍须在线。分别订阅设计目录、创作权限、不可用原因和整图模式。 requireDesignTool 同时检查读写权限与设备声明的工具。导入与设计调用共用该检查。
- `upload-images.ts`：把图片 data URL 交给既有上传协调器，递归替换为已完成的 imageUploadId；正文不进入待确认命令。

index.ts 提供 uploadRemoteDesignMedia，封装目标判断与既有上传协调器；媒体界面不直接依赖 ACP 或宿主传输。

画布命令在补读成功后消费操作回执。补读失败保留已完成记录，并交给既有恢复入口；再次点击不会重提命令。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
