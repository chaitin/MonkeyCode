# OMA 投标会话执行链路核查（2026-11-04）

状态：当前源码上的三个机制问题已本地复现；未修改 OMA 生产代码；未调用真实模型重跑投标任务。

专家资源问题另见 [商务投标助手规则核查](BUSINESS-BID-EXPERT-RULE-AUDIT-2026-11-04.md)。

## 核查边界

- 会话附件：`.monkeyai/uploads/attachment-2559328103/1-messages_1_.jsonl`。
- 被检查源码：`vendor/ohmyagent`，HEAD 为 `b512ef78b7e98d777847e2106b0f9c0bfd4a8f21`。
- 子模块核查前工作区干净；未切换子模块版本。
- 会话日志没有提供可确认的 OMA 构建提交，不能假定与当前 HEAD 完全相同。
- 复现使用临时 Go overlay，测试源码位于 `/tmp/monkeyai-oma-bid-audit-01a91e5a/diagnostic_test.go`，不进入子模块工作区。
- 复现断言用于确认当前缺陷行为，测试通过表示“复现成功”，不是缺陷已修复。

三个问题不能单独证明某一业务错答的全部原因。模型执行失误和专家资源问题仍需分别处理。

## OMA-1：保留的嵌套读取结果不能参与压缩恢复去重

**当前源码已复现；原会话有对应路径重叠现象。**

执行链路：

1. 模型通过 ExecuteCode 调用 Read。
2. Read 将文件加入最近读取列表。
3. 结果被打印到 ExecuteCode 的可见输出中。
4. 压缩保留这条 ExecuteCode 结果。
5. 恢复文件时，去重只识别直接的 Read 调用，再次补回同一文件。

直接 Read 与嵌套 Read 在这里行为不一致。最小复现使用完整文件读取，确认不是“补齐未读区间”，而是同一内容重复进入上下文。

源码位置：

- `vendor/ohmyagent/internal/agent/loop.go:1676-1691`：按最近读取路径补回文件。
- `vendor/ohmyagent/internal/agent/loop.go:1697-1726`：只识别工具名为 Read 的保留调用。
- `vendor/ohmyagent/internal/agent/code_mode.go:227-240`：嵌套结果单独持久化，不成为独立原生调用。
- `vendor/ohmyagent/internal/tools/tool.go:223-224`：嵌套路径提示是非 JSON 字段，不能依赖普通消息内容自动还原。

会话核对：8 次压缩中，有 7 次的补回文件路径与保留的嵌套读取路径重叠。快照起始物理行号为 452、1016、1524、1999、2438、3021、4175、5164；4175 这次未发现该重叠。分段读取时，路径重叠不代表整个补回块都重复；这里只作为与源码缺口一致的现象，不据此估算浪费的精确 token 数。

建议：保存工具结果对应的读取来源与区间；恢复去重同时识别原生和嵌套读取；不能把代码里出现了 Read 字样就当作已经返回该文件。

## OMA-2：恢复长文件时只取文件开头，不恢复实际读取区间

**当前源码已复现；本次错答的具体因果尚未确认。**

恢复流程只保留路径，不使用原先的 offset / limit。再次读取整个文件后，每个文件最多保留前 5,000 token。

最小复现：

1. 文件第一行包含约 9,000 个重复词。
2. 第二行是一条唯一的末尾规则。
3. 先只读取第二行，确认模型可见结果包含该规则。
4. 模拟该结果离开保留尾部，执行文件恢复。
5. 恢复内容只有文件前缀和截断提示，不包含刚读过的末尾规则。

源码位置：

- `vendor/ohmyagent/internal/agent/loop.go:1638-1641`：最多恢复 5 个文件，每文件 5,000 token。
- `vendor/ohmyagent/internal/agent/loop.go:1681-1689`：从文件开头截取，不按读取区间恢复。
- `vendor/ohmyagent/internal/agent/loop.go:1533-1545`：预算不足时，恢复内容还可能被整体撤回。

这里不是磁盘文件丢失，也不等于摘要一定遗漏该规则。但文件恢复机制本身不能保证把最近实际读到的规则补回上下文。

建议：恢复已读片段而不是默认恢复文件头；保存文件版本、区间和来源；长规则应明确哪些约束需要持续保留。

## OMA-3：Code Mode 丢弃分段读取的 Truncated 标记

**当前源码已复现；不能用它支持“227 行是被静默截断”的旧归因。**

- Read 在存在后文时，会将内部结果的 Truncated 设为 true。
- Code Mode 返回给 JavaScript 的对象只包含 content、is_error 和可选 file_path。
- 该对象没有 Truncated 对应字段。
- Read 的正文也不包含总行数或显式“还有后文”提示。

最小复现对三行文件读取第一行：原始 Read 结果的标记为 true；通过 Code Mode 得到的对象没有该字段。

源码位置：

- `vendor/ohmyagent/internal/tools/read.go:165-166`：生成分段读取标记。
- `vendor/ohmyagent/internal/agent/code_mode.go:268-272`：桥接时未返回该字段。

模型仍然知道自己传入了 limit，因此这不是“不知道自己请求了分段读取”。缺失的是“这段后面确实还有内容”的可靠信号，也没有完整性对账元数据。

建议：将读取范围、总行数、是否到达文件末尾及截断信息作为结构化结果返回，并让必要提示在打印 content 时也可见。

## 不应混淆的现有能力与设计边界

### 调用技能不等于读完全部关联资料

`vendor/ohmyagent/internal/skills/skill.go:299-321` 加载技能入口正文，`renderContent` 将 references、assets、scripts 标为未加载资源。关联规则仍需模型按需读取。

这是当前按需加载契约，不宜直接认定为引擎漏加载。若某份规则是执行前置条件，需要显式声明和检查，不能只假设入口中的链接会被自动展开。

### 普通技能文本不等于强制执行流程

`vendor/ohmyagent/internal/agent/loop.go:3446-3458` 已有 workflow 完成检查入口。未接入受约束流程的普通技能，不会因为写了“必须检查”就自动获得检查门禁。

上传专家包没有 workflow 清单。此处应区分：

- 引擎已有显式流程能力。
- 当前专家是否接入该能力。
- 检查是否真的核验业务内容，而不只是让模型填写“已完成”。

因此，不建议给所有技能机械追加“全文读完才能运行”，也不建议将缺少专家业务校验全部当作 OMA 通用缺陷。

## 排除的错误归因

会话最后声称“首次 Read 把 2,939 行规则静默截成 227 行”，实际混淆了两个不同文件。会话早期也已经做过行数统计。

当前 Read 的超预算行为会返回明确提示（`read.go:139-159`），不能仅因返回结束就断言发生了静默截断。

压缩后工作上下文变短是预期行为。需要修复的是不一致的去重、实际读取区间丢失和完整性信号缺失，而不是取消所有压缩。

## 验证记录

运行命令：

```sh
cd vendor/ohmyagent
go test -race -overlay /tmp/monkeyai-oma-bid-audit-01a91e5a/overlay.json ./internal/agent -run '^TestOMABidAudit' -count=1 -v
```

结果：3 项诊断测试全部复现，race 检测未报错。

- `TestOMABidAuditCodeModeReadRestoration`
- `TestOMABidAuditNestedReadTruncationMetadata`
- `TestOMABidAuditRestoreIgnoresReadRange`

现有定向测试也通过，覆盖读取、技能、文件恢复、嵌套状态恢复及流程门禁：

```sh
go test -race ./internal/tools ./internal/agent -run '^Test(ReadTool_.*|SkillTool.*|RestoredContext.*|Workflow.*|CodeModeRestoresNestedToolState)$' -count=1
```

两包测试均通过。文档索引、本地链接、源码行号范围及补丁空白检查通过。诊断完成后子模块工作区仍干净。

未验证：原设备实际引擎版本、真实模型重跑、上述问题对最终错答的逐项贡献。

建议修复顺序：先补齐原生/嵌套读取来源及区间，再修复恢复去重与区间选择，随后完善完整性信号，最后验证专家流程与业务检查。
