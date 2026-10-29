# apps/desktop/src/preload/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：现代 preload 入口；暴露 HostApi，鸿蒙额外提供独立的标题栏控制桥接。
- `bridge.ts`：通过 contextBridge 暴露 HostApi、设备工作台切换、设备别名写入、应用设置、账号代理、偏好广播及上传进度订阅，端点请求透传被拒票据；文件路径和可选能力范围由入口注入，当前账号网站权限重置、已有浏览器页面只读恢复及导航消费标识、原生字节保存、本机视频流式保存/取消、媒体代理/撤销、已有 PPTX 原样另存与远程链接下载分别走专用 IPC，关联资源签发请求；品牌、视口、会话读取与 ACP 超时诊断及数据存储位置经专用 IPC，参数在主进程校验。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
