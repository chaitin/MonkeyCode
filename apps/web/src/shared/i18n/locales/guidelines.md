# apps/web/src/shared/i18n/locales/

> L2 | 父级: [guidelines.md](../../../../guidelines.md)

成员清单：

- `branding.ts`：品牌展示的中英文文案；产品名由页面插值，团队名称标签独立于服务器名称。
- `billing.ts`：实现 billing 的模块边界；入口 billingZh、billingEn。
- `browser-control.ts`：浏览器连接、页面控制和网站权限重置的中英文词表；入口 browserControlZh、browserControlEn。
- `en-US.ts`：与中文资源键结构保持一致的英文界面文案，含设计主展示区导航入口；工具调用详情、原名复制与工作目录等界面文案不翻译 MCP 原始名称和参数键。
- `settings-en-US.ts`：设置页面的英文文案，含打开设备操作、默认无背景图片、固定居中铺满、删除图片入口、隐私说明、缩略图放大与错误，以及界面大小六档文字描述与恢复默认，由 en-US 聚合；快捷键文案限定应用绑定录制、冲突提示与终端按键，终端复制明确需要选中文字。
- `settings-zh-CN.ts`：设置页面的中文文案，含打开设备操作、默认无背景图片、固定居中铺满、删除图片入口、隐私说明、缩略图放大与错误，以及界面大小六档文字描述与恢复默认，由 zh-CN 聚合；快捷键文案限定应用绑定录制、冲突提示与终端按键，终端复制明确需要选中文字。
- `zh-CN.ts`：全局中文界面文案，聚合浏览器、计费与设置模块文本；中文文案里产品叫「百智办公」、扩展叫「百智办公浏览器」（英文文案 MonkeyAI / MonkeyAI Browser）。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
