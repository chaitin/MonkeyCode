# apps/web/src/shared/support/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `SupportContacts.tsx`：关于与反馈共用的联系卡片。placement 必填，取 about 或 feedback；consultUrl 据此附加 UTM。默认按可用宽度排列，compact 仅控制单列布局。微信群仅显示标题与二维码；放大提示保留在按钮的可访问名称中。咨询显示说明与按钮，地址仅用于跳转。二维码在嵌套弹窗中放大；咨询经宿主打开，失败复用 notifyError。
- `wechat-group.png`：用户提供的 396 × 396 微信群二维码原图，随应用打包。显示时保留白色静区，不裁切、不反相。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
