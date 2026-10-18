# 自建 Electron 44 (Chromium 152) 鸿蒙 runtime — 可行性与步骤

## 结论先说

**Electron 44 目前不可行；连 Electron 40 也无法自行编译，只能吃官方预编译 release。**

- 官方鸿蒙移植的**二进制**已到 **Electron 40 / Chromium 144**（本仓库 `vendor/` 那份）。
- 但官方鸿蒙移植的**源码适配层**（`openharmony-sig/electron`）只到 **Electron 37.2.0 / Chromium 138**。
- Chromium 144 的源码本身公开（manifest `144_trunk` / `144_sync`），但那是 **ArkWeb** 形态，不含 Electron 适配层。
- Electron 44 = **Chromium 152**：manifest 最高只到 144，**底座和适配层都缺**。

## 版本对照（实测 / 官方发布）

| Electron | Chromium | Node | 鸿蒙公开源码适配层 | 鸿蒙二进制 |
|---|---|---|---|---|
| 34 | 132 | 20.18.1 | `master`（`pc_chromium_132`） | 有 |
| 37 | 138 | 20.x | `electron-v37.2.0-openharmony`（`pc_chromium_138`） | 有 |
| **40** | **144** | 24 | **无**（Chromium 144 仅有 ArkWeb 形态） | **有**（本仓库 vendor） |
| 41 | 146 | 24 | 无 | 无 |
| 42 | 148 | 24 | 无 | 无 |
| 43 | 150 | 24 | 无 | 无 |
| **44** | **152** | 24 | **无** | **无** |

> 数据来源：`releases.electronjs.org`、`endoflife.date/electron`，以及本仓库 `git ls-remote` 与 release 包内容。

## 硬性前置条件

| 项 | 要求 | 当前机器 | 结论 |
|---|---|---|---|
| 磁盘 | > 200 GB（openharmony-sig 口径）/ 100 GB（论坛口径，源码 60 GB） | 95 GB 可用 | **不满足** |
| 内存 | ≥ 32 GB | 62 GB | 满足 |
| CPU | x86_64 多核 | 16 核 | 满足（4 核需 14 h，16 核预计 4-6 h） |
| 工具链 | Ubuntu 22.04 + `ohos_sdk`（随 Electron 源码自带） | 已具备 command-line-tools 26.0.0.851 | 部分满足 |

**因此第一步是解决磁盘**：按 openharmony-sig 口径需清出 ≥ 250 GB，或挂一块新盘。

## 官方编译渠道（社区文档实测补充）

华为开发者论坛的《如何编译electron源码》(topic/0201192388807657347) 给出了官方编译流程，几个关键事实：

**1. 官方源码走华为云 CodeHub 私有仓库，不是 gitcode 公开仓库**

```bash
git clone https://codehub.devcloud.cn-north-4.huaweicloud.com/b19f5ea8ffd4492ea8c06ca2ebf3f858/chromium-electron-release.git
```

需要**华为账号 + 实名认证 + 设置 HTTPS 密码/SSH 密钥**。公开的 `gitcode.com/openharmony-sig/electron` 只是指导文档 + 补丁，完整 Chromium 源码在私有库里。

**2. 该仓库的分支表只到 Electron 37**

| 分支 | Chromium |
|---|---|
| `xxx/114.0.5735.248-xxx` | Electron 25 |
| `xxx/132.0.6834.161-xxx` | Electron 34 |
| `xxx/138.0.7204.45-xxx` | Electron 37 |

文档更新于 2026-06，**没有 Electron 40/44 的源码分支**。也就是说本仓库 vendor 里的 Electron 40 二进制 release ，
其源码并未通过公开渠道给出。

**3. 构建参数（与 openharmony-sig 文档不同）**

| 项 | 论坛文档 | openharmony-sig README |
|---|---|---|
| 磁盘 | 100 GB（源码 60 GB） | > 200 GB |
| 内存 | 32 GB | 32 GB |
| CPU | 4 核 | 未写 |
| 耗时 | 14 h @ 4 核 | 未写 |
| 构建命令 | `nohup ./build.sh > build.log & 2>&1` | `./electron_build.sh` |

**4. FAQ 里两条有诊断价值的**

- `clang++: error: unable to execute command: Killed` / `linker command failed due to signal`
  → 内存不足（链接阶段最吃内存），最低 32 GB。
- `the asm! macro is not allowed in naked functions`
  → **仓库自带工具链只能编译它对应的那个 Chromium 版本**。跨版本用同一套工具链会直接失败。

第 4 条尤其重要：它说明**"只换 Chromium 源码、不换工具链"这条路走不通**，进一步坐实了前向移植的难度。

## 公开源码可得性（实测 `openharmony-tpc/manifest`，2026-10）

> 之前本文断言「Chromium 144 没有 manifest」——**这是错的**，当时没查 manifest 仓库。以下是实际核查结果。

manifest 仓库（`https://gitcode.com/openharmony-tpc/manifest.git`）公开可访问，实测分支：

| Chromium | manifest 分支 | 是否公开 | 备注 |
|---|---|---|---|
| 143 | `143_trunk` | 公开 | |
| **144** | **`144_trunk` / `144_sync` / `144_sync_20260610`** | **公开** | `144_trunk` 指向 `chromium_src_144` @ `144.0.7559.59` |
| 148 / 150 / 152 | — | **不存在** | Electron 42/43/44 无对应源码 |

**Chromium 144 的鸿蒙源码确实公开**，但两个渠道的形态不同：

1. `144_trunk` → 纯 Chromium 144 镜像仓 `chromium_src_144`。
   实测其根目录**没有** `ohos/`、`ohos_sdk/`（对比 132 的 `chromium_src` 有这两个目录），
   即**不含鸿蒙构建脚本与工具链**。
2. `144_sync` → 走 ArkWeb 形态：
   ```xml
   <project name="chromium_src" path="src" revision="144_sync">
     <linkfile dest="build_arkweb.sh" src="arkweb/build/build.sh"/>
   </project>
   <project name="chromium_arkweb" path="src/arkweb" revision="144_sync"/>
   ```
   鸿蒙适配层在 `arkweb/` 而非 `ohos/`，构建入口是 `build_arkweb.sh`。

**关键缺口：Electron overlay 没有 144 版。**

`openharmony-sig/electron` 实测只有两个分支：

| 分支 | Chromium |
|---|---|
| `master` | 132（Electron 34） |
| `electron-v37.2.0-openharmony` | 138（Electron 37） |

没有 144，也没有 40。而 Electron 的鸿蒙适配（`src/electron` 覆盖层 + `patches/electron.patch` + `override_files.sh`）
**正好在这个仓库**。所以：

- ✅ Chromium 144 底座（ArkWeb 形态）公开可得
- ❌ Electron 40 的适配层/补丁集公开渠道不可得
- ❌ Electron 44（Chromium 152）底座与适配层**都不可得**

这正是 `vendor/` 里那份 Electron 40 二进制 release 的价值所在 —— **它是目前唯一能拿到的 Electron 40 形态**。

## 结论修正

1. **Chromium 144 源码公开**（`144_trunk` / `144_sync`），但那是 **ArkWeb** 形态，不含 Electron 适配层。
2. **Electron 适配层公开渠道封顶在 Chromium 138 / Electron 37.2.0**。
3. 本仓库的 Electron 40 **只有官方二进制 release，没有公开源码路径** —— 所以「自己编 40」也走不通。
4. **Electron 44 / Chromium 152：manifest 不存在（最高 144），适配层不存在** —— 无可行路径。

因此：
- **Electron 44**：短期不具备可行性。只能等官方放出 152 manifest + 适配层，或走华为云私有仓库（需实名认证，且其分支表也只到 138）。
- **Electron 40**：可用预编译 release（本仓库现状），但无法自行编译。
- **可自行编译的上限**：Electron 37 / Chromium 138（`electron-v37.2.0-openharmony` + `pc_chromium_138`）。

## 执行步骤（磁盘到位后）

### 1. 拉 Electron 44 源码 + 对应 Chromium

```bash
git clone -b v44.8.0 --depth 1 https://github.com/electron/electron.git electron-44
cd electron-44
# 用 DEPS 确定 Chromium 基线（应为 152.x），再拉对应版本 Chromium
node script/download-chromium.mjs   # 或按 oh-electron 的 repo manifest 方式
```

官方鸿蒙移植走的是 `openharmony-tpc/manifest` 的 repo manifest（`chromium.xml`）。
**Chromium 152 的鸿蒙 manifest 已确认不存在**（该仓库最高只到 144），
需要向 openharmony-tpc 申请或自行生成 —— 在拿到之前，本节后续步骤无法开始。

### 2. 前向移植 oh-electron 补丁集

核心工作量在 `patches/electron.patch`：本仓库对应 Chromium 132 的补丁约 **90k 行**，
其中平台相关改动集中在：

- `base/`（`base_paths_ohos.cc`、partition_alloc shim）
- `build/`（`is_ohos` 分支、gn 参数）
- `shell/browser/`（`execute_command_singleton.cc` 的 `kOpenURL` / 窗口 / 托盘）
- `shell/common/api/`（`systemPreferences`、`callArkTSFunction`、HNP、子进程）

从 132 直接跳到 152，Chromium 上游重构会导致大量冲突。**建议逐版本递进**：
132 → 138（官方适配层已有）→ 144（仅 ArkWeb 形态，Electron 适配层要自己写）→ 148 → 150 → 152。
注意后三者的 manifest 根本不存在，所以这条路要先解决「上游放不放源码」的问题，而不是解决补丁冲突。

### 3. 构建

```bash
cp /path/to/electron-44/electron_build.sh .
./electron_build.sh          # 产物落在 src/out/musl_64/
```

产物：`libelectron.so` / `libadapter.so` / `libffmpeg.so` / `electron` / `*.pak` / `icudtl.dat` / `v8_context_snapshot.bin`
（本仓库 `scripts/extract-runtime.sh` 的布局即为对齐产物形态）。

### 4. 替换进本仓库验证

```bash
# 用新编产物替换 runtime 里的同名文件
cp out/musl_64/libelectron.so  ohos_hap/electron/libs/arm64-v8a/
cp out/musl_64/electron        ohos_hap/web_engine/src/main/resources/resfile/
# ... 其余 pak / icudtl.dat
./scripts/build-hap.sh
```

注意：`web_engine` 的 ArkTS 适配层（`libadapter.so` 对应的 ets 代码）与 runtime 版本**强耦合**，
换大版本时这部分也可能要同步升级，不能只换 `.so`。

## 更现实的替代路线

| 路线 | 可行性 | 工作量 | 产出 |
|---|---|---|---|
| **A. 用官方预编译 40 / C144**（本仓库现状） | ✅ 已验证 | 已完成 | 可用 hap |
| **B. 用公开源码自编 Electron 37.2.0 / C138** | ✅ 前置齐全 | 中（约 4-6 h @16 核，需 ≥200 GB 磁盘） | 可复现的构建流程，但版本更低 |
| **C. 自编 Electron 40 / C144** | ❌ 缺 Electron 适配层 | — | 需官方放出或走华为云私有协作 |
| **D. 前向移植到 Electron 44 / C152** | ❌ 连 Chromium 152 源码都没有 | — | 只能等上游 |

**建议**：先用 A 把 demo 跑通、应用侧打磨好。若确需自编能力，走 **B**（唯一前置齐全的路线），
代价是磁盘和版本回退。C 和 D 都不是技术难度问题，而是**上游没有放出源码**，投入无意义。

判断依据全部来自实测（`git ls-remote` 查 manifest 与 electron 仓库分支、raw 文件比对、
release 包内容解压核对），可用同样命令复核。
