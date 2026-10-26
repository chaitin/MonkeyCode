<!--
[INPUT]: 依据 runtime 的 resource_config RPC、OMA 的 MCP ServerConfig、HTTP/SSE transport 和模型 TLS 开关。
[OUTPUT]: 记录 MCP insecure 的最小接口契约与交付验证。
[POS]: OMA 已交付的 MCP TLS 配置契约，供 runtime 接入和回归使用。
[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
-->

# OhMyAgent MCP insecure 支持要求

每个 MCP 服务支持 `tls_insecure_skip_verify`，语义与模型的同名参数一致：默认 `false`；设为 `true` 时跳过服务器证书链和域名校验。

runtime 经 **stdio JSON-RPC** 下发配置：创建与恢复走 `session/create`（恢复带 `resume`），热更新走 `session/resources/update`。新增字段的位置是 `params.resource_config.mcp_config.servers[].tls_insecure_skip_verify`。以下仅展示请求中的 MCP 部分，其余字段省略：

```json
{
  "params": {
    "resource_config": {
      "mcp_config": {
        "servers": [{
          "name": "private-mcp",
          "transport": "streamable-http",
          "url": "https://10.0.0.8/mcp",
          "tls_insecure_skip_verify": true
        }]
      }
    }
  }
}
```

实现约定：

1. [internal/mcp/client.go](../vendor/ohmyagent/internal/mcp/client.go)：`ServerConfig` 包含 `TLSInsecureSkipVerify bool`，JSON 名为 `tls_insecure_skip_verify`，使用 `omitempty`。上述 RPC 的资源配置复用此类型，无需新增 RPC 或命令行参数。
2. [internal/mcp/transport.go](../vendor/ohmyagent/internal/mcp/transport.go) 和 [sse_transport.go](../vendor/ohmyagent/internal/mcp/sse_transport.go)：创建 HTTP 客户端时应用该参数，覆盖 Streamable HTTP、SSE 的 GET/POST、重连和协议自动回退。stdio 不使用此参数。
3. 文件配置、内联配置、插件 MCP 和热更新均保留该字段。关闭开关后，后续请求不得复用旧的宽松连接。
4. 每个 MCP 客户端独立设置 TLS，不能修改全局默认 transport 或影响其他 MCP 服务。

验收：通过上述创建、恢复与热更新 RPC 下发配置，验证自签名、域名不匹配时关闭失败、开启成功；覆盖 HTTP、SSE、自动回退及不同服务间的隔离。

2026-10-24 验证：锁定 OMA `c9385d371e31` 已实现上述开关。runtime 为已验证产品 CA 的服务端 MCP 地址自动下发，其他地址默认省略；模型与 MCP 均由引擎直连。真实引擎的私有 HTTPS HTTP、SSE、回退、工具调用及取消全部通过；上游的默认严格校验、服务隔离与热更新回归通过。实际部署的 Desktop 验收另行执行。
