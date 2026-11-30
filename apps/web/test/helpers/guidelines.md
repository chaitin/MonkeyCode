# apps/web/test/helpers/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `connectors.ts`：为连接器启用和十语回归加载设置界面、会话菜单及隔离账号。可传入真实词表，在同一表单中切换语言并记录写入。

- `workspace-layout.mjs`：浏览器与 Electron 共用静图铺满断言。视口原点精确对齐，宽高允许小于 1 个 CSS 像素的取整差。真实工作区的壁纸开关与默认尺寸停靠断言；核对单层外框、稳定内容位置和四边预览尺寸。独立浏览器脚本与已连接浏览器复用，只修改隔离夹具状态。

- `field-relations.mjs`：通过真实 Tab 建立键盘模态，对照字段内外控件的焦点圈、错误边框及选中边框；共用断言供本机浏览器和已连接浏览器调用。
- `color-field.ts`：打开真实共享调色盘并通过浮层 HEX 输入选色，支持 body 与原生顶层面板挂载，保留预览、失焦提交和关闭流程。
- `composer.ts`：使用真实设计偏好解析器验证队列编辑。编译输入框、布局与文件传入 hook 及底栏控件，复用真实输入历史转换，提供草稿、可指定的宿主/浏览器平台、多格式剪贴板、上传能力和交互驱动；样式按实际导入顺序合并。
- `fake-websocket.ts`：ACP 与终端共用的可控 WebSocket；同时触发属性回调和事件监听器，记录发送帧与缓冲量。
- `load-source.ts`：编译并加载 TS/TSX；initTestI18n 可为真实文案断言载入指定语言。source 通过 fileURLToPath 与 resolve 提供本机路径，解析源码别名并替换指定依赖；样式导入给空对象，png、webp 素材导入给保留原文件名的路径串。load 会去掉 Windows 上 `URL.pathname` 带来的盘符前导斜杠（`/C:/…` → `C:/…`），否则只有 Windows job 会因 `C:\C:\…` 报 ENOENT。 翻译替身同时提供 hook 的 t 和实例的 i18n.t 和阅读方向，以验证异步反馈与双向布局。
- `markdown-dom.ts`：安装隔离 DOM、浮层/动画使用的标准 DOM 构造器与 ResizeObserver 替身、按 observer 分别触发显隐的可见性替身；画布上下文返回空，测试结束时恢复全局对象。
- `media-project-export-mock.ts`：记录媒体导出的帧、配置和释放顺序，注入解码等待及编码背压；共用增益替身满足音量调度契约，回调记录排程值与时刻，connections 保留每个节点的输出连接目标。
- `preview-runtime.ts`：浏览器预览的 ACP 与 MCP 传输替身；提供请求应答、SSE 能力通知，保留其他 Fetch 请求。
- `timeouts.ts`：源码加载与隔离 DOM 用例共用的挂起保护 `UI_TEST_TIMEOUT`（60 秒）；本机约 1 秒，只兜底死等，不把共享 runner 的 CPU 抢占误报成回归。
- `terminal-client.integration.ts`：Go 测试启动的真实 Web 客户端，验证跨 yamux 的执行、续接、观察与输入接管。
- `terminal-backend.integration.ts`：正式服务端测试调用的跨仓入口；启动隔离 runtime 并发布，复用终端客户端探针。
- `terminal-capacity.integration.ts`：实际中转与 runtime 占满 15 条常规数据流，验证候选超时、拒绝、连续替换、撤销及重新占满。
- `terminal-browser-host.mjs`：独立 Chromium 或 Electron profile；后者加载实际工作台与两版平台适配，验证页面弹出和收回。
- `terminal-replay.browser.mjs`：在真实浏览器中完整消费小帧回放；使用产品连接与显示器，渲染完成后才确认输出。
- `vite-server.mjs`：先由系统分配 127.0.0.1 空闲端口，再以中间件模式挂载 Vite 并共用 HMR。Vite 7 把 `port: 0` 当成未设置、从 5173 起尝试，占用时的重试在 Node 24 上会重复 listen 并抛 `ERR_SERVER_ALREADY_LISTEN`。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
