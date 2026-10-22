# apps/runtime/internal/identity/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `identity.go`：协调 OAuth 凭据与网关密钥的生命周期；文件锁保护并发刷新、重新登录与退出，服务器和用户限定凭据归属。续期暂时失败保留凭据并返回错误，并发调用共享结果与错误；取消只结束调用方自己的等待，共享续期仍在 HTTP 超时限制内完成并保存凭据；只有缺少凭据或授权失效才返回空 token，已被 401 拒绝的旧 token 不再兜底。
- `credentials.go`：AES-GCM 凭据封装与原子文件读写；加解密格式保持兼容，调用方负责锁和账号校验。
- `oauth.go`：同源 OAuth 端点发现、token 兑换、刷新和撤销；登录 scope 取 Desktop 所需权限与服务端声明的交集，旧服务端保留默认授权。
- `oauth_test.go`：真实 HTTP 验证权限发现、授权参数、PKCE 兑换、旧服务兼容及刷新不扩大权限。
- `identity_lock_test.go`：凭据锁回归；验证登录、续期和退出不会覆盖并发写入。
- `identity_stub_test.go`：控制面 HTTP 替身；验证文件重读、凭据归属、续期中的登录竞争和并发调用共享续期错误；取消发起者或等待者不影响其他调用方，取消后继续的续期不能恢复已退出账号；401 恢复不会因并发读取的旧缓存而跳过续期。
- `identity_test.go`：验证凭据保留用户、跨服务器隔离与运行时采用登录写入的凭据。
- `login.go`：PKCE 回环授权显式携带发现所得 scope；宿主先取得用户，再指定 profile 和数据密钥保存 Session。
- `login_page.go`：中英文回调 HTML，中文里产品叫「百智办公」，浏览器弹窗里的应用名不写死；只接受现代版和兼容版各自的安装／开发固定打开地址，清除地址栏授权参数。
- `login_page_test.go`：验证四种固定页面入口、错误转义和 state 校验；拒绝未知返回地址。
- `login_test.go`：验证 PKCE 向量、显式 scope 与旧服务端授权地址，以及随机 state 格式。

OAuth 授权码只经回环回调交换。
monkeyai://open 只唤起安装版窗口。
monkeyai-dev://open 只唤起开发版窗口。
monkeyai-legacy://open 只唤起兼容安装版。
monkeyai-legacy-dev://open 只唤起兼容开发版。
四种链接都不携带授权数据。
页面的“授权完成”不代表凭据已保存。
宿主接收用户信息，不能接收 OAuth token。
Session.Save 保存成功后，调用方才能确认登录完成。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
