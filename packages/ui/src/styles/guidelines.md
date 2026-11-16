# packages/ui/src/styles/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `index.css`：按 preset、字体、主题、组件关系与分段滑板加载样式，声明 Tailwind 扫描范围。
- `sliding-indicator.css`：分段选中底板和下划线按选中项位置和尺寸以 220ms 滑动；减少动态效果时直接到位。底板外观由各控件自己写，下划线颜色读 --tabs-line。
- `component-relations.css`：以具体控件为关系选择器目标，保留输入附加区间距、字段焦点、头像计数尺寸、媒体对齐与窄屏菜单留白；字段焦点重置避开控件自身焦点与错误态，选中边框保留原有优先级；避免文本更新扩大为整页样式重算。
- `shadcn.css`：生成的 preset；不在此维护产品主题。
- `theme.css`：应用字体、字重、字号、浮层的明暗淡描边与提示、菜单、对话框三级柔和阴影、弹层缩放与分层渐显、菜单回弹和条目错峰、主题与八种强调色的明暗规则；动效结束释放缩放，减少动态效果时禁用；默认浅色主背景通过 --background 使用 #fefefe，输入卡片保留纯白；侧栏通过 --sidebar 统一使用 #f8f8f8，深色和命名主题沿用各自底色；语义强调默认用 strong 档、表头用 demibold 档；标题、表头及外层强调中的嵌套强调继承父级字重，显式工具类可覆盖。
- `fonts.css`：注册应用字体。
- `poster-fonts.css`：注册海报使用的字体。

子模块：

- [legacy/guidelines.md](legacy/guidelines.md)：仅兼容产物使用的回退样式。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
