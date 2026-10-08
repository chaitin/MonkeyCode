---
name: d3-visualization
description: |
  Teaches the agent to produce D3 charts and interactive data visualizations. A comprehensive D3.js skill with examples across chart types and techniques giving the agent expert-level knowledge to generate complex, interactive visualizations. Useful for editorial dashboards, reports, data-rich prototypes, and explanatory graphics.
triggers:
  - "d3"
  - "d3.js"
  - "interactive chart"
  - "data visualization"
  - "editorial chart"
  - "d3 bar chart"
  - "d3 line chart"
  - "d3 map"
  - "d3 force graph"
  - "d3 sankey"
  - "d3 treemap"
  - "d3 sunburst"
  - "d3 choropleth"
  - "d3 animation"
  - "d3 scroll"
  - "snow-d3"
od:
  mode: prototype
  category: diagrams
  upstream: "https://github.com/jiannanya/snow-d3/"
---

# D3 visualization for web prototypes

Use this skill to turn real or clearly labeled sample data into an explanatory, interactive visualization inside the current HTML artifact.

## Choose the visual from the question

- Comparison across categories: sorted bar or dot plot.
- Trend over time: line or area chart with an honest baseline.
- Distribution: histogram, box plot, or density plot.
- Part-to-whole: stacked bars; use pie/donut only for a few stable categories.
- Relationship: scatter plot or matrix; use a force graph only when topology is the actual question.
- Hierarchy: treemap, partition, or tidy tree.
- Flow: Sankey when quantities move between stages.
- Geography: choropleth or symbol map only when location matters.

## Workflow

1. Inspect the artifact and identify the user's analytical question, units, data source, missing values, and whether the data is real or sample.
2. Choose the simplest chart that answers that question. Do not select a complex form merely because D3 can render it.
3. Establish scales, domains, sorting, axes, units, and color semantics before drawing marks. Never truncate a bar-chart baseline or imply precision absent from the data.
4. Use semantic surrounding HTML for title, takeaway, source, controls, and accessible tabular or textual fallback. SVG marks need useful labels; canvas charts need an equivalent DOM summary.
5. Make the chart responsive with a stable viewBox or measured container. At narrow widths, reduce ticks, reposition legends, and preserve touch targets rather than shrinking everything uniformly.
6. Add interaction only when it reveals useful detail: hover/focus tooltips, filtering, zoom for dense spatial data, or brushing for analysis. Every pointer interaction needs a keyboard-accessible equivalent where practical.
7. Use a restrained categorical palette, sufficient contrast, and redundant encodings when color alone would hide meaning.
8. For transitions, animate from prior state and respect `prefers-reduced-motion`; avoid perpetual or decorative chart motion.
9. Commit the artifact, capture a preview, and verify labels, units, overflow, empty data, mobile layout, keyboard behavior, and console errors.

## Guardrails

- Do not fabricate statistics, sources, or data points.
- Do not use 3D perspective, dual axes, or misleading area encodings without a strong analytical reason.
- For large datasets, aggregate, virtualize, or render marks to canvas while keeping axes and accessibility information in the DOM.
- Keep data transformations explicit and deterministic.

## Source

- Curated from @jiannanya's snow-d3 catalogue and adapted into a self-contained MonkeyAI canvas workflow.
