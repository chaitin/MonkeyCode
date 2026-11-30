# harmony/

> L2 | 父级: [guidelines.md](../../guidelines.md)

鸿蒙（HarmonyOS / OpenHarmony）工程的源码与构建资产。构建入口是
`scripts/package-ohos.mjs`，与桌面端的 `scripts/package.mjs` 平级；本目录不含可执行脚本。
正式发行先校验 runtime 下载根与公钥；组包入口用本次环境重建共享桌面壳，再复制输出，签名凭据不交给编译子进程。

## 目录

```
harmony/
├── hvigorfile.ts            工程根，DevEco 直接打开这个目录
├── build-profile.json5      三个模块：electron（HAP）、web_engine（HAR）
├── oh-package.json5         ohpm 工程清单；version 随 desktop 版本写入
├── AppScope/                包名、版本、图标、应用级配置
├── electron/                入口模块：7 个 Ability、7 个页面、module.json5
├── web_engine/              官方 Electron OHOS 适配层（49 adapter + 48 jsbinding）
│   └── src/main/resources/resfile/
│       ├── electron icudtl.dat *.pak snapshot_blob.bin locales/ vulkan/   官方 runtime
│       └── resources/       应用产物：app/ web/ design-expert/ tray/ icon.png
├── launcher/                启动引导层：bootstrap.js（预设环境变量）+ shim.js（补宿主缺失的 API）
├── patches/                 6 个第三方依赖补丁，见 patches/README.md
└── docs/                    移植记录与原生模块调研
```

## 哪些内容不进仓库

`electron/libs/`（约 268 MB）与 `web_engine/`（约 178 MB）整体由构建期生成，
`.gitignore` 已排除后者的整棵目录树与前者。来源分两类：

| 内容 | 来源 |
|---|---|
| `libelectron.so` `libadapter.so` `libffmpeg.so` `libvk_swiftshader.so`、`resfile/` 下的 Chromium 资源、`web_engine/` 全部源码 | `harmonyos-app-builder` 镜像里的 `$HARMONY_RUNTIME_DIR` |
| `monkeyai-runtime` `ohmyagent` `office-preview-server` `rg` `deviceinfo.node` `fileshare.node` `netdns.node` `vectorizer.node` | 各 `scripts/*.mjs` 编译产出 |

`netdns.node` 读取系统 DNS 配置。

`deviceinfo.node` 读取设备信息（源码见 `harmony/native/deviceinfo.c`）：
Electron 主进程上报给服务端的 `device.platform` / `device.os_version` 需要
`distributionOSName` 与 `incrementalVersion`，而 `node:os` 在鸿蒙上只有内核版本、
`process.getSystemVersion()` 走的是 `OH_GetDistributionOSVersion`（发行版版本，不是增量构建号）。
模块用 `dlsym(RTLD_DEFAULT, ...)` 查 `OH_*` 符号，找不到时返回空串，由调用方回退：
`distributionOSName` 在未配置 ISV 的构建上本来就是空的，这时上报 `harmonyos`。

`web_engine` 与运行时同版本，升级 Electron 时整块替换；仓库里保留它没有意义，
反而容易与实际运行版本脱节。`electron/` 模块则必须留在仓库里 —— 包名、权限、
`executableBinaryPaths` 都是我们改过的。

## 包名与版本

`bundleName` 可由 `OHOS_BUNDLE_NAME` 覆盖，默认用仓库里的 `com.chaitin.monkeyai`。

版本号不手工维护，也不由 CI 单独设置：`scripts/version.mjs` 的 `writeDesktopVersions`
在发版时（`pnpm release:prepare`）同时写 `apps/desktop/package.json`、`apps/desktop-win7/package.json`、
`harmony/AppScope/app.json5`，以及 `harmony/oh-package.json5` 和 `harmony/electron/oh-package.json5` 的 `version`。
`package-ohos.mjs` 打包时再按同一来源重算一遍，ohpm 清单走 `writeHarmonyOhpmVersions`，避免两处各写一份。

`app.json5` 是带注释的 JSON5，所以 `writeHarmonyVersion` 按字段名逐个替换，不整体解析重写。
ohpm 清单同样只替换 `version` 字符串，不重排文件。
这些文件必须和 desktop 的 version 一致 —— 只改 `package.json` 会让发版提交里的 `app.json5` 停在上个版本，
签一个已有产物时按它命名就会错版本（`sign-ohos.mjs` 因此改成以 HAP 内的 `module.json` 为准）。
ohpm 清单若留着模板版本 `1.0.0`，审核看到的也不是这次发布的版本。

`app.json5` 里的两项由 `apps/desktop/package.json` 的 `version`
（格式 `YY.MDD.N`）推导 ——

| 字段 | 值 | 例（26.1016.7） |
|---|---|---|
| `versionName` | 直接用 desktop 的 version | `26.1016.7` |
| `versionCode` | `YYMMDD` + 两位当天序号 | `26101607` |

这样同一个 tag 打出来的桌面端与鸿蒙版本号一致，`release-gate` 比对的也是同一个版本。

映射函数是 `version-format.mjs` 的 `versionCodeOf`（纯函数、无 fs），
`package-ohos.mjs` 只是转出去给调用点用。`YYMMDD` 从 `parseVersion` 解出来的
`month` / `day` 各补两位，不是拿 `MDD` 直接乘 ——
desktop 的 `MDD` 不补零（9 月 4 日是 `904`），但 versionCode 里必须是 `0904`。

日期位天然单调，八位十进制最大 `99123199`，远低于 HarmonyOS 的 2147483647 上限。
当天序号只有两位，所以一天最多 99 个包；`version-format.mjs` 允许到 65535，
超过 99 时打包直接报错，避免悄悄生成重复的 versionCode。

`compatibleSdkVersion`（`build-profile.json5` 的 `6.0.0(20)`）与签名脚本的
`-compatibleVersion 20` 必须一致，改一处就要同步改另一处。

## 应用名称

桌面启动器取 AppScope 的 `app_name`。两种中文沿用产品名「百智办公」，其余语言显示 MonkeyAI。系统未匹配到语言时读取英文 `base` 资源。桌面快捷方式、托盘入口和任务管理器分别使用 electron 模块的标签。[应用级资源](../AppScope/resources) · [桌面原生资源](../electron/src/main/resources)

## 隐私政策

`EntryAbility.ets` 在创建窗口前读取系统资源 `privacy_document` 和应用级同意记录 `monkeyai_privacy/accepted`。系统配置变化时重新读取文件名。首次启动发生在 Electron 工作台加载之前，正文和操作按钮均使用鸿蒙系统语言。

| 文件 | 职责 |
| --- | --- |
| `ets/pages/NodeHandleWindow.ets`、`ets/pages/Index.ets` | 两种主窗口共用同意状态。同意后分别创建 WebNodeHandleWindow 或 WebWindow。 |
| `ets/pages/PrivacyOverlay.ets` | ArkWeb 控制器就绪后加载当前本地正文。阅读中变更系统语言时重新加载。ArkUI 提供可拖动的标题栏和底部按钮。 |
| `ets/util/Privacy.ets` | 同意后保存记录，拒绝时页面结束当前 Ability。下次启动重新读取同意记录。 |
| `resources/{base,zh,zh_Hant,ja,ko,es,fr,de,ru,ar}/element/string.json` | 为每种系统语言提供正文文件名、提示、同意并继续和不同意并关闭按钮，以及窗口和新建窗口快捷方式文案。 |
| `resources/rawfile/privacy.html`、`privacy_en.html`、`privacy_zh_TW.html`、`privacy_ja.html`、`privacy_ko.html`、`privacy_es.html`、`privacy_fr.html`、`privacy_de.html`、`privacy_ru.html`、`privacy_ar.html` | 保存各自语言的完整九节政策。构包脚本逐语言核对引用文件。 |
| `resources/rawfile/privacy.css` | 提供随包样式、系统深浅配色和随正文方向变化的列表缩进。阿语文档声明从右向左。 |

表中路径相对于 [electron/src/main](../electron/src/main)。本机的桌面语言偏好由 Electron 在进入工作台后读取。

## 权限说明

`web_engine/src/main/module.json5` 来自镜像里的官方版本，仓库不保存它。
`harmony-hap-dep-seed.mjs` 在铺好之后删掉六个与 MonkeyAI 无关的权限：

| 权限 | 级别 | 为什么删 |
|---|---|---|
| `READ_WRITE_DESKTOP_DIRECTORY` | `system_basic` | 不往桌面写文件 |
| `READ_WRITE_DOWNLOAD_DIRECTORY` | `normal`（`user_grant`） | 应用只用自己沙箱内的目录 |
| `READ_WRITE_DOCUMENTS_DIRECTORY` | `normal`（`user_grant`） | 同上，且会多一次授权弹窗 |
| `SYSTEM_FLOAT_WINDOW` | `system_basic` | Tray 由 `StatusBarExtension` 承担，不用系统悬浮窗 |
| `CAMERA` | `normal`（`user_grant`） | 没有拍照或扫码入口，附件全走文件选择器 |
| `DISTRIBUTED_DATASYNC` | `normal`（`user_grant`） | 没有对接接续 |

前三个里 `READ_WRITE_DESKTOP_DIRECTORY` 与第四个是 `system_basic`：apl=normal 的 Profile
带它们会报 `9568289`。hvigor 目前会按 apl 过滤掉 `system_basic` 权限，所以产物里本来就
没有；显式删除是为了让行为不随 Profile 级别变化（换成带 ACL 的 Profile 时不会被悄悄带上）。

`CAMERA` 与 `DISTRIBUTED_DATASYNC` 是审核反馈带出来的：`user_grant` 权限必须同时给
`reason` 与 `usedScene`，官方声明这两条都有缺口。用不到的权限直接删，比编一段用途干净。

### user_grant 权限的 reason 与 usedScene

上架审核会逐条检查 `user_grant` 权限的「为什么用」和「谁在什么时机用」：

- `reason` 引用原生字符串资源。打包脚本为十种桌面语言写入实际用途。
- `usedScene.abilities`：必须写应用里**真实存在**的 UIAbility 名（这里是 `EntryAbility`）
- `usedScene.when`：`inuse` 或 `always`

官方声明里 `MICROPHONE`、`READ_PASTEBOARD` 只有 `reason` 没有 `usedScene`，而且文案是
`xxx requires user_grant permission` 这种占位串，所以 `harmony-hap-dep-seed.mjs` 会把
为上游实际声明的权限补齐使用场景，并将对应文案写入各语言的 `string.json`。已有地区目录中的同名占位文本随之替换。

| 权限 | 文案 |
|---|---|
| `MICROPHONE` | 用于语音输入。 |
| `READ_PASTEBOARD` | 用于在编辑文档时粘贴你复制的内容。 |

文案规范：句式「用于某事」，建议 < 36 个中文字符（72 字符），硬上限 256 字符。

`LOCATION` / `APPROXIMATELY_LOCATION` / `ACCESS_BLUETOOTH` 的 `usedScene.abilities` 还写着
官方样例里的 `FormAbility`，应用里没有这个组件。审核目前只关注 reason 与 usedScene 是否
齐备，尚未因此打回；真要收拾时按上面的规则改成 `EntryAbility` 即可。

`electron/src/main/module.json5` 是仓库里的文件，保持官方原样。

## 设备名

设备名有两个非可选的用途，都不能为空：

- 设备登记 `PUT /api/v1/endpoints/{machine_id}` 的 `device_name`，服务端 `text(..., 128)` 空串直接 400
- 设备作用域的 `DeviceTarget.name`，`parseDeviceTarget` 要求非空，而它挂在每个 IPC 通道前
  —— 一个空名字会让整个界面报 `invalid_device_target`（诊断页、账号、浏览器全部不可用）

`os.hostname()` 在鸿蒙上会返回空串（同一台机器时而为 `desktop`、时而为空），不能当主来源。
取值顺序（`apps/desktop/src/main/os-info.ts` 的 `deviceName()`）：

1. `OH_DeviceManager_GetLocalDeviceNameC()`：系统的本地设备显示名，即用户在「关于本机」里改的名字
2. `OH_GetMarketName()`：出厂传播名，如 `HUAWEI MateBook Pro`
3. `os.hostname()`
4. 产品名

前两项都由 `harmony/native/deviceinfo.c` 导出，用 `dlsym` 查符号：deviceinfo 的库通常已被
适配层加载，DeviceManager 的 `libdevicemanager_ndk.so` 需要显式 `dlopen`。

**不要用 `settings.general.DEVICE_NAME`**：实测 `USER_PROPERTY` 域为空、
`DEVICE_SHARED` 域恒为出厂名，拿不到用户改过的显示名。DeviceManager 那条才是
「关于本机」读的同一份数据，而且有 NDK 版本，不需要 ArkTS 落盘交接。

`ohos.permission.READ_LOCAL_DEVICE_NAME` 是 `system_basic`（API 20+，system_grant）。
没有该权限时该 API 返回**出厂默认名**而不是报错，所以第 1 步失败不会更糟，第 2 步兜住。
声明在 `electron/src/main/module.json5`；要在真机上拿到用户改的名字，
签名 Profile 必须带这条权限的 ACL（`acls.allowed-acls`）。

## 目录持久授权

`dialog.showOpenDialog` 选出来的目录只有**临时授权**：进程活着时能读，进程一退就失效。
HarmonyOS 给了两步 API 把这个临时授权延长成持久的：

1. `OH_FileShare_PersistPermission`（picker 返回时立即调用）
2. `OH_FileShare_ActivatePermission`（**每次进程启动**都要调用一次）

官方 `web_engine` 只在下载目录、书签路径、扩展目录三处做了 persist，没做 activate；
应用自己的项目目录不在其中。所以 MonkeyAI 自己补一条链：

```
dialog:pickFolder (index.ts)
  → persistFileAccess()            持久化刚拿到的临时授权
  → runtime ready 时 restoreProjectAccess()
      → 收集项目目录 + 会话工作目录（session/list 的 cwd）
      → activate() 逐个激活
      → 用 readdir 实测主进程能否访问
```

实现是 `harmony/native/fileshare.c`（N-API，`dlsym` 查 `libohfileshare.so`）
加 `apps/desktop/src/main/ohos-file-access.ts`。

### 两个容易踩错的点

**`CheckPersistentPermission` 不等于「现在能访问」。** 它查的是「这个 URI 有没有
持久化记录」，即使返回 true，进程刚启动时依然是未激活状态，读写会 EACCES。
早期实现拿它做短路条件（已生效就跳过 activate），结果 activate 一次都没被调用，
表现为「日志说有效，但任务和终端仍报 operation not permitted」。
**必须每次启动无条件 activate**，check 只用于日志。

**持久化记录不会自动出现。** 从旧版本选过的目录没有 persist 记录，
activate 会返回 `code 4`（`PERMISSION_NOT_PERSISTED`），只能让用户重新选一次文件夹。

### 沙箱内目录不用处理

`/data/storage/`、`/data/app/el1|el2/` 下的路径本来就有权限，调用 activate 会白报
`INVALID_PATH`。`ohos-file-access.ts` 里的 `SANDBOX_PREFIXES` 负责过滤。

### 装包后必须重启

覆盖安装只换了磁盘上的包，旧进程还在跑旧代码——`hdc install -r` 不会杀掉正在运行的实例。
`sign-ohos.mjs --install` 装完会自动 `aa force-stop` + `aa start`，
白名单用 `hdc shell bm get --udid` 的结果比对（`hdc list targets` 给的是连接序列号）
手动操作时这两条不能漏。`--mode targeted` 用 Targeted-Release Profile
（AGC 的 targeted Profile，`app-distribution-type` 为 `internaltesting`）才能 `--install`；
`--mode release` 只用上架 Profile，签出来的包装不进设备。
没有白名单的 Profile 签出来的包装上去会报 9568322：

```sh
hdc shell aa force-stop com.chaitin.monkeyai
hdc shell aa start -a EntryAbility -b com.chaitin.monkeyai
```

判断设备上跑的是不是新代码，看 `files/bootstrap.log` 的最后一条时间戳。

### 日志怎么读

鸿蒙打包版主进程的 stdout 被 ACE 接走，`console.log` 既不进 hilog 也不落文件。所以：

- `logging.ts` 在鸿蒙上把 logs 目录放成 755、文件 644，`hdc shell cat` 可读
- `harmony/launcher/bootstrap.js` 用 `fileshare.node` 的 `OH_LOG_Print` 把 `console.*`
  转发进 hilog，tag 是 `MonkeyAI`、domain `0x0A11`
- 启动探针写到 `files/bootstrap.log`（644），覆盖「主进程模块加载前」这段空窗

```sh
hdc shell "grep '目录授权' /data/app/el2/100/base/com.chaitin.monkeyai/files/logs/main.log"
hdc shell "cat /data/app/el2/100/base/com.chaitin.monkeyai/files/bootstrap.log"
hdc shell hilog | grep MonkeyAI
```

## 已删除的官方内容

- `account_quick_login/` 与 `electron/src/main/ets/pages/{Login,WebPage}.ets`：
  华为账号一键登录，MonkeyAI 使用自己的登录界面，整条链从未被调用。
- `electron/src/ohosTest/` 与 `electron/src/test/`：官方模板测试桩
  （`expect('abc').assertContain('b')`），没有实际断言。
- `docs/huawei-quick-login.md`：与上面的一键登录配套。

`web_engine` 里 `AppWindow.ShowHuaweiQuickLogin` 的 JSBinding 仍保留 —— 它属于官方
适配层，MonkeyAI 不调用就不会触发。

## docs/

- `monkeyai-port.md`：移植全记录，含上游改动清单与真机行为差异；node-pty 相关段落为历史记录，桌面端已不再带 node-pty。
- `native-modules.md`：sharp / vectorizer / ripgrep 的深度调研与踩坑；node-pty 部分是已移除方案的历史记录（终端改由 runtime 持有）。
- `window-titlebar.md`：自绘标题栏的拖动与三键适配。
- `electron-44-build-plan.md`：自建 Electron 44 runtime 的可行性调研（最终未采用）。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
# 手机端与双 HAP

手机工程保留在 `mobile/harmony/`，不混入本工程的 Electron HAR 和依赖。
两个工程统一 minAPI 20 / targetAPI 26 与上游推导版本；electron 只支持 2in1（executableBinaryPaths 仅在该设备类型生效），entry 只支持 phone。
中文名称统一百智办公，英文 MonkeyAI。构建入口分别为 `build-ohos-desktop.mjs`、`build-ohos-mobile.mjs`；
现有 `package-ohos.mjs` 编排两端；`sign-ohos.mjs` 默认收集两端找到的全部 HAP（只找到一端也出 .app），先以官方 multiApp 统一 pack.info，逐个签 HAP 后原样装回模板并签外层。
完整命令见 [手机端 README](../../mobile/README.md)。签名 Profile 必须匹配同一 bundleName 和正式发行要求。
