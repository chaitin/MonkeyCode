# release-notes/mobile/

> L2 | 父级：[guidelines.md](../guidelines.md)

移动端按版本归档的更新说明，文件名 `<version>.md` 与桌面、Android 和 iOS 统一版本一致。

- `pnpm release:prepare` 同时准备根目录桌面日志和本目录移动端日志，两份确认后才提交并打 tag。
- 基于同一版本提交区间，分别整理手机已开放、可感知的变化；遵循父级写作规范，包含影响手机体验的共享变化，不复制不适用的桌面内容。
- 没有手机端变化时清空本版本日志、保留文件，生成 `changelog.items: []`，不要求凑维护说明；未填写模板、空列表项、只剩标题不算确认。保留历史，不重写已存在的 tag。
- CI 只读 tag 快照中的本目录版本文件，转换为 `changelog.items: string[]` 并保存 WebDAV `.mobile-release-info/` 候选。
- OSS 日志勘误不自动回写本目录；操作说明见 [OTA.md](../../mobile/docs/OTA.md)。

成员清单：

- `26.1113.1.md`：置顶任务、回复时间、更新弹窗、任务同步、工具展示与模型兼容改进，以及键盘开合时的背景修复。
- `26.1112.1.md`：安卓与 iOS 更新入口和提醒、执行设备的模型兼容与长对话压缩，以及子任务列表、鸿蒙输入、目标创建和会话统计修复。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
