# 内置排版

排版是页面区域怎么摆，不是视觉模版。颜色、字体和装饰语言来自已确认的风格或用户模板；区域位置来自 `layouts/` 里已经写好的 HTML。

`layouts/prepared/` 是已经本地化的排版库：660 份页面，保留每个原始模板的具体构图，改成可在我们环境中打开的本地 HTML，并有本地占位资源。它不是外部运行时，也不是内容来源。没有随这些文件一起提供的图片、图标或背景，就不要引用。

## 抽一份再填字

写每一页 HTML 之前运行：

```bash
node {skill_root}/scripts/pick_layout.mjs --role cover|toc|transition|content|ending --style business --used 已用id,已用id
```

一整套文稿只用一个 `--style`。可选值：`black-gold`、`business`、`cartoon`、`chinese`、`educational`、`flat`、`geometric`、`hand-drawn`、`literary`、`minimalist`、`tech`。用户说商务、麦肯锡或清爽专业时用 `business`；极简用 `minimalist`；中国风用 `chinese`；教育、教学或科研用 `educational`；黑金、卡通、科技、扁平、几何、文艺、手绘分别用同名值。跳过风格卡时，先选定其中一个并全程沿用，不要每页换家族。

`--used` 按页序传入已经用过的 `id`。脚本只从该风格的 `layouts/prepared/` 排版中随机返回一份，并避开刚用过的和已经用过两次的。把返回的 `file` 当作该页 `index.html` 的底稿，并把同目录需要的本地资源一起复制到 Artifact。

角色对应：封面 `cover`，目录 `toc`，章节过渡 `transition`，结束 `ending`，其余内容页 `content`。

用户已经提供了带真实页面结构的 PPTX 或模板时，沿用那些结构，不要再随机换一套。只给了配色、字体或风格参考时，仍然用这个脚本抽排版。

## 填字时只能动这些

- 只替换可见文字。不要改 class、颜色、渐变、字号或装饰。这些排版的颜色已经编译在页面里，改 class 会把设计打回灰白卡片。
- 没有真实内容的区块，连同它的元素一起删除。不要留空盒子，不要编一句去填满。
- 不要移动区域，不要把骨架改回「标题在上、下面三张等宽卡片」。不要手写一套新样式盖住模板。
- 这些排版不带图片。确有真实图片时，只能放进当前骨架已有的一块区域里，并先用 `canvas_add_artifact_asset` 导入。不能引用 skill 之外不存在的静态文件。

导出 PPTX 不再重新抽排版。页面在画布里长什么样，PPTX 就按这个 HTML 转换。
