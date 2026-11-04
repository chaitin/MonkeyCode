# HeroUI Native 组件组合

当前依赖 HeroUI Native 1.0.11。封装位于 `src/ui/settings/controls.tsx`，对话页经 `src/ui/app-design.tsx` 复用同一封装。以当前安装版本的 API 为准。

参考：[完整文档](https://heroui.com/native/llms-full.txt)、[设计原则](https://heroui.com/native/DESIGN.md)。

## 按功能组合

| 用途       | 组合方式                                                                                                  | 当前落点                                 |
| ---------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 操作按钮   | `SettingsButton` + `.Label`；纯图标传 `isIconOnly`                                                        | 设置操作、新建任务、对话附件与发送／停止 |
| 信息卡片   | `SettingsCard` + `.Body`；标题、描述使用对应文本槽                                                        | 设置分组表单                             |
| 可点击列表 | `SettingsListGroup.Item` + `.ItemPrefix`、`.ItemContent`、`.ItemTitle`、`.ItemDescription`、`.ItemSuffix` | 设置入口、模型、任务、共用 `ListRow`     |
| 表单字段   | `SettingsField` 内组合 `SettingsInput`                                                                    | 模型参数、用户和助手昵称                 |
| 带单位输入 | `SettingsInputGroup.Input` + `.Suffix`                                                                    | 模型上下文窗口的 K 单位                  |
| 整行开关   | `SettingsControlField` + 库内 `ControlField.Indicator`                                                    | 视觉能力、精简动效、触觉反馈             |
| 搜索       | `SearchField` 的图标、输入与清空按钮 + `Popover`                                                          | 侧栏任务搜索                             |

普通的头像点击区、返回按钮、主题色选项等保留通用点击组件。不要为了调用组件库，把它们都伪装成列表行。

`SettingsCard.Body` 使用内容自然高度，避免库默认的 `flex: 1` 影响表单布局。列表通过留白分组，不添加装饰性分隔线。长描述允许换行。

## 主题与文字

- 应用颜色来自 `theme.color`，由 `SettingsScope` 映射到 HeroUI 的 background、surface、overlay、field、accent 等角色，状态颜色也读取主题。
- 文字遵循 [文字规范](TYPOGRAPHY.md)。样式放在文本子组件上；`FieldError` 的文字通过 `styles.text` 设置，不给容器添加字号。
- 按钮与字段圆角读取主题；自定义输入卡片共用 `theme.elevation.field` 和 `.fieldFocused`，由卡片这一层绘制阴影。内层文本框保持透明、无独立描边。收缩态使用系统自然行高，文字与 placeholder 共用对齐规则，避免段落行高把基线向下推。
- 搜索结果等 HeroUI 浮层使用组件自带阴影，避免再叠加一层自定义阴影。

## 字段与点击行为

`SettingsField` 提供 Label、Description 和 FieldError。输入读取所属字段的禁用和校验状态，标签通过输入 ref 聚焦；外部 ref 同时保留。输入的无障碍名称、标签关联与说明随字段传递。

模型表单提交失败时，将校验问题定位到对应字段；用户修正后提示更新。服务层继续保留原有只返回错误文案的校验 API。

`SettingsControlField` 让整行和右侧开关共用同一受控状态与回调；禁用状态也通过上下文共享。整行承担无障碍开关语义，避免重复朗读指示器。

普通操作的点击热区至少 44dp。紧凑布局优先减少留白，不关闭系统字体缩放。页面和输入区继续保留安全区与键盘避让。

## 动效与原生壳

`useMotionReduced()` 合并应用设置与系统 Reduce Motion。系统变更实时生效，不能被应用内关闭精简动效所覆盖，也不会写入用户保存的设置。多个组件共享一个原生监听，异步初始查询不会覆盖更新的系统事件。

HeroUI 动效通过 Provider 的 `animation: 'disable-all'` 接口控制。自定义抽屉、输入区收展、活动状态、登录切换、兜底底部弹层、启动和轻提示动画读取同一结果。需要等待和超时的业务逻辑继续运行。

保留原生页面导航、设备 sheet、对话浮层手势以及模糊采样实现；它们承担系统返回手势、屏幕圆角、Portal 层级和实时背景采样，不能直接用 Web 组件替换。每个原生页面／Modal 继续有独立的主题和 Portal 宿主。

这轮先收口按钮、列表和表单；其他选择器和自定义内容仍可按功能逐步组合，无须为了统一外观重写业务逻辑。

## 原生 sheet 与消息布局

设备和模型选择共用 `SheetContent`、`SheetCloseButton` 和 `SheetSelectionIndicator`，授权页复用关闭按钮。列表使用原生 [fitToContents](https://reactnavigation.org/docs/native-stack-navigator/#sheetalloweddetents)，根据实测头部与列表内容确定高度；屏幕边界只负责限制长列表。iOS 底部安全区由原生 detent 提供，JS 不重复添加，最后一个分组不留额外间距。

过程组的 Accordion 使用 `animation.layout.value` 接口和 `Accordion.Content`；工具组、正文分段、消息列表单元共用 `MESSAGE_LAYOUT_TRANSITION`，保持展开与收起时的移动一致。`MessageFlow` 统一读取减少动态效果设置。
