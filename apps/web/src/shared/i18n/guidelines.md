# apps/web/src/shared/i18n/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `LanguageSwitch.tsx`：展示当前窗口实际使用的语言，登录前后共用切换入口。各语言自称单独标注语言与书写方向，供读屏和混排使用。
- `index.ts`：普通构建的登录页和设置页均可选择十种语言。按需加载随包 shell 词表，应用 Markdown 控件、HTML lang/dir。显式选择成功后保存偏好，保存失败恢复原语言。跟随其他窗口时只更新本窗口，快速切换仅应用最后一次选择。
- `localized.ts`：按界面语言从服务端多语言映射挑文本（完全匹配 → 同语种 → 基础文本），以及检索用的全部语言文本。
- `numeric-input.ts`：将键入或粘贴的全角、阿拉伯及扩展阿拉伯数字转换为 ASCII，配对码和目标预算校验原始字符，时刻、音轨数值和自定义片长另接受兼容字符。

子模块：

- [locales/guidelines.md](locales/guidelines.md)：桌面十语资源与当前覆盖范围。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
