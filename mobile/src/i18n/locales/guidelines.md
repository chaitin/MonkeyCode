# mobile/src/i18n/locales/

> L2 | 父级: [mobile/guidelines.md](../../../guidelines.md)

九种语言共用错误码和插值名称。模型和规则共用 resources 下的写入策略提示。提交回执的策略拒绝使用 `errors.member_resource_denied.message`。

- `index.ts` 将九份字典注册到移动端翻译函数，并导出简中键树。
- `zh-CN.ts` 提供简体中文文案，作为缺键回退与键名基准。
- `zh-TW.ts` 提供台湾繁体中文文案。
- `zh-HK.ts` 提供香港繁体中文文案。
- `en-US.ts` 提供美式英语文案及复数形式。
- `fr-FR.ts` 提供法语文案及复数形式。
- `ru-RU.ts` 提供俄语文案及复数形式。
- `ja-JP.ts` 提供日语文案。
- `ko-KR.ts` 提供韩语文案。
- `th-TH.ts` 提供泰语文案。

九种语言均提供六类资源的审核状态、分页操作和分享权限文案。 编辑草稿时提示脱敏留空和审核单变更。 状态、审核意见与单号独立翻译。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
