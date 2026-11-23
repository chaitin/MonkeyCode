# 十、客户端资源包：构建、导入、分发与验签

> 依赖 [02](02-PROFILE-CONTRACT.md) 的 `brand.json`（尤其 `update.url`）与 [06](06-BUILD-PIPELINE.md)、[07](07-CI-WORKFLOW-DISPATCH.md) 的产物落点。
> 涉及仓库：`monkeyai-applink`（构建侧与客户端）、`mcai-monorepo/mcai-gh/monkeyai`（服务端）。
> 上游参考：`monkeyai-respub` 的整包格式（`docs/export-package-format.md`）与服务端 `internal/resourceimport` 的分区模型。

## 10.1 结论

安装包打完之后，**用一个新的资源包分区 `client` 把它装进去**；服务端把它当成一种「可导入、可撤回、可分发」的资源。
客户端仍然用 `brand.json` 的 `update.url` 找源，但**先取一份由打包流水线私钥签名的信封**，验签通过后才相信里面的哈希，再去下安装包。

```text
客户 profile → 各端安装包 → client-release 打包（逐 feed 签名） → 资源包 zip → 服务端导入（验签+校验）
                                                                        ↓
                        客户端 ← 验签信封 ← GET /api/v1/updates/<brand>/… ← 服务端分发
```

| 环节 | 谁负责 | 产物/接口 |
|---|---|---|
| 构建 | `scripts/client-release.mjs` | `dist/client/<brand>/<version>/monkeyai-client-<brand>-<version>.zip` |
| 导入 | 服务端 `clientrelease` 分区 | `POST /api/admin/v1/resource-imports/preview` → `/resource-imports`（复用现有分块上传） |
| 存储 | 对象存储内容寻址 + PG 三张表 | `client/sha256/<hex>`、`client_releases`、`client_release_feeds`、`client_release_files` |
| 分发 | 服务端只读路由 | `/api/v1/updates/{brand}/…`（公开、可 Range、可 CDN） |
| 验签 | 两端客户端 | ES256 公开钥**构建期内联**，`brand` / 版本 / feed 字节哈希三重绑定 |

**核心取舍：服务端不持有签名私钥，也永远不签发。** 它只能存、只能拒绝、只能撤回。
这样即使客户自己运维的实例被完全接管，攻击者最多让客户端收不到更新，无法推一个恶意版本进去。

## 10.2 为什么不能直接沿用现在的更新目录

两端都已经能从任意 HTTPS 目录取更新，但完整性凭证与内容同源：

| 端 | 现状的完整性凭证 | 位置 |
|---|---|---|
| 桌面 | `latest*.yml` 里的 `sha512`，由 `GenericProvider` 解析（`providers/Provider.js:124` `resolveFiles`）；Windows 另核对 `publisherName`（`electron-builder.yml:149-158`） | 与内容同一个目录、同一份文档 |
| 手机 | `release-<platform>.json` 里的 `sha256`，由原生模块核对摘要、包名、版本码（`AppUpdateModule.kt:200-219`） | 同上 |
| Linux | 无 | AppImage 没有平台签名 |

问题不在算法，而在**信任锚**：源被换掉时，`sha256` 会跟着换成新包的哈希，校验必然通过。
桌面还有 Authenticode / Team ID 兜底（换包装不上），**Linux 与「Android 当前关闭了签名兼容校验」这两条等于裸奔**
（`AppUpdateModule.kt:42` 的 `VERIFY_SIGNATURE_COMPATIBILITY = false`，注释写明部分 ROM 读不到归档包 signers）。

所以这一版要做的不是「加一个哈希」，而是把**凭证与内容分离**：哈希写在客户端内嵌公钥能验证的签名信封里。

### 用大白话再说一遍

**我们担心的事**：客户自己运维的服务器可能被别人接管（或者本来就有人想搞事）。这时他能替换客户端会去下载的**任何**文件。

**现在的做法为什么不管用**：客户端下载 `latest.yml`，里面写着「安装包的哈希是 abc123」。客户端下完安装包自己算一遍，确实是 abc123，就装了。

问题在于 `latest.yml` 和安装包**放在一起**。能换安装包的人，也能顺手把 `latest.yml` 里那个哈希改掉。于是「对得上」这件事毫无意义——它对的是一个**假的基准**。

打个比方：快递箱上贴张纸，写着「毛重 3 公斤」。到了站再称一遍，也是 3 公斤，你就签收了。可这张纸是发货人自己写的——他把货换成砖头的同时把纸上的数字改成砖头的重量，你照样对得上。

**我们要的**：一张**只有我们才盖得出章**的运单。箱子谁都能换，章换不了。

**具体怎么做**：多放一个文件 `trust.json`（就是「签名信封」）。它里面只有两样东西：

- 一段文字（叫 payload），写着「这个版本的 `latest.yml` 应该是 512 字节、哈希 xyz789」
- 这段文字的**签名**，用只有 CI 拿得到的私钥算出来的

**为什么签名伪造不了**：签名的数学性质决定，**只有私钥持有者能生成「用对应公钥能验过」的签名**。私钥只在 CI 里，客户运维拿不到，所以他可以随便改文件，但造不出一份能让客户端认的 `trust.json`。

**公钥为什么可以明文内置在客户端里**：公钥只能用来**验**，不能用来**签**。
就像验钞机人人可以买，但印钞模板只有央行有——你把验钞机送给别人，不会让他获得印钞能力。所以公钥内联在安装包里、甚至公开贴在仓库里，都不影响安全。

**客户端实际做的六步**：

```text
① 下载 trust.json
② 用内置公钥验证签名  ← 回答「这份清单真的是我们写的吗」
③ 从清单里读出「latest.yml 应该是 512 字节、哈希 xyz789」
④ 下载 latest.yml，算哈希 ← 对上了，说明它没被改
⑤ 从 latest.yml 里读出「安装包应该是 200 MB、哈希 abc123」
⑥ 下载安装包，算哈希   ← 对上了，说明它没被换
```

三次比对（签名 → 文档 → 产物）全部通过才装。任何一步对不上就停下来，报「更新来源不可信」。

**为什么中间要多验一次 `latest.yml`**：因为真正解析「安装包在哪」的是 `electron-updater` 与手机原生代码，它们读的就是 `latest.yml`。
签名清单里当然可以直接写「安装包哈希」，但那等于把现有的下载与解析逻辑全部重写一遍。现在的分工是：**清单只负责证明「这份 `latest.yml` 是我们的」，剩下的事照旧交给现有代码**。改动小，出错面也小。

**被接管之后攻击者还能做什么**：

| 想干的事 | 能不能 | 结果 |
|---|---|---|
| 让客户端下不到更新 | 能 | 用户停在旧版本。这是可接受的降级，不是安全事故 |
| 推一个自制的新版本 | **不能** | 签不出信封，客户端拒绝 |
| 重放一个旧的签名版本 | 只能针对没装过新版的设备 | 见过的设备会记住「已接受过的最高版本」，拒绝倒退 |
| 把 A 客户的签名喂给 B 客户的设备 | **不能** | 清单里绑了品牌名，对不上就拒 |

**最后一句总结**：整个过程里，服务端只是「仓库」，负责存和发；**信任来自 CI 的私钥，客户端用内置公钥自行判断**。所以哪怕仓库被人完全接管，他也只能让更新停摆，不能让任何一个客户端装上不是我们发的包。

### 两个常被追问的细节

**「签名」和「哈希」到底差在哪？** 哈希是「算出来的」，谁都能算，所以谁都能给出一份自洽的哈希；签名是「算不出来的」，必须用私钥。哈希只能证明「没坏」，签名才能证明「谁发的」。

**为什么不直接对安装包签名？** 能，但那样每加一个平台都要重做大文件签名，且 `electron-updater` 的差分下载（blockmap）会全部失效。现在把签名放在「几百字节的清单」上，安装包照旧交给现有下载器，代价只有一次小文件请求。

## 10.3 信任模型

### 三个互不替代的信任根

| # | 根 | 防什么 | 谁持有 | 失效后果 |
|---|---|---|---|---|
| R1 | **ES256 签名信封**（流水线私钥） | 源被篡改/被接管、跨品牌替换、跨 feed 替换、降级重放 | 只有 CI | 必须发新客户端换钥 |
| R2 | **平台代码签名**（Authenticode / Team ID / APK 证书） | 装上一个非我们/非客户签发的可执行文件 | 公司或客户签名流程 | 平台层拒绝覆盖安装 |
| R3 | **内容寻址**（sha256 + `CHECKSUMS.sha256`） | 传输损坏、包内文件缺失 | 打包器 | 解压即失败，不进入存储 |

R1 是这一版新增的，也是唯一能覆盖 Linux 与「Android 签名校验暂关」两处缺口的。R2 不取消：
`verifyUpdateCodeSignature: true` 与 macOS Team ID 核对继续生效，R1 只是**前置门禁**，不是替代品。

### 六条必须写死的规则

1. **公钥内联，不从网络取。** 客户端在构建期拿到 `{keyId: base64(SPKI DER)}` 映射（源文件 `oem/keys/*.pub` 是 PEM，构建期转 DER 后内联；仓库内公开、无秘密），
   运行期只用来验签。任何「响应里带公钥」的设计都等于没有签名。
2. **一个 feed 一个信封。** 信封只覆盖它自己那份 feed 文档（桌面一个 `{os}/{arch}`，手机一个平台）。
   不是「一个包一个信封」——否则只出 Windows 的包会把 Android 的信封顶掉，反向也是。
3. **签名覆盖 `brand`。** 三个品牌共用一把流水线密钥，所以 payload 必须带 `brand`，客户端断言它等于自己内嵌的 `id`。
   否则拿 A 客户的签名去喂 B 客户的设备（同密钥，签名合法）。
4. **三段哈希都要对上。** 先验信封，再要求 feed 文档字节哈希等于信封里记的，再要求下载产物哈希等于 feed 与信封里记的。
   缺任何一段，攻击者都能在「已验证」和「已下载」之间做手脚。
5. **不降级。** 客户端只接受 `version_code > 已安装版本`；同时把「已接受过的最大 `(version_code, issued_at)`」落盘，
   拒绝更旧的信封。前者挡住「让用户回退到有漏洞的旧版」，后者挡住「被接管的源反复重放旧信封」。
6. **信封有有效期。** `not_after = issued_at + 400 天`。过期即拒绝。这不是防密钥泄露（那要轮换），
   而是让一个被塞进来的旧签名包在时间上自然失效。

### 明确不做

| 不做 | 理由 |
|---|---|
| 服务端签发信封 | 服务端一旦能签，客户实例的运维就能推任意版本，R1 的存在理由就没了 |
| 只靠 TLS | 客户的源可能是自签证书、可能被内网 DNS 劫持；TLS 是传输保护，不是发布者认证 |
| 签差分包 | blockmap 差分最终仍落到完整包校验；本期只签全量产物 |
| 强制升级 / 远程卸载 | 本轮只解决「拿到可信的新版本」，不解决策略 |

### 10.3.1 这个机制挡不住什么

先划边界：它保护的是**「已安装的客户端如何拿到下一个版本」**，不是「这个包本身是谁给的」。五类挡不住的情形，前两类是必须现在就补的设计缺陷。

| # | 挡不住 | 后果 | 现状 |
|---|---|---|---|
| 1 | **初次安装** | 用户第一次装上的那个包，验签代码还没跑起来，什么都没验 | **无解**。第一道防线只能是分发渠道 + 平台签名，见下 |
| 2 | **整条 feed 被删** | 攻击者把 `win/x64/` 整个目录（信封+feed+产物）删掉，包内依然自洽 | **设计缺陷**，已补：信封里写 `release.feeds` 全集，见 [§10.4](#104-资源包结构) |
| 3 | **blockmap 被换** | 差分下载失败或反复重试 | 未绑定。但最终产物仍要过 sha512，影响限于带宽与可用性，不会装上坏包 |
| 4 | **旧信封重放给全新设备** | 从没检查过更新的设备，可能被推到「旧但真实」的版本 | 只能收窄窗口：`not_after`（400 天）+ 版本号单调 |
| 5 | **用户手动侧载** | 用户自己从别处下 APK 装上 | 无解，与更新机制无关 |

#### 关于第 1 条：初次安装真的防不了

这是**引导（bootstrap）问题**，不是实现缺陷。客户端要验签，前提是它已经在运行；而「它怎么被装上来」发生在它运行之前，那个过程的任何保护都轮不到它参与。

第一次装的那个包，可信度只来自三处：

| 来源 | 强度 | 说明 |
|---|---|---|
| 你从哪拿到的 | 取决于渠道 | 客户内网、专属下载页、或邮件附件——这是唯一实质性的防线 |
| Android 的 APK 签名 | 弱 | 系统只校验「这个 APK 被某个证书签过」，**不校验是不是我们的证书**。任何人的自签名包都能装 |
| Windows Authenticode | 中 | 只在 SmartScreen 与已安装版本的升级路径上起作用；首次安装时用户仍可能点「仍要运行」 |

所以首包必须靠**交付规范**兜底，且这件事不该假装能自动化：

- 首包走客户内网或专属下载页，不放公网匿名目录；
- 同时给客户一份首包的 SHA256，让他们自己比对（`sha256sum` 一行命令）；
- iOS / 鸿蒙首包走 App Store / 应用市场，由平台审核与签名保证。

> 换句话说：**这个机制把「更新」这条路封死了，但「第一次安装」这条路只能靠人和渠道**。任何声称能同时解决两者的方案，都要么在骗人，要么在客户端之外又加了一个信任根（例如首包自带一个硬件绑定的凭证）。

#### 关于第 2 条：为什么「删掉一整个平台」以前是静默的

信封只承诺「我这个 feed 里有什么」，没有承诺「本版本一共有几个 feed」。所以：

```text
原始包：android/ win/x64/ linux/x64/ mac/arm64/     ← 四个 feed，四个信封，四个 trust.json
篡改后：android/ win/x64/ linux/x64/                ← 删掉 mac 整个目录
```

篡改后的包**内部完全自洽**：CHECKSUMS 重算一遍就对了（它本身不签名），四个信封变成三个，`envelopes` 头也跟着写三个。服务端看不出少了一个平台。

影响是「mac 用户永远收不到这个版本的更新」，而且没有任何告警——这是最难发现的一类攻击：**它不制造错误，只制造沉默**。

补救只需要 payload 里多一个数组：`release.feeds` 写全四个。删掉任何一个目录，剩下的信封都会「承诺了四个、实际只有三个」，导入时直接失败。

⚠️ 客户端**看不到**这个校验结果——它只请求自己那个 feed，无从感知别的平台是否存在。所以这条只能在**导入时**（服务端诚实的前提下）拦住供应链传输中的篡改；服务端本身被接管时它拦不住，但那时客户端对**自己那个 feed** 的验签仍然有效。

## 10.4 资源包结构

### 目录

沿用 respub 整包的根三件套，新增一个 `client/` 分区。**分区之间互不依赖**，一个包可以只有 `client`。

```text
monkeyai-client-<brand>-<version>.zip
├── release.json                      # 整包元信息（publisher / version / manifest_sha256 / counts）
├── manifest.json                     # 增加 client_resources 头
├── CHECKSUMS.sha256                  # 覆盖除自身外全部文件（按路径排序、两空格分隔，与 design 分区同规则）
├── client/
│   └── <brand>/
│       ├── android/                      # 手机只有一个平台，独立成目录
│       │   ├── trust.json                # 信封：绑定 feed 与 APK
│       │   ├── release-android.json      # feed（形状 == 现有 release-android.json）
│       │   └── MonkeyAI-<version>-android-arm64.apk
│       ├── win/x64/
│       │   ├── trust.json                # 信封：绑定 feed 与 exe
│       │   ├── latest.yml
│       │   ├── MonkeyAI-<version>-win-x64.exe
│       │   └── MonkeyAI-<version>-win-x64.exe.blockmap
│       ├── win7/x64/{trust.json, latest.yml, *.exe, *.blockmap}
│       ├── linux/x64/{trust.json, latest-linux.yml, *.AppImage, *.blockmap}
│       ├── linux/arm64/{trust.json, latest-linux-arm64.yml, …}
│       └── mac/arm64/{trust.json, latest-mac.yml, *.zip, *.blockmap}
└── agent/ design/ knowledge/         # 可选，本包不写
```

四条硬规则：

1. **`client/<brand>/` 下的相对路径就是分发 URL 的相对路径。** 服务端不做任何重映射，
   导入时把 `client/<brand>/` 之后的部分直接写进 `client_release_files.path`。
2. **一个 feed 一个目录，feed 与它引用的产物同处该目录。**
   桌面是 `{os}/{arch}/`（`GenericProvider` 把索引里的相对 URL 拼到 feed 目录后），手机是 `android/`。
   两种模式下 feed 里引用的产物路径都**相对 feed 所在目录**，与 `electron-updater` 的既有语义一致。
   这条让 `update.url` 的语义**完全不变**——仍是「不含平台段的上传根」，与 `MONKEYAI_UPDATE_BASE_URL` 一致（`package-config.mjs:80-89`）。
3. **信封与它覆盖的 feed 同目录，一律叫 `trust.json`。**
   既然每个 feed 都有自己的目录，就不再需要 `trust-<platform>.json` 这种后缀命名。
   客户端只需在当前 feed 目录里取一次，不需要知道「品牌根」在哪。
4. **只装 Android 与桌面包；iOS 与鸿蒙不进资源包。**
   这两端没有应用内安装产物，更新靠 App Store / 应用市场。
   因此 OEM 的 iOS / 鸿蒙构建**不要注入 `APP_RELEASE_URL`**——注入了只会让设备去请求一个不存在的
   `android/` 之外的文件，检查更新 404。具体见 [04 §4.5](04-MOBILE-INJECTION.md)。
   同理，「一个包只能有一个版本、一个品牌」仍然成立，但包里可以只有本次 CI 真打出来的那几个平台。

### `manifest.json` 的分区头

与 `agent_resources` / `design_resources` / `knowledge_resources` 同构，只放**身份与信封指纹**；文件表以信封 payload 为准：

```jsonc
{
  "release_id": "6321da1e-bf59-41a1-9ae9-da60997dd67e",
  "version": 1,
  "manifest_sha256": "sha256:…",
  "client_resources": {
    "schema_version": 1,
    "brand": "chaitin-tavern",
    "version": "26.1123.1",
    "version_code": 26112301,
    "envelopes": [
      { "feed": "win/x64", "file": "win/x64/trust.json", "key_id": "client-release-v1", "payload_sha256": "sha256:…" },
      { "feed": "android", "file": "android/trust.json", "key_id": "client-release-v1", "payload_sha256": "sha256:…" }
    ]
  }
}
```

导入端要断言：每个信封的 `payload_sha256` 等于该文件解码后的 payload 哈希；`brand` / `version` / `version_code` 与各载荷一致；
`envelopes` 覆盖 `client/` 下**全部** `trust*.json` 且数量相等。

### 信封（统一叫 `trust.json`，放在它覆盖的 feed 目录里）

**信封形状**照 `scripts/runtime-release.mjs:44-50` 与 `apps/desktop/src/main/runtime-installer-release.ts:65-85` 那套已验证的写法，
但**算法换成 ES256**（原因见 §10.8「验签依赖」）——形状可复用，算法不可复用，别直接套 `signRuntimeRelease()`。
**payload 是 base64 的原始字节，不是「再序列化一次的对象」**，两端因此不需要对 JSON 规范化达成一致。

```jsonc
{
  "schema": 1,
  "alg": "es256",
  "key_id": "client-release-v1",
  "payload": "<base64(payloadJSON)>",
  "signature": "<base64(64 字节 r||s，P1363)>"
}
```

payload（每个 feed 一份，**只覆盖自己**）：

```jsonc
{
  "schema": 1,
  "brand": "chaitin-tavern",
  "feed": "win/x64",
  "version": "26.1123.1",
  "version_code": 26112301,
  "issued_at": "2026-11-23T06:20:00Z",
  "not_after": "2027-12-28T06:20:00Z",
  "build": { "workflow": "build.yml", "run_id": "123456789", "commit": "096c4537", "builder": "github-actions" },
  "document": { "file": "win/x64/latest.yml", "sha256": "…", "size": 812 },
  "artifacts": [
    { "name": "MonkeyAI-26.1123.1-win-x64.exe", "sha256": "…", "sha512": "…", "size": 155000000,
      "signature": { "publisher": "北京长亭未来科技有限公司" } }
  ]
}
```

手机 feed 把 `feed` 换成 `android`、`document.file` 换成 `android/release-android.json`，产物带安装包身份：

```jsonc
{ "name": "MonkeyAI-26.1123.1-android-arm64.apk",
  "sha256": "…", "size": 98000000, "version_code": 26112301,
  "signature": { "application_id": "com.chaitin.monkeyai", "cert_sha256": "…" } }
```

**每个信封还要写全「本版本应该有哪些 feed」**，这是为了堵一个真实缺口（见 [§10.3.1](#1031-这个机制挡不住什么) 第 2 条）：

```jsonc
"release": { "feeds": ["android", "win/x64", "linux/x64", "mac/arm64"] }
```

删掉任意一个 feed 目录（信封 + feed + 产物一起删）后，剩下的信封仍自称「本版本有四个 feed」，
服务端导入时发现包里只有三个，直接拒绝。没有这个字段，删掉一整个平台是**完全静默**的。

iOS 与鸿蒙**不进资源包**，所以包里没有它们的 feed 与信封。这两端的更新走 App Store 与应用市场，
安全性由平台签名保证，与本机制无关（这也是为什么本包只需要 Android 一份手机 feed）。

| 字段 | 客户端拿它干什么 |
|---|---|
| `brand` | 与内嵌 `__MONKEYAI_OEM__.id` 比对，挡跨品牌替换 |
| `feed` | 与「我请求的是哪个 feed」比对，挡把 mac 信封喂给 win |
| `version_code` | 与 feed 里的 `latest.versionCode` 比对；同时用于排序与防降级 |
| `issued_at` / `not_after` | 有效期与反重放窗口 |
| `document.sha256/size` | 绑定 feed 文档字节；换了 feed 必须重签 |
| `artifacts[*].sha256/sha512/size` | 绑定安装包；与 feed 文档里写的哈希互校 |
| `artifacts[*].signature.*` | 与「已安装版本」的签名身份比对（R2 的旁证，Linux 除外） |
| `build` | 溯源：出问题能直接定位到哪次 CI、哪个 commit |

### 体积与上传

一个品牌一次性全平台通常 600 MB – 1.5 GB（Windows exe + mac zip + Linux 两架构）。现有上限正好够用：

| 约束 | 值 | 出处 |
|---|---|---|
| 单包 | 2 GiB | `internal/designcatalog/package.go:20` |
| 展开后 | 4 GiB | 同文件 `:21` |
| 分块 | 64 MiB/块、最多 32 块 | `internal/resourceimport/upload.go:29`、迁移 `000027` 的 `index BETWEEN 0 AND 31` |
| 单块请求体 | 64 MB | `admin/nginx/app.conf:116` |
| 分卷 | `.zip.001/.002`，按字节切 | `validateUpload`（`upload.go:56-83`） |

超过 2 GiB 就按字节切分卷，导入端按卷号连续拼接，不需要新协议。

## 10.5 构建侧

新增 `scripts/client-release.mjs`，在各端产物都出来之后运行。它**不重新打包任何东西**，只做四件事：收集、校验、签名、装包。

### 输入

| 输入 | 来源 |
|---|---|
| 品牌 | `MONKEYAI_OEM_PROFILE`（默认 `default`） |
| 版本 | `apps/desktop/package.json` 的 `version`（必须 `YY.MDD.N`，复用 `version-format.mjs`） |
| 桌面 feed | `apps/desktop/dist/updates/<os>/<arch>/`（`stageUpdateFeed` 已整理好，见 `update-feed.mjs:52-88`） |
| 手机产物 | `mobile/dist/updates/<platform>/<arch>/`（`mobile-artifacts.mjs` 产出） |

⚠️ 手机产物**只收 `android`**。`mobile/dist/updates/` 下即使有 `ios/`、`harmonyos/`，也不进包——
这两端走 App Store 与应用市场，装进资源包只会多一份永远用不上的体积。
| 更新日志 | `release-notes/<version>.md`、`release-notes/mobile/<version>.md` |
| 签名私钥 | `MONKEYAI_CLIENT_RELEASE_KEY`（PEM，CI Secret 或受保护环境的文件），**不入库、不进缓存、不打印** |
| 公钥登记 | `oem/keys/<keyId>.pub`（tracked），用于核对 keyId 与私钥配对 |

### 八个步骤

```text
1. 读 brand.json 与 oem/generated/<brand>/oem-manifest.json，确认 id 与素材摘要一致
2. 枚举 apps/desktop/dist/updates/*/*/ 与 mobile/dist/updates/*/*/，只接受白名单 (os, arch)
    （桌面：win | win7 | mac | linux；手机：**只有 android**）
3. 先验平台签名（R2），再把指纹写进信封：
     win/windows  → pe-file.mjs 读签名者 CN，必须等于 electron-builder.yml 的 publisherName
     mac          → codesign -dv 读 TeamIdentifier
     android      → aapt/apksigner 读证书 SHA-256（复用 mobile-release-info.mjs 的 inspectApk）
   验不过直接失败——「签了名的东西」必须是「我们发过的签名产物」
4. 手机 feed 用 platformRelease(archive, platform, updatedAt)（publish-mobile-release.mjs:307）生成；
   桌面 feed 原样复制：electron-builder 写的 latest*.yml 就是 sha512 的真源，不要重新生成
5. 逐 feed 算 document 与 artifacts 的 sha256/size，组 payload，JCS 规范化后取字节
6. ES256 签 payload 字节 → 该 feed 的信封；核对 keyId 与 oem/keys/<keyId>.pub 的 SPKI 一致
7. 写 release.json / manifest.json / CHECKSUMS.sha256（除自身外全覆盖、按路径排序）
   并给每个 payload 补 release.feeds 全集（防「整条 feed 被删」，见 §10.3.1）
8. 固定写入顺序与 mtime（SOURCE_DATE_EPOCH）打包 zip，保证同输入同字节，便于复现与差分
```

### 三个必须复用的函数

| 目的 | 复用 | 不要另写 |
|---|---|---|
| 手机 feed 形状 | `platformRelease()`（`publish-mobile-release.mjs:307-344`） | 自己拼 `{platform,updatedAt,latest,versions}`，会与线上漂移 |
| 签名 | 信封形状照 `runtime-release.mjs:44-50`，算法用 ES256：`sign("sha256", payload, { key, dsaEncoding: "ieee-p1363" })` | 换编码（DER）、换曲线、自己实现 ECDSA |
| 版本码 | `versionCodeOf()`（`version-format.mjs`） | 手写 `YY×10^6+…` |

### 自检与测试

`client-release.mjs --verify <zip>` 用**导入端同一套规则**回读自己产出的包（信封、哈希、feed 绑定、CHECKSUMS），
并进 `test:package`。这是 CI 上唯一能证明「包是可导入的」的办法，不能只靠一次线上导入。

关键负例（每个一条测试）：改一个字节的安装包、换 feed 文档、把 `brand` 改成别的品牌、把 `feed` 改成 `mac/arm64`、
把 `version_code` 调小、把 `not_after` 改到过去、删掉 `CHECKSUMS` 一行、往 `client/` 塞一个未登记文件、删掉其中一个信封。

## 10.6 服务端导入

### 分区注册（四处小改）

| # | 位置 | 改动 |
|---|---|---|
| 1 | `internal/designcatalog/inspect.go:24` `Inspect` | 新增 `Client SectionInfo`，读 `manifest.client_resources`，`Supported = schema_version == 1` |
| 2 | `internal/resourceimport/design.go:39` `selectSections` | 白名单加 `client`；存在该分区时必须显式选择（与 design/knowledge 一致） |
| 3 | 迁移 `000052_client_release_section.up.sql` | 放开 `resource_import_sections.section` 的 CHECK（照 `000046` 的写法）；重建 `resource_import_history`，让 `release_id` 的 `FILTER` 也含 `'client'` |
| 4 | `internal/app/app.go:309-310` 附近 | `resourceImports.WithClientCatalog(clientrelease.NewService(pool, storage, keys))`；分发路由在 `:430` 附近与 `runtimes.RegisterHost` 并列 |

新增包 `internal/clientrelease/`，接口形状照着 `DesignCatalog` / `KnowledgeCatalog`：

```go
type Plan struct {
    Brand, Version   string
    VersionCode      int64
    Envelopes        []Envelope   // feed, file, key_id, payload_sha256
    Files            []File       // path, platform, arch, role(trust|feed|artifact), sha256, size
    ActiveVersion    int64        // 该品牌当前最高 active version_code，供预览提示「这是降级」
    AlreadyImported  bool
}
func Parse(ctx context.Context, r io.ReaderAt, size int64, dir string) (*Package, error)
func (s *Service) Plan(ctx context.Context, p *Package) (Plan, error)
func (s *Service) Prepare(ctx context.Context, p *Package) error   // 上传内容寻址对象
func (s *Service) Apply(ctx context.Context, tx pgx.Tx, p *Package, actor, planDigest string) (Plan, error)
```

### 解析顺序（顺序本身就是防线）

```text
1. ZIP 安全：路径、软链、文件数、单文件与展开大小（复用 designcatalog SafePath 与上限）
2. 根清单：manifest.json 必须存在；client_resources 严格解码（DisallowUnknownFields，照 kb/importpackage.go:89 的写法）
3. 身份：brand 匹配 ^[a-z0-9][a-z0-9_-]*$ 且等于 client/ 下的目录名；version 匹配 YY.MDD.N 且 version_code 由它重算相等
4. 信封：schema/alg/key_id 白名单 → base64 严格解码（拒绝重编码不一致）→ ES256 验签
5. 载荷：严格解码；brand/version/version_code 与 manifest 头逐项相等；信封路径与 feed 必须自洽
   （win/x64/trust.json ↔ feed "win/x64"；android/trust.json ↔ feed "android"）
6. 文件绑定：document 与每个 artifact 都存在于包内且 size/sha256 相符；
   client/<brand>/ 下不存在「既不是信封、也不是某信封的 document 或 artifact」的文件（多余即失败）
7. feed 自洽：解析每个 feed 文档，其引用的产物必须与 payload.artifacts 一一对应（名字、size、sha256/sha512、versionCode）
8. manifest 头：envelopes 覆盖 client/ 下全部 trust.json、数量相等、payload_sha256 相符；
   且每个载荷里的 release.feeds 集合必须与 manifest 头列出的 feed 集合完全相等（防「整条 feed 被删」）
9. CHECKSUMS：覆盖除自身外全部文件且哈希一致
10. 时间：issued_at ≤ now+5min、now-400d ≤ issued_at、not_after > now、not_after ≤ issued_at+400d
```

第 9 步不能省。服务端的 **agent 分区并不校验 CHECKSUMS**（`package_test.go:39` 直接把内容写成 `unchecked file checksums`），
只有 design 分区逐文件核（`designcatalog/package.go:200-232`）。client 分区必须按 design 那一档做，
否则「压缩包被截断一半」这类事故会一路走到存储层。

### 校验清单与失败码

| 类别 | 检查 | 失败码 |
|---|---|---|
| 来源 | 受信 keyId、`alg=es256`、sig 64 字节（r||s）、payload 严格 base64 | `client_signature_invalid` |
| 内容 | 每个 document / artifact 的 size 与 sha256 相符、无多余文件、无缺失文件 | `client_package_mismatch` |
| 一致性 | manifest 头 == 各载荷；feed 文档 == payload.artifacts；信封路径 ↔ feed | `client_package_inconsistent` |
| 身份 | brand / version / version_code 合法且自洽 | `invalid_argument` |
| 时间 | 有效期窗口 | `client_release_expired` |
| 幂等 | `(brand, descriptor_digest)` 已存在 → `already_imported` | — |

`descriptor_digest` 取「全部信封的 `payload_sha256` 按 feed 排序后的哈希」，即本包的签名身份指纹。

### 存储

### 存储：文件到底落在哪

这是「导入之后东西去哪了」的直接回答。**两类东西分开放**：大文件进对象存储，元数据与已验签载荷进 PostgreSQL。

| 内容 | 落在哪 | 键 / 表 |
|---|---|---|
| APK / exe / zip / AppImage / blockmap | **对象存储** | `client/sha256/<64位hex>` |
| `trust.json` / feed 文档（`latest.yml`、`release-android.json`） | **对象存储**（原字节，分发时要逐字节返回） | `client/sha256/<64位hex>` |
| 信封 payload 的解析结果 | **PostgreSQL**，`client_release_feeds.payload`（jsonb） | 分发时无需再读对象存储 |
| 品牌根相对路径 → 对象键的映射 | **PostgreSQL**，`client_release_files` | `path` → `object_key` |
| 一次导入的元信息（版本、撤回状态、谁导入的） | **PostgreSQL**，`client_releases` | — |
| 上传过程中的分块 | **对象存储**，临时前缀 | `resource-import/uploads/<upload_id>/<index>` |

对象存储就是现有的那一个桶：`MONKEYAI_S3_BUCKET`（默认 `monkeyai-resources`），
与设计资源同一套 `PutImmutable` / `HeadImmutable` / `GetRange`（`internal/resource/immutable.go`），
只是前缀从 `design/sha256/` 换成 `client/sha256/`。**不新增存储依赖，也不新建桶。**

```text
monkeyai-resources (S3/MinIO)
├── design/sha256/<hex>          ← 已有的设计资源
├── resource-import/skills/<id>.zip   ← 已有的 agent 资源导入
├── resource-import/uploads/<uuid>/<n> ← 本次上传的分块（临时，导入后清理）
└── client/sha256/<hex>          ← 新增：客户端安装包、feed、信封
```

**为什么用内容寻址而不是按路径存**：

1. **去重**：同一个 `26.1123.1` 的 APK，重打一次包（只改了更新日志）哈希不变，不会重复占空间；多个品牌共用同一个基础包也同理。
2. **不可变**：键就是内容的哈希，天然保证「这个键下的字节永不改变」，与「安装包路径带版本号、永不覆盖」的语义一致。
3. **写入可幂等**：`PutImmutable` 带 `IfNoneMatch: *`，已存在就核对哈希后跳过，重复导入不会翻倍占用。

**路径映射为什么放数据库**：因为分发时是「按路径查」——客户端请求 `win/x64/latest.yml`，服务端要先知道这个路径对应哪个对象键、属于哪条 release、是否已撤回。
这一步放在 PG 里是一次索引查询；放在对象存储里就得先 list 再匹配，既慢又贵。

**上传分块会残留吗**：会短暂残留。导入成功或失败后清掉临时对象，`resource_import_uploads` 有 `expires_at`（24 小时）与 `cleaned_at` 字段兜底；
最终一致但不保证立即清理——这点与现有 agent/design 导入的清理策略相同，不额外引入新机制。

**内容寻址 + 三张表**，与设计资源同款（`resource/immutable.go:14-45` 的 `PutImmutable/HeadImmutable/GetRange`）：

```text
对象键：client/sha256/<hex>        // 安装包在版本/品牌间天然去重；信封与 feed 也走同一套
数据库：client_releases            // 一次导入一条；撤回改状态
        client_release_feeds       // 一个 release 每个 feed 一行，存已验签载荷
        client_release_files       // 品牌根相对路径 → 对象键（含 trust*.json）
```

```sql
CREATE TABLE client_releases (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    brand              text NOT NULL CHECK (brand ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
    version            text NOT NULL,
    version_code       bigint NOT NULL CHECK (version_code > 0),
    publisher          text NOT NULL,
    release_id         uuid NOT NULL,
    descriptor_digest  text NOT NULL CHECK (descriptor_digest ~ '^sha256:[0-9a-f]{64}$'),
    status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
    import_id          uuid,
    actor_user_id      uuid NOT NULL REFERENCES users(id),
    created_at         timestamptz NOT NULL DEFAULT now(),
    revoked_at         timestamptz,
    revoked_by         uuid REFERENCES users(id),
    UNIQUE (brand, descriptor_digest)
);
CREATE INDEX client_releases_pick ON client_releases (brand, version_code DESC) WHERE status = 'active';

CREATE TABLE client_release_feeds (
    release_id     uuid NOT NULL REFERENCES client_releases(id) ON DELETE CASCADE,
    feed           text NOT NULL,                 -- win/x64 | win7/x64 | mac/arm64 | linux/x64|arm64 | android（现阶段包里只有 android 与桌面）
    key_id         text NOT NULL,
    version_code   bigint NOT NULL CHECK (version_code > 0),
    issued_at      timestamptz NOT NULL,
    not_after      timestamptz NOT NULL,
    payload        jsonb NOT NULL,                -- 已验签的原文；分发时不必再取对象存储
    payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^sha256:[0-9a-f]{64}$'),
    PRIMARY KEY (release_id, feed),
    CHECK (not_after > issued_at)
);

CREATE TABLE client_release_files (
    release_id  uuid NOT NULL REFERENCES client_releases(id) ON DELETE CASCADE,
    path        text NOT NULL,                     -- 品牌根相对路径，如 win/x64/latest.yml
    feed        text NOT NULL DEFAULT '',          -- 所属 feed：win/x64 | android | ios …（产物行必填，便于同源解析）
    platform    text NOT NULL,                     -- win|win7|mac|linux|android|ios|harmonyos
    arch        text NOT NULL,                     -- x64|arm64；手机为所在 ABI
    role        text NOT NULL CHECK (role IN ('trust','feed','artifact')),
    mime        text NOT NULL,
    size        bigint NOT NULL CHECK (size > 0),
    sha256      text NOT NULL CHECK (sha256 ~ '^sha256:[0-9a-f]{64}$'),
    object_key  text NOT NULL,
    PRIMARY KEY (release_id, path)
);
CREATE INDEX client_release_files_path ON client_release_files (path);
CREATE INDEX client_release_files_feed ON client_release_files (release_id, feed);
CREATE INDEX client_release_files_object ON client_release_files (object_key);
```

`version_code` 落库而不是每次现算：分发排序要用它，而且它把「包里写 YY.MDD.N、versionCode 却对不上」变成一条普通约束失败，
而不是等用户手机上装不上才暴露。

### 幂等、撤回与降级

| 操作 | 语义 |
|---|---|
| 重复导入同一包 | `(brand, descriptor_digest)` 命中 → 返回既有记录，不新增、不改文件 |
| 撤回 | `status='revoked'`；该 release 的所有路径立刻 404（分发只查 active） |
| 撤回后的客户端 | 已安装版本不变；后续检查找不到更高版本 → 「已是最新」 |
| 同版本重出（平台集不同） | 两条 release 记录并存，各带自己的 feed 与路径，互不覆盖 |
| 低版本包导入 | **允许**（运维有权回滚），但预览标注「低于当前 active 版本，客户端不会降级安装」 |
| 部分平台包 | 只影响包里有的 feed；其它 feed 仍由更高/既有 release 提供 |

## 10.7 服务端分发

### 路由

挂在根 router 上、**不经过 `RequireAgent`**（照 `runtimeartifact/service.go:73` 的写法）。

```text
GET|HEAD /api/v1/updates/{brand}/*
```

**用通配，不要写两条参数名不同的路由。** 同前缀、第 2 段参数名不同的两条路由（`{file}` 与 `{os}`）属于 chi 的冲突模式，
注册时会 panic；本项目用 chi v5.3.2，这点未在本机实测，动工时先写一条最小注册测试确认，按下面的通配写法实现即可绕开。
用一条 `{brand}/*` 取剩余路径即可，`chi.URLParam(r, "*")` 就是品牌根相对路径，
分隔符在查表前自己规整（去掉前导 `/`，拒绝空段与 `..`）。

```go
func (s *Service) RegisterPublic(router chi.Router) {
    for _, method := range []string{"GET", "HEAD"} {
        router.Method(method, "/api/v1/updates/{brand}/*", s.serve)
    }
}

func (s *Service) serve(w http.ResponseWriter, r *http.Request) {
    brand := chi.URLParam(r, "brand")
    path := strings.TrimPrefix(chi.URLParam(r, "*"), "/")
    if !brandPattern.MatchString(brand) || !designcatalog.SafePath(path) { web.NotFound(w, r); return }
    // 之后一律查 DB 白名单，查不到就是 404
}
```

### 解析算法（只有一条）

```text
path = 品牌根相对路径（去掉 /api/v1/updates/{brand}/ 前缀）
feed = path 所属的 feed 名（`win/x64/*` → "win/x64"；`android/*` → "android"）

-- 1) 先定 release：该 brand 下「包含这个 feed 且 active」的最高 version_code
SELECT r.id, r.version_code FROM client_releases r
  JOIN client_release_feeds s ON s.release_id = r.id
 WHERE r.brand = $1 AND r.status = 'active' AND s.feed = $2
 ORDER BY r.version_code DESC, r.created_at DESC LIMIT 1;

-- 2) 再在该 release 内取路径；查不到就 404，绝不回落到别的 release
SELECT f.* FROM client_release_files f
 WHERE f.release_id = $1 AND f.path = $2;
```

**先按 feed 定 release，再在 release 内取路径**，而不是「按路径取最高版本」。这条是必须的：
按路径取最高版本会让「信封来自 r2、feed 来自 r3」的跨版本拼接成为可能——虽然验签会拒绝（信封绑了 feed 的 sha256），
但表现是「检查更新一直报签名错」，很难排查。按 feed 先定 release 之后，信封、feed、产物天然同源。

这条也解释了产物为什么可以只带版本号：产物只可能存在于一个 release 里，第 2 步查不到就是「这个 release 没打这个平台」，
此时应该 404 而不是回落到旧版本——回退会让客户端拿到「索引说新版、产物还是旧版」的组合。

响应头：

| 路径 | Cache-Control | ETag | 说明 |
|---|---|---|---|
| `trust*.json`、`latest*.yml`、`release-*.json` | `no-cache` | 内容哈希 | 换版本必须立刻可见；ETag 走 304 省流量 |
| 安装包与 blockmap | `public, max-age=31536000, immutable` | 内容哈希 | 路径带版本，永不覆盖 |

Range 与条件请求**不要重写第三份**：`designcatalog/files.go:87` 的 `serveObject` 已处理 `HeadImmutable` 核对、
单段/多段 Range、`If-None-Match`、416 与 `Content-Range`。抽成 `internal/httpfile` 供两处共用，或复制并标注来源——
但不要各写一套：AppImage 差分下载依赖多段 Range 的正确性。

### nginx

现有 catch-all `location ~ ^/(?:api|oauth|v1|mcp)(?:/|$)`（`admin/nginx/app.conf:174`）已把 `/api/v1/updates/` 转给后端，
但缺少长传输所需的超时与日志策略。在它**之前**插一段（正则 location 首个匹配生效）：

```nginx
location ^~ /api/v1/updates/ {
    proxy_pass http://monkeyai_backend;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Range $http_range;
    proxy_set_header If-Range $http_if_range;
    proxy_buffering off;
    proxy_read_timeout 30m;
    proxy_send_timeout 30m;
    access_log off;
    error_log /dev/null;
}
```

`^~` 前缀匹配优先于正则，语义上就是「这一段不要再被后面的正则抢走」。CDN 接在前面时必须确认：
`Range` / `If-None-Match` 透传、大文件不被截断、`trust*.json` 不被长缓存。

### 为什么公开读

客户端在登录前就要检查更新（手机 `service.ts` 的注释写明「更新检查独立于账号/业务服务器」，桌面更新器同样早于登录），
所以这条路径不能要求认证。代价是版本号与安装包对外可见——安装包本来就是可分发物，
但**不要**在这条路径暴露 `actor_user_id`、内部 `release_id` 或未激活版本；返回体只有被签名过的文档与产物。

需要收口的私有化部署，把这条路径放进内网 / VPN 白名单，而不是加 token——加 token 会让所有存量客户端一起失效。

## 10.8 客户端获取更新

### 桌面：自定义 provider

`GenericProvider` 直接信 `latest.yml`，没有拦截点。`electron-updater` 6.8.9 支持 `provider: 'custom'`
（`out/providerFactory.js:56`；`setFeedURL` 透传给 `createClient`，见 `out/AppUpdater.js:234`），用它把验签插在解析之前：

```ts
// apps/desktop/src/main/client-release-provider.ts（示意）
export class ClientReleaseProvider extends GenericProvider {
  async getLatestVersion() {
    const feedDir = this.baseUrl                        // .../<brand>/win/x64/
    const options = this.configuration as ClientReleaseFeedOptions   // GenericProvider 把构造参数存在 configuration
    const trust = await this.httpRequest(new URL('trust.json', feedDir))
    const payload = verifyClientEnvelope(trust, {       // 纯函数，与 runtime-installer-release 同款写法
      keys: options.publicKeys,                         // 构建期内联 {keyId: PEM}
      brand: options.brand,
      feed: options.feedKey,                            // 'win/x64' | 'win7/x64' | 'mac/arm64' …
      now: Date.now(),
    })
    const docUrl = new URL(payload.document.file, feedDir)
    const text = await this.httpRequest(docUrl, { cache: false })
    if (sha256(text) !== payload.document.sha256 || Buffer.byteLength(text) !== payload.document.size) {
      throw new TrustError('document_mismatch')
    }
    const info = parseUpdateInfo(text, basename(docUrl.pathname), docUrl)
    assertFeedMatchesPayload(info, payload)             // 版本、files[] 的名字/sha512/size、publisher
    return info
  }
}
```

`resolveFiles` 继续用基类实现（`providers/Provider.js:124`），它只把索引里的相对 URL 拼成绝对 URL；
产物哈希仍由 `electron-updater` 自己的下载器按 `sha512` 校验——**不需要改下载链**。

装配点只有一处：`apps/desktop/src/main/updater.ts:96-115`。`override`（`:106`）与 `app-update.yml` 两条来源都改成：

```ts
const feedOptions = {
  provider: 'custom',
  updateProvider: ClientReleaseProvider,
  url: brandRoot,                        // update.url 原文
  feedKey, brand: __MONKEYAI_OEM__.id,
  publicKeys: __MONKEYAI_UPDATE_KEYS__,  // 构建期内联，来自 oem/keys/
}
```

⚠️ 自定义 provider 的选项类型在 `electron-updater` 的 `.d.ts` 里没有暴露（只有运行期分支），装配处需要一次显式断言，
并补一个 Node 侧单测（本地 HTTPS 测试源）证明 `checkForUpdates()` 能走通——`apps/desktop/scripts/updater-http-smoke.mjs` 已有同类夹具。

⚠️ 失败必须可区分。验签失败要成为独立状态（建议新增 `ErrorCode.updateUntrusted`），
不能与「网络失败」混在 `state: 'error'`，否则运维无法判断「源挂了」还是「有人在喂假包」。

### 手机：先验信封，再走现有协议

手机解析逻辑已在 `decodeRelease`（`protocol.ts:95`）做得很完整，**不改它**，只在前面加一层：

```ts
// mobile/src/update/service.ts
async function release() {
  const base = releaseFileUrl(APP_RELEASE_URL, 'android/');   // 品牌根 + 平台目录（本包只有 android）
  const trust = await json(base + 'trust.json');
  // 验签交给系统：原生方法收 [envelopeJSON, feedName, brand]，内部用 KeyFactory/SecKey/cryptoFramework 校验
  const payload = await native.verifyReleaseEnvelope(JSON.stringify(trust), platform, OEM.id, UPDATE_PUBLIC_KEYS);
  // 失败时原生抛 update_untrusted；JS 侧不再有第二套密码学实现
  const raw = await json(base + payload.document.file.replace(/^android\//, ''));   // 复用现有 4 MiB / ETag 通道
  if (cachedSha256(base + payload.document.file.replace(/^android\//, '')) !== payload.document.sha256) throw new Error(t('upd.untrusted'));
  assertFeedMatchesPayload(raw, payload);                                           // 版本码、产物名/sha256/size
  await acceptSerial(payload);                                                      // 落盘 (version_code, issued_at) 下限
  return decodeRelease(raw, platform);                                             // 形状不变
}
```

两个坑：

1. `json()` 在 304 时返回 `JSON.parse(cached.body)`，所以**哈希要对实际交给 `decodeRelease` 的那份字节算**。
   做法：缓存里一并存 `sha256(body)`，校验用缓存值；不要对 `JSON.stringify` 的结果算（键序不稳定）。
2. 信封与 feed 的 `etag` 分开存，否则「新信封 + 旧 feed」会被两个 304 拼出来。

### 验签依赖：手机走系统签名能力

**首版手机端一律用操作系统自带的验签，不引入任何 JS 密码学依赖。** 这条决定了信封算法必须是 **ES256（ECDSA P-256 + SHA-256）**，
而不是 Ed25519：P-256 是 Android / iOS / OpenHarmony 三端系统 API 都原生支持、且不需要额外实现的唯一曲线。

| 端 | 系统能力 | 可用性 | 接入方式 |
|---|---|---|---|
| Android | `Signature.getInstance("SHA256withECDSA")` + `KeyFactory.getInstance("EC")` | 全部版本（API 1 起） | 新增原生方法，与现有 `AppUpdateModule` 同一进程内完成 |
| iOS | `SecKeyVerifySignature`（`.ecdsaSignatureMessageX962SHA256`） | iOS 10+，系统 `Security.framework` | 原生模块，`SecKeyCreateWithData` 从 SPKI 建公钥 |
| HarmonyOS | `cryptoFramework.createVerify("ECC256|SHA256")` + `convertKey`（`ecc-pub`） | API 9+ | ArkTS 侧新增胶囊（RNOH native module） |
| 桌面 | `node:crypto` 的 `crypto.verify("sha256", …)` | 已有依赖 | 与 `runtime-installer-release.ts:71` 同一写法 |

三条必须处理的平台差异，也是选 ES256 而非 Ed25519 的全部代价：

1. **DER vs P1363 的签名编码。** Java 的 `Signature` 与 Apple 的 Security 都要求 **DER**（`SEQUENCE{r,s}`）；
   信封里统一存 **P1363（64 字节 = r‖s 各 32 字节）**，因为它定长、没有 DER 的最短编码歧义。
   两端原生侧各自做 P1363→DER 再交给系统 API——这个转换只有十几行、零依赖，比引一个 JS 曲线库更安全，
   也避开了「r 高位为 1 时补 0 写错导致验签失败」这个典型坑。
2. **公钥格式。** 信封与 `oem/keys/*.pub` 统一用 **SPKI**，但内联到客户端的形态是
   **base64(SPKI DER)** 而不是 PEM 文本：Hermes 里多行 PEM 常量的转义很容易出错，而三端系统 API 最终也都要 DER。
3. **不要自己实现 ECDSA。** 走系统实现正是这条路线的主要收益——验签逻辑随系统安全更新维护。

桌面端用 `node:crypto` 时同样用 ES256（`sign("sha256", data, { key, dsaEncoding: "ieee-p1363" })`），
与手机共用同一套信封格式。**不要为桌面单独保留 Ed25519**——两套算法意味着两把私钥、两套流水线分支。

### 与现状的差异（逐条对照）

| 项 | 现在 | 之后 |
|---|---|---|
| `update.url` 语义 | 不含平台段的目录 | **不变** |
| 桌面 feed 文件名 | `latest*.yml` | 不变 |
| 手机 feed 文件名 | `release-<platform>.json` | 不变，但**位置**从品牌根移到 `android/` 下 |
| 桌面新增请求 | — | `<update.url>/{os}/{arch}/trust.json`（每次检查多一次小 GET） |
| 手机新增请求 | — | `<update.url>/android/trust.json`（同上） |
| 失败模式 | 网络错 / 服务不可用 | 新增「签名不可信」，文案与诊断码必须区分 |
| 现有 OSS/WebDAV 分发 | 可用 | 仍可用：取信封会 404 → 视为「源没有签名信封」 |

最后一行是**兼容策略**：`default` profile 继续指向旧的无签名目录，检查更新时信封 404，
客户端退回现有行为并记一条 `update.untrusted_source`。是否允许退回由构建期开关决定：
`__MONKEYAI_OEM__.requireSignedUpdate`（OEM 包默认 `true`，现网包默认 `false`），这样 OEM 客户端不会静默降级到无签名源。

## 10.9 端到端时序

```text
CI                                  服务端                          客户端
 |-- 打包各端产物
 |-- client-release 打包（逐 feed 签名）
 |     dist/client/<brand>/<ver>.zip
 |-- 分块上传 /resource-import-uploads
 |-- POST /resource-imports/preview {sections:['client']}
 |                                   |-- 逐信封验签、逐文件哈希、feed 绑定、CHECKSUMS
 |<-- plan_digest + feeds + 是否降级
 |-- POST /resource-imports {confirm_final, plan_digest}
 |                                   |-- PutImmutable + 三张表（一个事务）
 |
 |                                    GET /api/v1/updates/<brand>/win/x64/trust.json  <-- 每 4 小时
 |                                    GET /api/v1/updates/<brand>/win/x64/latest.yml  <--
 |                                                                                    |-- 验签 → 比对文档哈希 → parseUpdateInfo
 |                                    GET /api/v1/updates/<brand>/win/x64/*.exe       <--
 |                                                                                    |-- sha512 校验 + Authenticode 核对
```

手机同一张图，把 `win/x64` 换成 `android`：`android/trust.json` → `android/release-android.json` → `android/*.apk`。

## 10.10 攻击面与对策

| # | 攻击 | 能否成功 | 依据 |
|---|---|---|---|
| 1 | 客户实例被接管，推自制安装包 | 否 | 没有私钥，签不出信封；R1 拒绝 |
| 2 | 同上，重放旧签名包 | 部分：只能让「未安装用户」拿到旧版 | 不降级 + `(version_code, issued_at)` 下限 |
| 3 | 拿 A 品牌的签名喂 B 品牌客户端 | 否 | `payload.brand` 比对 |
| 4 | 把 mac 下载地址塞进 win feed | 否 | `payload.feed` 比对 + 文档哈希绑定 |
| 5 | 只改 feed 文档里的下载地址指向别处 | 否 | 文档哈希在信封里，产物必须在 `artifacts` 里 |
| 6 | 只换安装包 | 否 | sha256/sha512 双重绑定；R2 还会拒装 |
| 7 | 私钥泄露 | 是（致命） | 只能靠 keyId 轮换 + 短有效期：新 keyId 出包，客户端内联表保留新旧两把 |
| 8 | 提供一份有效但过期的信封 | 否 | `not_after` |
| 9 | 手机端拿到「签名对、但证书不是我们的」APK | **可能** | 现存缺口（`VERIFY_SIGNATURE_COMPATIBILITY=false`）。建议修掉 ROM 读不到 signers 的兜底（`signingInfo` 为空时退回 `GET_SIGNATURES`）后重开，并优先比对**已安装应用**的证书 |
| 10 | Linux 用户被换成同哈希碰撞的包 | 否（sha256） | Linux 无 R2，R1 是唯一防线——这也是本方案对 Linux 价值最大的一处 |
| 11 | 资源包里塞 ZIP 炸弹 / 路径穿越 | 否 | 复用 `SafePath` 与 2 GiB / 4 GiB 上限 |
| 12 | 往包里塞未登记文件（例如后门脚本） | 否 | `client/` 下未列出即整包失败 |
| 13 | 分发返回未激活记录 | 否 | 只查 `status='active'` |

## 10.11 分期与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| C0 | `oem/keys/` + `scripts/client-release.mjs`（打包 / 签名 / `--verify`）+ 负例测试 | 同输入两次打包字节一致；九个负例全部失败 |
| C1 | 服务端 `clientrelease` 分区：Inspect / selectSections / Parse / 迁移 / 预览 / 导入 | 合法包导入成功且幂等；篡改包在预览阶段 400；**删掉任一 feed 目录也被拒**（`release.feeds` 完整性） |
| C2 | 分发路由 + Range / ETag + nginx | `curl -H 'Range: bytes=0-1023'` 返回 206；撤回后立刻 404 |
| C3 | 桌面自定义 provider + 内联公钥 | 本地 HTTPS 夹具走通检查 → 下载 → 安装；伪签名进入 `updateUntrusted` |
| C4 | Android 信封验签（系统 API） | Android 真机检查更新；改一个字节的 feed 被拒；`brand` 不符被拒；P1363→DER 转换有单测 |
| C5 | 撤回与运维：`/client-releases` 列表 / 撤回 + 管理台页面 | 撤回后客户端「已是最新」，不降级 |

C0 与 C1 可并行；C3/C4 依赖 C2 有可访问的测试源。**C4 的真机验收不能省**：
iOS 与鸿蒙不进资源包（走商店更新），所以本轮只需要 Android 真机；`Signature.getInstance("SHA256withECDSA")`
在 API 24–36 各版本上的行为、以及 P1363→DER 的补零边界都要覆盖。

验收口径与现有 OEM 验收并列，不替代：

- [ ] `default` profile 的客户端行为与改动前一致（无签名源 → 退回原逻辑，只多一条日志）
- [ ] 篡改任意一个字节（feed / 安装包 / payload）都在**客户端**被拒，而不只是服务端
- [ ] 用另一个品牌的信封替换，客户端拒绝；把 mac 信封放到 win 目录，客户端拒绝
- [ ] 撤回后新设备拿不到该版本，已安装设备不被降级
- [ ] 服务端日志不出现 `payload`、`signature`、私钥路径与完整 URL 查询串
- [ ] 从 `client/<brand>/` 下删掉任一 feed 目录后导入失败（不是静默接受）
- [ ] **首次安装不在本机制覆盖范围内**：交付文档写明首包靠渠道 + 手工核对 SHA256（见 §10.3.1）

## 10.12 待决策与未验证

| # | 问题 | 默认值 |
|---|---|---|
| 1 | 签名密钥是全局一把还是每品牌一把？ | 全局一把 + `keyId` 轮换；品牌靠 payload 字段隔离 |
| 2 | 信封有效期？ | 400 天，随每次发布自然刷新 |
| 3 | 手机端验签用系统 API 还是 JS 库？ | 系统 API（ES256），不引 JS 密码学依赖 |
| 4 | 是否允许 OEM 包在缺信封时退回无签名源？ | 不允许（`requireSignedUpdate = true`） |
| 5 | 分发是否接入 respub 做多实例集中分发？ | 首版不做；包格式兼容，后续可作为 `static_asset` 上传 |
| 6 | 是否同时保留现有 OSS 手机更新通道？ | 保留；OEM 之外的现网客户端不动 |

未实测（全部结论来自静态阅读）：

- `electron-updater` 的 `provider: 'custom'` 在本项目 Electron 39 / 6.8.9 组合下的实际行为（尤其 `app-update.yml` 与 `setFeedURL` 的优先级）
- Android 各 ROM 上 `Signature` + `KeyFactory("EC")` 的可用性（P-256 是标准算法，理论上无差异，但需抽一台国产 ROM 验证）
- 1 GB 级资源包在 32 × 64 MiB 分块与 nginx 64 MB 单块上限下的实际导入耗时
- 多段 Range 经客户 CDN 后的行为（AppImage 差分下载依赖它）

> 冷知识：`electron-updater` 的 macOS 分支只认 `.zip`——`MacUpdater.js:81` 是 `findFile(files, 'zip', ['pkg', 'dmg'])`。
> 同一个 mac 目标即使同时产出 dmg 与 zip，客户端也只会去下 zip；只发 dmg 时抛 `ERR_UPDATER_ZIP_FILE_NOT_FOUND`，
> 而错误信息里列出的偏偏就是那份 dmg，很容易被误读成「文件明明在」。
