# apps/runtime/internal/identity/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `identity.go`：按服务器、用户和 OAuth client 隔离凭据；跨 client 不读取或覆盖，取锁失败停止事务；续期暂时故障保留凭据并共享错误，取消只结束调用方等待；已被 401 拒绝的旧 token 不再兜底。
- `client.go`：Desktop 与独立 runtime 的 OAuth client 归属、设备授权回执及旧凭据兼容；授权族变化不复用旧网关密钥。
- `client_test.go`：跨 client 的读取、覆盖和退出隔离；重授权丢弃旧授权族网关密钥，保存失败可撤销新 token。
- `logout.go`：按已保存的 OAuth client 刷新、撤销和条件删除凭据；不覆盖并发登录。
- `device_discovery.go`：严格同源的设备授权发现和有界 JSON 传输；不猜测端点、不跟重定向，不泄露错误正文；证书失败保留独立原因码。
- `device_authorization.go`：设备码申请、按 interval/slow_down 轮询、取消和授权回执校验。申请时按发现结果兼容旧上报 scope。回执核对身份，scope 仅作可选记录。复用 Session 保存和撤销，不创建安装身份或发布隧道。
- `device_authorization_test.go`：真实 HTTP 覆盖设备码流程、轮询间隔、新版固定回执、缺省 scope、旧上报 scope、授权归属、失败清理和跨源/超长响应拒绝。
- `credentials.go`：AES-GCM 凭据封装与原子文件读写；包外读取复用短锁，保留 clientId/deviceGrant，旧文件默认 Desktop。
- `discovery.go`：共享 OAuth 端点解析及 client 归属字段；完整读取不超过 64 KiB 的单份 JSON，正文中断按传输失败重试且不缓存回退端点。登录权限包含云电脑 environment:read/manage，取本版与服务端声明的交集，直接 404 或有效文档未声明权限时兼容默认授权。网络、408、429 和 5xx 最多尝试三次，遵守不超过五秒的 Retry-After，超限或整数溢出则报错；错误响应、跳转后的 404 和无效声明不降级，同源跳转返回有效文档仍可登录。续期与撤销保留约定端点回退。每次发现请求都记录耗时，包括请求中断时。日志记录状态、原因、传输失败类别与原文、目标类型、解析器、响应内容类型与长度、正文前 100 个字符、服务端声明的无效字段值；类别经 netdiag 归一，正文预览只取开头，凭据不记录。证书失败不重试，返回 certificate_untrusted。
- `netdiag.go`：把登录传输失败归成固定类别（DNS、拒绝连接、不可达、沙箱拒绝、代理、超时等），并给出原文摘要、响应元数据、正文前 100 个字符、目标类型与解析器；DNS 失败还附上解析器配置与宿主地址兜底状态（`override=`），区分「设备解析不了」与「兜底没生效」。类别是枚举便于筛查，原文与正文预览保留被拒地址、内核原因与服务端实际返回，不含凭据。
- `netdiag_test.go`：验证错误链归类、原文摘要保留被拒地址、响应元数据与声明值可读、正文预览取前 100 字符且单行、不含凭据。
- `discovery_test.go`：真实 HTTP 验证错误发现不发起授权或改写凭据、暂时故障与正文中断恢复、完整 JSON 与大小边界、重试上限、Retry-After 溢出、取消及请求中断耗时；已有凭据继续刷新与撤销，正文中断后重新发现自定义端点，不永久缓存回退地址。
- `oauth.go`：按实际 client 兑换、刷新和撤销 token；独立凭据不跨源或跟随重定向；登录兑换仅记录返回 scope 的状态与已知 Desktop 权限，不记录凭据。证书校验失败返回 certificate_untrusted。
- `oauth_test.go`：真实 HTTP 验证权限发现、授权参数、PKCE 兑换、旧服务兼容、申请与授予权限日志脱敏及刷新不扩大权限。
- `identity_lock_test.go`：凭据锁回归；验证登录、续期和退出不会覆盖并发写入。
- `identity_stub_test.go`：控制面 HTTP 替身；验证文件重读、凭据归属、续期中的登录竞争和并发调用共享续期错误；取消发起者或等待者不影响其他调用方，取消后继续的续期不能恢复已退出账号；401 恢复不会因并发读取的旧缓存而跳过续期。
- `identity_test.go`：验证凭据保留用户、跨服务器隔离与运行时采用登录写入的凭据。
- `login.go`：PKCE 回环授权及两种授权共用的 Session 提交；发现失败不打开浏览器或改写凭据；取锁失败或 client 不同拒绝保存，独立授权族更换不继承旧网关密钥。
- `login_page.go`：十语回调 HTML；阿拉伯语从右到左，原始错误原因独立显示并转义，中文里产品叫「百智办公」，浏览器弹窗里的应用名不写死；只接受现代版和兼容版各自的安装／开发固定打开地址，清除地址栏授权参数。
- `login_page_text.go`：按桌面语言提供授权完成、返回应用和登录失败文案；未知标签回退简中。
- `login_page_test.go`：验证四种固定页面入口、错误转义和 state 校验；拒绝未知返回地址。
- `login_test.go`：验证 PKCE 向量、显式 scope 与旧服务端授权地址，以及随机 state 格式。

OAuth 授权码只经回环回调交换。
设备码授权使用 monkeyai-runtime；展示回调只返回用户短码和验证地址，兑换码与 token 不出包。
--state-dir 命令由 cmd 编排，安装身份和文件密钥来源由 installation 提供。
identity 不选择执行目录、不启动服务、不导入 Desktop 数据。
monkeyai://open 只唤起安装版窗口。
monkeyai-dev://open 只唤起开发版窗口。
monkeyai-legacy://open 只唤起兼容安装版。
monkeyai-legacy-dev://open 只唤起兼容开发版。
四种链接都不携带授权数据。
页面的“授权完成”不代表凭据已保存。
宿主接收用户信息，不能接收 OAuth token。
Session.Save 保存成功后，调用方才能确认登录完成。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
