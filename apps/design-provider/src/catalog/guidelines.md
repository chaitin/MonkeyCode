# apps/design-provider/src/catalog/

> L2 | 父级: [guidelines.md](../guidelines.md)

目录查询、网络传输与资源落盘分别保持独立边界。
`capability.ts` 组装远程与内置客户端，并交付账号变化。

成员清单：

- `catalog.ts`：完整风格与系统目录按来源、类型和归一化筛选合并并发请求，实际查询复用同一份筛选。成功结果缓存 60 秒，最多 32 项，返回独立副本；失败不缓存。reset 丢弃旧缓存，旧请求不能回填新账号。模板与显式页码保持直接读取。 签发被拒时风格和系统可展示内置条目，模板保留错误原因。
- `catalog.test.ts`：验证目录筛选、完整分页、MCP 查询与预览来源校验。
- `catalog-cache.test.ts`：构造三个并发调用，验证同查询只翻页一次；覆盖内置目录筛选归一化、缓存到期与容量、结果隔离、失败重试及账号切换时的迟到结果。
- `transport.ts`：经 ACP 取得配置和 token；hub 直连、本机请求走 runtime 桥接。签发或配置明确拒绝时清除旧凭据。
- `design-fetch.ts`：开发模式的网络诊断；HTTP 失败、网络异常或至少 1 秒的请求只记一条结束日志，不记录查询参数与凭据。
- `resource-errors.ts`：将 HTTP 失败映射为资源错误，区分签发失败与目录拒绝。
- `resource-client.ts`：目录的基础名称与说明优先取原文，各语言译文另行返回。校验三源快照、资源摘要和下载地址；并发共用探测，退避期间保留签发拒绝原因，系统展示字段按快照补全。
- `resource-client.test.ts`：验证快照、权限、参数透传、降级及账号切换后的缓存失效。
- `anonymous-resource.test.ts`：验证凭据不可用时的匿名降级、摘要归一、媒体来源与系统展示字段补全。 覆盖并发、慢超时后的冷却期及凭据恢复。
- `bundled-resources.ts`：从内置 JSON 提供离线风格与设计系统，按系统包文件生成 ZIP。 校验完整引用后可跳过远程探测。
- `design-resources.ts`：验证已选资源并原子写入工作区；目录名绑定发布者、类型、ID 与摘要。
- `design-resources.test.ts`：验证资源物化、ZIP 边界和任务说明中的资源绑定，失败保留已有选择。
- `design-styles.json`：内置风格目录；提供上下文、描述与分类。
- `design-systems.json`：内置系统目录；提供色板、分类、能力与内容摘要。
- `design-system-packages.json`：内置系统的 DESIGN.md、tokens.css 与 components.html 正文。
- `design-system-packages.LICENSE`：内置系统包的 Apache-2.0 许可。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
