---
name: craft-accessibility-baseline
description: 面向 HTML 与数字界面的 WCAG 2.2 AA 实务可访问性基线。
visibility: internal
owner: canvas-workflow
---

# Accessibility Baseline

以 WCAG 2.2 AA 为工作基线：

- 正文对比度至少 4.5:1；大文本和非文本 UI 至少 3:1。不要四舍五入临界值，颜色不是唯一信号。
- 所有交互均可键盘到达和操作，焦点顺序跟随阅读顺序；提供清晰 `:focus-visible`，禁止无替代地移除 outline。
- 优先原生语义：导航用有 `href` 的链接，动作用 button；使用 header/nav/main/footer、合理标题层级和正确 `lang`。仅在原生元素不适用时使用标准 ARIA 模式。
- 图片有合适 `alt`，装饰图用空 alt；图标按钮有可访问名称，图表有文本替代。
- 表单具有持久 label、说明和与字段关联的错误；错误说明发生了什么和如何恢复，并保留用户输入。
- 交互目标至少 24×24 CSS px；高频或移动端主操作优先 44×44。不要用颜色单独表达错误、选择或状态。
- 模态正确管理初始焦点、焦点圈和关闭后的焦点恢复；不得造成键盘陷阱。
- 动效尊重 `prefers-reduced-motion`，不得高频闪烁；自动更新使用合适的 `status`/`alert`，避免重复播报。

评审必须同时检查语义源码和可见状态；视觉漂亮不能抵消不可操作或不可理解。
