# packages/contract/engine/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `attachments.test.ts`：验证默认代码模式通过真实 Read 读取附件路径和图片输入。
- `code-mode.test.ts`：不覆盖引擎模式，验证带/不带失败分类的代码结果解析、代码内受保护测试目录写入的批准与拒绝（不受 /tmp 普通写入免审批影响）、文件结果、工具事件投递，以及关闭恢复后的普通读取免审批且不重放旧写入。
- `experts.test.ts`：验证专家包、规则、技能和恢复后的专家身份；Logo 通过真实 Skill/Workflow/AskUserQuestion 验证未明确时只问一次、回答无参考后同轮继续生成、已明确无参考不重问、已提供图片可重读、误用旧 missing_reference 只报非法 outcome 而不取消，推进至概念板后画布创建和生图均能到达本地 MCP 替身，无付费请求；四案/六案选案问答完整送达5/7项，点击独立换一批后同轮回到模版搜索/六方向重构，不误走定稿或矢量化；通过真实 Skill/Workflow 工具启动内置分镜 workflow 并进入plan，校验共享步骤协议实际加载、暂缓结束与同名 workflow 再次启动；不执行制作或付费媒体调用，不把专家发布成功等同于流程可运行。
- `harness.ts`：组装真实引擎、Go runtime 和本地替身；显式构造 ExecuteCode/search 模型剧本，从可选失败分类前缀中读取原始代码结果和最新工具目录，不伪造模型收到的顶层声明；可传设备标识以启用上报，凭据断言要求先停机并保留 profile。
- `identity.test.ts`：两个模型协议下验证服务端品牌进入真实模型请求，覆盖改名、恢复、单轮、无凭据读取及异常响应保留旧值。
- `reporting.test.ts`：开启上报后验证新会话目录创建、统一会话 ID、轮次落盘和恢复。
- `rules.test.ts`：验证规则进入真实模型请求及会话内关闭规则；损坏回收索引后重启，重建缺失与过期正文，强制规则仍进入新会话且手工文件保留。
- `tools.test.ts`：验证默认代码模式下 search 返回真实 MCP Schema、代码内调用与会话归属、顶层工具声明保持固定；按连接器业务名称与用途检索派生工具名，不要求旧 ToolSearch 说明格式；正常停机释放文件锁后核对凭据不落盘。

会话 ID 与目录准备遵循真实引擎契约。
普通创建由引擎生成 ID；提前指定 ID 必须先预分配。
测试仅在临时 profile 和本地 HTTP 替身中运行。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
