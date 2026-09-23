---
name: craft-state-coverage
description: 确保数据与交互界面覆盖加载、空、错误、正常和边界状态。
visibility: internal
owner: canvas-workflow
---

# State Coverage Craft

每个获取、转换或提交数据的表面都应考虑五态：

1. **Loading**：与最终布局相符的 skeleton/指示器；超过合理时间给出说明、取消或恢复路径，禁止无限 spinner。
2. **Empty**：区分首次使用、无结果和已清空；包含明确标题、解释与合适下一步，不用空白代替设计。
3. **Error**：说明发生了什么、可知原因和用户能做什么；按字段/区域/页面匹配严重度，并保留已输入内容。
4. **Populated**：正常内容、主要操作和真实密度下的层级。
5. **Edge**：长文本、缺失可选字段、极大数量、RTL/混排、慢网或局部失败时布局仍可靠。

表单还需覆盖 untouched、dirty-valid、invalid、submitted-pending、success/failed；通常在 blur 后验证，提交中阻止重复提交，恢复后立即清除过期错误。

同时设计 hover、focus、active、selected、disabled。状态变化应通过文本/图标/形状共同表达；错误用 `alert`，非紧急确认用 `status`，焦点只在用户动作需要时移动。评审时用具体边界数据验证，而不是只列状态名称。
