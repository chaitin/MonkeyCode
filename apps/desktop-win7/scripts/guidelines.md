# apps/desktop-win7/scripts/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `after-pack.cjs`：签名前校验完整兼容包，移除 Electron 默认应用。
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
- `startup-smoke.mjs`：启动实际入口，定位工作台页面验证登录、能力和 profile；不把底层空白窗口当作界面。
- `runtime-ipc-smoke.mjs`：真实 Electron 22 工作台验证端点、设备、状态和广播；崩溃重载使旧来源失效；--modern 验证现代宿主，账号和外部进程使用隔离替身。
- `update-signature.test.mjs`：验证共享 Windows 公司名和 DN 配置、摘要、路径替换与安装授权握手；两种模式的 PowerShell 参数都带 -InputFormat None，默认执行器关闭 stdin 并说明失败原因；Windows 上经 Node 真实执行验签能自行结束。
- `update-wiring.test.mjs`：验证更新控制器接入公司名配置、验签、摘要与运行时暂停／恢复；下载后验签失败时界面拿到 update_verification_failed、原因写进日志；验签期间 Windows 会话开始结束时不回收运行时、不启动安装器；会话结束后的安装请求直接拒绝、不进入验签且保留已下载状态，过了宽限期进程还在就能再装。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
