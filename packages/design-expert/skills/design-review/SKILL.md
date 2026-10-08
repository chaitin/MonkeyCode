---
name: design-review
description: 以固定五视角执行结构化 Design Jury 契约，产出分数、must-fix 与下一轮修改目标。
---

# Design Review

对同一版本依次使用五个固定视角；它们是同一 OMA 会话中的评审维度，不是并行子 Agent：

1. **Designer**：目标、信息架构、层级、构图、排版、颜色、完成度；网页原型还要检查宽窄与高矮视口下是否自然重排。
2. **Critic**：最弱环节、模板化倾向、矛盾、噪声、边界与可执行改进；将固定桌面画布、隐藏溢出和不可达内容视为明确缺陷。
3. **Brand**：与用户品牌、参考、语气和锁定 token 的一致性。
4. **Accessibility**：对比度、语义、键盘/焦点、目标尺寸、替代文本、动效与状态通知。
5. **Copy**：准确性、层级、语气、清晰度、CTA、占位或虚构内容。

每个视角只输出 `role`、`score`（0–10）、`summary` 和 `findings`。不要添加独立的 `must_fix` 字段；must-fix 必须表示为 `findings` 中 `severity: "must_fix"` 的条目，只收录阻碍目标、可用性、可访问性、品牌约束、内容真实性或明显完成度的问题，并写成可验证行动。

## 收敛契约

- 正式通过条件：Host 确定性综合分 `>= 8/10`，且开放 must-fix 数量为 0；must-fix 永远阻塞通过。
- 未通过时先修 must-fix，再处理高影响问题；重新渲染并评审，最多三轮。
- 第三轮仍未通过时停止循环，保留当前最佳版本，明确分数、未解决 must-fix、风险和建议，不伪装为通过。
- 每轮应评审 MonkeyAI Renderer 的真实预览，而非仅看源码。网页原型不得只以默认节点尺寸成立为通过依据，还必须检查窄手机、常规桌面和矮桌面窗口；导航或核心内容在任一合理视口被裁切、遮挡或无法滚动时记为 must-fix。

## 工具协议

1. 调用 `canvas_capture_preview`，并读取返回的真实预览图片。
2. 基于该图片输出恰好五份 review；`role` 必须分别使用小写字面量 `designer`、`critic`、`brand`、`accessibility`、`copy`，每份只包含 `role`、0–10 的 `score`、`summary` 和 `findings`，不得使用展示名称 `Designer` 等作为参数值，也不得添加其他字段。
3. 每条 finding 只包含 `severity`（`must_fix`、`should_fix` 或 `nice_to_have`）、`message` 和可观察的 `evidence`；没有问题时传空数组 `findings: []`。
4. 调用 `design_jury_submit`，提交当前 `node_id`、1–3 的整数 `round` 和五份 reviews。每次新的创建或精修任务都以 `round=1` 开启新的评审周期，同一周期内必须连续递增且不能跳轮；同一节点过去的评审周期不占用本次三轮额度。
5. 参数校验或工具调用失败不代表该轮已提交，也不消耗轮次；修正参数后必须使用原 `round` 重试，只有 Host 返回结构化评审结果才进入下一轮。
6. 只按 Host 返回的 `passed`、`composite` 与 `mustFixCount` 推进 Workflow。
