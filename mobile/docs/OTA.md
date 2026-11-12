# 移动端完整安装包更新

按次发版的操作入口见 [移动端发版操作：推送 tag 到阿里云 OSS](RELEASE.md)，本文保留协议、配置与客户端约束。

## 分发边界

CI 构建并暂存 WebDAV；人工脚本校验后同步到阿里云 OSS。客户端只读取 OSS 公开 HTTPS 入口，不接触 WebDAV 或写入凭据。Android 下载完整 APK 后由系统确认覆盖安装；iOS 跳转 App Store。本期不做 JS 热更新、差分包、强制升级或鸿蒙安装。

### CI：只在 tag 注入更新入口

在仓库 Actions Variables 配置 `APP_RELEASE_URL`，例如 `https://download.example.com/mobile/`，不带 `/release.json`。`build.yml` 在 Android、iOS、鸿蒙手机端的 tag 构建步骤注入它，PR/main 注入空串，保持不启用 OTA。tag 同时设置 `APP_OTA_REQUIRED=1`，未配置目录即 bundle 构建失败。鸿蒙仅内嵌并校验配置，本期仍无鸿蒙安装更新能力；暂时停用的 `desktop.yml` 鸿蒙组包步骤同步保留这一映射，但未启用 job。

`babel.config.js` 内联变量，`src/build.ts` 是唯一读取入口；Babel、Metro 和 Android Gradle bundle 缓存均感知 URL 变化。URL 必须是无凭据、查询参数或片段的 HTTPS 目录，缺少末尾斜杠时补齐，带 `release.json` 或 `release-<platform>.json` 文件名会被拒绝。Android 只获取该目录下的 `release-android.json`，iOS 只获取 `release-ios.json`；日志、发布状态和下载元数据都已内嵌，一次检查只有一个配置请求，不再读取独立版本或历史索引。APK 仍从同一 base 获取。它是公开配置，不能填 OSS endpoint 或 WebDAV 写入地址。旧包内嵌配置和协议不会随 JSON 迁移而改变，需重新构建安装。

当前公开目录为 `https://release.monkeycode-ai.com/public/monkeyai/mobile/`，发布机 `OTA_PUBLIC_BASE_URL` 使用同一目录。OSS 默认域名可能返回 JSON 正常而 APK 返回 HTTP 400 / `ApkDownloadForbidden`，因此使用已绑定的自定义域名分发，并单独验证 APK 的匿名 GET；此错误不是签名或摘要校验失败。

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

在运行脚本的受控环境注入配置；不要把密钥写入仓库、命令行参数或客户端。本脚本不自动扫描环境文件或本机认证文件。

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
| `ARTIFACTS_WEBDAV` | 现有 WebDAV 根 URL；读取 CI 候选与完整发布状态，写操作还需状态目录 MKCOL/PUT 权限 |
| `ARTIFACTS_WEBDAV_INSECURE` | 仅显式 `1` 时容许内部 WebDAV 自签名，不影响 OSS 或公开下载 TLS |
| `OTA_ANDROID_CERT_SHA256` | 可信正式 APK 签名证书 SHA256，可含冒号；不是私钥 |
| `OTA_IOS_APP_STORE_URL` | 可选官方 `https://apps.apple.com/.../id...`；首次同步前配置，后续才能单独标注 iOS 发布 |

sync 主机需要 Java 和 Android SDK build-tools，通过 ANDROID_HOME / ANDROID_SDK_ROOT 定位，也可指定 ANDROID_AAPT / ANDROID_APKSIGNER。list-changelog、alter-changelog、alter-platforms 不需要 SDK，但必须能访问 WebDAV 状态。写操作需要 WebDAV 返回强 ETag 并支持 If-Match/If-None-Match 条件 PUT；不满足时停止，不降级无条件覆盖。WebDAV 状态目录必须受认证保护，不能作为匿名分发目录。

WebDAV 的 `release/<tag>/.mobile-release-info/` 仍是 CI 原始候选，sync 从中读取并校验原始日志和实际 APK；tag 候选不被人工编辑。完整已同步历史、下载信息、platforms、首次 publishedAt 和人工勘误保存在 WebDAV 的单个 `.mobile-release-state/<scope>.json`，结构为 `{publicBase,updatedAt,versions}`，scope 是规范化 OTA_PUBLIC_BASE_URL（补末尾斜杠）的 SHA256。不同分发目录使用不同状态文件。此文件最多 32 MiB，读取失败不回退 OSS 或空状态；修改公开目录会改变 scope，须先受控迁移状态。

### OSS 锁与权限要求

使用阿里云原生 `ali-oss` SDK。bucket **必须从未启用版本控制**：OSS 在版本控制开启或暂停时忽略 `x-oss-forbid-overwrite`，不能安全地用它取得发布锁，因此脚本会拒绝写入。

RAM 需有 bucket 级 oss:GetBucketVersioning，以及目标 prefix 的 GetObject/PutObject，DeleteObject 可仅授予发布锁。不再需要 oss:ListObjects，不读写 OSS 的 versions/*.json 或其他完整归档。OSS 只保存 APK、三个公开平台快照和私有锁；APK/快照显式 public-read，锁 private。bucket 可保持私有，但不能阻止分发文件公共读取，不能公开锁或设 public-read-write。脚本不修改 bucket 策略、不自动删除旧归档。

所有写命令共享 prefix 下的 `.mobile-publish.lock`，防覆盖创建、每次写前核对持有者，30 分钟后停止写入。正常成功或失败都会按持有者释放锁。不自动抢占过期锁，以免旧请求仍在写；进程被强杀时，先确认没有运行中的发布进程，再由管理员删除该锁对象并重跑。不得在仍有发布操作时手工删除锁。

## 人工操作

### 1. 同步并审阅

```bash
node scripts/publish-mobile-release.mjs sync --tag v26.1111.1 --dry-run
node scripts/publish-mobile-release.mjs sync --tag v26.1111.1
node scripts/publish-mobile-release.mjs list-changelog --version 26.1111.1
```

默认仅同步，WebDAV 状态中的新版本 platforms=[]、publishedAt=null，不触发更新。确认文案后再标注发布；首次同步 CLI 参数仍为 --published-platforms android。公开快照不输出 platforms，只通过本平台 latest 表示推荐版本。

脚本校验真实 APK 的身份和可信签名，上传并验证匿名下载。中间 tag 日志从前序 WebDAV 候选链补齐为 WebDAV 状态中独立的原始日志记录（platforms=[]、publishedAt=null），不改写最新版本原始日志、不重构建中间 APK，缺失时失败。预构建并校验所有平台快照 ≤4 MiB 后，条件写入并读回核验 WebDAV 完整状态，最后逐个发布、匿名校验 OSS 平台快照。后续补齐真实 APK 保留人工勘误和原平台状态。OSS 不写独立版本 JSON。

### 2. 按平台公开发布或撤回

```bash
node scripts/publish-mobile-release.mjs alter-platforms --version 26.1111.1 --add android
node scripts/publish-mobile-release.mjs alter-platforms --version 26.1111.1 --add ios
node scripts/publish-mobile-release.mjs alter-platforms --version 26.1111.1 --remove ios
```

`--add` / `--remove` 接受逗号分隔的 `android,ios,harmonyos`，同一平台不能同时增删。iOS 命令代表操作者已确认目标区域 App Store **实际可下载**；审核通过、上传 archive 或 TestFlight 不等于上架。平台下载元数据不完整时拒绝添加。协议保留 `harmonyos` 标记，但没有鸿蒙官方下载信息时不能标注，本期也不提供鸿蒙安装器。

alter-platforms 每次从 WebDAV 完整发布状态读取原始版本和日志，修改其中的平台状态并条件写回，再重生成 OSS 三个平台快照；不下载 APK、不从其他平台快照复制日志、不回读 OSS 旧版本文件。目标版本必须先 sync。WebDAV 状态已经保存但 OSS 发布中断时，重跑原命令可恢复；三平台文件不保证原子同时更新。

自动按数值版本选取每个平台的最新已发布版本；补标旧版不会覆盖新版。`publishedAt` 只记录首次任一平台发布，后续增删平台不改时间。移除全部平台仍保留历史记录，但不向客户端推荐；不会要求高版本客户端降级。

### 3. 查看与调整条目

```bash
node scripts/publish-mobile-release.mjs list-changelog --version 26.1111.1 --json
node scripts/publish-mobile-release.mjs alter-changelog --version 26.1111.1 --add "优化手机端任务通知。"
node scripts/publish-mobile-release.mjs alter-changelog --version 26.1111.1 --set 1 --text "修复手机端任务通知不准确的问题。" --if-match '<list 返回的 ETag>'
node scripts/publish-mobile-release.mjs alter-changelog --version 26.1111.1 --remove 2 --if-match '<list 返回的 ETag>'
node scripts/publish-mobile-release.mjs alter-changelog --version 26.1111.1 --items-file /tmp/opencode/changelog-items.json --if-match '<list 返回的 ETag>'
```

条目编号从 1 开始。`--items-file` 内容必须是 JSON 字符串数组，可用于排序和批量替换；允许 `[]` 表示无手机变更，但每个已有条目仍必须非空。删除最后一条也允许得到 `[]`。编号操作及整体替换必须匹配上次查看的 ETag，发生冲突重新查看，不能用旧编号重试。写命令均支持 `--dry-run`，预演不创建锁或上传对象。

list-changelog 从 WebDAV 状态读取某版本原始条目，返回按该版本完整记录内容生成的 ETag（不是 OSS 快照 ETag，也不是整个 WebDAV 文件的传输 ETag）。alter-changelog 修改 WebDAV 状态中的原始条目并重生成快照，不改 APK、身份、发布时间、平台状态、CI tag 候选、Git 或桌面 feed。完整 WebDAV 文件另以服务器强 ETag 条件更新，避免并发覆盖。重跑 sync 保留人工编辑；同版本不同 APK 拒绝覆盖，应发更高版本。

所有平台统一按发布间隔合并公开 changelog：某平台上一发布版为 A、当前发布版为 B，则 B 的 changelog.items 是完整归档中 `A < version ≤ B` 的原始条目，按数值版本升序串接，保留每版条目顺序；跳过版本的日志在 B 自身日志之前。首次平台发布汇总此前所有已归档日志。没有后续平台发布的日志不倒灌到旧版本。先按完整归档划定区间、完成合并，再截取最近五次发布，避免窗口外上一版被遗忘；Android、iOS、鸿蒙均适用。比如 Android 发 .1/.2/.3 时各版独立，iOS 发 .1/.3 时 .3 为 .2 日志加 .3 日志。只改快照，不回写原归档；重新生成不重复追加，勘误、补标或撤回会重算受影响区间。相同文本不擅自去重。

## OSS 协议与缓存

```text
<prefix>/
├── release-android.json       # public-read，完整平台快照
├── release-ios.json           # public-read，完整平台快照
├── release-harmonyos.json     # public-read，预留平台快照
├── .mobile-publish.lock      # private，临时发布锁
└── apk/MonkeyAI-<version>-android-arm64.apk
```

所有相对 APK 路径基于 APP_RELEASE_URL 目录，不相对任何 JSON 文件。禁止越界、绝对 URL 和协议相对路径；官方 App Store URL 是明确例外。

每份 `release-<platform>.json` 只含 `{platform,updatedAt,latest,versions}`，不含 recentVersions 或详情 platforms。platform 必须与请求平台相同；latest 为本平台 `{version,versionCode}`，无已发布版本时为 null，不含 versionInfo 路径。versionCode 采用 YYMMDDNN，与 Android code 和 iOS CFBundleVersion 共用规则。

versions 是内嵌映射 `{ "26.1111.3": { version,publishedAt,changelog,...下载与审计信息 } }`。发布器先根据私有归档 platforms 筛选本平台已发布版本，再按数值版本降序取最近五版；未发布、只在其他平台发布或已撤回的版本不进入该平台快照。latest 为筛选后的最高版本，必在 versions 中；没有发布版本时 latest=null、versions={}。较旧平台发布不受其他平台的新版本挤出窗口。客户端自己排序展示，不依赖对象键顺序；校验 latest 详情、版本码、首次发布时间和下载信息，不从 publishedAt 推测平台状态。旧六版快照仍可被既有客户端解析，但新发布器最多输出五版。窗口截断不删除私有归档或 APK。

完整历史只保存在 WebDAV 单份发布状态中，客户端完全不读 WebDAV。撤回不重置首次发布时间；合并快照不反写原始条目。新文件无 schemaVersion/revision，changelog 无 fromTag/toTag。OSS 不生成或读取独立 versions/*.json、release.json、version-history.json，也没有 versionInfo/versionHistory 引用字段。

APK immutable 长缓存，公开快照 no-cache 并以 ETag/304 重验证，WebDAV 状态 PUT 带 no-store。WebDAV 原始状态先写，OSS 快照随后逐个更新并匿名核验；中断后重跑恢复，不假装跨系统事务。updatedAt 同时大于已有 WebDAV 状态和 OSS 平台快照时间至少 1 毫秒。OSS 已有非空发布而 WebDAV 状态缺失时禁止写入，防止清空历史。单平台 latest 与详情在同一个 JSON；下载/安装前重读本平台快照，离线或缓存客户端无法即时撤回。CDN 必须遵守重验证。

旧客户端切换到平台快照协议需要新 APK；此次将后台真源迁往 WebDAV 不改变客户端协议，无需重打。既有部署须先备份旧完整历史，把全部版本、APK 元数据、首次发布时间、平台状态和人工勘误受控迁入正确 scope 的 WebDAV 状态文件，再运行预演。仅凭公开五版快照无法恢复完整原始日志，禁止据此猜测或用 CI 初稿覆盖人工勘误。脚本不会自动读取、迁移或删除线上旧对象；旧 OSS 归档/索引在确认迁移后由运维单独处理。mock 的 webdav-state.json 是本地示例，不进入 OSS 公开包，且没有真实 tag/commit，不能直接作为正式发布状态上传。

## 客户端与验收

冷启动首屏就绪后静默检查，回前台距上次成功检查超过 6 小时再查，手动成功检查 30 秒内防重复。同一新版本 12 小时内不重复自动提示，记录保存在本机，重启不重置；到期后在下一次符合条件的检查时提示，不使用后台定时弹窗。自动提示复用统一原生 sheet，显示版本与前三条变更，空日志使用兜底说明；「稍后」、关闭按钮和下拉关闭均回原页面，「查看更新」进入更新页，返回仍回提示前的页面，不自动下载。已有其他 sheet 或正在查看更新页时不抢占、不消耗提示额度。点击当前版本也可进入更新页，查看累计日志、历史、下载进度并取消下载。

新版本依据本平台快照的 latest.versionCode 与实际安装版本码比较：Android 使用真实 versionCode，iOS 通过 MonkeyDeviceInfo 读取 CFBundleVersion，无效时停止推荐，不推测营销版本。内嵌目标详情核验身份与兼容性，不依据日志非空判断。空数组仅影响文案；只发桌面时不标注手机平台，手机 latest 不推进。鸿蒙快照预留协议，不代表已实现安装能力。Linux 测试不代替 Xcode／真机验收。

准备提示、下载和安装前重新核验本平台快照的 latest；撤回移除对应版本记录，必要时回退或清空 latest，日志区间同时重算。累计日志读取快照中「已安装版本 < 版本 ≤ 目标版本」的发布记录，每版一次；每份 changelog 已由发布器合并跳过版本的日志，客户端不再合并原始归档。最近日志最多五次本平台发布，不单列其他平台独有或未发布版本，不保证完整历史。平台筛选和日志合并均在发布器完成，无需重打 APK。Android 使用系统根 HTTPS，不继承业务自签名策略；流式下载后校验大小、SHA256、身份、最低系统、ABI。签名兼容校验由 `AppUpdateModule` 的 `VERIFY_SIGNATURE_COMPATIBILITY` 控制，当前临时关闭（部分 ROM 读不到归档包 signers，导致正常下载也无法安装）；恢复前不能宣称会拦截不同证书的覆盖安装。未知来源授权仅在确认安装时引导，使用专用 FileProvider，不申请全盘存储。拉起安装器不等于安装成功，下次启动核验真实版本并清理旧下载；无断点续传或跨进程恢复。

Android 更新元数据失败时，界面附带结构化诊断码，`MonkeyAppUpdate` 日志记录 `prepare/tls/connect/body/bridge` 阶段、已知 HTTP 状态、最多四层异常类型及有限代码位置；不记录原始异常消息、请求地址、ETag、请求头或响应正文，不放宽 TLS。`bridge` 且 HTTP=200 的异常不能直接判断为网络或系统证书问题。诊断同样需要重编原生包；覆盖安装前需使用原应用的同一签名证书。

更新文件地址从已验证的 APP_RELEASE_URL 目录直接追加白名单路径，包括 release-android.json / release-ios.json。不使用 RN URL 的相对解析推导目录；其行为与 WHATWG 不一致，曾导致错误路径与 404。回归测试覆盖 Node 和 RN 实现。

现有临时签名测试包通常不能直接覆盖升级为正式签名包。Google Play 渠道不能直接复用这套自下载 APK 发行配置，需按商店政策单独移除安装权限并实现商店更新渠道。

本机测试覆盖脚本、协议、CI 配置、UI 和原生编译；真实 WebDAV/OSS 发布、Android 授权/拒绝/取消/签名轮换/覆盖后数据保留、iOS App Store 跳转与地区可用性仍需受控环境及真机验收。未提供实际环境前，不执行线上写入或宣称安装成功。
