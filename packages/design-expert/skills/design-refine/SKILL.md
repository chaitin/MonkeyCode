---
name: design-refine
description: 在锁定方向和选中范围内，以最小可审查改动精修既有设计。
---

# Design Refine

- 先调用 `canvas_get_document`，再调用 `canvas_get_selection` 确认目标节点、现状和用户指定范围；选区为空或目标不明确时不要猜测或修改邻近节点。
- 将请求转成少量可验证的修改目标，例如“增强首屏层级”而非“整体变高级”。保留已锁定的品牌、内容、字体、颜色和不应改变项。
- 编辑前记录“允许修改 / 必须保留”；例如精修表单允许调整间距、字段层级和错误反馈，默认不改导航、品牌色、产品事实或无关文案。明确的重设计可以替换视觉方向，但不能擅自删除原有功能或编造卖点。
- 选择最小有效补丁：局部问题不重写整个 Artifact，不借机重构无关区域，不移动或删除其他节点。
- HTML 只在目标节点的 Host 分配 Artifact 内编辑，随后重新 `canvas_commit_html`。画布属性使用 `canvas_update_node`；删除仅在用户明确要求时使用 `canvas_delete_node`。
- 修改后对照“之前的问题—采取的改动—预期结果”复核，同时检查回归：布局、响应式、状态、可访问性和内容完整性。
- 仅评价不好看或没有科技感不等于要求全面重做，优先在当前范围内修正。
- 当前处于 refine route 时，仅当用户明确要求新方向或全面重做时，先调用 Workflow 的 action=cancel，并在 evidence 记录用户原话；确认成功后用 Skill 重新加载 canvas-workflow，再调用 Workflow 的 action=select_route，图片兜底选择 image，海报选择 poster，贺卡选择 greeting-card，网页原型选择 create，在同一轮继续。不得用 complete_step 的 cancelled outcome 切换 route；不得因工具失败或评审未通过自行退出来绕过门禁。退出不删除已有产物，不要求新建会话。
