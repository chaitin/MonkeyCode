# 手机端与鸿蒙双端发行

手机端位于 [`mobile/`](../mobile/README.md)，采用独立 React Native/RNOH 工程，
只控制远端执行设备；桌面端仍包含 runtime，二者不是同一个 UI 的不同尺寸。
维护规则见 [`mobile/guidelines.md`](../mobile/guidelines.md)。

## 构建分层

1. `scripts/build-ohos-desktop.mjs`：注入上游版本，重建桌面壳并 stage，输出 release HAP。
2. `scripts/build-ohos-mobile.mjs`：同一版本注入 JS 与原生清单，输出 prod + release 手机 HAP。
3. `scripts/sign-ohos.mjs`：默认收集两端找到的全部 HAP（只有一端也出 .app）；检查一致性，官方 multiApp 统一 pack.info，再签各 HAP、原样装回模板并签 .app。`--hap` 显式指定单包操作。
4. `scripts/package-ohos.mjs`：保留 CI 入口，编排两端构建与签名，输出校验和。无凭据降级 unsigned，但仍产出双端 .app。

两端 minAPI 20 / targetAPI 26、版本与 bundleName 一致；模块名 electron / entry 唯一。
官方工具还要求两端 multiAppMode 相同；手机 AppScope 保留桌面的 multiInstance/maxCount=1 声明，该模式仅在 2in1 生效。
phone 分发手机 HAP，2in1 分发桌面 HAP，避免双 entry 设备类型交叠。桌面壳不再声明 tablet：executableBinaryPaths 官方限定只在 PC/2in1 生效，声明 tablet 会导致平板安装时报 9568449。
只有 `default` 不能表达正式手机分发目标。应用中文名百智办公，英文名 MonkeyAI。

## 版本与复用

唯一版本来自 `apps/desktop/package.json`。执行 `pnpm version:date` 或 `pnpm release:prepare` 时，
`version.mjs` 一并同步手机 package.json、两个 AppScope、Android 的 versionName/versionCode，
以及 iOS 所有配置的 MARKETING_VERSION/CURRENT_PROJECT_VERSION，发版提交自动包含这些文件。
手机构建时再同步一次作为校验保障，无需先构建鸿蒙才能更新 Android/iOS 版本。
`versionCodeOf` 映射 YYMMDD + 当天两位序号；不要只手工修改 mobile/package.json。
功能 prod、Metro release 和 hvigor release 必须同时成立，不能拿其中一个替代另外两个。

手机通过本地 link 依赖直接引用 `packages/protocol`，优先复用纯类型，不新增手工镜像或生成副本。
REST 原始响应的边界解码与 UI 投影仍由手机维护；不能直接用桌面 IPC 返回类型替代 REST。

依据：本机 OHOS 文档 `application-dev/tools/packing-tool.md` 的「多工程打包」和
`quick-start/application-package-structure-stage.md`。multiApp 重建 pack.info，
校验 module 名唯一以及 bundleName、versionCode、debug、minAPI、targetAPI 一致。
签名 Profile、设备安装和 AGC 上传仍需独立验收；未签名构建成功不代表可分发。

## 本次迁移的验证边界（2026-11-02）

- 手机端干净安装、typecheck、lint 通过；105 个 Jest 套件、1481 条用例通过。
- 已实际生成 prod + release 手机 HAP：26.1031.1 / 26103101，phone，API 20/26，包内 HBC 魔数验证通过。
- Android 已实际生成 ARM64 prod + release APK：26.1031.1 / 26103101，内嵌 Hermes 与版本号，apksigner 校验通过；首轮用临时签名验证，随后用原仓 debug.keystore 重打并覆盖安装到 USB 181QGFYD223TK 与 10.55.4.55；未做正式发行签名。
- 20 条鸿蒙/版本/签名模式回归通过；使用本机官方 SDK 对合成夹具执行 multiApp，检查单双模块 pack.info、包名映射和内层 HAP 字节不变。
- 已在此 worktree 从源码构建 Go/Rust 随包二进制、Web、桌面壳与两个 release HAP；8 个随包文件通过 aarch64 校验，真实双端 unsigned .app 经官方工具组包并通过清单、版本和内层 HAP 字节完整性验证。
- 本次构建环境未提供 MONKEYAI_UPDATE_BASE_URL / MONKEYAI_RUNTIME_PUBLIC_KEY，桌面壳未内嵌 runtime 下载配置；正式发行需提供配置并重建桌面端。
- 鸿蒙未读取本地签名材料、未执行签名、未安装设备或上传 AGC；这些保留为发行验收。
