# apps/desktop-win7/scripts/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `after-pack.cjs`：签名前校验完整兼容包，移除 Electron 默认应用。
- `build-boundary.test.mjs`：使用正式配置内存构建，验证 PPTX 能力替换、明确拒绝导出，以及原始 require、内联和外置依赖的拦截；普通文案不误报。
- `electron-dist.cjs`：只接受 Windows x64，使用锁定的官方 Electron 归档。
- `installer-smoke.mjs`：Windows 上运行真实安装器 CHECKONLY，要求退出成功且未创建目标目录；--unsigned 选择带后缀的测试包。
- `installer-probe.test.mjs`：Windows 上验证 PowerShell 探针的版本、架构和退出码。

- `css-smoke.mjs`：在真实 Electron 44/22 比较主题、强调色、普通深色子树与 Markdown 的混色像素。
- `layout-smoke.mjs`：在三种缩放下验证网格、图片边框与 Textarea 增高；测试窗口后台继续推进动画帧并保存截图。

- `compat-smoke.mjs`：真实 Electron 22 加载当前 MCP SDK，验证工具往返与 Node 16 兼容接口。
- `compat.test.mjs`：独立验证取消信号、双向流的取消、异常和 reader 释放。
- `ensure-electron.mjs`：独立校验官方摘要后准备本机构建用 Electron 22。
- `fetch-encoding.test.mjs`：验证 Undici 解压层数补丁与失败后的连接可用性。
- `frames.test.mjs`：验证同 session 规则合并、默认拒绝、未知身份与销毁回收。
- `platform-smoke.mjs`：真实 Electron 22 验证更新 IPC、广播和崩溃恢复，以及设备分区、工作台移动、预览、截图与 PTY；不能替代 Win7 验收。
- `preload.test.mjs`：验证原型路径 getter 不接受页面伪造属性。
- `prepare-resources.mjs`：重建图标和字体镜像，移除过期文件；编码 NSIS 探针到独立资源目录。
- `package-bootstrap.cjs`：独立探针按包内元数据启动资源副本中的 app.asar；限制模块解析范围，错误直接退出，不注册系统协议或修改发行 fuse。
- `startup-smoke.mjs`：共用源码与实包启动验证；实包模式复制最终资源并核对 ASAR 摘要，用 Electron 22 加载归档，验证登录、preload IPC 和正常退出；更新请求仅发往回环替身，输出独立报告。
- `startup-smoke.test.mjs`：用真实 ASAR 和模块解析验证资源副本、环境隔离、间接依赖漏装、包外回退拒绝及失败报告；原生窗口接口用替身，不宣称 GUI 验收。
- `runtime-ipc-smoke.mjs`：真实 Electron 22 工作台验证端点、设备、状态和广播；崩溃重载使旧来源失效；--modern 验证现代宿主，账号和外部进程使用隔离替身；收尾用 stopRuntime 停掉运行时替身。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
