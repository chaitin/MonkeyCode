# apps/desktop-win7/scripts/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `after-pack.cjs`：签名前校验完整兼容包，移除 Electron 默认应用。
- `build-boundary.test.mjs`：使用正式配置内存构建，验证 PPTX 与独立浏览器截图能力替换，保存和工作区导出均明确拒绝不支持的调用，以及原始 require、内联和外置依赖的拦截；普通文案不误报。
- `electron-dist.cjs`：只接受 Windows x64，使用锁定的官方 Electron 归档。
- `installer-smoke.mjs`：Windows 上运行真实安装器 CHECKONLY，要求退出成功且未创建目标目录；--unsigned 选择带后缀的测试包。
- `installer-probe.test.mjs`：各平台静态核对安装器在合并输出里找探针打印的同一个就绪标记、探针先关进度再调用命令；Windows 上用全新的模块分析缓存验证 PowerShell 探针的版本、架构、退出码，且 stderr 没有 CLIXML。

- `css-smoke.mjs`：在真实 Electron 44/22 比较主题、强调色、普通深色子树与 Markdown 的混色像素。
- `activity-smoke.mjs`：读取兼容版构建 CSS，在 Electron 22 / Chromium 108 中切换普通与减少动效偏好。覆盖默认与软件绘制，采样明暗主题下的运行、等待模型和等待用户状态；运行时每个外圈圆点均有明显高亮，连续截图核对实际像素变化，中心与等用户状态静止，文字扫光按偏好停止；往返切换偏好仍保留逐点绕亮。
- `layout-smoke.mjs`：在三种缩放下验证网格、图片边框与 Textarea 增高；测试窗口后台继续推进动画帧并保存截图。

- `compat-smoke.mjs`：真实 Electron 22 加载当前 MCP SDK，验证工具往返与 Node 16 兼容接口。
- `compat.test.mjs`：独立验证取消信号、双向流的取消、异常和 reader 释放。
- `ensure-electron.mjs`：独立校验官方摘要后准备本机构建用 Electron 22。
- `fetch-encoding.test.mjs`：验证 Undici 解压层数补丁与失败后的连接可用性。
- `frames.test.mjs`：验证同 session 规则合并、默认拒绝、未知身份与销毁回收。
- `platform-smoke.mjs`：真实 Electron 22 验证更新、恢复、工作台、分区、预览与离屏截图尺寸（终端由 runtime 持有，不在这里测）；可见及重新显示后的截图核对当前 DOM 黑白像素，隐藏窗口或视图必须拒绝且原生截图调用数不增加；隐藏宿主时独立离屏导出仍须成功。逐阶段记录截图结果，失败记录页面可见性、边界及捕获状态。esbuild 通过 vite-assets 补齐 Vite 资源语法，并与兼容版构建一致把独立浏览器截图换成拒绝适配器，不打包 playwright-core。内置看门狗 60s、外部 SIGKILL 75s；内部截图路径另有限时，不能把现代宿主结果记成 Win7 验收。
- `preload.test.mjs`：验证原型路径 getter 不接受页面伪造属性。
- `vite-assets.mjs`：esbuild 插件，让平台烟测能打包桌面主进程里的 Vite 资源语法（`?raw` 内联为字符串、`?asset` 内联为原生绝对路径、`import.meta.glob` 在加载期展开成对象）；`expandGlob` 返回排序后的原生绝对路径。
- `vite-assets.test.mjs`：验证 glob 展开（`**`、`*`、不存在的目录）与原生路径约定；打包夹具先解析临时目录软链，在含中文、空格和 `#` 的目录打包三种资源写法，并通过文件 URL 动态加载结果。
- `prepare-resources.mjs`：重建图标和字体镜像，移除过期文件；编码 NSIS 探针到独立资源目录。
- `package-bootstrap.cjs`：独立探针按包内元数据启动资源副本中的 app.asar；限制模块解析范围，错误直接退出，不注册系统协议或修改发行 fuse。
- `startup-smoke.mjs`：共用源码与实包启动验证；复制资源并核对 ASAR 摘要，用 Electron 22 验证登录和 preload IPC；回环更新通道返回包内当前版本，不提供安装包；退出预算 20 秒，代码、信号与超时写入报告，异常退出不放行。
- `startup-smoke.test.mjs`：真实 ASAR 和模块解析验证副本、环境隔离与包外回退拒绝；核对各宿主更新通道、成功退出的计时器清理、超时强杀及异常退出；原生窗口接口用替身，不宣称 GUI 验收。
- `runtime-ipc-smoke.mjs`：真实 Electron 22 工作台验证端点、设备、状态和广播；崩溃重载使旧来源失效；--modern 验证现代宿主，账号和外部进程使用隔离替身；收尾用 stopRuntime 停掉运行时替身。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
