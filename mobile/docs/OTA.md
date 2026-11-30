# 移动端完整安装包更新

按次发版的操作入口见 [移动端发版操作：推送 tag 到阿里云 OSS](RELEASE.md)，本文保留协议、配置与客户端约束。

## 分发边界

CI 构建并暂存 WebDAV；人工脚本校验后同步到阿里云 OSS。客户端只读取 OSS 公开 HTTPS 入口，不接触 WebDAV 或写入凭据。Android 下载完整 APK 后由系统确认覆盖安装；iOS 只按渠道跳转 App Store 或 TestFlight。本期不做 JS 热更新、差分包、强制升级或鸿蒙安装。

### CI：只在 tag 注入更新入口

在仓库 Actions Variables 配置 `APP_RELEASE_URL`，例如 `https://download.example.com/mobile/`，不带 `/release.json`。`build.yml` 在 Android、iOS、鸿蒙手机端的 tag 构建步骤注入它，PR/main 注入空串，保持不启用 OTA。tag 同时设置 `APP_OTA_REQUIRED=1`，未配置目录即 bundle 构建失败。鸿蒙内嵌并校验配置，只有跳转应用市场，不做应用内下载安装；暂时停用的 `desktop.yml` 鸿蒙组包步骤同步保留这一映射，但未启用 job。

`babel.config.js` 内联变量，`src/build.ts` 是唯一读取入口；Babel、Metro 和 Android Gradle bundle 缓存均感知 URL 变化。URL 必须是无凭据、查询参数或片段的 HTTPS 目录，缺少末尾斜杠时补齐，带 `release.json` 或 `release-<platform>.json` 文件名会被拒绝。Android 只获取该目录下的 `release-android.json`，iOS 只获取 `release-ios.json`；日志、发布状态和下载元数据都已内嵌，一次检查只有一个配置请求，不再读取独立版本或历史索引。APK 仍从同一 base 获取。它是公开配置，不能填 OSS endpoint 或 WebDAV 写入地址。旧包内嵌配置和协议不会随 JSON 迁移而改变，需重新构建安装。

当前公开目录为 `https://release.monkeycode-ai.com/public/monkeyai/mobile/`，发布机 `OTA_PUBLIC_BASE_URL` 使用同一目录。OSS 默认域名可能返回 JSON 正常而 APK 返回 HTTP 400 / `ApkDownloadForbidden`，因此使用已绑定的自定义域名分发，并单独验证 APK 的匿名 GET；此错误不是签名或摘要校验失败。

### 登录后以服务端 client_updates 为准

**定制客户端（品牌 ID 非 default）只接受 offline。** 未登录、branding 读取失败、缺少 client_updates 或 mode=online 时均不获取更新清单，也不回退到下文的内置目录；下次查版重新读取 branding。以下在线与内置源规则仅适用于通用版。

客户端登录后读取当前服务器 `GET /api/auth/v1/branding` 的 `client_updates`：`mode=online` 使用 `feed_urls.mobile`；`mode=offline` 且未下发 mobile 地址时回退到当前服务器的 `/client-dl/mobile/`。显式下发但非法的地址按配置错误处理，不回退内置 `APP_RELEASE_URL`；接口不可用或旧服务端没有该字段时才使用内置目录。切换账号后按服务器隔离缓存并丢弃迟到响应。离线实例里 iOS/鸿蒙只有商店信息，不推荐依赖公网商店的更新。

## 日志准备

`pnpm release:prepare` 同时准备：

```text
release-notes/<version>.md
release-notes/mobile/<version>.md
```

按 `release-notes/guidelines.md` 基于同一版本提交区间分别整理桌面和手机变化。只写用户能感知、已经开放的能力；手机日志也应包含影响手机体验的共享变化。没有手机端变化时清空本版本手机日志、保留文件，转换为 `changelog.items: []`，不要求凑维护说明。脚本生成模板，不代替人或 Agent 判断哪些变化对用户可见。

两份日志通过各自规则后才执行现有发版测试、升版本、提交和打 tag：桌面沿用非空要求；手机允许空文件或纯空白，不允许未填写模板、空条目、只剩标题或不支持的结构。CI 只从 tag 快照的移动端文件提取列表，保留顺序并合并续行，转换为 `changelog.items: string[]`，空文件转换为空数组；文件缺失仍失败，不回退桌面正文。桌面索引仍只扫描根目录普通文件，不递归读取 `mobile/`。

## WebDAV 候选布局

```text
release/<tag>/
├── android/arm64/
│   ├── MonkeyAI-<version>-android-arm64.apk
│   └── SHA256SUMS-android-arm64.txt
└── .mobile-release-info/
    ├── changelog.md
    └── release-entry.json
```

Android tag 正式签名成功后，`scripts/mobile-release-info.mjs` 用 SDK 的 `aapt` 和 `apksigner` 校验真实 APK，记录 tag commit、版本、ABI、签名证书摘要、大小及 SHA256，并保存 tag 内 Markdown 副本及其 SHA256。缺少正式签名时现有 CI 仍可上传 `-ci.apk`，但不生成可分发候选。

候选的顶层 `previousTag` 仅供人工同步时追溯未归档 tag，不进入公开快照。新候选不使用 `schemaVersion`，changelog 无 fromTag/toTag；读取已有 WebDAV 旧候选时仅在输入端兼容旧来源字段，不重写 tag 快照。

候选 JSON 最后上传。路径相对 `release/<tag>/`，例如 `android/arm64/MonkeyAI-<version>-android-arm64.apk`。WebDAV 不维护公开发布时间、平台发布状态或全局最新索引。同 tag 重跑会覆盖候选，正式发布脚本先下载校验为本次本地快照，绝不混用两次构建的内容。

## OSS 配置

`publish-mobile-release.mjs` 读取配置的顺序是：进程环境变量优先，其次 `$cwd/.env`（只补缺失的键，不覆盖已有值）。同一份 `.env` 可用于仓库根目录的 `pnpm publish:mobile`，换目录运行时须把 `.env` 放在该目录。`.env` 已由根 `.gitignore` 排除，不要提交；不要放进 OSS 分发目录、WebDAV 公共目录或客户端。文件缺失视为未配置，不报错；文件存在但含无法解析的行会直接失败，不静默忽略。脚本不读取 `.env` 以外的认证文件，也不扫描本机凭据。

| 环境变量 | 用途 |
| --- | --- |
| `OTA_OSS_ENDPOINT` | 阿里云区域 endpoint，HTTPS，例如 `https://oss-cn-hangzhou.aliyuncs.com` |
| `OTA_OSS_REGION` | SDK 区域，例如 `oss-cn-hangzhou` |
| `OTA_OSS_BUCKET` | 分发 bucket |
| `OTA_OSS_PREFIX` | 可选对象前缀，例如 `mobile` |
| `OTA_OSS_ACCESS_KEY_ID` | 受限 RAM 访问标识 |
| `OTA_OSS_ACCESS_KEY_SECRET` | RAM 访问密钥 |
| `OTA_OSS_SECURITY_TOKEN` | 可选 STS token |
| `OTA_PUBLIC_BASE_URL` | prefix 对应的匿名只读 HTTPS 根，须以目录语义配置，可接 CDN |

所有命令还需要 WebDAV 配置；仅 sync 需要 SDK 和正式 APK 证书配置：

| 环境变量 | 用途 |
| --- | --- |
| `ARTIFACTS_WEBDAV` | WebDAV 根 URL，不要带 `release/`。读取候选可匿名，写发布状态必须带凭据：`https://用户:密码@主机:端口`（特殊字符需 URL 编码） |
| `ARTIFACTS_WEBDAV_INSECURE` | 仅显式 `1` 时容许内部 WebDAV 自签名，不影响 OSS 或公开下载 TLS |
| `OTA_ANDROID_CERT_SHA256` | 可信正式 APK 签名证书 SHA256，可含冒号；不是私钥 |
| `OTA_IOS_APP_STORE_URL` | `--ios-channel app-store`（默认）使用的官方 `https://apps.apple.com/.../id...` 链接 |
| `OTA_IOS_TESTFLIGHT_URL` | `--ios-channel testflight` 使用的 `https://testflight.apple.com/join/...` 邀请链接；发布内测版时配置。只配它而不配商店链接时，不认 `testFlightUrl` 的旧客户端会拒绝该快照，已上架时建议同时保留商店链接 |

`--appgallery` 需要 AGC Connect API 的服务器鉴权，两种方式二选一，都只在环境变量里给，不接受命令行参数（避免进 shell 历史）。**服务账号优先**：同时配了两套时走服务账号。`AGC_APP_ID` 两种方式都要：

| 环境变量 | 用途 |
| --- | --- |
| `AGC_SERVICE_ACCOUNT` | 服务账号凭证（官方推荐，见下） |
| `AGC_CLIENT_ID` | API 客户端方式：API 客户端 ID |
| `AGC_CLIENT_SECRET` | API 客户端方式：API 客户端密钥 |
| `AGC_APP_ID` | AGC 里的应用 ID（数字串，不是包名 `com.chaitin.monkeyai`） |

**服务账号**（Service Account）在 HarmonyOS 开发者中心 → 开发者管理 → ID、证书和Profile → 凭证 → 开发者级凭证 → 「服务账号凭证」创建，角色选能上传软件包的那个（账号持有者、管理员、APP 管理员或运营）。创建时点「生成公私钥」，平台下载 `******private.json`：

```json
{
  "key_id": "79******b9",
  "private_key": "-----BEGIN PRIVATE KEY-----\n******\n-----END PRIVATE KEY-----\n",
  "sub_account": "10*****19",
  "token_uri": "https://oauth-login.cloud.huawei.com/oauth2/v3/token"
}
```

`AGC_SERVICE_ACCOUNT` 三种给法都认：直接贴 JSON 文本、贴这个文件的 base64、或给文件路径（本地最省事）。

鉴权流程和 API 客户端不同：**没有换 token 那一步**。脚本用 `private_key` 签一个 PS256 JWT（`{alg:PS256, kid:key_id, typ:JWT}` + `{aud:https://oauth-login.cloud.huawei.com/oauth2/v3/token, iss:sub_account, iat, exp:iat+3600}`），把这个 JWT 直接放进 `Authorization: Bearer <JWT>`，不发送 `client_id` 头。一次 sync 内三步请求复用同一个 JWT，到期前 60 秒重新签。

**API 客户端**需要具备「上传软件包」权限。脚本走 Upload Management API 三步：取上传地址（`upload-url/for-obs`，带 `appId`、`fileName`、`contentLength`、`sha256`，响应里的 `objectId`、`url`、`headers` 都要用）→ 按返回的 URL 与请求头 PUT 文件 → 调 **`PUT /api/publish/v3/app-package-info?appId=…`**，body 为 `{fileName, objectId}` 把包登记为软件包，响应里的 `packageId` 可用来查编译状态。

登记必须用 `objectId`，不能拿 `urlInfo.url`：后者是带 OBS 签名的上传地址，AGC 解析不出对象，会回 `204144699 get download url failed`——此时包已经在文件服务器上了，只是没登记到应用。上传地址有效期约 5 分钟，因此三步连着做；文件超过 4 GB、未签名（`-unsigned.app`）或扩展名不是 `.app` 时在本地就拒绝，不浪费一次上传。


sync 主机需要 Java 和 Android SDK build-tools，通过 ANDROID_HOME / ANDROID_SDK_ROOT 定位，也可指定 ANDROID_AAPT / ANDROID_APKSIGNER。alter-platforms 不需要 SDK，但必须能读写 WebDAV 发布标记。写操作需要 WebDAV 返回强 ETag 并支持 If-Match/If-None-Match 条件 PUT；不满足时停止，不降级无条件覆盖。WebDAV 候选与标记目录必须受认证保护，不能作为匿名分发目录。

WebDAV 的 `release/<tag>/.mobile-release-info/` 是 CI 原始候选，也是 changelog 的唯一来源：sync 从它读取并校验日志与实际 APK，生成平台快照时再按版本重新读取。候选不可被人工改写。

发布状态没有中心文件，而是每个 tag 下的 `.mobile-release-info/published.json`：`{platforms:[...], ios?, harmonyos?}`，只记录该版本发布到哪些平台、iOS 渠道链接（`{bundleId,channel,appStoreUrl?,testFlightUrl?}`）和鸿蒙应用市场地址（`{downloadUrl}`）。版本表由 WebDAV `release/` 的 tag 目录、各 tag 的 CI 候选和发布标记共同重建；changelog 始终取自 CI 候选，不写进标记。标记读取或校验失败直接停止，不回退 OSS 或空状态。鸿蒙链接逐版本不同，必须留在标记里，否则重建快照会丢；`release-harmonyos.json` 只在标记缺失时兜底。

### OSS 锁与权限要求

使用阿里云原生 `ali-oss` SDK。bucket **必须从未启用版本控制**：OSS 在版本控制开启或暂停时忽略 `x-oss-forbid-overwrite`，不能安全地用它取得发布锁，因此脚本会拒绝写入。

RAM 需有 bucket 级 oss:GetBucketVersioning，以及目标 prefix 的 GetObject/PutObject，DeleteObject 可仅授予发布锁。不再需要 oss:ListObjects，不读写 OSS 的 versions/*.json 或其他完整归档。OSS 只保存 APK、三个公开平台快照和私有锁；APK/快照显式 public-read，锁 private。bucket 可保持私有，但不能阻止分发文件公共读取，不能公开锁或设 public-read-write。脚本不修改 bucket 策略、不自动删除旧归档。

所有写命令共享 prefix 下的 `.mobile-publish.lock`，防覆盖创建、每次写前核对持有者，30 分钟后停止写入。正常成功或失败都会按持有者释放锁。不自动抢占过期锁，以免旧请求仍在写；进程被强杀时，先确认没有运行中的发布进程，再由管理员删除该锁对象并重跑。不得在仍有发布操作时手工删除锁。

## 人工操作

### 1. 同步并审阅

```bash
node scripts/publish-mobile-release.mjs sync --tag v26.1111.1 --dry-run
node scripts/publish-mobile-release.mjs sync --tag v26.1111.1
```

默认仅同步，新版本的发布标记 platforms=[]，不触发更新。确认文案后再标注发布；首次同步可用 --published-platforms android。首次就把 iOS 标成内测版时，在 sync 上加 `--published-platforms ios --ios-channel testflight`；默认渠道为 app-store。公开快照不输出 platforms，只通过本平台 latest 表示推荐版本。

给应用市场同时传包时加 `--appgallery`：

```bash
node scripts/publish-mobile-release.mjs sync --tag v26.1111.1 --appgallery
```

它按 `release/<tag>/ohos/arm64/SHA256SUMS-ohos-arm64.txt` 挑出正式签名的 `.app`，核对摘要后上传到应用市场，全程在取得 OSS 发布锁之前完成：一次两百多兆的传输不该占着锁。上传分四步，每步单独打一行日志，卡住时能直接看出停在哪：

```
[1/4] 计算 App Pack 摘要：MonkeyAI-…-ohos-arm64.app（251 MiB）
[2/4] 向应用市场鉴权（应用 123456789）
[3/4] 获取文件上传地址
[4/4] 上传 App Pack：MonkeyAI-…-ohos-arm64.app（251 MiB）
· 文件已上传，正在登记为应用文件
✓ 应用市场已接收该 App Pack
```

只有看到最后的 `✓` 才算完成；`[4/4]` 之后的进度条走完只是文件传上去了，还没登记成应用文件。失败时输出以 `✗ 失败：` 开头，AGC 返回的 `ret.code` 与服务端描述会原样带上，用于区分「凭据无效」与「应用范围不对」；随后一段 `AGC 原始响应：` 给出**请求行**（方法、完整 URL 与 query）、**Authorization 形态**（方案前缀、JWT 段数、字符数、指纹，不含令牌本身）、状态行、响应正文与关键响应头（正文最多 4000 字符，`access_token`、Bearer 令牌、对象存储签名参数与 `Set-Cookie` 都会抹掉），文件 PUT 失败时这一段换成对象存储的错误 XML。响应体为空时明确写「响应体为空（0 字节）」——AGC 自己的接口不会回空 403，出现这种输出说明请求被中间层（代理、WAF、出口 IP）拦下了，此时 `server` / `x-request-id` 响应头是唯一线索。需要在上传开始前就看到每一步的请求行，加 `AGC_DEBUG=1`（写 stderr，不输出任何凭据原文）。上传失败会让整个 sync 中止，不留下半套 OSS 快照；反过来，包已进 AGC 但后续 OSS 步骤失败时，重跑 sync 会重新上传并覆盖该版本的关联，不会产生第二个包。`--dry-run` 只提示会传哪个包，不下载也不上传。上传只是把包送进 AGC，应用市场链接仍要用 `alter-platforms --add harmonyos --download-url` 单独标注。

所有长传输（下载 APK、上传 OSS、校验公开下载、下载与上传鸿蒙 App Pack）都会在 stderr 打印进度：终端里就地刷新百分比、速率与剩余时间，CI 日志里按秒打整行。加 `--no-progress` 可完全关闭。

## 本地包缓存

从 WebDAV 下载的 APK 与鸿蒙 App Pack 会缓存在本机 `.cache/release-packages/`（不进仓库、不进发行物），默认一直复用：

```
命中本地缓存，跳过下载：MonkeyAI-26.1111.1-ohos-arm64.app（251 MiB）
鸿蒙 App Pack 已就绪：MonkeyAI-26.1111.1-ohos-arm64.app（251 MiB，来自本地缓存）
```

缓存以**文件名**为键、以**摘要**为准：同名文件存在但 SHA256 与候选快照或 `SHA256SUMS-ohos-arm64.txt` 不一致（重新出过包、文件被改动），就丢弃重下；命中时仍会完整读一遍算摘要（251 MB 约一秒，比重下快一个数量级）。下载先写 `<name>.<pid>.part` 再改名，中断不会在缓存里留下半截包冒充完整文件。

| 环境变量 | 作用 |
| --- | --- |
| `MONKEYAI_RELEASE_CACHE_DIR` | 换缓存目录（如放到 CI 的持久卷） |
| `MONKEYAI_RELEASE_CACHE=0` | 关闭缓存，每次都从 WebDAV 下载 |

缓存只影响下载这一步。APK 的签名与身份校验、App Pack 的清单摘要核对、OSS 上传与匿名回读校验都照旧执行，缓存的字节必须先通过摘要校验才会被使用。


脚本校验真实 APK 的身份和可信签名，上传并验证匿名下载。中间 tag 只登记空的平台标记（platforms=[]，无 changelog），日志在生成快照时从前序 WebDAV 候选链逐版读取，不改写任何候选、不重构建中间 APK，缺失时失败。预构建并校验所有平台快照 ≤4 MiB 后，写入并读回核验各 tag 的发布标记，最后逐个发布、匿名校验 OSS 平台快照。后续补齐真实 APK 只更新下载元数据，平台标记保持不变。OSS 不写独立版本 JSON。

### 2. 按平台公开发布或撤回

```bash
node scripts/publish-mobile-release.mjs alter-platforms --version 26.1111.1 --add android
node scripts/publish-mobile-release.mjs alter-platforms --version 26.1111.1 --add ios
node scripts/publish-mobile-release.mjs alter-platforms --version 26.1111.1 --remove ios
node scripts/publish-mobile-release.mjs alter-platforms --version 26.1111.1 --add harmonyos --download-url https://appgallery.huawei.com/app/C123456789
```

`--add` / `--remove` 接受逗号分隔的 `android,ios,harmonyos`，同一平台不能同时增删。iOS 命令代表操作者已确认目标链接**实际可下载**：`--add ios` 默认按 `app-store` 渠道取 `OTA_IOS_APP_STORE_URL`；发布内测版时加 `--ios-channel testflight` 取 `OTA_IOS_TESTFLIGHT_URL`。渠道链接记录在该 tag 的发布标记里，后续重建沿用，只有显式指定 `--ios-channel` 才重新取。审核通过或仅上传 archive 不等于已上架。平台下载元数据不完整时拒绝添加。

鸿蒙内测期每个版本的应用市场链接都不同，所以链接不用环境变量，而是随命令用 `--download-url` 逐版本给出（必须是无凭据的 HTTPS 地址），并记录在该 tag 的发布标记里：重建快照、重新标注同一版本时沿用，只有显式传参才覆盖。`--download-url` 只能与 `--add harmonyos` 一起使用；缺链接时拒绝标注。协议保留 `harmonyos` 标记，本期也不提供鸿蒙安装器，只有跳转应用市场。

alter-platforms 每次从 WebDAV tag 目录、CI 候选和发布标记重建版本表，修改目标版本后写回标记，再重生成 OSS 三个平台快照；不下载 APK、不人工改写候选、不以旧版本 JSON 为真源。目标版本必须先 sync。标记已经保存但 OSS 发布中断时，重跑原命令可恢复；三平台文件不保证原子同时更新。

自动按数值版本选取每个平台的最新已发布版本；补标旧版不会覆盖新版。`publishedAt` 只记录首次任一平台发布，后续增删平台不改时间。移除全部平台仍保留历史记录，但不向客户端推荐；不会要求高版本客户端降级。

changelog 只认 CI 产物，不提供任何人工编辑命令（`list-changelog`、`alter-changelog` 已移除）。要改文案就重跑对应 tag 的 CI 构建并重新 sync；状态里没有副本，改完不会残留旧内容。

所有平台统一按发布间隔合并公开 changelog：某平台上一发布版为 A、当前发布版为 B，则 B 的 changelog.items 是各版本 CI 候选条目中 `A < version ≤ B` 的部分，按数值版本升序串接，保留每版条目顺序；跳过版本的日志在 B 自身日志之前。首次平台发布汇总此前所有已归档日志。没有后续平台发布的日志不倒灌到旧版本。先按完整版本历史划定区间、完成合并，再截取最近五次发布，避免窗口外上一版被遗忘；Android、iOS、鸿蒙均适用。比如 Android 发 .1/.2/.3 时各版独立，iOS 发 .1/.3 时 .3 为 .2 日志加 .3 日志。只生成快照，不写回任何候选；重新生成不重复追加，CI 重跑、补标或撤回会重算受影响区间。相同文本不擅自去重。

## OSS 协议与缓存

```text
<prefix>/
├── release-android.json       # public-read，完整平台快照
├── release-ios.json           # public-read，完整平台快照
├── release-harmonyos.json     # public-read，预留平台快照
├── .mobile-publish.lock      # private，临时发布锁
├── apk/MonkeyAI-<version>-android-arm64.apk   # 带版本，immutable 长缓存
└── apk/MonkeyAI-latest.apk                    # 固定下载入口，每次 sync 覆盖
```

所有相对 APK 路径基于 APP_RELEASE_URL 目录，不相对任何 JSON 文件。禁止越界、绝对 URL 和协议相对路径；官方 App Store / TestFlight 跳转 URL 是明确例外。

每份 `release-<platform>.json` 只含 `{platform,updatedAt,latest,versions}`，不含 recentVersions 或详情 platforms。iOS 跳转信息只出现在 `release-ios.json`，其他平台快照不携带 `ios` 字段，旧客户端不会解析到内测渠道。platform 必须与请求平台相同；latest 为本平台 `{version,versionCode}`，无已发布版本时为 null，不含 versionInfo 路径。versionCode 采用 YYMMDDNN，与 Android code 和 iOS CFBundleVersion 共用规则。

`apk/MonkeyAI-latest.apk` 只是给人用的固定下载入口，不属于客户端协议，任何快照都不引用它：客户端始终按 JSON 里的带版本路径下载，避免别名被覆盖时拿到正在上传的对象。sync 在带版本 APK、发布标记和三份快照全部落地之后才覆盖它，并以 `no-cache` 写入、公开读和匿名大小/SHA256 校验；重跑较旧 tag 不会把它降级到旧 APK，旧 tag 的 APK 仍可从带版本路径下载。

versions 是内嵌映射 `{ "26.1111.3": { version,publishedAt,changelog,...下载与审计信息 } }`。发布器先根据私有归档 platforms 筛选本平台已发布版本，再按数值版本降序取最近五版；未发布、只在其他平台发布或已撤回的版本不进入该平台快照。latest 为筛选后的最高版本，必在 versions 中；没有发布版本时 latest=null、versions={}。较旧平台发布不受其他平台的新版本挤出窗口。客户端自己排序展示，不依赖对象键顺序；校验 latest 详情、版本码、首次发布时间和下载信息，不从 publishedAt 推测平台状态。旧六版快照仍可被既有客户端解析，但新发布器最多输出五版。窗口截断不删除私有归档或 APK。

完整历史只保存在 WebDAV 单份发布状态中，客户端完全不读 WebDAV。撤回不重置首次发布时间；合并快照不反写原始条目。新文件无 schemaVersion/revision，changelog 无 fromTag/toTag。OSS 不生成或读取独立 versions/*.json、release.json、version-history.json，也没有 versionInfo/versionHistory 引用字段。

APK immutable 长缓存，公开快照 no-cache 并以 ETag/304 重验证，WebDAV 标记 PUT 带 no-store。各 tag 的发布标记先写，OSS 快照随后逐个更新并匿名核验；中断后重跑恢复，不假装跨系统事务。updatedAt 同时大于已有 OSS 平台快照时间至少 1 毫秒。标记写入失败时在更新 OSS 前停止。单平台 latest 与详情在同一个 JSON；下载/安装前重读本平台快照，离线或缓存客户端无法即时撤回。CDN 必须遵守重验证。

旧客户端切换到平台快照协议需要新 APK；发布状态改为 tag 级标记不改变公开协议，无需重打。发布状态不再有中心文件：版本表由 WebDAV `release/` 的 tag 目录、各 tag 的 CI 候选和发布标记重建；标记缺失时该版本视为未发布，需按平台重新标注。仅凭公开五版快照无法重建完整历史，禁止据此猜测。脚本不会自动读取、迁移或删除线上旧对象；旧 OSS 归档/索引在确认后由运维单独处理。

## 客户端与验收

冷启动首屏就绪后静默检查，回前台距上次成功检查超过 6 小时再查，手动成功检查 30 秒内防重复。同一新版本 12 小时内不重复自动提示，记录保存在本机，重启不重置；到期后在下一次符合条件的检查时提示，不使用后台定时弹窗。

更新提示只保留一个原生 sheet，没有二级更新页。sheet 显示版本、全部变更和按平台区分的主按钮；变更区域独立限高（屏高的 34%，120–320pt）超出后内部滚动，不截断条目：Android 先「下载新版本安装包」（按钮实时显示下载百分比），下载中「取消下载」位于进度按钮左侧、同一行排列，不另起一行；下载完成后同一按钮变为「安装新版本」，再次点击才拉起系统安装器；iOS 按 `ios.channel` 显示「前往 App Store 更新」或「前往 TestFlight 更新」，分别打开 `ios.appStoreUrl` 或 `ios.testFlightUrl`（缺省渠道按 `app-store`，兼容旧快照）；鸿蒙显示「前往应用市场更新」并打开 JSON 里的 `harmonyos.downloadUrl`。iOS／鸿蒙跳转成功后关闭提示。

sheet 不接受点空白或下滑关闭，只能用右上角关闭；Android 自建宿主通过不接遮罩关闭实现，iOS 用 `gestureEnabled: false`（同步把 `modalInPresentation` 置真）。已有其他 sheet 或正在显示更新提示时不抢占、不消耗提示额度。空日志使用兜底说明。

设置首页原来的「当前版本」二级页已移除：该行改名为「检查更新」，有候选时行尾显示「小红点 · 新版本 X」，点击直接弹提示；没有候选时先手动检查一次，查到即弹，查不到提示已是最新。侧栏设置图标右上角显示同一颗小红点。完整历史日志入口随二级页一并去掉；提示里展示发布器合并后的全部日志，超出区域高度时滚动查看。

新版本依据本平台快照的 latest.versionCode 与实际安装版本码比较：Android 使用真实 versionCode，iOS 通过 MonkeyDeviceInfo 读取 CFBundleVersion，无效时停止推荐，不推测营销版本。内嵌目标详情核验身份与兼容性，不依据日志非空判断。空数组仅影响文案；只发桌面时不标注手机平台，手机 latest 不推进。鸿蒙快照预留协议，不代表已实现安装能力。Linux 测试不代替 Xcode／真机验收。

准备提示、下载和安装前重新核验本平台快照的 latest；撤回移除对应版本记录，必要时回退或清空 latest，日志区间同时重算。提示里的日志展示快照中「已安装版本 < 版本 ≤ 目标版本」的全部条目，每份 changelog 已由发布器合并跳过版本的日志，客户端不再合并原始归档。客户端不再提供完整历史列表，也不展示窗口外的更早版本。平台筛选和日志合并均在发布器完成，无需重打 APK。Android 使用系统根 HTTPS，不继承业务自签名策略；流式下载后校验大小、SHA256、身份、最低系统、ABI。签名兼容校验由 `AppUpdateModule` 的 `VERIFY_SIGNATURE_COMPATIBILITY` 控制，当前临时关闭（部分 ROM 读不到归档包 signers，导致正常下载也无法安装）；恢复前不能宣称会拦截不同证书的覆盖安装。未知来源授权仅在确认安装时引导，使用专用 FileProvider，不申请全盘存储。拉起安装器不等于安装成功，下次启动核验真实版本并清理旧下载；无断点续传或跨进程恢复。

Android 更新元数据失败时，界面附带结构化诊断码，`MonkeyAppUpdate` 日志记录 `prepare/tls/connect/body/bridge` 阶段、已知 HTTP 状态、最多四层异常类型及有限代码位置；不记录原始异常消息、请求地址、ETag、请求头或响应正文，不放宽 TLS。`bridge` 且 HTTP=200 的异常不能直接判断为网络或系统证书问题。诊断同样需要重编原生包；覆盖安装前需使用原应用的同一签名证书。

更新文件地址从已验证的 APP_RELEASE_URL 目录直接追加白名单路径，包括 release-android.json / release-ios.json。不使用 RN URL 的相对解析推导目录；其行为与 WHATWG 不一致，曾导致错误路径与 404。回归测试覆盖 Node 和 RN 实现。

现有临时签名测试包通常不能直接覆盖升级为正式签名包。Google Play 渠道不能直接复用这套自下载 APK 发行配置，需按商店政策单独移除安装权限并实现商店更新渠道。

本机测试覆盖脚本、协议、CI 配置、UI 和原生编译；真实 WebDAV/OSS 发布、Android 授权/拒绝/取消/签名轮换/覆盖后数据保留、iOS App Store 跳转与地区可用性仍需受控环境及真机验收。未提供实际环境前，不执行线上写入或宣称安装成功。
