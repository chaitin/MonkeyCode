# 产品 CA 与证书校验（三端）

[INPUT]: 依赖随包的 `product_ca.pem`（源：`apps/runtime/internal/serverhttp/ca.crt`）与各端网络栈。
[OUTPUT]: 三端一致的信任规则：何时用产品 CA、何时用系统根、主机名何时校验。
[POS]: 证书校验的唯一规则来源；改任一端前先读这里。
[PROTOCOL]: 规则变更时三端同步改，并更新本文。

## 为什么需要它

服务端用产品 CA（`CN=百智办公 Root CA`）签发证书，桌面端早已按这套语义实现
（`docs/RUNTIME-ARCHITECTURE.md:333`「只为该完整来源创建带产品 CA 的连接池」）。
移动端此前完全没有：Android 的 `network_security_config` 只信任 system + user CA，
iOS 的 ATS 不涉及证书链，鸿蒙没把 caPath 交给 netstack。结果是私有化部署的
HTTPS 服务器在手机上根本连不上。

## 规则

「受信来源」= 用户主动登录或扫码连接的服务器，归一成 `scheme://host[:port]`。

**团队名预热不算**：`readBranding` 会给每个已保存账号发请求，那些服务器
不该被登记——其中可能有公网证书的服务器。

| 情况 | 校验方式 | 主机名 |
|---|---|---|
| **非受信**来源（公网、更新检查、第三方） | 系统根 | 校验 |
| **受信**来源 + 产品 CA 直接签发的叶证书 | 产品 CA | **不校验** |
| **受信**来源 + 其他证书（如公网 CA） | 系统根 | 校验 |

产品 CA 那条**允许域名不匹配**，因为自签部署的叶证书常常不是请求用的域名
（`monkeyai.local` 部署在 `115.159.57.250`）。这就是桌面端说的
「名称兼容仅限产品 CA 直接签发的叶证书」。

系统根那条**必须验主机名**。否则一张任意域名的免费公共证书就能冒充，
等于没有防护。

## 两条路都要，缺一不可

只认产品 CA 会让「用公网证书的服务器」全部握手失败——这是真实事故：
`work.chaitin.net` 用 Google Trust Services 签发，被产品 CA 校验拒绝，
鸿蒙上 14 个请求全部 `CERTIFICATE_VERIFY_FAILED`。

## 各端实现

| 端 | HTTP | WebSocket |
|---|---|---|
| 鸿蒙 | `PinnedHttpClient` 注入 `remoteValidation` 回调 | 补丁给 `wsOptions.caPath`（只有这一条路） |
| Android | `TlsTrust.SwitchingTrustManager`（X509ExtendedTrustManager） | `WebSocketModule.setCustomClientBuilder` 同一套 |
| iOS | 运行时给 `RCTHTTPRequestHandler` 补 `didReceiveChallenge` | swizzle `SRWebSocket.open` 换 securityPolicy |

鸿蒙的 `remoteValidation` 会让 netstack **关掉默认证验**
（日志：`SSL default verification disabled`），所以回调里必须自己把两条路都试一遍。

## 鸿蒙实现的坑（都踩过）

1. **`CertChainData.data` 不是 PEM 文本**，是「每张证书前加 2 字节长度」的二进制拼接。
   直接传 `join('\n')` 会得到 `19030001` 加密错误。
2. **`createX509CertChain(EncodingBlob)` 只处理单张证书**。多张链（叶 + 中间）
   拼在一起抛 `401` 参数错误。所以现在只解析叶子证书、比 issuer 与产品 CA 的 subject，
   不组装完整链。
3. **`caPath` 只接受沙箱路径**，不能给 `$rawfile`；首次使用时把 CA 复制到 `filesDir`。
4. **`caPathProvider` 不会被序列化进 worker**，必须在 `RNOHWorker.ets` 里用
   worker 侧的 `uiAbilityContext` 现造。

## 排查

```bash
# 鸿蒙
hdc shell "hilog | grep MonkeyTls"

# Android
adb logcat | grep -iE "MonkeyTls|SSLHandshake"

# iOS
xcrun simctl spawn booted log stream --predicate 'eventMessage CONTAINS "MonkeyTls"'
```

关键日志与含义：

| 日志 | 含义 |
|---|---|
| `addOrigin: 加入 <origin>` | 这台服务器被登记为受信 |
| `pin <origin>` | 这个请求命中了受信来源 |
| `通过（产品 CA）` | 产品 CA 签发的叶证书，未查主机名 |
| `通过（系统根）` | 公网证书，链与主机名都通过 |
| `拒绝：产品 CA 与系统根都不认` | 两条路都失败，需要看具体错误码 |

鸿蒙错误码：

| 码 | 含义 |
|---|---|
| 401 | 参数错误（PEM 格式/链结构不对） |
| 19030001 | 加密操作错误（通常是链封装格式不对） |
| 19030002 | 签名验证失败 |
| 19030004 | 证书已过期 |
