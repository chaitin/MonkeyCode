# apps/web/src/shared/i18n/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `LanguageSwitch.tsx`：展示语言菜单，保存偏好并调用语言切换入口。
- `index.ts`：初始化 shell 资源与 Markdown 语言；装配独立品牌文案，名称由页面插值。
- `localized.ts`：按界面语言从服务端多语言映射挑文本（完全匹配 → 同语种 → 基础文本），以及检索用的全部语言文本。

子模块：

- [locales/guidelines.md](locales/guidelines.md)：中英文文案。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
