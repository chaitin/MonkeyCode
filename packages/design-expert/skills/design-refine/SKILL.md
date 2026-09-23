---
name: design-refine
description: 在锁定方向和选中范围内，以最小可审查改动精修既有设计。
---

# Design Refine

- 先调用 `canvas_get_document`，再调用 `canvas_get_selection` 确认目标节点、现状和用户指定范围；选区为空或目标不明确时不要猜测或修改邻近节点。
- 将请求转成少量可验证的修改目标，例如“增强首屏层级”而非“整体变高级”。保留已锁定的品牌、内容、字体、颜色和不应改变项。
- 选择最小有效补丁：局部问题不重写整个 Artifact，不借机重构无关区域，不移动或删除其他节点。
- HTML 只在目标节点的 Host 分配 Artifact 内编辑，随后重新 `canvas_commit_html`。画布属性使用 `canvas_update_node`；删除仅在用户明确要求时使用 `canvas_delete_node`。
- 修改后对照“之前的问题—采取的改动—预期结果”复核，同时检查回归：布局、响应式、状态、可访问性和内容完整性。
- 若用户明确要求新方向或全面重做，退出精修范围并改走 create 工作流，而不是把大重构伪装成补丁。
