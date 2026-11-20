# apps/design-provider/src/task/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `task.ts` 根据设备工具和设计选择写入任务说明，保存可恢复的风格与系统选择。
- `task.test.ts` 核对通用与演示任务工作区里的 PPT 说明。
- `template.ts` 校验模板版本，下载资源并在工作区解包。
- `zip.ts` 按归档大小与成员数限制读取压缩文件。
- `expert-context.ts` 校验已有画布归属，为同一会话切换专家生成交接文件。
- `expert-context.test.ts` 验证重复恢复、产物保留及跨任务引用拒绝。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
