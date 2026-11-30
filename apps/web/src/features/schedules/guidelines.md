# schedules/

> L2 | 父级: [web/guidelines.md](../../../guidelines.md)

- `data.ts` 提供计划和运行类型。每个视图串行读取，写入窗口凭回执刷新，其他窗口按变更通知刷新。提交带附件的副本前检查执行设备的复制能力。
- `onboarding.ts` 按执行设备公开的文件名生成样例附件。旧设备沿用随包中英文文件。
- `instruction-steps.ts` 将可识别的编号指令和旧聊天指令拆成详情页列表。
- `label-color.ts` 统一预设标签色、色值校验和卡片样式变量。
- `rule-text.ts` 在单时刻周规则与五段表达式间转换，生成界面使用的频率说明。 简单 cron 时刻使用当前语言的时制。
- `time-text.ts` 将绝对时刻按显示时区换算。计划日期和时分按原值排版，相对日期按计划日历计算。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
