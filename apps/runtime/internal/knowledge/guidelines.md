# apps/runtime/internal/knowledge/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `gateway.go`：绑定会话工作目录并签发凭据；OAuth 查询仅用于选库预检；范围、目录或配置改变、停用或关闭时撤销凭据并取消请求。
- `policy.go`：校验 MCP 方法与已发现工具的调用范围；范围字段名误用时提示正确字段；补齐空检索范围，调用图片与原件文件适配，按会话隔离规则及工具开关。上传文件仅在最终 JSON 请求中编码一次。
- `catalog.go`：从服务端顶层 kb_id/kb_ids schema 发现范围规则；图片引用和原件导入使用路径参数，收窄目录、保留分页元数据，并拒绝过期刷新回执。
- `image_upload.go`：将正文插图工具改为路径输入，读取后校验图片 MIME。
- `upload_file.go`：校验会话工作区路径，通过根句柄读取最多 100 MiB 的普通文件，同时遵守服务端声明的 Base64 长度上限。
- `file_import.go`：把原件路径换为上游文件名与字节，为相同导入生成稳定的重试键。按上游声明区分全局视觉模型与旧版显式选模。
- `file_import_test.go`：覆盖原件字节、目录声明的上传上限、目标目录、模型、重试键、签名上下文、转换查询与错库拒绝。
- `image_upload_test.go`：真实文件与 HTTP 验证路径上传、字节和凭据保真、越界及坏参数拒绝、上传声明不兼容时隐藏工具、工作目录变化撤权。
- `selection.go`：聚合所选库的 MCP 详情，提供分页列表与去重标签；不缓存正文或权限。
- `selection_read.go`：通过同一 gateway 的 kb_get 读取所选库，核对返回库 ID；失败保留 HTTP/MCP 错误并重绑外层请求 ID，不回退 REST。
- `proxy.go`：普通转发与聚合读取共用 gateway 地址、账号请求头和响应预算；保留流式正文，以 100 MiB 原图的 Base64 长度加 64 KiB 限制出站正文及响应，禁止重定向和重试。
- `gateway_test.go`：真实 HTTP 验证普通载荷保真、凭据隔离、生命周期及撤权取消流式响应。
- `policy_test.go`：验证十八项工具和模拟新工具的动态接入、范围拒绝、分页刷新、工具开关及参数精度。
- `catalog_test.go`：验证迟到目录拒绝、失败刷新撤销旧规则，以及枚举收窄保留服务端限制和扩展元数据。
- `selection_test.go`：验证列表和标签通过 GatewayKey 查询，OAuth 不可用仍可执行；覆盖范围、筛选、精度、撤权和创建库不自动进入会话。
- `selection_read_test.go`：验证 gateway 拒绝无 OAuth 回退、HTTP/MCP 错误保留、kb_get 开关与错库回执拒绝、会话撤权取消读取。
- `permissions_test.go`：验证权限和版本回执原样通过、无业务重试、地址不变、拒绝跳转与本地连接关闭。
- `proxy_test.go`：验证 100 MiB 图片的文件路径上传、Base64 下载、超限拒绝和配置地址完整保留。

服务端定义业务工具，执行权限与资源归属检查。
runtime 根据已发现的范围声明校验会话选库。
符合既有顶层范围约定的新工具自动接入。
没有范围声明的未知工具和未知 MCP 方法默认拒绝。
列表、标签、创建库、正文插图及原件导入采用独立规则。
图片上传只接收所选库 ID 和会话工作区内的 source_path。
runtime 在执行设备读取文件并编码，模型无需提供图片字节。
列表与标签依赖已发现且启用的 kb_get；所有工具执行统一使用 GatewayKey。
详细边界见 [代理与范围约定](../../../../docs/KNOWLEDGE-MCP-PROXY.md)。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
