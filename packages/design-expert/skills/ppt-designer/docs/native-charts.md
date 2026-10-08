# Office 原生图表

数据页优先使用本协议生成可编辑 Office 图表，不用图片模型绘制数字、坐标轴、图例或标签。图表在 Canvas 中使用确定性 SVG 预览，导出时由 PPTX 导出器替换成原生图表和嵌入式工作簿。

## 支持范围

| 业务问题 | `type` | Office 图表 |
|---|---|---|
| 分类对比、排名 | `column` / `bar` | 柱状图 / 横向条形图 |
| 时间趋势 | `line` | 折线图 |
| 累计量、构成趋势 | `area` | 面积图 |
| 单期占比（不超过 6 类） | `pie` / `doughnut` | 饼图 / 圆环图 |
| 两个连续变量关系 | `scatter` | 散点图 |
| 三变量关系 | `bubble` | 气泡图 |
| 多维能力对比 | `radar` | 雷达图 |
| 规模与增速等双叙事 | `combo` | 柱线/面积组合图 |

`column`、`bar`、`line`、`area` 和 `combo` 支持 `standard`、`clustered`、`stacked`、`percentStacked`。不要使用 3D 图、仪表盘、装饰性漏斗或无数据含义的雷达图。瀑布、直方图、箱线图、甘特、桑基等暂不伪装成原生图表；使用可验证的表格/基础图形，或明确记录尚未支持。

## 页面协议

页面中保留一个真实尺寸的图表容器、一个惰性的 JSON 数据块和一个静态 SVG/图片预览：

```html
<figure data-ppt-chart style="position:absolute;left:180px;top:250px;width:1500px;height:650px">
  <script type="application/json" data-ppt-chart-spec>
  {
    "type": "combo",
    "title": "收入增长同时伴随利润率改善",
    "alt": "2023至2025年收入柱状图与利润率折线图",
    "source": "来源：公司年报",
    "categories": ["2023", "2024", "2025"],
    "series": [
      {"name":"收入（亿元）","type":"column","values":[12,18,24],"color":"2563EB"},
      {"name":"利润率（%）","type":"line","values":[8,12,15],"color":"D97706"}
    ],
    "options": {
      "grouping":"clustered",
      "showLegend":true,
      "legendPosition":"b",
      "showDataLabels":false,
      "categoryAxisTitle":"年份",
      "valueAxisTitle":"数值"
    }
  }
  </script>
  <img src="chart-preview.svg" alt="2023至2025年收入柱状图与利润率折线图">
</figure>
```

也可以把 JSON 直接写进 `data-ppt-chart`，但复杂数据优先使用脚本数据块，避免属性转义错误。数据块不会执行 JavaScript。

## 数据格式

分类图使用共同的 `categories` 和一个或多个 `series.values`：

```json
{
  "type": "line",
  "alt": "月度活跃用户趋势",
  "categories": ["1月", "2月", "3月"],
  "series": [
    {"name": "活跃用户", "values": [1200, 1450, 1680]}
  ]
}
```

散点和气泡图使用点：

```json
{
  "type": "bubble",
  "alt": "行业规模、增速和利润率关系",
  "series": [{
    "name": "行业",
    "points": [
      {"x": 20, "y": 8, "size": 12},
      {"x": 35, "y": 15, "size": 28}
    ]
  }]
}
```

数值必须是真正的 JSON number，不接受数字字符串。饼图/圆环图只接受一个系列；气泡大小必须大于零；分类数量最多 50，系列最多 12，散点最多每系列 100 点。图表数据必须来自 `STORY.md` 已核实证据，来源写在页面可编辑文字中。

## 生成 Canvas 预览

先保存图表 JSON，再运行：

```bash
node {skill_root}/scripts/native_chart.mjs chart.json chart-preview.svg
```

生成的 SVG 只用于 Canvas 预览和异常降级，不是最终 Office 图表。把 SVG 作为当前 Artifact 的本地资源引用。预览必须与 JSON 使用同一份数据，不得手工调整柱高、点位或比例。

## 导出与验收

`export_editable_pptx.mjs` 会：

1. 校验图表协议和真实预览是否存在。
2. 记录容器在 1920×1080 页面中的位置。
3. 从普通 DOM 导出中隐藏预览。
4. 调用 PptxGenJS 写入 Office 原生图表。
5. 写入图表 XML 和嵌入式 `.xlsx` 工作簿。
6. 校验原生图表数量与工作簿数量。

验收时至少确认：Office/WPS 可打开；图表不是图片；可以编辑数据；系列、分类、图例、标签、颜色和页面位置与 Canvas 一致；页面仍有可编辑标题、结论与来源。

## 视觉规则

- 图表颜色来自 `DESIGN.md`，第一系列用主色，唯一焦点才用强调色。
- 默认不显示图表内部标题，页面判断标题已经承担结论；只有图表需要脱离页面独立理解时才写 `title`。
- 柱图原则上从零开始；非零轴必须在页面标注。
- 折线通常不超过 4 条，饼/圆环不超过 6 类，雷达维度建议 3–8 个。
- 精确值比较优先表格；趋势用折线；分类比较用柱/条；占比仅在单期且类别少时用饼/圆环。
- 不使用图片模型生成精确图表。用户明确接受图片交付时，也应从同一结构化数据确定性渲染，不得让模型重写数字。
