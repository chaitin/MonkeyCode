# 手机端文字规范

同一种用途使用同一套文字样式。标准显示比例下的设计单位为 dp/pt；外观中的显示比例统一缩放整套角色，系统辅助字号继续由 React Native 处理。

`src/ui/typography.ts` 是唯一实现来源。页面通过 `theme.typography` 读取完整样式，不单独选字号、行高或字重。颜色与布局保持独立，通过现有语义颜色表达主次、禁用、错误和待确认状态。

| 角色              | 字号 / 行高       | 字重 | 用途                                                                 |
| ----------------- | ----------------- | ---- | -------------------------------------------------------------------- |
| `display`         | 28 / 34           | 600  | 登录及引导主标题、大标题页头                         |
| `title`           | 22 / 28           | 600  | 新建任务欢迎语、sheet 标题、重要内容标题、设置中的账号姓名                           |
| `navigation`      | 17 / 24           | 600  | 顶部导航标题、当前任务名、工作区标题、选择数量                       |
| `listTitle`       | 16 / 22           | 400  | 项目、任务、设备、模型、账号名称、设置条目、菜单选项                 |
| `body`            | 17 / 25           | 400  | 用户与助手消息、引用、问题正文、角色预览消息                         |
| `label`           | 16 / 22           | 500  | 按钮、链接操作、工作区 tab、确认与取消                               |
| `section`         | 14 / 20           | 600  | 分组名、表单字段标签、过程小标题、表格表头                           |
| `sectionStrong`   | 14 / 20           | 700  | 需要比任务行更抢眼的分组名（侧栏「项目」与时间分组）                 |
| `description`     | 14 / 20           | 400  | 说明、placeholder 之外的帮助文案、错误提示、思考过程、轻量工具栏文字 |
| `caption`         | 12 / 18           | 400  | 状态、时间、数量、模型来源、附件信息、版本信息；数字使用等宽数字     |
| `input`           | 17 / 24           | 400  | 多行输入及输入区域的 placeholder                                     |
| `inputSingleLine` | 17 / 系统自然行高 | 400  | 路径、地址、模型配置等单行输入及 placeholder                         |
| `inputCompact`    | 16 / 系统自然行高 | 400  | 紧凑搜索框文字及 placeholder                                         |
| `code`            | 14.4 / 21           | 400  | 代码、命令、终端输出、工具名称与参数、工作区路径                     |
| `codeCaption`     | 12 / 18           | 400  | 辅助路径、地址、代码元信息                                           |

## 内容与平台特例

- 对话内容使用原字号的 95%、原行高的 104%，由 `typography.ts` 在应用显示比例派生后计算并保留字号下限。`messageBody`（16.15 / 26，400）用于用户消息、Markdown 正文与列表标记；`messageTitle`（20.9 / 29.12，700）、`messageSubheading`（19 / 27.04，600）、`messageHeading`（16.15 / 26，600）对应 Markdown 三级标题；`messageTable`（13.3 / 20.8）用于正文表格及其测量层。Markdown 粗体及表头使用 `messageEmphasis`（700），保持普通正文的 400 字重；段落与列表通过留白加强层次。代码、输入、顶栏和设置继续使用原有语义角色。
- `sidebarTaskTitle`（14.4 / 19.8）和 `sidebarTaskMeta`（10.8 / 16.2）用于侧栏任务名称、状态与时间。设备名、项目名、分组名和账号区使用原有角色。
- `emphasis` 仅改变字重为 600；`monospace` 仅改变字体族；`inlineCode` 同时指定 0.9rem 的代码字号；`codeEmphasis` 同时改变二者。嵌套文字继承当前字号和行高，链接、选中、错误和禁用状态不得改变字号。
- 代码行号与差异标记使用 `codeGutter`（12 / 21），与代码正文共用 21 的行高，避免行号与内容错位。
- 工作区代码和差异预览通过 `workspacePreviewTypography` 按预览字号缩放现有的正文、行号和差异头角色；三者保持相同行高，缩放不影响页面上的其他文字。
- `terminalInput` 使用 0.9rem 的等宽字和系统自然行高，以保持单行终端输入居中。
- `startupCaption`（10 / 14）只用于 iOS 原生启动页交接时的非交互提示，保持与原生资源一致，不用于产品页面。
- 头像首字母和模型图标占位首字属于装饰图形，按图形尺寸排版，不用于正文，是 lint 的两个明确例外。通用图标使用 Lucide SVG，不参与文字字体度量。

## 约束

1. 使用 `...theme.typography.listTitle` 等完整角色。禁止在组件内写 `fontSize`、`lineHeight`、`fontWeight`、`fontFamily`、`letterSpacing`，也禁止使用旧字号 token 做局部加减；`pnpm lint` 会报错。
2. 不用小字号解决横向空间不足。任务名、路径和模型名先使用弹性布局，再按内容用途换行或省略。
3. 不用更大字号表达当前选中、hover、focus 或待确认；用颜色、底色或语义状态表达，避免布局跳动。
4. 输入文字与 placeholder 使用相同样式。单行输入保留平台自然字体度量，不能套用段落行高，以免 iOS 文字偏下。
5. 文字样式直接施加在 `Text`、输入组件或 HeroUI 的文本 slot 上。原生 Text 嵌套加粗、语法高亮继续继承父级角色。
6. 保持 `allowFontScaling` 默认开启；不能通过关闭系统缩放或缩小点击区达到紧凑效果。列表和卡片允许内容撑高。
7. 新用途先复用现有角色。确需新增角色时，同时修改此表和 `typography.ts`，所有采用该用途的页面一起迁移。

## 页面分类

- **对话**：导航 `navigation`；用户与 Markdown 正文 `messageBody`，标题和表格使用对应的 `message*` 角色；过程状态与时间 `caption`；工具调用 `code`；输入 `input`。
- **侧栏**：设备与项目名称使用 `listTitle`，主机名叠加 `emphasis`；任务名称 `sidebarTaskTitle`，任务状态与时间 `sidebarTaskMeta`；分组用 `section`，账号邮箱 `caption`，搜索 `inputCompact`，新建任务 `label`。
- **设置与二级页**：导航 `navigation`；设置条目、模型名和账号名 `listTitle`；分组与字段标签 `section`；帮助说明 `description`；表单输入 `inputSingleLine`；保存与取消 `label`。
- **设备与模型 sheet**：标题 `title`；说明 `description`；分组 `section`；名称 `listTitle`；状态、数量与来源 `caption`。
- **工作区**：导航 `navigation`；文件名 `listTitle`；路径与代码 `code`；元信息 `caption`；终端使用等宽角色。文件预览和差异视图通过 `workspacePreviewTypography` 共用默认字号。调整文件预览字号时，正文与行号保持相同的行高。
- **账号、登录与引导**：主标题 `display`；弹层标题 `title`；账号行 `listTitle`；说明 `description`；状态 `caption`；操作 `label`。

`pairingCode`：扫码登录时供电脑端核对的短码，30/38、等宽字重 600、字距 2；随应用显示比例与系统字体缩放。

Markdown 的斜体和删除线分别使用 `italic`、`strike` 片段，继承父文字字号与行高。代码块与行内代码统一使用 0.9rem（按 16pt 基准换算为 14.4pt，再乘应用显示比例）的等宽字，行内代码通过 `inlineCode` 角色指定字号，直接嵌入原生 Text 并沿用文字基线，不铺背景、使用主题色。代码字体在 iOS 明确指定 Menlo，在 Android / 鸿蒙使用系统 monospace；代码块浅色为纯白、深色为纯黑背景。
