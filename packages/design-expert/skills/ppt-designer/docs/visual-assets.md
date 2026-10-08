# 全套视觉资产与图片节奏

逐页临时判断是否配图，会让整套文稿退化成连续卡片和文字页。`STORY.md` 与 `DESIGN.md` 通过后、创建封面之前，必须建立工作区 `visual-plan.json`，一次性规划图片、原生图表、图示、表格和大数字页，再按页执行。

## 策略

- `balanced`：默认。每 4 个内容页至少 1 个 `image`/`mixed`，连续无图片内容页最多 3 个；每章有 3 个及以上内容页时至少包含 1 个图片主导页。
- `image-light`：用户材料不适合大量图片、严肃技术或数据密集报告。每 6 个内容页至少 1 个图片页，连续无图片内容页最多 5 个。
- `none`：仅当用户明确不要图片，且 `DESIGN.md` 的配图写为 `无`。仍需用原生图表、图示、表格或大数字建立节奏。

任何策略下，连续 3 个仅表格/大数字/弱视觉内容页都不通过。图片是实质图片：照片、产品截图、真实场景、统一风格插画或材料图；小图标、背景纹理、Logo 和标题旁贴片不计入图片节奏。

## 文件格式

```json
{
  "version": 1,
  "policy": "balanced",
  "pages": [
    {
      "slide_index": 1,
      "title": "封面标题",
      "visual_type": "image",
      "role": "atmosphere",
      "source": "generated",
      "description": "统一视觉风格的行业场景全幅背景",
      "prompt": "具体主体、场景、构图、光线、色彩、镜头和禁止项，至少二十字"
    },
    {
      "slide_index": 4,
      "title": "收入增长已经进入稳定阶段",
      "visual_type": "chart",
      "role": "evidence",
      "source": "native-chart",
      "description": "三年收入与增速组合图，证明增长质量改善",
      "chart_type": "combo"
    }
  ]
}
```

每页必须一一对应 `STORY.md` 页序和标题。

## `visual_type` 与来源

| visual_type | 允许 source | 用途 |
|---|---|---|
| `image` / `mixed` | `user`、`research`、`generated`、`screenshot` | 图片主导或图文混合页 |
| `chart` | `native-chart` | `native-charts.md` 的 Office 原生图表 |
| `diagram` | `html-svg` | 流程、架构、矩阵、时间线 |
| `table` | `html-table` | 精确明细 |
| `number` | `html-text` | 单一关键数字与判断 |
| `none` | `none` | 仅非内容页且确实无需视觉 |

`role` 必须与 STORY 的 `visual_role` 一致：`anchor`、`evidence` 或 `atmosphere`。

- `generated` 必须写具体 `prompt`，不能只写“商务配图”。同一套图的镜头、色彩、材质和人物表现继承 `DESIGN.md`。
- `user`、`research`、`screenshot` 必须写 `reference`，指向真实材料、公开来源或待截取对象。
- `chart` 必须写 `chart_type`。
- 图片描述不能重复，不能用同一场景换文案冒充不同视觉。

## 门禁

运行：

```bash
node {skill_root}/scripts/check_visual_plan.mjs \
  {workspace}/STORY.md \
  {workspace}/DESIGN.md \
  {workspace}/visual-plan.json
```

只有得到 `visual_plan_ok` 才能创建封面和正文页。失败时只修改 `visual-plan.json`，或在确有内容理由时返回 STORY/DESIGN 修改，不得先做页面绕过。

## 逐页执行

1. `next-slide` 读取当前页对应计划。
2. `image`/`mixed`：只准备当前页素材。生成图调用 `media_generate_image`；用户/研究/截图素材使用真实文件并导入 Artifact。
3. `chart`：按 `native-charts.md` 生成结构化数据和 SVG 预览。
4. `diagram`：使用 HTML/内联 SVG；`table` 使用真实 `<table>`；`number` 使用真实文字。
5. `build-slide` 必须落实计划中的 visual_type、role 和 description。找不到严格图片时报告 blocker，不能临时改成装饰卡片。
6. 截图评审时检查图片是否足够大、是否承担叙事角色、是否重复构图，以及前后页面节奏。

图片主导页通常应让图片占内容区至少 40%；证据图片应可辨认关键对象；氛围图不得压低正文对比度。不要为了达到数量指标生成无关库存图。
