# 七、CI：用 workflow_dispatch 产出指定 profile 的各端安装包

> 依赖 [02](02-PROFILE-CONTRACT.md) 的 CLI、[03](03-DESKTOP-INJECTION.md)、[04](04-MOBILE-INJECTION.md)
> 与 [06](06-BUILD-PIPELINE.md) 的入口改动。涉及文件：`.github/workflows/build.yml`。

## 7.1 前置条件

这一节只是执行层的外壳。工作流能跑之前，必须先合入前面章节的代码，否则 CI 里没有可注入的东西：

| 依赖 | 章节 |
|---|---|
| `oem/` 目录 + `scripts/oem.mjs`（verify / apply / restore） | 02 |
| 桌面：Vite define、electron-vite define、生成版 YAML 与 NSH | 03 |
| 手机：Android 资源重写、iOS plist/storyboard、Harmony string.json、Babel 内联 | 04 |

工作流本身只做三件事：**校验 profile → 调 `oem:apply` → 复用现有构建命令**。
每一步都能在本地等价复现（见 06 §6.6）。

## 7.2 放在 build.yml 里，还是新开 workflow

**推荐：在现有 `build.yml` 加一个 `oem-profile` 输入。**

理由：`build.yml` 的三个桌面 job 靠 YAML 锚点共享同一份步骤
（`defaults: &desktop_defaults` `:638`、`env: &desktop_env` `:641`、`steps: &desktop_steps` `:668`，
被 `:825-828`、`:845-848` 引用）。新建文件**无法跨文件复用锚点**，只能复制约 130 行，
或把桌面步骤抽成 `workflow_call`——后者会同时改动生产发行路径，不适合混进 OEM 首版。

在 `build.yml` 里加输入，diff 只有六处（见 7.5），且 `oem-profile` 为空时行为与现在完全一致。

**新开 `oem-build.yml` 的适用场景**（满足任一才建议）：

- OEM 包需要独立的 runner 标签或独立审批环境
- OEM 包使用完全独立的签名材料与密钥轮换
- 不希望 OEM 构建出现在发行流水线的运行记录里（客户信息考虑）

两种做法的输入契约、注入步骤、产物落点完全相同，7.3–7.9 通用；7.10 给出两份骨架。

## 7.3 输入契约

```yaml
on:
  workflow_dispatch:
    inputs:
      oem-profile:
        description: 'OEM 品牌 profile：oem/ 下的目录名（留空 = 现网品牌）'
        required: false
        type: string
        default: ''
      build-ohos:
        description: '只运行鸿蒙 HAP 构建（跳过 Android / iOS / 桌面）'
        type: boolean
        default: false
```

**为什么用 `string` 而不是 `choice`**：`choice` 的 `options` 静态写在 YAML 里，每加一个客户都要改工作流
文件（还得合到 main 才生效）。用 `string` + 第一道 `verify` 门禁校验，加客户只需新增 `oem/<id>/` 目录。

**命名约束（由脚本强制，不是建议）**：

- profile 必须匹配 `^[a-z0-9][a-z0-9_-]*$`——因为 `scripts/artifact-webdav.mjs:76` 对
  `ARTIFACTS_WEBDAV_PREFIX` 的每一段做 `^[a-zA-Z0-9_-]+$` 校验。
- 版本必须是 `YY.MDD.N`——`webdavDestination`（`:75`）要求版本目录匹配 `^v?\d+\.\d+\.\d+$`。
  因此 **profile 只能进目录前缀，不能进版本号**。

## 7.4 作业图

```text
prepare（校验 profile + 定版本，约 30 秒）
   ├── android                      （if: 未勾 build-ohos）
   ├── ios                          （if: 未勾 build-ohos）
   ├── desktop                      （矩阵：win-x64 / win7-x64 / linux-x64 / linux-arm64）
   ├── desktop-mac-arm64 → desktop-mac-x64   （needs 串行，与现网一致）
   └── ohos                         （needs: prepare + desktop 系列）
```

`prepare` 是唯一新增的 job，其余全部复用现有定义。

## 7.5 六个改动点

| # | 位置 | 改动 | `oem-profile` 为空时 |
|---|---|---|---|
| 1 | `on.workflow_dispatch.inputs`（`:17-22`） | 加 `oem-profile` | 无影响 |
| 2 | workflow 级 `env:`（`:34-49`） | 加 `MONKEYAI_OEM_PROFILE: ${{ inputs.oem-profile }}` | 空串 = default |
| 3 | `concurrency.group`（`:30-32`） | 追加 profile 后缀 | 与现在一致 |
| 4 | 四处签名判定（`:154`、`:347`、`:702`、`:551`） | 条件里再要求 profile 为空 | 与现在一致 |
| 5 | 各 job 的构建步骤 | 前置 `oem:apply` + 传平台专属 env | `apply --brand default` 等价 |
| 6 | 四处 WebDAV 上传 | `ARTIFACTS_WEBDAV_PREFIX` 优先取 OEM 目录 | 与现在一致 |

### 第 3 点必须改

不加 profile 后缀，手动触发的 OEM 构建会触发 `cancel-in-progress`，
把正在跑（或刚触发）的 main / tag 发行构建取消掉：

```yaml
concurrency:
  group: build-${{ github.ref }}${{ inputs.oem-profile && format('-oem-{0}', inputs.oem-profile) || '' }}
  cancel-in-progress: true
```

### 第 6 点

```yaml
ARTIFACTS_WEBDAV_PREFIX: ${{ inputs.oem-profile && format('builds/oem/{0}', inputs.oem-profile) || (github.ref_type == 'tag' && 'release' || '') }}
```

落点会是 `builds/oem/bankx/26.1121.1/linux/x64/`。

⚠️ **不要把 profile 塞进 `version` 目录**（7.3 已说明原因），也**不要改 `artifactName`**：
`writePackageChecksums`（`package.mjs:441`）与 `stageUpdateFeed`（`update-feed.mjs:62`）
都按 `artifactNamePrefixes(productName, version, target)` 过滤产物，改了模板这两处会找不到文件直接失败。

## 7.6 prepare job

```yaml
prepare:
  if: ${{ !(github.event_name == 'workflow_dispatch' && inputs.build-ohos) }}
  runs-on: [self-hosted, linux, x64]
  outputs:
    version: ${{ steps.version.outputs.version }}
    brand: ${{ steps.verify.outputs.brand }}
    brand_json: ${{ steps.verify.outputs.brand_json }}
  steps:
    - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
      with:
        persist-credentials: false
    - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4
      with:
        node-version-file: .nvmrc

    - name: 校验 OEM profile
      id: verify
      run: |
        set -euo pipefail
        brand="${MONKEYAI_OEM_PROFILE:-default}"
        node scripts/oem.mjs verify --brand "$brand" --strict
        node --input-type=module -e '
          import { readFileSync } from "node:fs";
          const b = process.argv[1];
          const p = JSON.parse(readFileSync("oem/" + b + "/brand.json", "utf8"));
          console.log("brand=" + b);
          console.log("brand_json=" + JSON.stringify(p));
        ' "$brand" >> "$GITHUB_OUTPUT"

    - name: 决定版本号
      id: version
      env:
        INPUT_VERSION: ${{ inputs.version }}
      run: |
        set -euo pipefail
        v="${INPUT_VERSION:-$(node -p "require('./apps/desktop/package.json').version")}"
        node --input-type=module -e "
          import { isValidVersion, parseVersion } from './scripts/version-format.mjs';
          if (!isValidVersion(parseVersion(process.argv[1]))) {
            console.error('版本号必须是 YY.MDD.N，收到 ' + process.argv[1]);
            process.exit(1);
          }
        " "$v"
        echo "version=$v" >> "$GITHUB_OUTPUT"
```

`--strict` 的含义：profile 不存在、素材缺失、`accent` 非法、背景超限、鸿蒙分层图标不合规，
一律**失败**（不是警告）。放在第一个 job，避免花了 90 分钟才发现图标尺寸是错的。

### needs 接线

| job | 现状 | 改为 |
|---|---|---|
| `android` | 无 `needs` | `needs: prepare` |
| `ios` | 无 `needs` | `needs: prepare` |
| `desktop` | 无 `needs` | `needs: prepare` |
| `desktop-mac-arm64` | 无 `needs` | `needs: prepare` |
| `desktop-mac-x64` | `needs: desktop-mac-arm64` | `needs: [prepare, desktop-mac-arm64]` |
| `ohos` | `needs: [desktop, desktop-mac-arm64, desktop-mac-x64]` | `needs: [prepare, desktop, desktop-mac-arm64, desktop-mac-x64]` |

`ohos` 的 `if`（`:485`）现在只排除 `cancelled`，加入 `prepare` 后**还要**显式要求它成功：

```yaml
if: ${{ !cancelled() && needs.prepare.result == 'success' && !contains(needs.*.result, 'cancelled') && (github.ref_type == 'tag' || (github.event_name == 'workflow_dispatch' && inputs.build-ohos)) }}
```

## 7.7 各端注入步骤

### Android（构建步骤在 `:214-226`）

```yaml
- name: 注入 OEM 品牌
  run: node scripts/oem.mjs apply --target android --brand "${{ needs.prepare.outputs.brand }}"

- name: 校验注入结果
  run: node scripts/oem.mjs verify --target android --brand "${{ needs.prepare.outputs.brand }}"

- name: 构建 ARM64 prod release APK
  working-directory: mobile/android
  env:
    APP_BUILD_MODE: prod
    APP_VERSION: ${{ needs.prepare.outputs.version }}
    APP_RELEASE_URL: ${{ github.ref_type == 'tag' && vars.APP_RELEASE_URL || '' }}
    APP_OTA_REQUIRED: ${{ github.ref_type == 'tag' && '1' || '' }}
    APP_OEM_ID: ${{ needs.prepare.outputs.brand }}
    APP_OEM_JSON: ${{ needs.prepare.outputs.brand_json }}
  run: |
    ./gradlew assembleRelease --no-daemon -PreactNativeArchitectures=arm64-v8a \
      "-Pandroid.injected.signing.store.file=$ANDROID_SIGNING_STORE_FILE" \
      "-Pandroid.injected.signing.store.password=$ANDROID_SIGNING_STORE_PASSWORD" \
      "-Pandroid.injected.signing.key.alias=$ANDROID_SIGNING_KEY_ALIAS" \
      "-Pandroid.injected.signing.key.password=$ANDROID_SIGNING_KEY_PASSWORD"
```

`APP_OEM_JSON` 必须设在 **gradlew 这一步**：Metro 由 Gradle 的
`createBundleReleaseJsAndAssets` 调起，子进程继承该环境，Babel 在转译时内联进 JS。

### iOS（构建步骤在 `:385-408`）

```yaml
- name: 注入 OEM 品牌
  run: node scripts/oem.mjs apply --target ios --brand "${{ needs.prepare.outputs.brand }}"

- name: 构建 Release archive
  working-directory: mobile
  env:
    MODE: ${{ steps.signing.outputs.mode }}
    PROFILE_UUID: ${{ steps.keychain.outputs.uuid }}
    APP_BUILD_MODE: prod
    APP_OEM_ID: ${{ needs.prepare.outputs.brand }}
    APP_OEM_JSON: ${{ needs.prepare.outputs.brand_json }}
```

启动页名称与标语由 `mobile/scripts/build-ios-launch.mjs` 从 `brand_json` 里取，
不需要额外环境变量。

⚠️ iOS 有一条既有约束不能破：非 tag 构建只出**未签名 archive**（`:354-362`），装不到设备。
OEM 包若要真机分发，必须给该 profile 配独立证书与描述文件（见 7.9）。

### 鸿蒙（构建步骤在 `:568-587`）

```yaml
- name: 注入 OEM 品牌
  run: node scripts/oem.mjs apply --target harmony --brand "${{ needs.prepare.outputs.brand }}"
```

环境变量随 job 级 `env` 传入（`:492-495`）：`APP_OEM_ID`、`APP_OEM_JSON`。
`OHOS_BUNDLE_NAME` 保持现状——首版 `identity.inherit: true`，不改包名。

### 桌面（构建步骤在 `:773-798`）

桌面端**不需要单独一步 apply**——`scripts/package.mjs` 内部会调（见 06 §6.2）。
只需把 profile 传进环境：

```yaml
- name: 构建安装包
  env:
    MONKEYAI_OEM_PROFILE: ${{ needs.prepare.outputs.brand }}
    # …现有全部变量不变…
  run: |
    if [ "${{ github.ref_type }}" = tag ] && [ -z "${{ inputs.oem-profile }}" ]; then
      pnpm exec node scripts/package-ci.mjs ${{ matrix.target }} ${{ steps.signing.outputs.unsigned == 'true' && '--unsigned' || '' }}
    else
      pnpm exec node scripts/package.mjs ${{ matrix.target }} --unsigned --no-update
    fi
```

`[ -z "${{ inputs.oem-profile }}" ]` 是硬条件：OEM 路径会写 `oem/generated/`（gitignore，不影响门禁）
但**不能**走 `package-ci.mjs`，否则发行门禁与更新源配置都会介入（见 06 §6.3–6.4）。

## 7.8 校验门禁

在 06 的五道门（G1–G5）之外，工作流层再加三条：

| # | 位置 | 检查 |
|---|---|---|
| W1 | `prepare` | `oem:verify --strict` |
| W2 | 每端构建前 | `oem:verify --target <platform>` 断言注入结果 = profile（防忘记 apply / 被上次残留覆盖） |
| W3 | 上传前 | 从产物读回品牌：桌面读 `Resources/oem-manifest.json`；Android 用 `aapt dump badging` 比 `application-label`；iOS 读 `.app/Info.plist`；鸿蒙读 HAP 内 `module.json` |

W3 之后还有一条**应用内**门禁，见 [06 §6.5](06-BUILD-PIPELINE.md) 的 G5：连一台未配置品牌的服务端，断言界面显示的是 profile 的值。
这一条不能由读回产物代替——它验证的是运行期三态合并，产物里没有对应信息。

W3 是唯一能证明「装出来的确实是这个客户品牌」的检查。建议至少先做 Android 与桌面——两端的读回工具项目里都已经有了。

## 7.9 签名策略（必须单独决策）

OEM 包最容易卡在这里：客户的包不能用我们的签名，也不该用临时调试签名对外交付。
三种可行路线，按落地成本排序：

| 方案 | 做法 | 适用 | 风险 |
|---|---|---|---|
| **S1 不签名**（建议起步） | 只出未签名/临时签名包，用于客户内部验收；正式包走单独的客户交付流程 | 试点、POC | 客户无法在真机上长期使用 |
| **S2 每 profile 一组 secret** | `ANDROID_KEYSTORE_<PROFILE>_BASE64` 等，按 profile 取 | 客户数 ≤ 5，愿意按客户轮换 | 需验证 GitHub 是否允许对 `secrets` 上下文做动态下标；稳的做法是矩阵里写死`include` 项 |
| **S3 外部签名服务** | 流水线只出未签名包，签名材料存在私有存储，CI 持只读令牌按 profile 拉取 | 客户多、合规要求高 | 多一套凭据管理与审计 |

无论哪种，都要在 `prepare` 里显式判断，**不要默默退回临时签名**——那样交付出去的包装不上，
且很难回溯：

```yaml
- name: 检查签名可用性
  if: ${{ inputs.signing }}
  run: |
    if [ -z "${{ secrets.OEM_SIGNING_ENABLED }}" ]; then
      echo "::error::该 profile 未配置签名材料；请关闭 signing 或补齐 secret"; exit 1
    fi
```

## 7.10 两份骨架

### A. 就地扩展 build.yml（推荐）

```yaml
on:
  push:
    branches: [main]
    tags: ['v*']
  workflow_dispatch:
    inputs:
      build-ohos:
        description: '只运行鸿蒙 HAP 构建（跳过 Android / iOS / 桌面）'
        type: boolean
        default: false
      oem-profile:
        description: 'OEM 品牌 profile：oem/ 下的目录名（留空 = 现网品牌）'
        required: false
        type: string
        default: ''

concurrency:
  group: build-${{ github.ref }}${{ inputs.oem-profile && format('-oem-{0}', inputs.oem-profile) || '' }}
  cancel-in-progress: true

env:
  # …现有全部变量保持不变…
  MONKEYAI_OEM_PROFILE: ${{ inputs.oem-profile }}

jobs:
  prepare:
    if: ${{ !(github.event_name == 'workflow_dispatch' && inputs.build-ohos) }}
    # 见 7.6
  android:
    needs: prepare
    # …现有定义，只加 apply/verify 两步与四个 env…
  ios:
    needs: prepare
  desktop:
    needs: prepare
  desktop-mac-arm64:
    needs: prepare
  desktop-mac-x64:
    needs: [prepare, desktop-mac-arm64]
  ohos:
    needs: [prepare, desktop, desktop-mac-arm64, desktop-mac-x64]
```

### B. 独立 oem-build.yml

```yaml
name: oem-build

on:
  workflow_dispatch:
    inputs:
      profile:
        description: 'oem/ 下的目录名'
        required: true
        type: string
      platforms:
        description: '目标平台'
        required: true
        type: choice
        options: [all, android, ios, ohos, desktop-win, desktop-win7, desktop-linux, desktop-mac]
        default: all
      signing:
        description: '使用该 profile 的正式签名材料'
        required: true
        type: boolean
        default: false

permissions:
  contents: read

concurrency:
  group: oem-${{ inputs.profile }}-${{ github.ref }}
  cancel-in-progress: false      # 交付物，不因重复触发而中断

env:
  MONKEYAI_OEM_PROFILE: ${{ inputs.profile }}
  # …复用 build.yml 的镜像、镜像源与缓存变量…
```

代价：桌面矩阵的锚点无法跨文件复用，要么复制约 130 行，要么把桌面步骤抽成
`.github/workflows/_desktop-build.yml`（`on: workflow_call`）供两边调用。
**抽 `workflow_call` 会同时影响生产发行路径**，建议作为独立重构，不塞进 OEM 首版。

## 7.11 服务器地址与更新源的传递

两个字段在 CI 里走不同的通道，混淆会直接导致「装出来连不上」或「永远收不到更新」。

### 服务器地址：只进前端与客户端常量

`server.url` 由 `oem:apply` 写进生成物，随打包器内联；CI 侧不需要额外环境变量——
只要 `MONKEYAI_OEM_PROFILE` 传对了，两端各自拿到值。

| 端 | 通道 | 生效位置 |
|---|---|---|
| 桌面 | Vite `define`（`__MONKEYAI_OEM__.serverUrl`） | `apps/web/src/features/auth/servers.ts:9` |
| 手机 | Babel 内联（`APP_OEM_JSON`） | `mobile/src/screens/IntroScreen.tsx:94` |
| 技术支持 | 同「服务器地址」通道（桌面 Vite `define` / 手机 Babel 内联） | 桌面 `SupportContacts`、手机 `SettingsScreen` |

### 更新源：桌面两处、手机一处

桌面有「打包期写 `app-update.yml`」与「运行期喂给 `setupUpdater`」两条路径，
手机只有「构建期 `APP_RELEASE_URL`」一条。细节见
[02 §2.7](02-PROFILE-CONTRACT.md)、[03 §3.6](03-DESKTOP-INJECTION.md)、[04 §4.5](04-MOBILE-INJECTION.md)。

在`构建安装包` 步骤（`:773-798`）与手机各构建步骤里，优先级与本地一致：

```yaml
env:
  # 发行参数最高：运维给某个 profile 临时换源时不改 profile 文件
  MONKEYAI_UPDATE_BASE_URL: ${{ github.ref_type == 'tag' && (secrets.MONKEYAI_UPDATE_BASE_URL || vars.MONKEYAI_UPDATE_BASE_URL) || '' }}
  # 手机侧发行 tag 才带更新源；其余情况由 oem:apply 从 profile 兜底
  APP_RELEASE_URL: ${{ github.ref_type == 'tag' && vars.APP_RELEASE_URL || '' }}
  APP_OTA_REQUIRED: ${{ github.ref_type == 'tag' && '1' || '' }}
```

三处必须与现有行为保持一致，否则 OEM 包会破坏现网语义：

| 约束 | 出处 | 说明 |
|---|---|---|
| 非 tag 构建不带 `APP_RELEASE_URL` | `build.yml:219`、`:391`、`:571` | 现有写法是「tag 才取 vars，否则空串」；OEM 只在这个表达式之外补 profile 兜底 |
| 发行 tag 必须有更新源 | `mobile/babel.config.js:75-77` | `APP_OTA_REQUIRED=1` 且无 `APP_RELEASE_URL` 直接抛错 |
| 桌面更新只允许 HTTPS | `apps/desktop/src/main/updater.ts:104` | 仅本机回环允许 `http`；profile 的 `update.url` 必须提前过这条 |

## 7.12 产物落点

| 端 | WebDAV 路径 |
|---|---|
| Android | `builds/oem/<profile>/<version>/android/arm64/` |
| iOS | `builds/oem/<profile>/<version>/ios/arm64/` |
| 鸿蒙 | `builds/oem/<profile>/<version>/ohos/arm64/` |
| 桌面 | `builds/oem/<profile>/<version>/{win,win7,linux,mac}/<arch>/` |

再加一步 `actions/upload-artifact`，名字带 profile，便于在 Actions 页面直接下载给客户：

```yaml
- uses: actions/upload-artifact@... # 与其它 pin 一致
  if: always()
  with:
    name: oem-${{ needs.prepare.outputs.brand }}-${{ matrix.artifact }}
    path: |
      apps/desktop/dist/updates/**
      apps/desktop/dist/SHA256SUMS-*.txt
    retention-days: 14
    if-no-files-found: warn
```

⚠️ **文件名里不要加 profile**。`artifactNamePrefixes` 驱动的校验链（`writePackageChecksums`、
`stageUpdateFeed`、`artifactFiles`）依赖现有命名。不同 profile 的包靠**目录**隔离；
靠上传时重命名会破坏 `SHA256SUMS` 与 `latest*.yml`。

## 7.13 一次完整操作的形态

```text
Actions → build → Run workflow
  分支: main
  oem-profile: bankx
  build-ohos: false
        ↓ 约 40 分钟
prepare ✔ (校验 oem/bankx，版本 26.1121.1)
android ✔ → builds/oem/bankx/26.1121.1/android/arm64/MonkeyAI-26.1121.1-android-arm64.apk
ios     ✔ → builds/oem/bankx/26.1121.1/ios/arm64/MonkeyAI.xcarchive.zip
desktop ✔ → builds/oem/bankx/26.1121.1/{win-x64,win7-x64,linux-x64,linux-arm64}/…
mac     ✔ → builds/oem/bankx/26.1121.1/mac/{arm64,x64}/…
ohos    ✔ → builds/oem/bankx/26.1121.1/ohos/arm64/…
```

交付时按目录取包即可，文件名与现网完全一致——这是「不动 `productName`、不动 `artifactName`」
这条边界带来的直接收益。

## 7.14 CI 专属的坑

| # | 坑 | 表现 | 处理 |
|---|---|---|---|
| 1 | `workflow_dispatch` 输入只在**默认分支**生效 | 新加的 `oem-profile` 在 PR 分支上看不到 | 先合 main 再触发 |
| 2 | `concurrency` 未加 profile | 触发 OEM 构建会取消正在跑的 main / tag 发行 | 7.5 第 3 点 |
| 3 | `release-gate` 要求干净工作区 | OEM 路径若走 `package-ci.mjs`，会以「工作区脏」失败，且错误难懂 | OEM 路径强制 `package.mjs --no-update` |
| 4 | Gradle bundle 任务 up-to-date | 换 profile 后 APK 里仍是旧品牌 JS | `appOemId` 任务输入 + Babel 缓存键含 brandId（04 §4.1、§4.4） |
| 5 | 桌面多目标共用 `apps/web/dist` | 并行时互相清空（现网已有告警，见 `verifyWebPayload` 文案 `package.mjs:310`） | OEM 任务串行，或按 profile 分目录 |
| 6 | 自托管 runner 的持久缓存 | `PNPM_CONFIG_STORE_DIR`、`/ci-cache/gradle` 跨 job 保留 | 缓存本身不用隔离，但要注意 #4 |
| 7 | `prepare` 失败时 `ohos` 被跳过 | `needs.*.result` 含 `failure` 而非 `cancelled` | 7.6 的显式 `needs.prepare.result == 'success'` |
| 8 | 误给 OEM 构建打 `v*` tag | 触发发行门禁与签名要求 | OEM 包不要打 tag；需要时另建 `oem-<profile>-v*` 命名空间 |

> 冷知识：GitHub Actions 的 `workflow_dispatch` 输入是从**默认分支上那份 YAML** 读取的，
> 而不是你这次选中的分支——所以给工作流新增输入参数后，即使在页面上选中 feature 分支运行，
> 看到的仍是旧表单，必须先把工作流改动合进默认分支。
