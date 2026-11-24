# 远程执行：当前联调状态

2026-10-16 联调核对的服务端源码为 `d7e04187d333be3d6d843111a380b08f11562903`，跨仓互通验证与 Windows 测试包基于 `4eb858b1`。后续 Desktop 宿主调用修正已提交为 `2ec48fac`，见[双机联调记录](REMOTE-RUNTIME-TESTING.md)。2026-11-19 的控制通道复查见第 3 节。

适用 PR：[MonkeyCode #1401](https://github.com/chaitin/MonkeyCode/pull/1401)。115 的实际验证与源码回归分开记录，不以 PR 提交号代替部署版本证明。

## 1. 当前阻塞与交付边界

**原五组问题的关键跨仓回归已通过。115 已加载 Mac 开发来源白名单，当前 Mac 开发版到 Windows 的连接、会话读取和文件读取均已实测通过。**

115 已实际通过：

- Mac 和 Windows 设备在线，Windows 连接票据返回 200。
- 使用安装版来源 app://monkeyai 和当前 ticket 子协议建立 ACP，返回 101 并回选 monkeyai.v1。
- initialize、session/list 成功；实际返回 Windows 的一个已有会话。
- /read/session 与 /read/config 返回 200，回应的设备身份与 Windows 一致。
- 保持同一连接 95 秒后，再次读取会话成功；原 45 秒断连未复现。
- 16:48—16:50（北京时间）复查：两个 5180 开发来源的 ACP 和预检通过；localhost 来源的初始化、会话、历史与配置读取通过，10 秒后仍可查询。
- Windows 已有文件的 HEAD 返回 200，单字节 Range 返回 206，Content-Range 与长度一致。

本次没有发送消息或创建任务。文件探测只读取已有文件的响应头和一个字节；完整下载与 UI 预览仍需用户流程验收。

### Mac 开发来源配置

当前 115 的结果：

| 页面来源 | ACP Upgrade | HTTP 预检 |
| --- | --- | --- |
| app://monkeyai | 101，通过 | 204，通过 |
| http://localhost:5180 | 101，通过 | 204，通过 |
| http://127.0.0.1:5180 | 101，通过 | 204，通过 |

当前 Mac 开发服务监听 5180。115 已加载下面的来源配置；localhost 数据读取响应也返回匹配的 Access-Control-Allow-Origin：

```text
MONKEYAI_RUNTIME_DESKTOP_ORIGINS=http://localhost:5180,http://127.0.0.1:5180
```

若使用 5181，再把对应 localhost/回环来源加入同一变量。保留明确白名单，不放开全部来源。配置入口是服务端 `internal/config/config.go`，通过 app 装配传给 relay.Config.DesktopOrigins。

安装版的 app://monkeyai 默认允许，无需增加开发来源。原开发版 403 已解除，可重新打开 Windows 设备窗口继续联调，无需重打 Windows 包。WebSocket 和 HTTP 探针通过不替代完整 Desktop UI 验收。

## 2. 复验结果

### 已完成的部分

使用 d7e04187 的原始 relay/endpoint 业务代码、独立 PostgreSQL 和实际 MonkeyAI runtime App 运行上一轮回归。49 个原有源码文件与 PR 的 Git blob 一致；只添加测试接线和 Go module 的本地 replace，没有修改后端业务实现。

| 原修复组 | 本轮结果 |
| --- | --- |
| 代理接入与正文路由 | 当前子协议及 Host 已互通；实际会话与配置查询通过。115 的两个 5180 开发来源也已通过 |
| 访问断言与租约 | 实际 runtime 接受断言和完整租约；数据库故障时 require_fresh 返回 503 |
| 控制通道存活 | 115 同连接 95 秒后仍能读取会话；隔离 Endpoint 同样保持 95 秒 |
| 撤销与版本条件 | 旧 If-Match 返回 412 且不关闭目标；恢复代次推进；撤销一个控制端保留另一连接 |
| 独立文件授权 | 普通、中文空格、百分号文件及 Range 通过；权限收窄后签发的新文件链接通过 |

跨仓命令使用 -race，八个必需用例全部通过，没有跳过。旧测试依赖的 controlHTTPStream 已由正式 HTTP handler 替代，本次仅调整故障测试的调用入口，保留相同的预期状态与授权检查。

完整证据和此前失败记录见[跨仓审查记录](research/REMOTE-RUNTIME-INTEROP-AUDIT-2026-10-16.md)。旧 522557ce 上的失败不再作为新版本的待修清单。

## 3. 仍需完成的联合验收

11 月 19 日复查的服务端基线 `1992e87a` 在一次控制 Ping 超时后直接关闭设备路由。MonkeyCode 分支 `fix/relay-control-heartbeat` 的本地提交 `a8f2e13e5a69` 已覆盖漏回一次 Pong 的情形。控制通道读取暂停 30 秒和 40 秒后，原连接均能读取会话与队列。部署状态与关闭原因见[服务端断线修复交接](REMOTE-RUNTIME-RELAY-HEARTBEAT.md)。

- 在真实 Mac/Windows UI 验证新建、发送、审批、上传、下载及 HTML 预览。
- 验证普通票据续期、数据通道独立重建、休眠恢复和慢读写并发。
- 补齐浏览器数据路径的 CORS 回归；不能用主进程或 Go 客户端的成功代替浏览器头部限制验证。

独立运行、Mobile 与已明确暂缓的条件取消引擎交付保持原有边界。这份记录不表示所有首期用户流程已验收，也不要求为了当前部署配置重新打 Windows 测试包。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
