# packages/ui/src/components/

> L2 | 父级: [guidelines.md](../../guidelines.md)

组件关系由 `../styles/component-relations.css` 提供。
选择器直接指向控件，不使用带通配后代的 group-has 变体。
字段焦点、头像尺寸与内容对齐保持原有条件。

成员清单：

- `direction.tsx`：导出 Base UI 的方向 Provider；菜单、浮层和键盘交互继承桌面的阅读方向。

- `code-block.tsx`：shadcn/ui Base UI 代码块的标题、操作、正文、行和底部插槽；行号不进入代码选区。

- `alert-dialog.tsx`：确认对话框；主题统一淡描边、柔和阴影、缩放、内容渐显与关闭动效。 宽窗口标题与正文按界面阅读方向对齐。
- `alert.tsx`：警示内容。
- `avatar.tsx`：头像与缺省内容。
- `badge.tsx`：标记。
- `button.tsx`：按钮交互与变体；通过 data-variant 向主题暴露主次和轻量操作的视觉语义，弹层组合保留此属性。
- `card.tsx`：卡片区块。
- `checkbox.tsx`：复选框。
- `collapsible.tsx`：折叠内容。
- `color-picker.tsx`：完整 beUI 动效调色盘；色域、色相/透明度、HEX/RGB/HSL、屏幕取色、预设跃迁及色块变形保留；Base UI 管理浮层定位和焦点，外层表面复用公共淡描边与浮窗阴影，首次打开才解析顶层挂载容器，拖动预览与提交分开，精确保留 alpha 字节，关闭取消迟到取色；圆点使用零尺寸定位锚点，避免整轨透明层平移撑出横向滚动。
- `color-selector.tsx`：beUI 色块选择器原组件。选中环用 layoutId 共用，切换时按 arc strength -0.2 的小弧度弹簧跳过去；减少动效时不跳、按下不缩放。
- `context-menu.tsx`：指针定位的上下文菜单；主题统一淡描边、柔和阴影与回弹，局部 hook 登记条目渐显顺序。菜单左右留白加大，图文间距 12px，分隔线收到行内容两侧、不贴边贯穿。
- `cylinder-carousel.tsx`：基于 beUI 原柱面投影和弹簧惯性的模板轮播，支持矩形比例、响应式尺寸、拖动/滚轮/键盘与外部导航；点击和拖动分离，少量条目不在可见区域内循环跳变，减少动态效果时无惯性。
- `dialog.tsx`：通过 Base UI Portal 挂载模态遮罩、内容、标题与关闭入口，主题提供淡描边、柔和阴影、缩放和分层渐显。
- `dropdown-menu.tsx`：下拉及子菜单；主题统一淡描边、柔和阴影与回弹，局部 hook 跨分组登记错峰渐显顺序；自定义挂载容器默认使用视口固定定位，避免原生顶层浮层重复叠加坐标偏移，可显式传 positionMethod。菜单左右留白加大，图文间距 12px，分隔线收到行内容两侧、不贴边贯穿。
- `empty.tsx`：空状态。
- `field.tsx`：表单字段、说明与错误呈现。
- `image-generation.tsx`：生图占位到成图的稳定表面。点阵、模糊和状态机来自 beUI image-generation；三个状态图标改用 hugeicons。调用方传入文案，默认英文状态只作兜底。完成态不再留 blur(0) 滤镜，避免 Chromium 108 在 Win7 上把同一张图再合成一次。点色按底色亮度取样，根节点主题属性变化时重采，避免暗色白点留在亮底上直到刷新。
- `input-group.tsx`：组合输入、前后附加内容与多行输入；共享关系样式保留上下附加区的条件间距与优先级。
- `input.tsx`：单行输入。
- `item.tsx`：列表条目、分隔与内容组合。
- `kbd.tsx`：按键标记。
- `label.tsx`：表单标签。
- `popover.tsx`：浮层内容；主题统一淡描边与柔和阴影，沿定位中心缩放回弹与渐显，保留 Base UI 焦点和关闭行为。
- `range-slider-inline.tsx`：完整 beUI 内嵌滑块；保留点状刻度、文字避让、跟手拖动和弹簧反馈，支持精细步进、键盘及手势结束单次提交；工具栏紧凑款使用 24px 高度、6px 圆角和常规字重，鼠标聚焦不绘制键盘焦点圈。
- `radio-group.tsx`：单选组；`RadioGroupItem` 先渲染传入的内容再画选中圆点，圆点不再把子节点吞掉。
- `scroll-area.tsx`：Base UI 滚动区域和滚动条。
- `select.tsx`：浮层约束菜单高度，内部选项列表承接滚动。上下箭头按列表位置显隐并支持悬停滚动。默认贴着触发器左缘向下展开，菜单用视口固定定位，不把选中项盖到触发器上，避免弹窗 translate 把菜单挪偏；选项文字和触发器文字同一左缘（都是 1px 边加 10px 内边距）；悬停和当前项用能看出来的灰底，不靠几乎发白的强调色；分隔线收到选项两侧、不贴边贯穿；主题统一淡描边与柔和阴影；应用可通过 SelectContentDefaultsProvider 指定默认对齐方式，调用方显式参数优先；支持 portalContainer，让原生顶层 popover 内的菜单留在同一顶层子树，未指定时保持 body 挂载；可传 positionMethod 指定定位方式，也可传 collisionBoundary 约束菜单的展开方向与可用空间。
- `separator.tsx`：分隔线。
- `sheet.tsx`：基于 Dialog 的边缘抽屉；复用公共淡描边与浮窗阴影，保留侧滑动效。
- `sidebar-menu-variants.ts`：侧栏菜单按钮的外观与尺寸配方；折叠优先级保持不变。
- `sidebar.tsx`：响应式侧栏、快捷键与折叠上下文；可选 rail 插槽只挂载于桌面可折叠侧栏，作为 sidebar-inner 的兄弟节点，避免手柄被内容或壁纸裁切；`SidebarRail` 单击不切换折叠，接了 `onResize` 后可拖动调宽（拖动每帧只在侧栏子树写最新 `--sidebar-width`，相同像素宽度不重复写；松手取消待执行帧并同步最终宽度到壳层，再回调保存；取消和卸载移除局部预览并清理帧，折叠态拖动先钉开）。默认不带 title，避免系统提示盖住主题；说明由调用方放在 aria-label。
- `skeleton.tsx`：加载占位。
- `sonner.tsx`：为通知提供主题和状态图标，允许调用方传入读屏文案和卡片类名。Sonner 按调用方指定的位置计算锚点、堆叠和动画，弹窗开关期间沿用同一位置。
- `spinner.tsx`：加载旋转图标，细弧线样式；只用于真正在等加载的地方，任务进行中不用它。
- `status.tsx`：复用 Badge 显示状态、脉冲和可翻译标签。
- `switch.tsx` 两种尺寸的开关共用选中位移，滑块沿当前阅读方向在轨道内移动。
- `table.tsx`：表格结构。
- `sliding-indicator.tsx`：手写分段的选中底板。按选中项真实边框写入共享滑板变量，和页签 Indicator 用同一套 220ms 滑动。
- `tabs.tsx`：标签页。底色页签滑一块选中底板，下划线页签滑同一条下划线，时长相同；调用方可用 indicator 关掉。
- `textarea.tsx`：多行输入和 ref 透传；旧浏览器补齐内容高度。
- `toggle-group.tsx`：切换按钮组。
- `toggle.tsx`：切换按钮。
- `tooltip.tsx`：Base UI 悬停提示与 Portal 定位；使用比菜单更轻的主题阴影，保留原背景与箭头；内容保留 tooltip-content 标记，原生预览按此识别无 role 的可见浮层。

SidebarTrigger 的隐藏文字沿用调用方提供的读屏名称。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
- 选择框入口默认沿用双箭头；同一业务行需要统一展开标记时，仅该入口传入 indicator，不改变其他选择框或键盘交互。
