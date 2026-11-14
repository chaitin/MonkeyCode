# OHOS HAP 打包

鸿蒙一次构建出两个 HAP：桌面壳（`electron` 模块，设备类型 `2in1`）和手机壳
（`entry` 模块，设备类型 `phone`）。两者包名相同，用官方 `multiApp` 合成一个 `.app`
分发。本文覆盖本地手动打包、签名、CI 打包与排错。

构建入口只有一个：`scripts/package-ohos.mjs`。本地与 CI 调的是同一个脚本，差别只在
门禁是否开启、签名材料从哪来。

## 一、产物

默认落在 `apps/desktop/dist/updates/ohos/arm64/`，同时写
`apps/desktop/dist/SHA256SUMS-ohos-arm64.txt`。

| 文件 | 说明 |
| --- | --- |
| `MonkeyAI-<版本>-ohos-arm64-electron[-unsigned].hap` | 桌面 HAP，约 480 MB |
| `MonkeyAI-<版本>-ohos-arm64-entry[-unsigned].hap` | 手机 HAP，约 34 MB |
| `MonkeyAI-<版本>-ohos-arm64[-unsigned].app` | 双端 App Pack，约 244 MB，AGC 上传用这个 |

上表是 `package-ohos` 的命名（一次走完构建 + 组包）。只用 `sign-ohos` 补签名时，
文件名中间会多一段 `--mode`，例如 `MonkeyAI-<版本>-ohos-arm64-debug-electron.hap`、
`MonkeyAI-<版本>-ohos-arm64-release-unsigned.app`；两者都落在同一目录，靠这段区分，
不会互相覆盖。

未签名产物名带 `-unsigned`，`file` 看是一个普通 zip。`.app` 是外层容器，里面按
`pack.info` 装着两个 HAP；HAP 与 `.app` **必须各自签名**，缺任一层 AGC 上传报
991「非法软件包」。

版本号只有一个来源：`apps/desktop/package.json` 的 `version`。`applyVersion` 把它连同
`versionCodeOf(version)` 写进 `harmony/AppScope/app.json5` 和两处 `oh-package.json5`，
所以产物版本一定等于仓库版本，不会出现「tag 对但包里版本不对」。

## 二、工具链必须配套

下面这条链是锁死的，改任意一环都要整条重验，否则包能打出来但在设备上跑不起来：

```
DevEco command-line-tools 26.0.0.851
  → HarmonyOS SDK 26.0.0.105 (API 26)
    → harmony/build-profile.json5 的 compatibleSdkVersion 6.0.0(20)
      → hap-sign-tool 的 -compatibleVersion 20
        → Electron OHOS 运行时 v40.0.1 (Chromium 144)
```

`scripts/ohos-env.mjs` 会比对 `build-profile.json5` 的 `compatibleSdkVersion`、
`harmony-hap-sign.mjs` 的 `COMPATIBLE_VERSION`、SDK 元数据里的 API 级别，三者不一致直接失败。

| 依赖 | 版本 | 来源 | 在镜像里 |
| --- | --- | --- | --- |
| Node | 24（见 `.nvmrc`） | `.github/workflows/*.yml` 的 setup-node | ❌（镜像自带 `tool/node` v24.14.1，非 CI 路径可用） |
| pnpm（根） | 11.5.0 | 根 `package.json` 的 `packageManager` | ❌（宿主 corepack） |
| pnpm（mobile/） | 10.32.1 | `mobile/package.json`，独立锁文件，**不能混用** | ❌ |
| Go | 1.26.9（`go.mod` 的 `toolchain`） | 镜像 | ✅ `/usr/local/go` |
| Rust | office 用 `rust-toolchain.toml` 的 1.89.0，vectorizer 用 1.96.0 | 镜像 | ✅ 两条都装 `aarch64-unknown-linux-ohos` |
| JDK | 21 | 镜像 | ✅ `openjdk-21-jre-headless` |
| DevEco command-line-tools | 26.0.0.851 | 镜像 `/opt/harmonyos/command-line-tools` | ✅ |
| Electron OHOS 运行时 | v40.0.1 | 镜像 `/opt/harmonyos/electron-runtime` | ✅ |

`harmony/electron/libs/` 与 `harmony/web_engine/` **不进仓库**（`.gitignore` 排除，
约 222 MB）。它们是 hvigor 的必需输入，由 stage 阶段从 `$HARMONY_RUNTIME_DIR` 铺进去。
所以任何一次打包都必须有 `HARMONY_RUNTIME_DIR`。

## 三、本地手动打包

### 3.0 哪些步骤必须在容器里

镜像 `/opt/harmonyos/` 下有两份东西被构建脚本直接读取，缺了对应步骤就失败：

- `command-line-tools/`（`DEVECO_HOME`）：clang + sysroot（编 `.node`、给 Rust 当链接器）、
  `hvigorw`、`ohpm`、`hap-sign-tool.jar`、`app_packing_tool.jar`
- `electron-runtime/`（`HARMONY_RUNTIME_DIR`）：`libs/` 4 个 `.so` 与 `web_engine/` 模块

按「是否需要这两份」划分，**凡是打勾的步骤都走容器，其余步骤在哪跑都一样**：

| 步骤 | `DEVECO_HOME` | `HARMONY_RUNTIME_DIR` | 其它宿主依赖 |
| --- | --- | --- | --- |
| `engine.mjs --os ohos --arch arm64` | — | — | 固定 Go 工具链、子模块 |
| `runtime-go.mjs --os ohos --arch arm64` | — | — | 同上 |
| `office-preview-server.mjs --os ohos --arch arm64` | ✅ | — | 固定 Rust、`aarch64-unknown-linux-ohos` |
| `ohos-native-node-bin.mjs` | ✅ | — | 固定 Rust、`git`（clone vectorizer） |
| `ohos-ripgrep.mjs` | — | — | — |
| `ohos-sharp-wasm.mjs` | — | — | 公网 npm registry |
| `pnpm browser:prepare` | — | — | Go（编宿主平台的 host） |
| `pnpm --filter @monkeyai/web build` | — | — | — |
| `pnpm build:ohos:mobile` | ✅ `hvigorw` / `ohpm` | — | Node（Metro） |
| `pnpm build:ohos:desktop` | ✅ `hvigorw` / `ohpm` | ✅ `seedRuntime` | `java`、`unzip`、`python3`、`git` |
| `pnpm package:ohos` | ✅ | ✅ | 同上 |
| `pnpm sign:ohos` | ✅ 两个 jar | — | `java`、`unzip`、`python3` |

两条推论：

1. **`HARMONY_RUNTIME_DIR` 只有 `package-ohos` / `build:ohos:desktop` 用得上**（`seedRuntime`
   把它铺进 `harmony/electron/libs/` 与 `harmony/web_engine/`）。签名不需要它。
2. **`DEVECO_HOME` 覆盖面更广**，连 `sign-ohos --unsigned` 都要——组 `.app` 调的是
   `app_packing_tool.jar`，与是否签名无关。

所以只有两种自洽的跑法，不要混：

- **全容器**（CI 的做法）：3.1，宿主机只需 Docker 或 podman、git，以及一份 corepack 缓存
  用来装 pnpm（3.1 把它挂进容器代替镜像里的 Node/npm 体系）
- **全宿主**：3.2，宿主机装齐 DevEco + Go + Rust + Rust OHOS target

混着跑的典型症状是属主或工具链版本不一致：容器以 uid 1001 写的 `node_modules`，宿主
uid 1000 再 `pnpm install` 就会重写半棵树；Go/Rust 用镜像里的 1.26/1.89+1.96，宿主版本
不同会产出不同的二进制却看着都成功。

### 3.1 用构建镜像（推荐）

镜像 `chaitin-registry.cn-hangzhou.cr.aliyuncs.com/monkeyai/ohos-hap-builder:latest`
（约 9.7 GB）已经装好上面那一整条链，本机不必装 DevEco。

镜像里**没有 node**，但自带一份可用的：`/opt/harmonyos/command-line-tools/tool/node/bin/node`
（v24.14.1）。pnpm 不在里面，用宿主 corepack 缓存装一个。

宿主上也不必装 Node 24：这份 `tool/node` 可以直接拿来跑 `pnpm install` 和构建脚本。
它目录里同时带 `corepack`、`npm`、`npx`，用它的 corepack 按 `packageManager` 字段装 pnpm 即可
（根是 11.5.0，`mobile/` 是 10.32.1，两者都由该字段决定）：

```bash
# 本机 / 宿主直接跑（也可以先 export 到当前 shell）
export NODE_BIN=/data/dev/toolchains/ohos/command-line-tools/tool/node/bin
export PATH="$NODE_BIN:$PATH"
node --version                    # v24.14.1
corepack enable --install-directory ~/.local/bin >/dev/null
pnpm --version                    # 11.5.0，读的是根 package.json 的 packageManager
npx --yes pnpm@10.32.1 --dir mobile install --frozen-lockfile
```

容器外这么用有一个前提：`NODE_BIN` 指向的必须是完整解开的 command-line-tools，而不是
`/tmp` 下的解包残留；`corepack enable` 会在那个目录里写 `pnpm` / `yarn` 的 shim，
只读挂载时改用 `--install-directory` 指到可写路径（上面已经这么写）。

容器里同理，只是路径换成 `/opt/harmonyos/command-line-tools/tool/node/bin`（3.1 的命令已经这么写）。
注意 `PATH` 里这份 node 要排在前面，否则会用宿主的 Node 或镜像外别处的版本。

下面这条命令会在容器内跑完 3.3 的全部步骤，包括不需要 SDK 的 `engine` / `runtime-go` /
`ohos-ripgrep` / `ohos-sharp-wasm`——镜像里 Go 与 Rust 都有，一起跑完最省事，也避免
两套工具链混出不同产物。

在仓库根目录执行（下面是 podman；换 docker 时去掉 `--userns=keep-id`、
改传 `--user "$(id -u):$(id -g)"`，其余参数相同）：

```bash
# worktree 的 gitdir 在主仓库里，要单独挂进来才能应用 harmony/patches/ 的依赖补丁
GIT_COMMON="$(git rev-parse --path-format=absolute --git-common-dir)"

podman run --rm --userns=keep-id --user "$(id -u):$(id -g)" \
  -v "$PWD":"$PWD" \
  -v "$GIT_COMMON":"$GIT_COMMON":ro \
  -v "$HOME/.cache/node/corepack":/opt/corepack:ro \
  -v "$HOME/.local/share/pnpm/store":"$HOME/.local/share/pnpm/store" \
  -v "$HOME/.cache/electron":"$HOME/.cache/electron" \
  -e HOME=/tmp/home \
  -e COREPACK_HOME=/tmp/corepack \
  -e CI=true \
  -e PNPM_CONFIG_REGISTRY=https://repo.huaweicloud.com/repository/npm/ \
  -e NPM_CONFIG_REGISTRY=https://repo.huaweicloud.com/repository/npm/ \
  -e PNPM_CONFIG_STORE_DIR="$HOME/.local/share/pnpm/store/v11" \
  -e ELECTRON_CACHE="$HOME/.cache/electron" \
  -e PATH=/tmp/home/bin:/opt/harmonyos/command-line-tools/tool/node/bin:/usr/local/cargo/bin:/usr/local/go/bin:/opt/harmonyos/command-line-tools/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  -w "$PWD" \
  chaitin-registry.cn-hangzhou.cr.aliyuncs.com/monkeyai/ohos-hap-builder:latest \
  bash -lc '
    set -e
    mkdir -p /tmp/home/bin
    cp -r /opt/corepack /tmp/corepack
    corepack enable --install-directory /tmp/home/bin pnpm >/dev/null

    pnpm install --frozen-lockfile
    npx --yes pnpm@10.32.1 --dir mobile install --frozen-lockfile

    node scripts/engine.mjs --os ohos --arch arm64
    node scripts/runtime-go.mjs --os ohos --arch arm64
    node scripts/office-preview-server.mjs --os ohos --arch arm64
    node scripts/ohos-native-node-bin.mjs
    node scripts/ohos-ripgrep.mjs
    node scripts/ohos-sharp-wasm.mjs
    node scripts/ohos-env.mjs --artifacts

    pnpm browser:prepare
    pnpm --filter @monkeyai/web build

    node scripts/package-ohos.mjs --skip-gate --unsigned
  '
```

这几条参数不是可选的：

- `--userns=keep-id --user $(id -u):$(id -g)`：镜像默认用户是 `ci(1001)`，本机若是 1000，
  不加会把 `node_modules`、`harmony/` 写成 subuid 属主，宿主 git 与 pnpm 之后都用不了。
  `ohos-env.mjs` 在 CI 里也会比对 workspace 属主，不一致直接失败。
- 挂 git 公共目录：worktree 的 `.git` 是文件，指向主仓库的 gitdir。不挂进来 `git apply`
  会报 `not a git repository`，`harmony/patches/` 下的依赖补丁全部应用失败。
  普通 clone（非 worktree）这一行可以删掉，`.git` 已经在 `$PWD` 里。
- `COREPACK_HOME`：写的是容器内可写路径。镜像里 `/opt/corepack` 只读挂进来，直接指过去
  corepack 会因无法写缓存而失败。
- `CI=true`：容器里没有 TTY。`mobile/` 的 `node_modules` 若与镜像内的 pnpm 记录不一致，
  非 TTY 下 pnpm 拒绝删除并报 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`，
  加上它才会自动重建。
- `PNPM_CONFIG_REGISTRY` / `NPM_CONFIG_REGISTRY`：都指向 `repo.huaweicloud.com/repository/npm/`。
  两个都要：**pnpm 11 起不再读 `npm_config_` 前缀**，只认 `PNPM_CONFIG_`，所以 pnpm 安装依赖
  必须用 `PNPM_CONFIG_REGISTRY`；`NPM_CONFIG_REGISTRY` 是给 `ohos-sharp-wasm.mjs` 里
  `npm pack` 之类的 npm CLI 用的。只设后者时 pnpm 仍走官方源，表现为下载 1000+ 个包、
  每个都慢（与 `.github/workflows/build.yml` 的顶层 env 同口径）。
- 挂 pnpm store 与 electron 缓存：`~/.local/share/pnpm/store` 与 `~/.cache/electron` 挂进容器，
  并用 `PNPM_CONFIG_STORE_DIR` 指到对应版本目录（v11 对应 pnpm 11）。不挂时首次会
  `downloaded 1079 / reused 0` 全量重下，约十几分钟；挂了命中缓存基本秒过。
  `ELECTRON_CACHE` 让 `electron` 的 postinstall 不再去 GitHub 拉二进制。
- `PATH` 覆盖了镜像的默认值，所以**必须把镜像原有的 `/usr/local/cargo/bin` 与
  `/usr/local/go/bin` 带上**。镜像的 `ENV PATH` 是
  `/usr/local/cargo/bin:/usr/local/go/bin:/opt/harmonyos/command-line-tools/bin:...`，
  `go` 与 `cargo` 只在这两个目录里、没软链到 `/usr/local/bin`。漏了它们，
  `engine.mjs` 会报 `spawnSync go ENOENT`、`office-preview-server.mjs` 报 `找不到 cargo`。
  `tool/node/bin` 要排在前面，否则会用到别的 Node。

上面的命令序列就是 3.3 的容器化版本，逐条含义见 3.3；3.1 只交代容器怎么起。

### 3.2 用本机 DevEco（全宿主跑法）

已经有 command-line-tools 与 Electron OHOS 运行时的时候不必进容器。**这条路要求把 3.0 表里
所有宿主依赖都装齐**，少一样就会在某个步骤半路失败：

| 依赖 | 用途 | 缺了的报错 |
| --- | --- | --- |
| DevEco command-line-tools 26.0.0.851 | `DEVECO_HOME`，见 3.0 | `未设置 DEVECO_HOME` / 找不到 clang |
| Electron OHOS 运行时 v40.0.1 | `HARMONY_RUNTIME_DIR` | `未设置 HARMONY_RUNTIME_DIR` |
| JDK 21 | `java -jar` 组包与签名 | `spawnSync java ENOENT` |
| Go 1.26.9（`apps/runtime/go.mod` 的 `toolchain` 行） | engine / runtime / browser host | `go version 与固定工具链不符` |
| Rust 1.89.0 与 1.96.0 + `aarch64-unknown-linux-ohos` | office 与 vectorizer | `缺少 Rust x.y.z 工具链` |
| Node 24、pnpm 11.5.0（根）、pnpm 10.32.1（mobile） | 全部 | — |
| `unzip`、`python3`、`git` | 组包与回读校验 | `spawnSync unzip ENOENT` |

```bash
export DEVECO_HOME=/data/dev/toolchains/ohos/command-line-tools
export DEVECO_SDK_HOME=$DEVECO_HOME/sdk
export HARMONY_RUNTIME_DIR=<含 libs/ 与 web_engine/ 的目录>
export PATH=$DEVECO_SDK_HOME/default/openharmony/toolchains:$DEVECO_HOME/hvigor/bin:$DEVECO_HOME/ohpm/bin:$PATH

node scripts/ohos-env.mjs          # 先验环境，别等到 hvigor 才报错
```

`HARMONY_RUNTIME_DIR` 需要有 `libs/`（4 个 `.so`）和 `web_engine/`（含 `src/main/resources/resfile/`）。
`ohos-env.mjs` 会逐个检查 `RUNTIME_FILES` 里那 8 个文件。

> **这道预检只验「8 个文件存在且可读」，不验大小或内容。** 把 `libelectron.so` 等
> 全部建成 0 字节空文件，`ohos-env.mjs` 依然报「校验通过」，真正失败要等 `seedRuntime` /
> `hvigor` 阶段。本机路径要自己确认是完整的约 224 MB 运行时：
> `du -sh "$HARMONY_RUNTIME_DIR"` 应接近 224 MB，`libs/libelectron.so` 应是几十 MB 量级。

同一套 `DEVECO_HOME` 也是**签名必需**的：`sign-ohos` 要调 SDK 里的 `app_packing_tool.jar`
（`multiApp` 组包）与 `hap-sign-tool.jar`，并且 `java` 要在 `PATH` 里。只准备
`signature/` 材料和密码、不设 `DEVECO_HOME`，会在合成 `.app` 时报
`未设置 DEVECO_HOME`——这一步发生在签名之前，所以连 `--unsigned` 也躲不过。

`hdc` 在 SDK 的 `toolchains/` 目录里（不在 `DEVECO_HOME/bin`），装机时用
`$DEVECO_SDK_HOME/default/openharmony/toolchains/hdc`。

### 3.3 首次构建：从新 clone 到 unsigned 产物

`package-ohos.mjs` 只做「桌面壳 + 两端 HAP + 组包 + 签名」，**不编译**随包二进制、Web 与浏览器扩展。
新 clone 的仓库跑完本节全部命令，会得到两个未签名 HAP 和一个未签名 `.app`；签名见第四节。

每一步都标了该在哪跑：**【容器】** 表示依赖 `/opt/harmonyos`（见 3.0 的表），
不能只跑在宿主机上；**【任意】** 表示两边都能跑，选了容器就一直在容器里。

#### 3.3.1 一次性准备 【容器 / 宿主任选，但要一致】

`vendor/ohmyagent` 是子模块，漏了 `engine.mjs` 直接失败。`mobile/` 不在根 `pnpm-workspace.yaml`
里、用的是自己的锁文件，所以根的 `pnpm install` 不会管它，**必须用 pnpm@10.32.1 单独 install**。

```bash
git clone --recurse-submodules <repo> && cd MonkeyAI
# 已经 clone 但没带子模块：
git submodule update --init --recursive

pnpm install --frozen-lockfile
npx --yes pnpm@10.32.1 --dir mobile install --frozen-lockfile
```

然后是环境变量，两种跑法不一样：

**容器里跑**（3.1）：镜像的 `ENV` 已经设好 `DEVECO_HOME`、`DEVECO_SDK_HOME`、
`HARMONY_RUNTIME_DIR` 和 `PATH`，**不要重复 export**，尤其不要把宿主路径导进容器。
装完依赖直接验证即可：

```bash
node scripts/ohos-env.mjs
```

**宿主机跑**（3.2）：按宿主实际情况 export。

```bash
export DEVECO_HOME=/data/dev/toolchains/ohos/command-line-tools
export DEVECO_SDK_HOME=$DEVECO_HOME/sdk
export HARMONY_RUNTIME_DIR=<含 libs/ 与 web_engine/ 的目录>
export PATH=$DEVECO_SDK_HOME/default/openharmony/toolchains:$DEVECO_HOME/hvigor/bin:$DEVECO_HOME/ohpm/bin:$PATH

node scripts/ohos-env.mjs          # 这一步不过，后面全是白跑
```

#### 3.3.2 六个前置产物 【两条必须进容器，四条任意】

前两条 `office-preview-server` 与 `ohos-native-node-bin` 要读 `DEVECO_HOME` 的 clang/sysroot 与
`node_api.h`，**只能在容器（或已装全 DevEco 的宿主）里跑**；其余四条不碰 SDK。
全容器跑法下六条一起在容器里跑，顺序如下。

**`--os ohos --arch arm64` 不能省**：`engine.mjs` 与 `runtime-go.mjs` 的默认值是
宿主平台，漏了会把文件写进 `resources/bin/linux-x64/`，表现为后面报「缺少 monkeyai-runtime」。

```bash
node scripts/engine.mjs --os ohos --arch arm64
node scripts/runtime-go.mjs --os ohos --arch arm64
node scripts/office-preview-server.mjs --os ohos --arch arm64
node scripts/ohos-native-node-bin.mjs
node scripts/ohos-ripgrep.mjs
node scripts/ohos-sharp-wasm.mjs

node scripts/ohos-env.mjs --artifacts     # 校验下面 8 个文件都在且是 aarch64
```

| 脚本 | 产物（相对仓库根） | 额外前置 |
| --- | --- | --- |
| `engine.mjs --os ohos --arch arm64` | `apps/desktop/resources/bin/ohos-arm64/ohmyagent` | 子模块 `vendor/ohmyagent`、固定 Go 工具链 |
| `runtime-go.mjs --os ohos --arch arm64` | 同上目录 `monkeyai-runtime` + `monkeyai-runtime-LICENSES.txt` | 同上 |
| `office-preview-server.mjs --os ohos --arch arm64` | 同上目录 `office-preview-server` + `font_subtitution.yaml` | **【容器】** `DEVECO_HOME`（clang/sysroot）、固定 Rust + `aarch64-unknown-linux-ohos` target |
| `ohos-native-node-bin.mjs` | 同上目录 `deviceinfo.node`、`fileshare.node`、`vectorizer.node` | **【容器】** `DEVECO_HOME`；首次会 clone vectorizer 到 `.cache/vectorizer-src` |
| `ohos-ripgrep.mjs` | 同上目录 `rg` | 子模块内嵌的 `rg_linux_arm64.gz`（只解压，不编译） |
| `ohos-sharp-wasm.mjs` | `.cache/ohos-sharp-wasm/node_modules/` 下 3 个包 | 公网 npm registry（`npm pack`） |

`ohos-native-node-bin.mjs` 与 `ohos-ripgrep.mjs` 的输出目录写死为 `ohos-arm64`，没有 `--os/--arch` 参数。
sharp 的三个 WASM 包不进 `node_modules` 是为了绕开 `package-native.mjs` 的跨平台原生产物核对。

#### 3.3.3 Web 与浏览器扩展 【任意】

```bash
pnpm browser:prepare                    # 产出 apps/browser-extension/dist
pnpm --filter @monkeyai/web build       # 产出 apps/web/dist
```

鸿蒙只需要 `apps/browser-extension/dist`（`seedWeb` 复制它）；`browser:prepare` 顺带编译的
`monkeyai-browser-host` 是给当前宿主平台的，不影响鸿蒙包。漏了 Web 会得到一个能启动但空白的界面。

#### 3.3.4 组装两端并合包 【容器】

这一步同时要 `HARMONY_RUNTIME_DIR`（seed 铺运行时）与 `DEVECO_HOME`（hvigorw、ohpm、
`app_packing_tool.jar`），**容器外跑不通**。

```bash
node scripts/package-ohos.mjs --skip-gate --unsigned
```

它内部：

```
buildOhosDesktop：applyVersion → 删 apps/desktop/out → 在 apps/desktop 跑 node --run build
                  → seedHarmonyProject（铺运行时 / 二进制 / Web 产物、应用补丁）
                  → hvigorw assembleHap + assembleApp
buildOhosMobile：mobile/scripts/build.mjs --mode prod（Metro 出 Hermes bundle、ohpm install、hvigorw）
                  → 校验包内 hermes_bundle.hbc 的魔数
组包：            multiApp 合成 .app → 产出 SHA256 清单
```

`seedHarmonyProject` 的第一件事就是从 `$HARMONY_RUNTIME_DIR` 铺 `harmony/electron/libs/` 与
`harmony/web_engine/`——两者不进仓库，所以这一步缺环境变量就失败。`applyPatches` 会在
`harmony/web_engine/.../app` 里 `git apply`，worktree 场景要保证 `.git` 可访问（见 3.1 的挂载说明）。

#### 3.3.5 产物与命名 【任意】

```bash
ls apps/desktop/dist/updates/ohos/arm64/
cat  apps/desktop/dist/SHA256SUMS-ohos-arm64.txt
```

| 产物 | 说明 |
| --- | --- |
| `MonkeyAI-<版本>-ohos-arm64-electron-unsigned.hap` | 桌面壳，约 480 MB |
| `MonkeyAI-<版本>-ohos-arm64-entry-unsigned.hap` | 手机壳，约 34 MB |
| `MonkeyAI-<版本>-ohos-arm64-unsigned.app` | 双端 App Pack，AGC 上传这个 |

同时 hvigor 的原始产物留在各自工程目录（`dist/` 里的那三个是复制品），`sign-ohos` 从这里取输入：

```
harmony/electron/build/default/outputs/default/electron-default-unsigned.hap
mobile/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap
```

注意两种入口的命名不同：`package-ohos` 不带模式后缀，`sign-ohos` 带 `--mode`（默认 `release`），
所以签名产物是 `MonkeyAI-<版本>-ohos-arm64-<mode>-electron.hap` 这种形式，不会覆盖上面的 unsigned 文件。

### 3.4 更快的重复打包

依赖和二进制都在时，「只改了一行前端」或「只改了一行鸿蒙 ArkTS」不必跑全流程。
下面每条都要沿用 3.0 的边界：标【容器】的在容器里跑。

```bash
# 【任意】只动了 apps/web —— 但后面那条 package-ohos 要在容器里
pnpm --filter @monkeyai/web build

# 【容器】重打两端并合包
node scripts/package-ohos.mjs --skip-gate --unsigned

# 【容器】只要手机包（需要 hvigorw / ohpm）
pnpm build:ohos:mobile

# 【容器】只要桌面包（需要 runtime + hvigorw）
pnpm build:ohos:desktop

# 【任意】只要单个前置产物（例：只改过 vendor/ohmyagent）
node scripts/engine.mjs --os ohos --arch arm64

# 【容器】重打某个需要 SDK 的前置产物（例：改过 harmony/native 的 C 源码）
node scripts/ohos-native-node-bin.mjs

# 【容器】只补签名，不重打
pnpm sign:ohos --mode debug
```

`package-ohos` 会先删 `apps/desktop/dist/updates/ohos/arm64/`，所以每次都是干净输出；
`build:ohos:desktop` / `build:ohos:mobile` 不删，会覆盖同名的 hvigor 产物。

`seedHarmonyProject` 有一道新鲜度检查：`apps/desktop/out` 必须比 `apps/desktop/src` 新，
`apps/web/dist` 必须比 `apps/web/src` 新，否则报「比源码旧 N 秒，改动不会出现在包里」。
这是刻意硬失败的——忘了重建时 seed 会安静地把上一次产物打进包，表现为「明明改了但设备上没生效」。

### 3.5 低内存机器限制并发

鸿蒙打包的内存峰值主要来自 hvigor 调起的原生 CMake/ninja 编译，Metro 和 ArkTS 不是大头。
需要分两层限制，缺一层仍可能在内存较小的机器上被 OOM 杀掉。

1. **hvigor 任务级**：直接调 `hvigorw` 时加 `--no-parallel` 关闭任务级并行，
   `--optimization-strategy memory` 让编译阶段优先省内存，`--max-old-space-size 4096`
   限制 hvigor 自己的 Node 堆（按机器调整，太小会变成堆 OOM）。
2. **原生 ninja**：`--no-parallel` **不会**限制 CMake 最终调起的 ninja。hvigor 直接执行
   `ninja -C ...`，不经过 `cmake --build`，所以 `CMAKE_BUILD_PARALLEL_LEVEL` 也不生效；
   ninja 默认按「CPU 数 + 2」猜并发（16 核机器是 18 路），这才是 OOM 的主要来源。
   Linux 上用 `taskset` 把整个构建进程树收窄到少量 CPU，ninja 的默认并发会随可见 CPU
   数下降（实测 4 核时默认 6 路）。

`mobile/scripts/build.mjs`、`scripts/build-ohos-desktop.mjs` 与 `package-ohos.mjs` 都把
`hvigorw` 参数写死，没有透传额外参数的开关。要加 `--no-parallel` 时，把手机包拆成
「只出 bundle + 手动 hvigor」两步：

```bash
cd mobile
node scripts/build.mjs --mode prod --version <版本> --version-code <versionCode> --bundle-only

cd harmony
ohpm install
taskset -c 0-3 hvigorw assembleHap --mode module \
  -p product=default -p buildMode=release \
  --no-daemon --no-parallel --optimization-strategy memory --max-old-space-size 4096
```

`--bundle-only` 仍会同步三端版本并校验 Hermes 字节码；手动 hvigor 之后按第六节再核对
HAP 内的 `hermes_bundle.hbc`。只想给现有入口加硬上限时，也可以把整个入口包一层
`taskset`，会连同 Metro、Electron 构建一起限到 4 核：

```bash
taskset -c 0-3 pnpm build:ohos:mobile
taskset -c 0-3 node scripts/package-ohos.mjs --skip-gate --unsigned
```

CI 的 `build.yml` 采用后一种做法：`构建桌面和手机 HAP 及双端 APP` 用 `taskset -c 0-3`
包住 `package-ohos.mjs`，与同一 job 里 `CARGO_BUILD_JOBS=8` 的目的相同。CPU 少于 4 个或
`taskset` 不可用时自动退回不限制；macOS 没有 `taskset`，只能手动拆出 hvigor 加
`--no-parallel`，原生 ninja 的并发无法用标准工具限制。

### 3.6 发行门禁

不带 `--skip-gate` 时 `package-ohos.mjs` 要求：

1. `MONKEYAI_UPDATE_BASE_URL` 与 `MONKEYAI_RUNTIME_PUBLIC_KEY` 都有（`runtimeInstallerConfig`），
   公钥必须是 `-----BEGIN PUBLIC KEY-----` 开头的 Ed25519，误传私钥直接拒绝。
2. `releaseGateProblems` 全过：工作区干净、HEAD 上有 `v<版本>` tag、没有更高的版本 tag、
   HEAD 是 `origin/main` 的祖先（需要先 `git fetch origin main`）。

`--unsigned` **不豁免**这两项，它只跳过签名。本地验证一律用 `--skip-gate --unsigned`。

## 四、签名

### 4.1 本地：材料放 `signature/`

签名材料整体不进仓库，按模式分目录：

```
signature/
├── monkeyai.p12              # 密钥库，两模式共用时可放根下
├── debug/                    # 装机自测用
│   ├── *.cer
│   ├── *.p7b
│   └── monkeyai.p12
└── release/                  # 上架用
    ├── *.cer
    ├── *.p7b                 # --mode targeted 时只认文件名含 targeted 的那份
    └── monkeyai.p12
```

证书与 Profile 由 AGC 下载，文件名各不相同，脚本按扩展名挑，且要求**每种只有一个**匹配，
多了会让它停下。本机现有做法是把 `signature/` 做成指向共用目录的符号链接，
几个 worktree 共用一套材料：

```bash
ln -s /data/dev/projects/ct/inno/monkeyai-desktop/signature signature
```

密码只走环境变量，不接受命令行参数（避免进 shell 历史与 `ps`）：

```bash
export OHOS_KEY_PWD=...      # 私钥密码
export OHOS_STORE_PWD=...    # 密钥库密码
```

材料位置也可用 `OHOS_CERT_PATH` / `OHOS_PROFILE_PATH` / `OHOS_KEYSTORE_PATH` 覆盖。

签名前确认三件事都在位，缺任何一项都会在组包阶段或签名阶段报错：

1. `DEVECO_HOME` 已设（`app_packing_tool.jar` 与 `hap-sign-tool.jar` 来自它），`java` 在 `PATH`
2. `signature/<mode>/` 下有且仅有一个 `.cer` 和一个 `.p7b`，密钥库为 `signature/<mode>/monkeyai.p12`
   或 `signature/monkeyai.p12`
3. hvigor 的两个 `*-unsigned.hap` 还在（见 3.3.5 的两条路径）。`sign-ohos` 读这里，
   不读 `dist/updates/ohos/arm64/`，所以必须先跑过 `package-ohos` 或 `build:ohos:*` 之一

```bash
# 对已构建的两端 HAP 签名并合成 .app（默认 release）
pnpm sign:ohos --mode release

# 定向发布 Profile（文件名含 targeted），共用 release 的证书与密钥库
pnpm sign:ohos --mode targeted

# 调试包，装机自测
pnpm sign:ohos --mode debug

# 装到已连接的设备（只接受显式 --hap；自动合包不能装）
pnpm sign:ohos --mode debug --hap mobile/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap --install
```

运行后产物落在 `apps/desktop/dist/updates/ohos/arm64/`，文件名形式为
`MonkeyAI-<版本>-ohos-arm64-<mode>-{electron,entry}.hap` 与
`MonkeyAI-<版本>-ohos-arm64-<mode>.app`。脚本会回读每个 HAP 与 `.app` 的签名，失败直接退出。

`sign:ohos` 只做后半程：不改版本、不重跑 stage 与 hvigor，把已有产物改名并签名。
产物命名以 **HAP 内 `module.json` 的 versionName** 为准；`app.json5` 被 `git checkout`
还原过时两边会不一致，脚本会提示并按 HAP 命名。

发布证书签的包装不上设备（9568322，系统只信任应用市场来源），装机验证请用 `--mode debug`。

### 4.2 CI：base64 材料

CI 没有文件系统可挂，材料走 Secret 的 base64：

| Secret | 内容 |
| --- | --- |
| `OHOS_CERT_BASE64` | AGC 证书 `.cer` 的 base64 |
| `OHOS_PROFILE_BASE64` | AGC Profile `.p7b` 的 base64 |
| `OHOS_KEYSTORE_BASE64` | 密钥库 `monkeyai.p12` 的 base64 |
| `OHOS_KEY_PWD` | 私钥密码 |
| `OHOS_STORE_PWD` | 密钥库密码 |

`resolveSigningMode` 检查这五项，缺任意一项就**降级为未签名并打 warning**，不阻断出包
（产物名带 `-unsigned`，不能对外分发）。这与桌面端「缺凭据降级」同口径。
签名材料只传给签名子进程，不进入编译子进程。

签名后脚本会 `verifyApp` 回读每个 HAP 与 `.app`，校验不通过直接失败。

## 五、CI 打包

两个工作流共用同一个镜像与同一套脚本，区别只有门禁和签名材料。

### 5.1 PR / main 测试包（`.github/workflows/build.yml`）

同仓 PR 与 main 推送触发，`--skip-gate --unsigned`，不注入任何签名材料。fork PR 不自动执行
（持久 runner + 凭据安全）。

```
checkout（递归子模块，OHMYAGENT_TOKEN）
→ git safe.directory
→ setup-node（.nvmrc）+ pnpm/action-setup
→ pnpm install --frozen-lockfile
   npx --yes pnpm@10.32.1 --dir mobile install --frozen-lockfile
→ node scripts/ohos-env.mjs && pnpm test:ohos && pnpm test:build
→ engine / runtime-go（--os ohos --arch arm64）
→ office-preview-server / ohos-native-node-bin / ohos-ripgrep / ohos-sharp-wasm
   node scripts/ohos-env.mjs --artifacts
→ pnpm browser:prepare
   pnpm --filter @monkeyai/web build
→ node scripts/package-ohos.mjs --skip-gate --unsigned
→ artifact-webdav.mjs --os ohos --arch arm64
```

WebDAV 目录：PR 为 `builds/pr-<number>/<版本>/ohos/arm64/`，main 为 `builds/main/<版本>/ohos/arm64/`，tag 发行统一 `release/<tag>/ohos/arm64/`。
`ARTIFACTS_WEBDAV` 缺失即失败，不回退 GitHub artifact。

### 5.2 tag 发行（`.github/workflows/desktop.yml` 的 `ohos` job）

推送 `vYY.MDD.N` tag 触发，跑在带 `/opt/monkeyai-ci-cache` 卷的 self-hosted runner 上。

```
checkout（完整历史 + tag）→ git safe.directory
→ setup-node + pnpm/action-setup
→ node scripts/signing-mode.mjs ohos false ohos-arm64     # 写 GITHUB_OUTPUT 的 unsigned
→ runtimeInstallerConfig(required)                       # 更新根 + 公钥
→ pnpm install --frozen-lockfile
→ mobile: install + typecheck + lint + test（pnpm@10.32.1）+ pnpm test:ohos
→ pnpm typecheck / pnpm lint / pnpm test:package
→ engine / runtime-go / office-preview-server / ohos-native-node-bin / ohos-ripgrep / ohos-sharp-wasm
→ pnpm browser:prepare && pnpm --filter @monkeyai/web build
→ node scripts/package-ohos.mjs [--unsigned]             # 门禁在脚本内部
→ artifact-webdav.mjs --os ohos --arch arm64
```

`--unsigned` 只在 `resolveSigningMode` 判定降级时传。没配 WebDAV 时走
`actions/upload-artifact`，名字 `monkeyai-ohos-arm64[-unsigned]`。

注意 CI 不跑 `pnpm --filter @monkeyai/desktop build`：桌面壳由 `buildOhosDesktop`
用本次发行环境重新编译，避免复用缺少公钥的旧 `out`。Web 仍要单独先构建。

### 5.3 镜像与 runner

镜像固定写死在 `build.yml`、`desktop.yml`、`ci.yml` 三处，不从 Variable/Secret 读，
升 SDK 时三处与 `Dockerfile.hap-builder` 一起改再重建。镜像在阿里云私有仓库，
runner 上要预先 `docker login`。容器内以 `ci(1001)` 运行，与 runner 用户一致，
不写 `--user`；uid 不一致时 `ohos-env.mjs` 会比对 workspace 属主直接失败。

三者分工：

| 工作流 | 什么时候跑 | 做到哪一步 |
| --- | --- | --- |
| `ci.yml` | PR / main | 环境预检 + `pnpm build:ohos:mobile`，只验镜像与工具链不漂移，不组装 HAP |
| `build.yml` | 同仓 PR / main | 完整双端未签名包，上传 WebDAV 测试目录 |
| `desktop.yml` | `v*` tag | 双端签名发行包 + `.app`，进发行目录 |

## 六、验证清单

打包后按顺序核：

```bash
# 1. 清单与校验和
cat apps/desktop/dist/SHA256SUMS-ohos-arm64.txt
(cd apps/desktop/dist/updates/ohos/arm64 && sha256sum -c ../../../SHA256SUMS-ohos-arm64.txt)

# 2. 包内身份：包名、版本、设备类型
for f in apps/desktop/dist/updates/ohos/arm64/*.hap; do
  unzip -p "$f" module.json | python3 -c "
import json,sys; a=json.load(sys.stdin)
print(a['app']['bundleName'], a['app']['versionName'], a['app']['versionCode'],
      a['module']['name'], a['module']['deviceTypes'])"
done

# 3. 手机包的 Hermes bundle 真的在里面（缺了装完打不开）
unzip -p <手机 HAP> resources/rawfile/hermes_bundle.hbc | head -c 8 | xxd

# 4. 签过的包：签名回读由脚本做，人工可再跑一次 hdc 装机验证
hdc list targets
```

预期：两个 HAP 包名都是 `com.chaitin.monkeyai`，版本一致；`electron` 是
`['2in1']`，`entry` 是 `['phone']`；HBC 前 8 字节是 `c61fbc03c103191f`。

## 七、常见问题

| 现象 | 原因与处理 |
| --- | --- |
| `未设置 HARMONY_RUNTIME_DIR` | 用镜像或本机指定含 `libs/` 与 `web_engine/` 的目录 |
| 签名阶段报 `未设置 DEVECO_HOME` | 组 `.app` 要 SDK 的 `app_packing_tool.jar`；设 `DEVECO_HOME` 并确保 `java` 在 `PATH` |
| `ohos-env --artifacts` 报缺少 `monkeyai-runtime` / `ohmyagent` | 前置脚本漏了 `--os ohos --arch arm64`，产物落到 `resources/bin/linux-x64/` |
| `找不到 apps/browser-extension/dist` | 漏了 `pnpm browser:prepare` |
| `找不到 .cache/ohos-sharp-wasm/node_modules` | 漏了 `node scripts/ohos-sharp-wasm.mjs`；它走公网 npm，需能访问 registry |
| `找不到 vendor/ohmyagent` / 引擎源码缺失 | 子模块没拉：`git submodule update --init --recursive` |
| 手机端 `build.mjs` 报缺依赖 | `mobile/` 没用 pnpm@10.32.1 单独 install |
| `libs 缺少 xxx` / `libs 混入清单之外的文件` | 上一次构建的残留，或 stage 没跑完；清 `harmony/electron/libs/arm64-v8a` 重来 |
| `xxx.patch 无法应用` + `not a git repository` | worktree 的 gitdir 没挂进容器 |
| 产物属主变成 subuid / 宿主 git 报 dubious ownership | 容器没加 `--user $(id -u):$(id -g)` |
| `apps/desktop/out 比源码旧 N 秒` | 忘了 `pnpm --filter @monkeyai/desktop build`；`package-ohos` 会重编，单独跑 `build:ohos:desktop` 时要自己补 |
| `apps/web/dist 比源码旧` | 忘了 `pnpm --filter @monkeyai/web build` |
| `pnpm` 版本不对 / mobile 装不上 | 根与 `mobile/` 是两个锁文件，mobile 必须用 `pnpm@10.32.1` |
| `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` | 容器内没有 TTY，pnpm 不敢删旧的 `mobile/node_modules`；加 `-e CI=true` |
| `pnpm install` 下载极慢 / 全是 `reused 0` | 没设 `PNPM_CONFIG_REGISTRY`。pnpm 11 不读 `npm_config_`，只认 `PNPM_CONFIG_` |
| `electron` postinstall 卡在 GitHub | 挂 `~/.cache/electron` 并设 `ELECTRON_CACHE` |
| `hvigor ERROR: 00303137 ... No npmrc file is matched` | 容器 `HOME` 下没有 `.npmrc`。hvigor 紧接着会自己 `Installing dependencies...` 装好插件，构建照常完成，**可忽略**；想消掉这条就在启动脚本里写 `printf 'registry=%s\n' "$NPM_CONFIG_REGISTRY" > /tmp/home/.npmrc` |
| `ERR_PNPM_FROZEN_LOCKFILE_WITH_OUTDATED_LOCKFILE` + `packageManagerDependencies` | `packageManager` 的 pnpm 大版本与锁文件不符。根锁定 11.5.0，用 pnpm 12 装会把自身写进锁文件。先 `corepack pnpm --version` 确认版本，不要手改锁文件 |
| `找不到 hap-sign-tool.jar` | `DEVECO_HOME` 指向的 SDK 不完整 |
| 装到设备报 `9568322` | 用了发布证书；装机换 `--mode debug` |
| AGC 上传报 `991 非法软件包` | HAP 或 `.app` 有一层没签；两者都要签 |
| `compatibleSdkVersion(20) 与签名脚本不一致` | 改 `build-profile.json5` 时没同步 `COMPATIBLE_VERSION` |

## 八、相关文件

| 路径 | 作用 |
| --- | --- |
| `scripts/package-ohos.mjs` | 编排入口：两端构建 + 组包 + 签名 + 清单 |
| `scripts/build-ohos-desktop.mjs` | 桌面壳：写版本、重编、stage、`assembleHap`/`assembleApp` |
| `scripts/build-ohos-mobile.mjs` | 手机端：Metro 出 bundle、原生构建、HBC 魔数校验 |
| `scripts/harmony-hap-dep-seed.mjs` | stage：铺运行时 / 二进制 / Web 产物，应用 `harmony/patches/` |
| `scripts/harmony-hap-sign.mjs` | 签名层：`multiApp` 合成 `.app`，签 HAP 与 `.app`，回读校验 |
| `scripts/sign-ohos.mjs` | 本地签名入口，只处理已有产物 |
| `scripts/signing-mode.mjs` | 凭据齐全度判定，决定是否降级 unsigned |
| `scripts/ohos-env.mjs` | 环境与随包二进制的只读校验（`--artifacts` 查产物） |
| `.github/ci-image/Dockerfile.hap-builder` | 构建镜像定义，SDK 与运行时的来源 |
| `harmony/docs/guidelines.md` | HAP 结构、随包二进制来源、依赖补丁 |
| `docs/MOBILE.md` | 手机端与双端合包的边界 |
