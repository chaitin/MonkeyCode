# apps/browser-extension/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `popup-locale.ts`：连接时采用桌面有效语言，断开时匹配浏览器首选语言。十种语言分别说明接管、停止与下载授权的影响；其他已连接标签页的计数包含已暂停项。

- `worker.ts`：Native Messaging 后台入口；协商工具、保存回执并按 grant 派发命令；在线标签按原生页号分批返回，查询不会接管页面。
- `page.ts`：扩展与内置浏览器共用的 CDP 执行器；URL 守卫默认限 HTTP(S)，内置宿主可注入受限文件预览准入；截图前后核对文档，变化时最多抓取三次，不放宽暂停、撤权或页面边界；按 frame 保存快照，校验目标后执行表单、键鼠与脚本；密码可写但普通快照不回显；脚本弹窗返回待处理状态，未知结果可先处理弹窗；CDP 明确返回的脚本异常不锁住后续操作，异常前的修改不回滚，真正超时或断连仍保留未知结果保护。
- `targets.ts`：DOMSnapshot 提供密码类型与子节点优先的点击候选；DOM 函数检查名称、Shadow DOM 祖先与遮挡，原生 setter 更新结构化控件并派发事件。
- `frames.ts`：CDP frame 适配；继承执行器注入的 URL 守卫，不自行扩大文件访问；维护 OOPIF 会话、文档句柄和隔离上下文；校验父 frame 遮挡后将鼠标坐标转换到目标 CDP 会话。
- `keys.ts`：将字符、功能键和组合键转换为页面 CDP 输入；平台差异由宿主传入，删除和选区命令按修饰键映射。
- `content.ts`：序列化到页面的内容函数；搜索只提取明确标记为站点图标的图片。能读取像素就直接用快照，否则提供图片地址供宿主校验；正文返回总长度和续读位置。
- `downloads.ts`：Chrome 下载执行器；按 grant 跟踪下载，撤权或重启时取消遗留任务。
- `popup.ts`：popup 状态展示与操作入口；迟到的状态与下载权限回执不覆盖新语言；向 worker 发消息，申请可选下载权限；标题和文案按桌面语言显示百智办公浏览器 / MonkeyAI Browser。
- `popup.html`：popup 页面骨架；提供状态和操作区 DOM 容器。
- `popup.css`：popup 布局、按钮状态和深浅色样式。

worker 持有授权生命周期，page 持有页面引用。
frames 不依赖 page，下载命令不进入页面执行器。
自定义点击目标显示为 `clickable`，仍使用 `snapshotId + ref`。
DOM 候选只取指定 frame，每次最多检查 200 个。
点击前复核同一 DOM 节点的文本和可交互状态。
候选具有可见名称后才去除重复祖先，保留装饰图标外的菜单。
快照最多 1000 个节点、60 KiB 节点正文，裁减数量写入 omitted。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
