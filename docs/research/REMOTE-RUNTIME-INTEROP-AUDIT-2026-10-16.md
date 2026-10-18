# 2026-10-16 远程执行跨仓互通审查

## 基线与方法

- 客户端：MonkeyAI `4eb858b1`；Windows 测试安装包同一提交。
- 服务端：MonkeyCode `522557cee23b7b44dd9932a12ee93743721f96af`，从 PR #1401 引用重新获取。
- 本地启动独立 PostgreSQL，每个用例创建并回收独立 schema。没有使用 115 数据库。
- 使用真实 identity、endpoint、relay、SQL 查询及迁移。
- 客户端使用真实 App、remote.Endpoint、访问校验器、会话存储与文件入口。预置一个历史会话和工作区文件，不运行模型或引擎任务。
- 初次发现地址与测试 OAuth 授权由隔离 fixture 提供。实际 WebSocket/HTTP、Ed25519、yamux、数据库授权和持久状态均经过真实实现。
- 通过仅修改隔离副本的少量前置检查，逐层暴露后面的故障。正式后端仓库及 115 均未修改。
- 非 UTC 情况使用本机服务端时区复现；没有声称 115 使用同样时区。

当前修改清单见[剩余修复](../REMOTE-RUNTIME-BACKEND-FIXES.md)。目标规格继续由[服务端契约](../REMOTE-RUNTIME-BACKEND.md)定义。

## 按链路记录证据

| 项目 | 实际结果 | 分类 |
| --- | --- | --- |
| 发布、HTTP 控制 ready、数据附着 | 实际客户端成功建立 Endpoint | 已实现 |
| Desktop Origin | 原始服务端返回 403 | 代理入口缺陷 |
| 当前 ticket 子协议 | 移除 Origin 后返回 401 | 代理入口缺陷 |
| 业务 Host | 使用服务端旧票据前缀后返回 400 | 代理入口缺陷 |
| 非 UTC 访问断言 | 客户端返回 invalid_access_message；统一 UTC 后通过 | 签名字段规范缺陷 |
| 完整租约请求 | 原请求结构拒绝 server_id 等四项字段 | 租约边界缺陷 |
| 初始化及原有会话 | 前置修正后 initialize、session/list 通过 | 业务链路已有落点 |
| /read/session、/read/config | 原路由分别返回 403；增加对应路由后通过 | 数据路由缺陷 |
| 空闲存活 | 44.998 秒后 Endpoint 关闭，tunnel_closed | 控制生命周期缺陷 |
| require_fresh 与数据库故障 | 明确要求新核验时仍返回 200、签名 grace | 租约语义缺陷；客户端拒绝该宽限 |
| 迟到关闭 | 当前登记为 1，If-Match=0 仍返回 204 并变成 revoked | 条件删除缺陷 |
| 撤销后恢复 | revoked 与 restored 的 registration_version 都是 2 | 条件版本未隔离恢复前后 |
| 单控制端撤销 | 整个 Endpoint 因 invalid_access_message 结束 | 推送载荷不兼容 |
| 普通文件与中文空格文件 | Range 读取返回 206，正文正确 | 已实现，勿整体重写 |
| 含字面百分号的文件 | 403；去掉对应误拒后通过 | 路径边界缺陷 |
| 权限收窄后的新文件链接 | 新凭据仍返回 401；区分 ticket 与 file grant 后通过 | 凭据版本比较缺陷 |
| 服务端现有数据库用例 | 缺少断言、ACP 403 | fixture 仍在旧协议上 |

## 临时修正的范围

本轮没有把诊断修正当成正式实现。隔离副本按顺序加入：

1. Desktop Origin、monkeyai.token. 和 device.internal。
2. 四个租约身份字段；将普通及文件访问断言 expires_at 转成 UTC。
3. 数据读取路由；区分文件 grant 与 ticket 版本比较；隔离字面百分号误拒；修正单连接撤销载荷。

第二步后，initialize、session/list、普通文件和中文空格文件通过。第三步后，以下四个实际跨仓用例全部通过：

- TestAuditActualSessionAndFile：原有会话、普通/中文/百分号文件与 Range。
- TestAuditDataRoutes：真实 App 的会话及配置 HTTP 查询。
- TestAuditFreshFileAfterPermissionNarrowing：收窄后签发的新文件链接。
- TestAuditControllerRevocationKeepsOtherClient：撤销一个控制端后另一连接继续读取会话。

这些结果确认了对应故障原因，不证明所有服务端修复已完成。存活、require_fresh、条件撤销及恢复代次仍是待交付项；没有用关闭校验替代正式要求。

## 关键源码位置

以下位置来自未修改的服务端基线：

| 位置 | 关注点 |
| --- | --- |
| internal/relay/proxy.go:26 | 路由、方法、权限及通道选择 |
| internal/relay/proxy.go:46 | Origin 与 ticket 读取 |
| internal/relay/proxy.go:265 | 业务 Host 与代理重写 |
| internal/relay/lease.go:175 | HTTP 请求字段、require_fresh、控制事件 |
| internal/relay/lease.go:389 | 单连接撤销载荷 |
| internal/relay/lease.go:425 | 实时核验、缓存宽限与签名租约 |
| internal/relay/lease.go:506 | 存活与授权轮询 |
| internal/relay/service.go:234 | current 的 45 秒判断 |
| internal/relay/service.go:352 | DELETE 未读取 If-Match |
| internal/endpoint/query.sql:94 | 恢复发布未推进登记代次 |
| internal/relay/file.go:75 | fg1 校验、路径、当前权限 |
| internal/relay/file.go:185 | 文件断言与内部 access 构造 |
| internal/relay/fixture_test.go:247 | fixture 仍读取旧 X-MAI-Access-Assertion |

客户端对应 internal/httpserver/remote.go、internal/access、internal/remote、internal/filegrant，以及 packages/protocol/src/runtime-endpoint.ts。客户端现有严格校验不因联调失败而关闭。

## 未证明的事项

本轮验证范围是本地真实服务端、数据库与 runtime 的互通边界。以下不能标记通过：

- 真实 Windows OS 的完整界面操作和安装生命周期。
- 模型执行、新建任务、消息发送、审批及引擎条件取消。
- 大上传、慢下载、长 SSE、生产容量与长期故障。
- 所有目录快照竞争、协议输入模糊测试和独立执行接管。
- 正式后端应用层、中间件及 Nginx 的全部集成；隔离服务使用真实 relay 路由，但没有启动整个部署。

未测试不等于已确认缺陷。以上进入联合验收，不再混入“新增接口/新增模块”的开发清单。

## 回归材料

同名审查材料包包含客户端桥接测试模块、服务端侧八个必需验收用例、一个旧行为诊断用例、执行日志及使用说明。桥接模块直接导入指定客户端源码，不复制访问校验器或用回声服务代替 App。

验收时将 helper 的 runtime replace 指向待交付客户端，将服务端测试放在隔离服务端 checkout。数据库必须是测试库。存活用例要求保持超过 90 秒；必需用例不得跳过。

材料中不包含 115 OAuth 凭据、用户设备私钥或临时修改的后端业务实现。该材料包是测试工具，不是服务端补丁或 Windows 安装包。


## d7e04187 更新后的正式源码复验

本节对应后续 115 更新，替代上文对 522557ce 的当前故障判断；上文保留为历史证据。

### 实际 115 与 Windows

- Mac 当前登录为 Windows 签发目标票据成功。
- app://monkeyai 来源的 ACP Upgrade 为 101，子协议 monkeyai.v1。
- initialize、session/list 成功，取得一个已有 Windows 会话。
- read/session 和 read/config 均为 200，设备身份匹配真实 Windows。
- 同一观察连接持续 95 秒，再次 session/list 成功，随后由诊断主动关闭。
- 工作区没有适合验证的现存文件，因此没有将线上文件下载记为通过，也未写入测试文件或发送任务。
- 本轮白名单更新前，localhost:5180、localhost:5181 的 ACP 为 403；localhost:5180 和 127.0.0.1:5180 的预检同样为 403。app://monkeyai 预检为 204。

当时要求配置 MONKEYAI_RUNTIME_DESKTOP_ORIGINS；Mac 当前服务监听 5180。线上响应只证明这些行为，不能单独证明部署二进制的 Git 提交号。

### 16:48—16:50 开发来源配置复验

115 加入白名单后，最初请求短暂返回 502；随后发现接口恢复 200，再进行以下检查：

- localhost:5180 和 127.0.0.1:5180 的 HTTP 预检均为 204，允许来源分别与请求匹配。
- 两个来源的 ACP 均为 101，协商子协议 monkeyai.v1。
- localhost 来源的 initialize、session/list 成功，取得一个已有 Windows 会话；同一连接 10 秒后仍可查询。
- read/session 与 read/config 均返回 200，设备身份和 Access-Control-Allow-Origin 均匹配。
- Windows 现有文件的 HEAD 为 200，长度 13078；Range 为 206，Content-Range 为 bytes 0-0/13078，实际读取一个字节。

第一次文件探测误把目录返回的 Windows 绝对路径传入 DeviceFileRef，收到 -32602。该字段要求工作区相对路径；改用根目录项名称后签发和读取通过。仅修正临时诊断脚本，未修改产品协议。

本次没有发送消息、创建任务或写入文件。连接完成后主动关闭。两个 5180 来源的阻塞已解除；5181 未在本轮复查。上述 HTTP 和 WebSocket 探针不代表全部浏览器 CORS 与 UI 用户流程已经验收。

### 独立数据库与真实 runtime

重新导出 d7e04187，不使用前一轮临时修改的服务端副本。校验 relay/endpoint 的 49 个原有文件均与 Git blob 相同；仅增加测试文件与测试 module 接线。

后端已改为正式 HTTP handler。故障注入测试改为调用 controlHTTP，保留 require_fresh、完整授权、实际数据库关闭及预期 503；其他验证条件未放宽。

以下八项以 -race、真实 PostgreSQL 运行，全部通过，没有跳过：

| 用例 | 结果 |
| --- | --- |
| TestAuditActualSessionAndFile | initialize、原有会话、三类路径及 Range 通过 |
| TestAuditConditionalRevoke | 旧 If-Match 得到 412，设备仍 enabled |
| TestAuditHTTPIdleLiveness | 保持 95 秒通过 |
| TestAuditDataRoutes | 会话与配置 HTTP 查询通过 |
| TestAuditFreshFileAfterPermissionNarrowing | 新权限文件链接通过 |
| TestAuditControllerRevocationKeepsOtherClient | 另一观察连接保留 |
| TestAuditRequireFreshDuringDatabaseOutage | 503，通过 |
| TestAuditRestoredRegistrationAdvances | 恢复登记代次推进，通过 |

测试耗时约 99 秒。专用 PostgreSQL 在完成后停止；正式后端工作树未修改。

本轮未覆盖真实模型执行、审批、上传和全部浏览器 CORS 行为。相应用户流程仍按联合验收执行，不再列成已确认缺代码。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
