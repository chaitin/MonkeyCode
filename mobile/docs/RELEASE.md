# 移动端发版操作：推送 tag 到阿里云 OSS

从仓库根目录操作，按顺序完成：**准备两端日志 → 推送 tag → 等待 CI 上传 WebDAV → 人工同步 OSS → 标注平台已发布**。

本文面向发版操作；协议、客户端行为和日志编辑的完整约束见 [OTA.md](OTA.md)。以下版本号、域名和 bucket 均为示例，必须替换成实际值，不能复用已经发布的 tag。

```text
推送 vYY.MDD.N tag
  └─ build.yml：构建、签名、校验
       ├─ Android APK + 移动日志候选 → WebDAV
       ├─ iOS IPA / archive → WebDAV（商店上传、审核、上架另行操作）
       └─ 鸿蒙 HAP / APP → WebDAV（不进入本期手机 OTA 发布器）

人工 sync：读取 WebDAV 候选 → OSS APK + WebDAV 完整发布状态 + OSS 三份平台快照
人工 alter-platforms：标注 android / ios 已发布 → 客户端才推荐更新
```

**CI 不写 OSS，也不自动标注任何平台已发布。只有本地创建 tag 不会触发 CI，必须推送到远端。**

## 1. 首次发版前配置

### GitHub Actions 配置

在仓库 `Settings → Secrets and variables → Actions` 配置：

| 类型 | 名称 | 用途 |
| --- | --- | --- |
| Variable | `APP_RELEASE_URL` | 客户端内嵌的公开目录，例如 `https://download.example.com/mobile/`，不带 `/release.json` |
| Secret（也支持 Variable） | `ARTIFACTS_WEBDAV` | 现有 WebDAV 根目录 URL，CI 需可创建目录和上传文件；如含认证信息，使用 Secret |
| Secret 或 Variable | `ARTIFACTS_WEBDAV_INSECURE` | 内部自签名 WebDAV 使用 `1`；有正常证书时配置 `0` |
| Secrets | `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` | 正式 Android 签名，四项必须齐全 |
| Secrets / Variable | `IOS_CERT_P12_BASE64`、`IOS_CERT_PASSWORD`、`IOS_PROVISIONING_PROFILE_BASE64`；`IOS_EXPORT_METHOD` | iOS 发行签名及导出方式；导出方式默认 `ad-hoc`，商店分发须使用与签名材料匹配的配置 |

`APP_RELEASE_URL` 必须是 HTTPS 目录地址，不带 `/release.json`，不能带用户名、密码、查询参数或片段；缺少末尾斜杠时构建自动补齐。客户端基于此目录获取更新配置和所有分发资源。Android / iOS / 鸿蒙手机端 tag 构建均注入该目录并设置 `APP_OTA_REQUIRED=1`，缺少地址时 JS bundle 构建失败；PR/main 的构建步骤注入空地址和空 required。已配置旧文件地址的 Actions Variable 需要先改为目录再重跑构建；旧安装包不会自动迁移。鸿蒙目前仅内嵌并校验配置，不因此获得安装更新能力。

当前 workflow 的 WebDAV TLS 开关未配置时回退为 `1`；建议明确配置，避免依赖隐式默认。这个开关不会用于 OSS 或客户端公开下载。

鸿蒙继续使用既有签名配置，见 [鸿蒙组包文档](../../docs/OHOS-HAP-PACKAGING.md)；不是此 OSS 发布器的安装包输入。

### 人工发布机配置

发布机需要仓库当前发布脚本及根依赖：使用项目锁定的 Node/pnpm，在仓库根目录运行 `pnpm install --frozen-lockfile`。不要只安装 `mobile/` 依赖，`ali-oss` 位于根工作区。同步 APK 还需要 Java、Android SDK build-tools；通过 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT` 定位，也可指定 `ANDROID_AAPT`、`ANDROID_APKSIGNER`。

| 环境变量 | 配置要求 |
| --- | --- |
| `ARTIFACTS_WEBDAV` | 与 CI 相同的 WebDAV 根目录；所有命令需读取发布状态，写命令还需在独立状态目录 MKCOL/条件 PUT；不要填到 tag 子目录 |
| `ARTIFACTS_WEBDAV_INSECURE` | 人工脚本默认严格验证 TLS，只有明确设为 `1` 才允许内部自签名证书 |
| `OTA_OSS_ENDPOINT`、`OTA_OSS_REGION` | 区域 endpoint 及 SDK region，例如 `https://oss-cn-hangzhou.aliyuncs.com`、`oss-cn-hangzhou` |
| `OTA_OSS_BUCKET`、`OTA_OSS_PREFIX` | bucket 名及可选对象前缀，例如 `example-mobile-downloads`、`mobile` |
| `OTA_OSS_ACCESS_KEY_ID`、`OTA_OSS_ACCESS_KEY_SECRET` | 受限 RAM 凭据；使用 STS 时还需 `OTA_OSS_SECURITY_TOKEN` |
| `OTA_PUBLIC_BASE_URL` | 上述 prefix 对应的匿名公开 HTTPS 目录，例如 `https://download.example.com/mobile/` |
| `OTA_ANDROID_CERT_SHA256` | 独立可信的正式签名证书 SHA256 公钥指纹，可含冒号；不是 APK 文件摘要，也不是私钥 |
| `OTA_IOS_APP_STORE_URL` | `--ios-channel app-store`（默认）使用的官方 `https://apps.apple.com/.../id...` 链接 |
| `OTA_IOS_TESTFLIGHT_URL` | `--ios-channel testflight` 使用的 `https://testflight.apple.com/join/...` 邀请链接；发布内测版时配置 |

凭据由受控环境注入；不要把真实密钥粘贴进仓库、文档或命令参数。脚本只读取进程环境，不自动加载 `.env` 或本机认证文件。非敏感配置示例：

```bash
export OTA_OSS_ENDPOINT='https://oss-cn-hangzhou.aliyuncs.com'
export OTA_OSS_REGION='oss-cn-hangzhou'
export OTA_OSS_BUCKET='example-mobile-downloads'
export OTA_OSS_PREFIX='mobile'
export OTA_PUBLIC_BASE_URL='https://download.example.com/mobile/'
```

OTA_PUBLIC_BASE_URL 与 APP_RELEASE_URL 指向同一公开 HTTPS 目录，不带任何 JSON 文件名；客户端按平台追加 release-android.json 或 release-ios.json。当前均设为 `https://release.monkeycode-ai.com/public/monkeyai/mobile/`。OSS 默认域名可能允许 JSON 而拒绝公网 APK（HTTP 400 / ApkDownloadForbidden），必须使用已绑定自定义域名或 CDN，确认回源 prefix；仅设 public-read 无法解除此限制。修改内嵌目录或协议都需要重编安装包。

### OSS 权限与缓存

1. bucket **必须从未启用版本控制**。已经启用或暂停版本控制均不符合发布锁要求，脚本会拒绝写入。
2. RAM 需要 bucket 级 oss:GetBucketVersioning、目标 prefix 的 GetObject/PutObject；DeleteObject 可仅授予 .mobile-publish.lock。不再列举 OSS，不需要 oss:ListObjects。
3. OSS 仅保存 APK、release-<platform>.json 和私有发布锁，不再读写 versions/*.json。版本历史与平台状态由 WebDAV tag 目录、各 tag 的 CI 候选和 `.mobile-release-info/published.json` 发布标记重建；标记只存 platforms、iOS 渠道链接与鸿蒙应用市场链接，不含 changelog，文案始终取自各 tag 的 CI 候选。写标记需强 ETag/条件 PUT，不能将该目录匿名公开；也不改 CI tag 候选。
4. APK 使用 immutable 长缓存；JSON 使用 `no-cache` 和 ETag。CDN 必须尊重 JSON 重验证，公开地址不得跳转到登录页或其他地址。

## 2. 准备两端日志并推送 tag

先将本次发版代码合入 `main` 并推送到 `origin/main`。运行准备脚本时，本地 `main` 必须与 `origin/main` 一致，工作区只能有 `release-notes/` 内的改动。

### 创建并填写日志

```bash
# 示例版本；替换成此次实际要发的、更高的版本号。
export VERSION='26.1111.2'
export TAG="v${VERSION}"
pnpm release:prepare "$VERSION"
```

首次运行同时创建以下模板后停止，返回退出码 `2` 是正常的待填写状态，不代表已经打 tag：

```text
release-notes/26.1111.2.md          # 桌面日志
release-notes/mobile/26.1111.2.md   # 手机日志
```

按 [日志规范](../../release-notes/guidelines.md) 填写桌面日志；手机日志只写手机已开放、用户可感知的变化，包含适用的共享能力，不复制桌面专属条目。非空手机日志只支持标题、平面列表及条目续行。

**没有手机端变化时，可以将本版本手机日志清空，文件仍需保留并提交。** 例如确认本次仅修改桌面后，清空刚创建的手机模板：

```bash
: > "release-notes/mobile/${VERSION}.md"
```

空文件（或纯空白）转换为 `changelog.items: []`，不要求编写「解决了一些已知问题。」或其他凑数条目。未填写的模板、空列表项、只剩标题的文档仍被拦截，避免把遗漏填写当成无变化。

### 完成准备并推送

```bash
pnpm release:prepare "$VERSION"
git push origin main "$TAG"
```

第二次运行先校验两份日志：桌面日志仍需符合既有非空要求；手机日志允许明确清空，但缺失时会重新创建待填写模板，未填写模板或不支持的结构仍不通过。校验后执行 Web 测试和完整 Win7 前端构建，通过后统一更新桌面/手机/原生版本、提交日志并创建 tag。

也可在第二次运行时传 `--push`，由准备脚本推送 `main` 和 tag；不要重复执行上面两种推送方式。不要修改或移动已经发布的 tag，也不要为补日志重写旧 tag。

## 3. 推送 tag 后，CI 对 mobile 做什么

查看该 tag 对应的 [build.yml](../../.github/workflows/build.yml) 运行。Android、iOS 和鸿蒙 job 各自执行，不以某一个 job 绿色代替其他平台已验收。

### Android：生成可供 OSS 消费的候选

1. 拉取完整历史与 tags，安装手机依赖，运行 TypeScript、lint 和 Jest；从统一版本同步原生配置。
2. 注入 tag 专用 `APP_RELEASE_URL`，构建 ARM64、prod、release APK。正式签名四项齐全时使用正式密钥库；否则告警并退回临时 CI 调试签名。
3. 校验 Gradle 产物版本，归档 APK 并生成 SHA256 清单。正式包名为 `MonkeyAI-<version>-android-arm64.apk`；临时签名包带 `-ci.apk`，不能用于正式 OTA。
4. **仅正式签名 tag** 生成 `.mobile-release-info/`：从 tag 快照读取 `release-notes/mobile/<version>.md`，转换 `changelog.items: string[]`，使用 `aapt` / `apksigner` 检查真实包身份与签名，绑定 APK 和 Markdown 摘要。不会读取工作区新改的日志，也不回退到桌面日志。
5. 上传 APK、校验清单和 Markdown 至 WebDAV，最后上传 `release-entry.json`。候选生成需要合法前序 tag；缺少前序时脚本要求显式 `OTA_BASELINE_TAG`，当前 workflow 未提供此项的自动推断或注入，须另行确认基线后配置构建步骤环境。

### iOS：构建并留存，不自动上架

tag 构建内嵌相同更新入口，执行 Release archive。有证书和描述文件时导出 IPA；缺少签名时只生成未签名 archive ZIP，无法据此宣称可安装或可上架。归档前同时核对包内 `CFBundleShortVersionString` 与统一版本、`CFBundleVersion` 与统一八位版本码一致，生成 SHA256 清单并上传 WebDAV。例如版本 `26.1111.2` 的 `CURRENT_PROJECT_VERSION`、包内 `CFBundleVersion` 和上架 build code 均为 `26111102`。

当前 IPA 归档名仍为 `MonkeyAI-<version>-ios-arm64-ci.ipa`，未签名 archive 为 `MonkeyAI-<version>-ios-arm64-unsigned.zip`；不能把 Android 的 `-ci.apk` 判断规则套到 IPA 名称。商店上传、审核和实际发布需要另行完成；workflow 默认的 ad-hoc 导出物不等于 App Store 已上架。

### 鸿蒙：沿用 HAP / APP 构建

继续构建桌面与手机 HAP、双端 APP，tag 按现有配置选择正式签名或降级未签名，然后上传 WebDAV 的 `ohos/arm64/`。手机构建透传 `APP_RELEASE_URL`、`APP_OTA_REQUIRED`，与 Android/iOS 使用同一套 Babel 校验及内联。本期 `publish-mobile-release.mjs` 不同步这些文件，也不实现鸿蒙安装更新。

### 包产出后的必查文件

相对 `ARTIFACTS_WEBDAV` 根目录，应能看到：

```text
release/v26.1111.2/
├── android/arm64/
│   ├── MonkeyAI-26.1111.2-android-arm64.apk
│   └── SHA256SUMS-android-arm64.txt
├── .mobile-release-info/
│   ├── changelog.md
│   └── release-entry.json
├── ios/arm64/       # IPA 或 archive ZIP，以及校验清单
└── ohos/arm64/      # 既有鸿蒙产物及校验清单
```

**发布 OSS 至少需要正式 APK 和完整 `.mobile-release-info/`。** 当前统一候选由 Android job 生成，即使 iOS 晚些上架，也先同步这份候选；没有直接拿 IPA 独立运行 sync 的流程。只有 `-ci.apk`、候选 JSON 缺失或源摘要不匹配时，先解决 CI 问题，不手工伪造候选。

## 4. 包产出后，人工发布到 OSS

以下命令都在配置好环境的发布机、仓库根目录运行，不需要手工下载 WebDAV 包，也不需要重新构建或重新签名。若换了终端，重新设置 `VERSION` 和 `TAG`。

### 预演并同步

```bash
node scripts/publish-mobile-release.mjs sync --tag "$TAG" --dry-run
node scripts/publish-mobile-release.mjs sync --tag "$TAG"
```

`--dry-run` 会读取 OSS、下载并校验 WebDAV 候选，但不创建发布锁或写入任何远端对象；它不能代替实际上传后的公开下载验证。

实际 sync 会重新校验日志摘要、APK 大小和 SHA256，以及包名、版本、最低系统、ABI、可信正式签名公钥指纹；需要时从前序 WebDAV 候选补齐跳过 tag 的日志。随后取得 OSS 发布锁，按以下顺序写入：

```text
apk/MonkeyAI-26.1111.2-android-arm64.apk
  └─ 验证 APK 公开下载内容
WebDAV release/<tag>/.mobile-release-info/published.json（platforms、iOS 渠道链接与鸿蒙应用市场链接，不含 changelog；写入后读回核验）
release-android.json / release-ios.json / release-harmonyos.json
  └─ 内嵌最新版本及日志、下载元数据，每份上传后核验公开内容
apk/MonkeyAI-latest.apk
  └─ 覆盖为本次 APK（仅当它是已归档最高版本），再核验匿名下载内容
```

OSS 对象位于 OTA_OSS_PREFIX 下，APK 路径以公开根目录为基准。OSS 不写版本归档、IPA、archive、HAP 或 Markdown 副本。各 tag 的发布标记先写入，随后逐个更新 OSS 快照；中断重跑原命令恢复，不承诺跨系统原子事务。

**默认 sync 不推荐更新**：新归档 platforms=[]，不进入任何平台快照；标注对应平台发布后才内嵌该版。APK 同步后仍可匿名访问，“未推荐”不等于“APK 私密”。首次 sync 可加 --published-platforms android（CLI 名称不变）；iOS 内测首发用 --published-platforms ios --ios-channel testflight。建议先同步审阅，再标注发布。

### 确认后开放 Android

```bash
node scripts/publish-mobile-release.mjs alter-platforms --version "$VERSION" --add android --dry-run
node scripts/publish-mobile-release.mjs alter-platforms --version "$VERSION" --add android
```

命令从 WebDAV tag 目录、CI 候选和发布标记重建版本表，修改目标版本的 platforms 并写回标记，再重生成 OSS 三个平台快照。不下载 APK、不人工改写候选、不读 OSS 旧归档。版本需先 sync。筛选本平台已发布记录后数值降序取最近五版；无记录则 latest=null、versions={}。latest 必在窗口内；完整 WebDAV 历史不删，首次 publishedAt 保留。全部写命令都需要 WebDAV，只有 sync 需要 SDK。

Android/iOS/鸿蒙都按各自发布间隔合并日志：上一平台发布版之后、当前版之前的归档日志，按版本升序放在当前版本日志之前；例如跳过 .2 发布 .3，则 .3 的 changelog.items 为 .2 条目加 .3 条目，.2 不单独入列。首次平台发布汇总此前归档。原始归档不改写，重复 sync 不重复追加；勘误、补标和撤回会重新划分区间。先从完整归档合并，再取最近五次平台发布。

客户端只读取本平台一份快照，核验 platform、latest 和内嵌详情的身份、首次发布时间及下载信息，不从详情猜测本平台发布状态。平台过滤由发布器完成，此次调整不需要重打 APK。Android 下载后仍校验并由用户确认安装；对外开放前做同正式签名真机覆盖升级验收。

是否有更新只取决于本平台快照 latest、版本比较和发布／兼容性校验，不取决于日志是否为空。latest.versionCode 与 Android 真实已安装版本码或 iOS 包内 CFBundleVersion 比较，不猜测营销版本。只发桌面时不要 --add android/ios，也可不运行手机 sync。打 tag、构建成功、空日志或默认 sync 不会自动推进手机 latest。

各平台快照的 latest 形态相同（但版本可错峰），例如 release-ios.json 的 latest：

```json
{
  "version": "26.1111.2",
  "versionCode": 26111102
}
```

### 开放 iOS：正式版或 TestFlight 内测

先确认目标链接**实际可用**：正式版需完成 App Store 上传、审核与发布，并确认目标地区实际可下载；内测版需 TestFlight 邀请链接对目标测试者有效。仅审核通过、上传 archive 或 CI 出 IPA 均不算。

```bash
# 正式版：取 OTA_IOS_APP_STORE_URL（默认渠道）
node scripts/publish-mobile-release.mjs alter-platforms --version "$VERSION" --add ios --dry-run
node scripts/publish-mobile-release.mjs alter-platforms --version "$VERSION" --add ios
# 内测版：取 OTA_IOS_TESTFLIGHT_URL
node scripts/publish-mobile-release.mjs alter-platforms --version "$VERSION" --add ios --ios-channel testflight
```

渠道与链接记录在该 tag 的发布标记里：未显式传 --ios-channel 时沿用已记录信息，后续 sync/alter 不会退回其他渠道。执行后，若该版为最高 iOS 已发布版本，release-ios.json.latest 才推进。iOS 不下载 IPA，只跳商店或 TestFlight；缺失下载信息不能用日志编辑补写，需重新标注或修正环境变量，不要手改快照。

### 开放鸿蒙：逐版本指定应用市场链接

鸿蒙内测期每个版本的华为应用市场链接都不同，链接不来自环境变量，而是随命令用 `--download-url` 给出；只接受无凭据的 HTTPS 地址，缺链接会拒绝标注。

```bash
node scripts/publish-mobile-release.mjs alter-platforms --version "$VERSION" --add harmonyos --download-url https://appgallery.huawei.com/app/C123456789 --dry-run
node scripts/publish-mobile-release.mjs alter-platforms --version "$VERSION" --add harmonyos --download-url https://appgallery.huawei.com/app/C123456789
```

链接写入该 tag 的发布标记 `harmonyos.downloadUrl`，重新标注同一版本或后续重建三份快照时沿用，不会串到别的版本；要改就再传一次 `--download-url`。`--download-url` 只能与 `--add harmonyos` 一起使用。鸿蒙不下载 HAP，只在更新提示里跳转应用市场。

### 检查公开结果

有 `curl` 和 `jq` 时可以只读核查：

```bash
curl -fsS -H 'Cache-Control: no-cache' "${OTA_PUBLIC_BASE_URL}release-android.json" | jq '{platform, updatedAt, latest, versions: (.versions | keys)}'
curl -fsS -H 'Cache-Control: no-cache' "${OTA_PUBLIC_BASE_URL}release-ios.json" | jq --arg version "$VERSION" '{platform, latest, detail: .versions[$version]}'
curl -fsSI "${OTA_PUBLIC_BASE_URL}apk/MonkeyAI-${VERSION}-android-arm64.apk"
```

确认 platform 与文件名一致，根级只有 platform/updatedAt/latest/versions；无 recentVersions 或详情 platforms。versions 最多五次本平台发布，latest 指向最高版，无记录则 latest=null、versions={}。目标详情的 publishedAt、身份和摘要正确，APK 可匿名读取；iOS 详情按渠道带 appStoreUrl 或 testFlightUrl。客户端只读平台快照，原始日志/平台标记仅来自 WebDAV，不从 OSS 独立版本 JSON 恢复。标记已指向某平台却缺少对应 CI 候选时，脚本会拒绝重建。详见 [OTA.md](OTA.md#oss-协议与缓存)。

## 5. 发布后勘误、撤回与失败处理

### 修正日志

changelog 只认 CI 产物，**没有人工编辑命令**（`list-changelog`、`alter-changelog` 已移除）。要改文案：

1. 修正 `release-notes/mobile/<version>.md` 并重跑该 tag 的 CI 构建，让 WebDAV 候选更新；
2. 重新执行 `sync --tag v<version>`，平台快照会按新候选重算；
3. 发布状态不含 changelog 副本，因此不会残留旧文案。

注意：重跑 tag 构建会覆盖该 tag 的候选产物；APK 字节必须不变，否则 sync 会以“同版本不同 APK”拒绝覆盖。

### 撤回推荐

```bash
node scripts/publish-mobile-release.mjs alter-platforms --version "$VERSION" --remove android
# 如需同时撤回 iOS，使用 --remove android,ios。
```

撤回保留历史与 APK，不取消已经完成的安装，不保证离线客户端即时感知。latest 会重新选择仍已发布的最高版本；修复已安装版本的问题应发更高版本，而不是覆盖旧 APK。

### 常见阻塞

| 现象 | 处理 |
| --- | --- |
| tag 构建提示缺少 `APP_RELEASE_URL` | 补 Actions Variable 后重跑；不能把更新地址当成运行时配置发给旧包 |
| 只有 `-ci.apk`，或缺少 `.mobile-release-info/` | 核对正式 Android 签名、tag 内手机日志及候选生成步骤；没有候选不能 sync |
| APK 正式证书指纹不匹配，或同版本内容变化 | 核对受控签名配置；不能绕过验证或覆盖已存档 APK，需要变更包内容时发新版本 |
| 公开地址返回 403/重定向，或 CDN 内容不一致 | 核对对象 ACL、阻止公共访问、拒绝策略、域名回源和缓存；已有且被跳过上传的对象不会自动修正 ACL |
| 详情发布状态和入口不一致，或存在遗留发布锁 | 中断后重跑原命令，可扫描全部详情重建入口。锁残留时先确认没有发布进程，再由管理员移除；不得自动抢占或在进程仍运行时删除 |

重复 sync 保留已有平台标记；文案取自 CI 候选，改文案需重跑该 tag 的构建。同版本不同 APK 会被拒绝。补标旧版本不会覆盖更高版本的 latest。所有线上写入都应由发版人员在受控环境执行，脚本测试通过不能替代真实 OSS 分发、Android 安装及 iOS 地区可用性验收。
