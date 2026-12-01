# apps/desktop/src/preload/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：Windows 主 frame 通过内部 IPC 报告首次内容绘制，页面无法主动上报。现代 preload 入口；暴露 HostApi，Windows 注入系统选择器，macOS 注入登录浏览器查询和打开接口，鸿蒙额外提供独立的标题栏控制桥接。
- `bridge.ts`：本机目录打开经 shell:openDirectory，主进程校验目录且远程工作台拒绝该通道；通过 contextBridge 暴露 HostApi、设备工作台切换、设备改名与移除、目标 Linux 架构选择与安装下载、手机配对、应用设置、知识库独立窗口、账号代理、偏好广播及上传进度订阅，端点请求透传被拒票据；文件路径、登录浏览器的平台能力和可选能力范围由入口注入，当前账号网站权限重置、已有浏览器页面只读恢复、当前页受限外部打开及导航消费标识、原生字节保存、本机视频流式保存/取消、媒体代理/撤销、已有 PPTX 原样另存与远程链接下载分别走专用 IPC，关联资源签发请求；品牌、视口、会话读取与 ACP 超时诊断及数据存储位置经专用 IPC，参数在主进程校验。按 Linux 架构查询公共 runtime 版本。officePreview.createOriginal 传递账号和原件字节。 htmlPreview.createKnowledge 仅传递账号范围与 HTML 正文。 知识库脚本授权缺省为 false。

`bridge.ts` 在登录或重新登录前订阅授权链接，并按调用方的请求 ID 筛选。
取消操作传递同一请求 ID，不会取消后续登录。
请求结束即退订；已有宿主调用可省略链接回调。

Blob 经 uploads:stageBegin/stageAppend/stageFinish 按最多 1 MiB 暂存，后续复用原上传源。

uploads:cancel 按 sourceId 取消本窗口的原生传输，不接受网络地址。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
