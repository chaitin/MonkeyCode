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
│       ├── trust-android.json        # 手机 Android 信封
│       ├── trust-ios.json            # 手机 iOS 信封（只有跳转链接，没有产物）
│       ├── release-android.json      # 手机 feed（形状 == 现有 release-<platform>.json）
│       ├── MonkeyAI-<version>-android-arm64.apk
│       ├── win/x64/trust.json        # 桌面 Windows 信封
│       ├── win/x64/latest.yml
│       ├── win/x64/MonkeyAI-<version>-win-x64.exe
│       ├── win/x64/MonkeyAI-<version>-win-x64.exe.blockmap
│       ├── linux/x64/{trust.json, latest-linux.yml, *.AppImage, *.blockmap}
│       ├── mac/arm64/{trust.json, latest-mac.yml, *.zip, *.blockmap}
│       └── … win7/x64、linux/arm64、harmonyos 同理
└── agent/ design/ knowledge/         # 可选，本包不写
```

四条硬规则：

1. **`client/<brand>/` 下的相对路径就是分发 URL 的相对路径。** 服务端不做任何重映射，
   导入时把 `client/<brand>/` 之后的部分直接写进 `client_release_files.path`。
2. **feed 文档与它引用的安装包同处一个目录。** 桌面是 `{os}/{arch}/`（`GenericProvider` 把索引里的相对 URL 拼到 feed 目录后），
   手机是品牌根（`releaseFileUrl(APP_RELEASE_URL, artifact.path)` 直接追加，见 `mobile/src/update/protocol.ts:88-93`）。
   这条决定了 `update.url` 的语义**完全不变**——仍是「不含平台段的上传根」，与 `MONKEYAI_UPDATE_BASE_URL` 一致（`package-config.mjs:80-89`）。
3. **信封与它覆盖的 feed 同目录。** 桌面 `<feedDir>/trust.json`，手机 `<brand>/trust-<platform>.json`。
   客户端只需在当前 feed 目录取一次，不需要知道「品牌根」在哪。
4. **一个包只能有一个版本、一个品牌，但可以只有部分平台。** 允许只放本次 CI 真打出来的平台；
   每个 feed 的 `version` 必须等于包版本。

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
      { "feed": "android", "file": "trust-android.json", "key_id": "client-release-v1", "payload_sha256": "sha256:…" }
    ]
  }
}
```

导入端要断言：每个信封的 `payload_sha256` 等于该文件解码后的 payload 哈希；`brand` / `version` / `version_code` 与各载荷一致；
`envelopes` 覆盖 `client/` 下**全部** `trust*.json` 且数量相等。

### 信封（`trust-*.json` / `trust.json`）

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

手机 feed 把 `feed` 换成 `android`、`document.file` 换成 `release-android.json`，产物带安装包身份：

```jsonc
{ "name": "MonkeyAI-26.1123.1-android-arm64.apk",
  "sha256": "…", "size": 98000000, "version_code": 26112301,
  "signature": { "application_id": "com.chaitin.monkeyai", "cert_sha256": "…" } }
```

iOS / 鸿蒙没有应用内安装产物，`artifacts` 为空，改带跳转信息：

```jsonc
{ "feed": "ios", "document": { "file": "release-ios.json" }, "artifacts": [],
  "store": { "channel": "app-store", "app_store_url": "https://apps.apple.com/…" } }
```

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
| 更新日志 | `release-notes/<version>.md`、`release-notes/mobile/<version>.md` |
| 签名私钥 | `MONKEYAI_CLIENT_RELEASE_KEY`（PEM，CI Secret 或受保护环境的文件），**不入库、不进缓存、不打印** |
| 公钥登记 | `oem/keys/<keyId>.pub`（tracked），用于核对 keyId 与私钥配对 |

### 八个步骤

```text
1. 读 brand.json 与 oem/generated/<brand>/oem-manifest.json，确认 id 与素材摘要一致
2. 枚举 apps/desktop/dist/updates/*/*/ 与 mobile/dist/updates/*/*/，只接受白名单 (os, arch)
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
   （win/x64/trust.json ↔ feed "win/x64"；trust-android.json ↔ feed "android"）
6. 文件绑定：document 与每个 artifact 都存在于包内且 size/sha256 相符；
   client/<brand>/ 下不存在「既不是信封、也不是某信封的 document 或 artifact」的文件（多余即失败）
7. feed 自洽：解析每个 feed 文档，其引用的产物必须与 payload.artifacts 一一对应（名字、size、sha256/sha512、versionCode）
8. manifest 头：envelopes 覆盖 client/ 下全部 trust*.json、数量相等、payload_sha256 相符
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
    feed           text NOT NULL,                 -- win/x64 | win7/x64 | mac/arm64 | linux/x64 | android | ios | harmonyos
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
feed = path 所属的 feed 名（win/x64/* → "win/x64"；trust-android.json / release-android.json → "android"）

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
  const trust = await json(releaseFileUrl(APP_RELEASE_URL, `trust-${platform}.json`));
  // 验签交给系统：原生方法收 [envelopeJSON, feedName, brand]，内部用 KeyFactory/SecKey/cryptoFramework 校验
  const payload = await native.verifyReleaseEnvelope(JSON.stringify(trust), platform, OEM.id, UPDATE_PUBLIC_KEYS);
  // 失败时原生抛 update_untrusted；JS 侧不再有第二套密码学实现
  const raw = await json(releaseFileUrl(APP_RELEASE_URL, payload.document.file));    // 复用现有 4 MiB / ETag 通道
  if (cachedSha256(APP_RELEASE_URL + payload.document.file) !== payload.document.sha256) throw new Error(t('upd.untrusted'));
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
| 手机 feed 文件名 | `release-<platform>.json` | 不变 |
| 桌面新增请求 | — | `<update.url>/{os}/{arch}/trust.json`（每次检查多一次小 GET） |
| 手机新增请求 | — | `<update.url>/trust-<platform>.json`（同上） |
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

手机同一张图，把 `win/x64` 换成品牌根：`trust-android.json` → `release-android.json` → `.apk`。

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
| C1 | 服务端 `clientrelease` 分区：Inspect / selectSections / Parse / 迁移 / 预览 / 导入 | 合法包导入成功且幂等；篡改包在预览阶段 400 |
| C2 | 分发路由 + Range / ETag + nginx | `curl -H 'Range: bytes=0-1023'` 返回 206；撤回后立刻 404 |
| C3 | 桌面自定义 provider + 内联公钥 | 本地 HTTPS 夹具走通检查 → 下载 → 安装；伪签名进入 `updateUntrusted` |
| C4 | 手机信封验签（系统 API） | 三端真机检查更新；改一个字节的 feed 被拒；`brand` 不符被拒；P1363→DER 转换有单测 |
| C5 | 撤回与运维：`/client-releases` 列表 / 撤回 + 管理台页面 | 撤回后客户端「已是最新」，不降级 |

C0 与 C1 可并行；C3/C4 依赖 C2 有可访问的测试源。**C4 的三端真机验收不能省**：
Android / iOS / 鸿蒙的系统验签 API 对 DER/P1363 的要求各不相同，鸿蒙的 RNOH 胶囊能否直接透传 ArrayBuffer 需实测。

验收口径与现有 OEM 验收并列，不替代：

- [ ] `default` profile 的客户端行为与改动前一致（无签名源 → 退回原逻辑，只多一条日志）
- [ ] 篡改任意一个字节（feed / 安装包 / payload）都在**客户端**被拒，而不只是服务端
- [ ] 用另一个品牌的信封替换，客户端拒绝；把 mac 信封放到 win 目录，客户端拒绝
- [ ] 撤回后新设备拿不到该版本，已安装设备不被降级
- [ ] 服务端日志不出现 `payload`、`signature`、私钥路径与完整 URL 查询串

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
- 鸿蒙 RNOH 胶囊把 ArrayBuffer 透传给 cryptoFramework 的实际行为（是否需要 base64 中转）
- 1 GB 级资源包在 32 × 64 MiB 分块与 nginx 64 MB 单块上限下的实际导入耗时
- 多段 Range 经客户 CDN 后的行为（AppImage 差分下载依赖它）

> 冷知识：`electron-updater` 的 macOS 分支只认 `.zip`——`MacUpdater.js:81` 是 `findFile(files, 'zip', ['pkg', 'dmg'])`。
> 同一个 mac 目标即使同时产出 dmg 与 zip，客户端也只会去下 zip；只发 dmg 时抛 `ERR_UPDATER_ZIP_FILE_NOT_FOUND`，
> 而错误信息里列出的偏偏就是那份 dmg，很容易被误读成「文件明明在」。
