# 知识库文档导航

整理日期：2026-12-02。按当前工作区组织文档；设计、源码接入、测试通过和生产发布是不同状态。本次整理只核对相关源码和文档结构，未重新运行功能或端到端测试。

## 按任务阅读

| 你要做什么 | 首选文档 | 该文档维护的契约 |
| --- | --- | --- |
| 理解架构、学习与检索 | [技术设计](knowledge-base-technical-design.md) | 模块职责、学习队列、索引、召回与降级 |
| 导入文件、上传插图或读取原件 | [文件解析](knowledge-base-file-parsing.md) | 支持格式、大小限制、导入恢复、资源安全及格式迁移 |
| 配置视觉或向量模型 | [模型配置](knowledge-base-models.md) | 配置来源、调用并发、图片重试及模型变更影响 |
| 授权、协作或处理撤权 | [权限方案](knowledge-base-permissions-design.md) | 有效权限、内容与库管理边界、协作版本及权限迁移 |
| 开发 MCP 客户端 | [MCP 设计](knowledge-base-mcp-design.md) | 协议、工具集合、请求体和文件传输限制 |
| 开发 REST/Agent 集成 | [Agent 接入](knowledge-base-agent-integration.md) | 认证、读取/检索/导入步骤及示例 |
| 整库迁入 Markdown 资源包 | [资源包导入](knowledge-base-resource-import-design.md) | ZIP v1 格式、分区事务、确认幂等与资源包迁移 |

单文件导入、正文插图和 ZIP 资源包是不同入口，不能互套格式及容量限制。

## 维护规则

- 同一契约只在上表指定专题完整维护，其他文档链接引用；Agent 文档保留操作示例，不复制格式白名单。
- 功能调整直接更新所属章节，不在文末追加补丁；相关示例及链接同步修改。每篇二级标题不超过 10 个。
- 数据库变更、Breaking Changes、升级回滚和部署影响留在所属专题，保留必要字段表及数据影响，不按讨论轮次堆叠。
- 验证按范围记录已执行检查、未验证项和已知问题。旧版本、模拟接口及单元测试不能代替当前真实客户端端到端验证。
- 接口字段以 [管理端 OpenAPI](../backend/api/admin.yaml)、[Agent OpenAPI](../backend/api/agent.yaml)、[MCP 工具定义](../backend/internal/kb/mcptools.go) 及其辅助定义交叉核对。发现描述与实际校验不一致时显式记录，不以“以代码为准”掩盖冲突。

## 发布前检查入口

文件导入验收见 [解析验收](knowledge-base-file-parsing.md#9-实现状态与验收)，模型与图片学习见 [模型验证](knowledge-base-models.md#验证)，MCP 客户端见 [MCP 验证](knowledge-base-mcp-design.md#5-验证与兼容性)。权限和资源包按各自验收章节执行。

发布前核对所有相关迁移及当前数据，再确定升级、回滚顺序；本导航不替代各专题迁移约束。当前已有记录包含数据库测试跳过、真实供应商/客户端待验收及全量测试既有失败，不能将文档整理完成视为发布验收完成。
