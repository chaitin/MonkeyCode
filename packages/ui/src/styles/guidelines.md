# packages/ui/src/styles/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `index.css`：按 preset、字体、主题顺序加载样式，声明 Tailwind 扫描范围。
- `shadcn.css`：生成的 preset；不在此维护产品主题。
- `theme.css`：应用字体、字重、字号、主题与八种强调色的明暗规则；语义强调默认用 strong 档、表头用 demibold 档；标题、表头及外层强调中的嵌套强调继承父级字重，显式工具类可覆盖。
- `fonts.css`：注册应用字体。
- `poster-fonts.css`：注册海报使用的字体。

子模块：

- [legacy/guidelines.md](legacy/guidelines.md)：仅兼容产物使用的回退样式。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
