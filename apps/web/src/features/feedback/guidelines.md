# apps/web/src/features/feedback/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `FeedbackDialog.tsx`：无附图时先遮蔽侧栏账号，再尝试截取当前窗口。关闭保留草稿，成功提交后清空。提交要求正文或截图至少一项，按 Unicode 码点检查正文上限，定位待修正的输入。错误和回执按显示时的语言取词。窄窗口内表单与 SupportContacts 上下排列。咨询入口标记为 feedback，二维码仅供预览。 定制版不展示联系区，表单占满宽度。
- `dialog-store.ts`：保存草稿与打开请求；按图片内容去重，草稿变化时更新提交幂等键。
- `images.ts`：按协议校验截图类型、张数与容量，读取图片 data URL，生成提交幂等键。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
