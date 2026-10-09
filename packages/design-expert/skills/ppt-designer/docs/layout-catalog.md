# 内置排版

排版只决定页面区域怎么摆，不单独决定整套视觉。颜色、字体、背景、圆角、阴影和装饰语言必须来自本次 `DESIGN.md` 的全局视觉契约或用户模板；区域位置来自 `layouts/` 里已经写好的 HTML。风格目录只是候选池，不等于已经统一的整套模板。

`layouts/prepared/` 是已经本地化的排版库：660 份页面，保留每个原始模板的具体构图，改成可在我们环境中打开的本地 HTML，并有本地占位资源。它不是外部运行时，也不是内容来源。没有随这些文件一起提供的图片、图标或背景，就不要引用。

## 抽一份再填字

写每一页 HTML 之前运行：

```bash
node {skill_root}/scripts/pick_layout.mjs \
  --role cover|toc|transition|content|ending \
  --style business \
  --intent statement|data|process|timeline|comparison|table|case|list \
  --density light|medium|heavy \
  --items 3 \
  --image none|left|right|any \
  --used 已用id,已用id
```

参数必须来自当前页 `STORY.md`：`intent` 对应内容结构或 visual，`density` 对应页面密度，`items` 是主要内容项数量，`image` 对应图片需求和位置。不能只传 `role + style`。选择器会按这些条件排序，不再随机抽取。

一整套文稿只用一个 `--style`。可选值：`black-gold`、`business`、`cartoon`、`chinese`、`educational`、`flat`、`geometric`、`hand-drawn`、`literary`、`minimalist`、`tech`。用户说商务、麦肯锡或清爽专业时用 `business`；极简用 `minimalist`；中国风用 `chinese`；教育、教学或科研用 `educational`；黑金、卡通、科技、扁平、几何、文艺、手绘分别用同名值。跳过风格卡时，先选定其中一个并全程沿用，不要每页换家族。

`--used` 按页序传入已经用过的 `id`。脚本只从该风格、正确页面角色的 `layouts/prepared/` 候选中返回语义匹配度最高的一份，并避开刚用过的和已经用过两次的。`decorative`、`functional`、`title` 只属于零件展示，不得作为内容页。把返回的 `file` 当作该页 `index.html` 的构图底稿，并把同目录需要的本地资源一起复制到 Artifact。

角色对应：封面 `cover`，目录 `toc`，章节过渡 `transition`，结束 `ending`，其余内容页 `content`。同一套文稿的所有 `transition` 必须复用第一次选中的同一个模板；选择器会从 `--used` 中恢复该模板。

用户已经提供了带真实页面结构的 PPTX 或模板时，沿用那些结构，不要再随机换一套。只给了配色、字体或风格参考时，仍然用这个脚本抽排版。

## 套用全局视觉契约后填充

- 保留模板的区域关系、主次比例和构图骨架，不把它改回「标题在上、下面三张等宽卡片」。
- 模板内硬编码的字体、页面背景、主色、强调色、圆角、阴影和装饰不是最终规范。每页必须使用同一组 `DESIGN.md` 令牌：标题字体、正文字体、页面背景、主色、强调色、中性色、圆角和阴影。根节点写同一个 `data-deck-theme`，CSS 定义相同的 `--deck-background`、`--deck-text`、`--deck-primary`、`--deck-accent`、`--deck-radius`、`--deck-shadow`、`--deck-font-title`、`--deck-font-body`，再把模板视觉角色映射到这些变量；不得让每页保留各自的蓝色、渐变和阴影体系。
- 页面结构与内容不完全匹配时，按顺序处理：删除空区块、合并相近要点、缩短文案、微调 gap/padding、最后才降低一级字号。不得为了保留模板而硬塞内容，也不得改变核心信息顺序。
- 没有真实内容的区块连同元素删除，不留空盒子、不编造填充文案。
- 确有真实图片时放进当前骨架的图片区域，并先用 `canvas_add_artifact_asset` 导入；没有图片时删除图片容器，不能引用不存在的静态文件。

导出 PPTX 不再重新抽排版。页面在画布里长什么样，PPTX 就按这个 HTML 转换。
