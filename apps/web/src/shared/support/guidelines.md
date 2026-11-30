# apps/web/src/shared/support/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `SupportContacts.tsx`：设置「更新」页与反馈共用的联系入口。placement 必填，取 about（更新页里的关于内容，沿用原 UTM 来源）或 feedback；consultUrl 据此附加 UTM。默认（更新页）是带边框的等高格子网格，容器够宽两列、窄了一列；1px 网格间隙露出边框色当分隔线，所以格子铺实底色，悬浮只混一点前景色。每格整格是按钮：左边图标，中间标题和一行截断说明，右边小图标（二维码或外链箭头）；微信群格点开二维码放大弹窗，咨询格直接打开咨询页。children 追加在同一网格末尾，导出的 SupportItem 供调用方写同款格子。放大提示保留在二维码按钮的可访问名称中，咨询地址仅用于跳转。二维码在嵌套弹窗中放大；咨询经宿主打开，失败复用 notifyError。 文字对齐跟随界面书写方向。
- `wechat-group.png`：用户提供的 396 × 396 微信群二维码原图，随应用打包。显示时保留白色静区，不裁切、不反相。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
