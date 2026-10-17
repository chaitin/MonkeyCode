# apps/runtime/internal/identity/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `identity.go`：OAuth 凭据与网关密钥的加密存储、续期和撤销；文件锁协调多个进程，服务器和用户限定凭据归属。
- `identity_lock_test.go`：凭据锁回归；验证登录、续期和退出不会覆盖并发写入。
- `identity_stub_test.go`：控制面 HTTP 替身；验证文件重读、凭据归属和续期中的登录竞争。
- `identity_test.go`：验证凭据保留用户、跨服务器隔离与运行时采用登录写入的凭据。
- `login.go`：PKCE 回环授权与 Session 保存；宿主先取得用户，再指定 profile 和数据密钥。
- `login_page.go`：中英文回调 HTML，中文里产品叫「百智办公」，浏览器弹窗里的应用名不写死；只接受现代版和兼容版各自的安装／开发固定打开地址，清除地址栏授权参数。
- `login_page_test.go`：验证四种固定页面入口、错误转义和 state 校验；拒绝未知返回地址。
- `login_test.go`：验证 PKCE 向量、授权地址和随机 state 格式。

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
