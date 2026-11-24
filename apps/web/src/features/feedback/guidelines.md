# apps/web/src/features/feedback/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `FeedbackDialog.tsx`：提交时正文和截图至少有一项，缺失时聚焦正文。打开前遮蔽账号并截取当前窗口；左侧反馈表单，右侧复用 SupportContacts 展示微信群与咨询购买，咨询 UTM 入口为 feedback，窄窗口上下排列。二维码预览不进入反馈附件；关闭保留草稿，成功提交后清空。
- `dialog-store.ts`：保存草稿与打开请求；按图片内容去重，草稿变化时更新提交幂等键。
- `images.ts`：按协议校验截图类型、张数与容量，读取图片 data URL，生成提交幂等键。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
