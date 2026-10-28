# MonkeyAI 鸿蒙移植全记录

把 `monkeyai-desktop`（Electron 44.1.1 桌面应用）移植到 OpenHarmony / HarmonyOS PC 的完整记录：
移植方法、对上游仓库的每一处改动、踩过的坑、当前状态。

> **2026-10 更新：** 桌面端已删除 node-pty 与 TerminalHost，工作区终端改由 Go runtime 持有。下文 node-pty 的编译、补丁与实测段落保留为移植历史，当前 HAP 不再编译或携带 `pty.node`，也不再设置 `MONKEYAI_NATIVE_LIB_DIR`。

配套文档：

- [native-modules.md](native-modules.md) — 原生模块（sharp / vectorizer / node-pty / ripgrep）的深度调研
- [window-titlebar.md](window-titlebar.md) — 窗口标题栏拖动与三键
- 本仓库脚本：`scripts/build-app.sh` / `build-runtime.sh` / `build-native.sh` / `sync-monkeyai.sh`

---

## 一、目标与环境

| 项 | 值 |
|---|---|
| 上游仓库 | `monkeyai-desktop`（Electron 44.1.1 / Chromium 152） |
| 目标平台 | HarmonyOS 6.1 / API 24 / 2in1（华为擎云 HM740） |
| 鸿蒙 Electron runtime | **Electron 40.1.0 / Chromium 144.0.7559.76 / Node 24.11.1** |
| 构建机 | Ubuntu 22.04 x86_64，DevEco command-line-tools 26.0.0.851 |

**版本差异是本次移植的前提**：应用声明 Electron 44.1.1，鸿蒙官方 runtime 只有 40.1.0。
类型层面已验证兼容（用 40.1.0 的 `electron.d.ts` 跑 `tsc` 零错误），详见
`docs/electron-44-build-plan.md`。

---

## 二、移植方法：零源码修改的产物层方案

核心思路：**不在上游仓库里做平台适配，而是在产物外面包一层**。

```
monkeyai-desktop                    本仓库
────────────────────────────────────────────────────────────────
apps/desktop/out/main/index.js  ──┐
apps/desktop/out/preload/       ──┤  electron-vite 产物
apps/web/dist/                  ──┘
                                    ↓ sync-monkeyai.sh
                                  monkeyai/app/out/          ← 应用本体
                                  monkeyai/res/web/          ← 前端资源
                                    ↓ 打进 hap
                                  ohos_hap/.../resfile/resources/app/
                                  ohos_hap/.../resfile/resources/web/
```

### 三个自建入口文件

| 文件 | 作用 |
|---|---|
| `monkeyai/app/bootstrap.js` | 新入口（`package.json` 的 `main` 指向它）：设环境变量 → 装兼容层 → 加载原 `out/main/index.js` |
| `monkeyai/app/shim.js` | 平台兼容层：补齐缺失的 Electron API，打运行时诊断日志 |
| `monkeyai/app/native-probe.js` | 原生模块验证探针（`PROBE_NATIVE=1` 打开） |

`bootstrap.js` 必须在加载 main **之前**设置这些环境变量（design-provider 是子进程，继承 env）：

```js
const NATIVE_LIB_DIR = '/data/storage/el1/bundle/libs/arm64'
process.env.NAPI_RS_NATIVE_LIBRARY_PATH = `${NATIVE_LIB_DIR}/vectorizer/vectorizer.node`
process.env.OHMYAGENT_RIPGREP_BIN = `${NATIVE_LIB_DIR}/rg`
```

### 产物 patch（由 `sync-monkeyai.sh` 自动施加，源目录不动）

| 目标文件 | patch 内容 | 原因 |
|---|---|---|
| `out/main/index.js` | `bundled()` 的查找路径 `resourcesPath/bin/` → `/data/storage/el1/bundle/libs/arm64` | 鸿蒙只允许执行 `libs/arm64/` 下声明的 ELF |
| `sharp/dist/sharp.cjs` | 加 `case "ohos-arm64"` → require wasm 包 | 平台判定为 `ohos-arm64`，无原生产物 |
| `sharp/dist/utility.cjs` | `format` 兼容「函数或对象」+ 补齐缺失格式键 | wasm 把 `format` 暴露为对象；缺 `jp2` 等键会解引用崩溃 |
| `sharp/dist/output.cjs` | `jpeg()` 在 ohos 上降级为 `png()` | WASM JPEG 编码会 SIGSEGV，兜底防进程崩溃 |

`patch_once()` 用「只在 patch 后出现的短字符串」做幂等判断——不能用 `grep -F` 整个多行 `new`，
它对多行模式是「任一行命中即匹配」的语义。

---

## 三、对上游仓库的改动（共 10 个文件 + 1 个 submodule）

全部标记为「OpenHarmony 平台适配」，其他平台行为不变。

### 3.1 `apps/desktop`（2 改 + 1 新增）

| 文件 | 类型 | 改动 |
|---|---|---|
| `src/main/titlebar-ohos.ts` | **新增** | 拖动会话 + 窗口三键的 IPC 处理，仅 `platform === 'ohos'` 注册 |
| `src/main/index.ts` | 改 2 行 | import + `onReady` 里调用 `setupOhosTitlebar()` |
| `src/main/ipc.ts` | 改 2 行 | `trustedWindow` 参数类型加 `IpcMainEvent`（send 与 invoke 共用） |
| `src/preload/index.ts` | 加 15 行 | 鸿蒙下额外暴露 `window.ohosTitlebar`，不污染 `HostApi` 契约 |

```ts
// preload/index.ts
if ((process.platform as string) === 'ohos') {
  contextBridge.exposeInMainWorld('ohosTitlebar', {
    dragStart: () => ipcRenderer.send('ohos:titlebar:drag-start'),
    dragEnd:   () => ipcRenderer.send('ohos:titlebar:drag-end'),
    minimize:  () => ipcRenderer.send('ohos:titlebar:minimize'),
    toggleMaximize: () => ipcRenderer.send('ohos:titlebar:toggle-maximize'),
    close:     () => ipcRenderer.send('ohos:titlebar:close'),
    state:     () => ipcRenderer.invoke('ohos:titlebar:state'),
    watchMaximized: (l) => subscribe('ohos:titlebar:maximized', l),
  })
}
```

> Electron 的 `Platform` 类型不含 `'ohos'`（运行时确实返回 `'ohos'`），
> 所以必须写成 `(process.platform as string) === 'ohos'`，否则 tsc 报 TS2367。

### 3.2 `apps/web`（2 改 + 2 新增）

| 文件 | 类型 | 改动 |
|---|---|---|
| `src/app/ohos-titlebar-api.ts` | **新增** | `window.ohosTitlebar` 的类型 + `OHOS_TITLEBAR_HEIGHT = 37` |
| `src/app/ohos-titlebar.tsx` | **新增** | 自绘标题条：拖动区 + 最小化/最大化/关闭 |
| `src/app/main.tsx` | 改 4 行 | `<div className="app-titlebar" aria-hidden />` → `<OhosTitlebar />` |
| `src/app/styles.css` | 加 46 行 | `html.ohos-titlebar` 固定 37px + 三键样式 |

关键设计：

- **高度 37px** 对齐客户端 `kTitleBarHeightVP.kDefault = 37`，否则 ArkTS 侧的 XComponent 偏移与页面预留高度对不上
- 非鸿蒙拿不到 `window.ohosTitlebar`，渲染原空条，零影响
- 拖动用 `mousedown` + 主进程跟随真实光标位置（不是累加位移），渲染进程卡顿不会让窗口落后
- 双击标题条切换最大化；`mouseup` / `blur` 全局兜底停表

### 3.3 `apps/design-provider`（1 改 3 处）

`src/canvas/service.ts` — 绕开鸿蒙缺失的 JPEG 编码器：

```ts
// 1) 导入图片纠正 EXIF 方向时：JPEG 重编码改为 PNG
if (metadata.format === 'jpeg') image.png()
else if (metadata.format === 'gif') image.png()

// 2) 缩略图统一出 PNG
previewData = await thumbnail.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer()

// 3) 落地扩展名必须与实际内容一致
const extension = 'png'
```

> 代价：需要重编码的图片体积比 JPEG 大。只影响「需要纠正 EXIF 方向」的导入与画布缩略图。

### 3.4 `apps/runtime`（1 改）

`internal/session/creation.go` — 让会话创建失败时日志能定位：

```go
// errorDetail 把原因码一起带出来。jsonrpc.Error.Error() 只有 code 和通用 message
// （"jsonrpc -32602: Invalid params"），reason / capability 这类定位信息全在 Data 里。
func errorDetail(err error) string { /* 序列化 rpcErr.Data 追加到文本 */ }
```

改动前日志只有 `jsonrpc -32602: Invalid params`，完全无法定位是哪一步失败；
改后能看到 `data={"capability":"design","reason":"capability_unavailable"}`。

### 3.5 `vendor/ohmyagent`（submodule，2 改 + 1 新增）

| 文件 | 改动 |
|---|---|
| `internal/tools/bash_unix.go` | 硬编码 `"bash"` → 候选链 `["bash", "sh", "/system/bin/sh"]`；`OHMYAGENT_SHELL` 覆盖改为只做执行探测不 stat（详见 `docs/native-modules.md`） |
| `internal/ripgrep/ripgrep.go` | `Path()` 加 `OHMYAGENT_RIPGREP_BIN` 分支 + `presetExecutable()` |
| `internal/tools/bash_shell_unix_test.go` | **新增** 6 个单测 |

**bash 回退**（影响最大的一处）：

```go
// 鸿蒙只有 toybox 的 sh，没有 bash。实测 sh -c 支持管道、重定向、变量、子shell、
// glob、后台、heredoc，也支持 [[ ]] / 数组 / local，只缺进程替换和 {1..3} 展开。
var shellCandidates = []string{"bash", "sh"}

// 鸿蒙的绝对路径兜底。不能先 stat 再决定试不试：沙箱对系统分区只放 exec，
// stat 一律 EACCES（实测 stat 失败而 exec 成功），所以直接用 exec 探测。
var harmonyShells = []string{"/system/bin/sh"}

func bashCommandPath() (string, error) {
    if override := os.Getenv("OHMYAGENT_SHELL"); override != "" {
        return resolveOverride(override)   // 显式指定不 stat，只跑一次
    }
    for _, candidate := range append(shellCandidates, harmonyShells...) { /* resolveShell */ }
    return "", fmt.Errorf("no usable shell found (tried %v); set OHMYAGENT_SHELL (%s)", tried, reasons)
}
```

不修的话模型完全无法执行 shell 命令。踩坑过程（`/bin` 软链、`stat` vs `exec` 的权限差异）
见 `docs/native-modules.md` 的「真正的根因：沙箱允许 exec，但拒绝 stat」。

此外桌面宿主在鸿蒙上显式传 `OHMYAGENT_SHELL=/system/bin/sh`
（`apps/desktop/src/main/runtime-env.ts`），作为第一道保险；
早期的应用自带终端（node-pty）也用它兜底；该实现已删除，终端改由 runtime 持有。

**ripgrep 预置**：

```go
// 鸿蒙只允许执行 libs/arm64/ 下、且在 module.json5 声明的 ELF。
// 这里只校验「普通文件 + 有执行位」，不做 hash 比对——打包会 strip libs 下的 ELF，
// 内容必然变化；随包完整性由 HAP 签名保证。
if preset := os.Getenv("OHMYAGENT_RIPGREP_BIN"); preset != "" { /* ... */ }
```

### 3.6 `vendor/docserver`（2 改）

| 文件 | 改动 |
|---|---|
| `crates/pure-o2p/src/api.rs` | `system_font_dirs()` 加 `target_env = "ohos"` 分支 → `/system/fonts` |
| `font_subtitution.yaml` | 末尾追加 12 条鸿蒙字体映射 |

**字体目录**（Office 预览全是方块的根因）：

```rust
// rustc 的 aarch64-unknown-linux-ohos 目标里 target_os 是 "linux"、target_env 是 "ohos"，
// 只能用 target_env 区分。系统字体在 /system/fonts，上面的 Unix 目录在鸿蒙上都不存在。
#[cfg(target_env = "ohos")]
{ dirs.push(PathBuf::from("/system/fonts")); }
#[cfg(all(unix, not(target_os = "macos"), not(target_env = "ohos")))]
{ /* 原有 Unix 分支 */ }
```

**字体映射**（追加是安全的——映射只在「文件实际存在」时建立）：

```yaml
FZFangS-SC.ttf:        [仿宋, 仿宋_GB2312, FangSong, ...]
FZHeiT-SC-Regular.ttf: [黑体, SimHei, 微软雅黑, Microsoft YaHei, ...]
FZShuS-SC.ttf:         [宋体, SimSun, 宋體, Songti, ...]
FZXiaoBS-SC.ttf:       [方正小标宋, 方正小标宋简体, 小标宋, ...]
```

### 改动清单汇总

```
apps/desktop/src/main/titlebar-ohos.ts          +新增
apps/desktop/src/main/index.ts                  M  +2
apps/desktop/src/main/ipc.ts                    M  +6/-2
apps/desktop/src/preload/index.ts               M  +15
apps/web/src/app/ohos-titlebar-api.ts           +新增
apps/web/src/app/ohos-titlebar.tsx              +新增
apps/web/src/app/main.tsx                       M  +6/-2
apps/web/src/app/styles.css                     M  +46
apps/design-provider/src/canvas/service.ts      M  +10/-3
apps/runtime/internal/session/creation.go       M  +16/-1
vendor/ohmyagent/internal/tools/bash_unix.go           M  +50/-3
vendor/ohmyagent/internal/tools/bash_shell_unix_test.go +新增
vendor/ohmyagent/internal/ripgrep/ripgrep.go           M  +30
vendor/docserver/crates/pure-o2p/src/api.rs            M  +22/-6
vendor/docserver/font_subtitution.yaml                 M  +19
```

---

## 四、实测到的鸿蒙 Electron 真实行为

真机 `[oh-shim]` 日志，几处与官方文档**不一致**：

| 项 | 文档/预期 | 真机实测 |
|---|---|---|
| `process.platform` | `openharmony` | **`ohos`** |
| `process.versions.electron` | 40.0.1 | **`v40.0.1-release`** |
| `process.versions.chrome` | 144 | `144.0.7559.76` |
| `process.resourcesPath` | — | `.../resfile/resources`（多一层 `resources`） |
| `app.getAppPath()` | — | `.../resfile/resources/app` |

### API 支持情况：文档说「不支持」，实测部分已实现

| API | 文档 | 实测 |
|---|---|---|
| `app.requestSingleInstanceLock` | 不支持 | **宿主已实现** |
| `app.setAsDefaultProtocolClient` | 不支持 | **宿主已实现** |
| `BrowserWindow#setMenuBarVisibility` | 不支持 | **宿主已实现** |
| `BrowserWindow#setWindowButtonVisibility` | 不支持 | **宿主已实现** |
| `BrowserWindow#setTitleBarOverlay` | 不支持 | 缺失 → shim 补空实现 |
| `safeStorage.getSelectedStorageBackend` | 不支持 | 缺失 → shim 补空实现 |

> 早期评估中「单实例锁导致应用启动即退出」的 P0 判断**不成立**——该 runtime 已实现。
> shim 仍保留探测日志，因为「这个版本实现了」不等于所有版本都实现。

---

## 五、踩过的坑（按代价排序）

### 1. 路径放错一层（首次打包白屏）

`process.resourcesPath` 是 `resfile/resources`，而我把 `web/` 放到了 `resfile/` 下。
窗口显示「应用的界面文件缺失」。正确落点是 `resfile/resources/` 这一层。

### 2. `resfile/` 下的 ELF 无法加载（namespace 隔离）

```
MUSL-LDSO: check ns accessible failed namespace=moduleNs_default
MUSL-LDSO: load ... failed, namespace=default no inherits
```

鸿蒙的 musl 链接器实现了 library namespace 隔离。**所有 `.node` 和可执行二进制必须放
`libs/arm64-v8a/`**，并在 `module.json5` 的 `executableBinaryPaths` 声明。

更坑的是：`resfile/` 路径下 `execFile` 遇到 EACCES **不回调、连 `setTimeout` 都被阻塞**，
会拖死事件循环（日志里 `LIBUV: errno:13`）。放错路径不是"报错"，是"卡死"。

### 3. `patchelf` 会毁掉 ELF（代价最大）

用 `patchelf --set-rpath` 后文件从 12920 字节膨胀到 66425——它重写程序头并把动态段追加到末尾。
鸿蒙加载器直接 SIGSEGV，**`catch` 都进不去**。

这个坑伪装得极像"C++ 不能加载"（出问题的样本恰好都是 C++ 的），我在上面绕了很久。
**结论：永远不要对 `.node` 用 patchelf。**

### 4. `clang++` / `rustc` 的重叠段布局

```
clang   (正常)：4 个 LOAD，NOTE 在 0x270
clang++ (崩)  ：5 个 LOAD，多出 0x10000 对齐的 RW 段，NOTE 被挪过去
```

修复：链接加 `-Wl,-z,max-page-size=4096`。加完程序头与 `clang` 版逐字节一致。

### 5. design-provider 顶层 require 原生模块

`out/main/index-*.js` 里 `sharp` / `@neplex/vectorizer` 都在**顶层** require。
任一模块加载失败 → design-provider 反复 `code 1` → `design` 能力不可用 → 新建会话报
`capability_unavailable`。

而原生模块加载失败通常**没有 stderr**（进程直接 abort），只能靠探针逐项定位。

### 6. hvigor 的 strip 会改变随包二进制

`DoNativeStrip` 会 strip `libs/` 下的 ELF：
- 对 `.node` **安全**（只删静态符号表，动态符号保留）
- 对 `rg` 会让 sha256 变化（`addon.node` 12872 → 4928 字节）

所以预置二进制的 hash 校验要放宽——随包内容的完整性由 HAP 签名保证。

### 7. napi-rs 的 `dyn-symbols`（vectorizer 崩溃真正原因）

napi-rs 默认用 `dlopen`/`dlsym` 在运行时解析 napi 符号。鸿蒙 namespace 隔离下 dlopen 失败
→ NULL 指针 → SIGSEGV，**没有任何日志**，看起来就像「Rust 产物在鸿蒙不能用」。

诊断方法：看动态符号表。正常 NAPI 模块有几十个 `UND napi_*`；
出问题的模块是 **0 个 `UND napi_*` + 有 `UND dlopen`/`UND dlsym`**。

修复：`napi = { default-features = false, features = ["serde-json", "napi4"] }`。

### 8. libuv 不认 pty fd（node-pty 崩溃原因）

`tty.ReadStream(fd)` 内部调 `uv_tty_init`，鸿蒙上对 pty master fd 返回 EINVAL；
`net.Socket({fd})` 走 `uv_pipe_open` 也不行（`Unsupported fd type: UNKNOWN`）。
两条 libuv 路径都不通，只能绕过 handle 类型探测，直接用 `fs.read` 轮询。

### 9. 设备锁屏导致 `aa start` 失败

```
Error Code:10106102 The device screen is locked during the application launch
```

开发者模式下无法自动解锁，必须手动解锁屏幕。自动化验证时要注意。

---

## 六、原生模块支持矩阵（重点）

真机实测（HarmonyOS 6.1 / API 24 / arm64），探针输出见下。**除 JPEG 外全部可用。**

### 总览

| 模块 | 类型 | 方案 | 状态 | 移植可行性 |
|---|---|---|---|---|
| **C++ NAPI 基础设施** | 运行时能力 | OHOS clang 自编译 | ✅ **完全可用** | — |
| `ripgrep` | 可执行 ELF | 从 ohmyagent 内嵌 asset 解出，预置 `libs/arm64/` | ✅ **完全可用** | 高（零改动） |
| `shell` | 系统命令 | `bash` → `sh` 候选链 | ✅ **完全可用** | 高（一处 Go 改动） |
| `@neplex/vectorizer` | Rust `.node` | 源码自编译 + 关闭 `dyn-symbols` | ✅ **完全可用** | 中（找到根因后一次成型） |
| `node-pty` | C++ `.node` | 自编译 + 静态 libc++ + 改 TTY 读取 | ✅ **完全可用** | 中（两个坑，均已解决） |
| `sharp` | C++/WASM | 官方 WebAssembly 构建 | ⚠️ **除 JPEG 外全可用** | 高（WASM 直接可用）/ 原生路线 4-8h |

### 真机探针完整输出

```
addon.node:      OK exports=hello                     ← C NAPI
addon-cvia.node: OK exports=hello                     ← clang++ 编 C
addon-cpp.node:  OK exports=hello                     ← 真 C++（node-addon-api）

sharp 加载 OK 类型=function
sharp PNG 生成 OK 132
sharp metadata OK png 32x32
sharp resize+png OK 103
sharp ensureAlpha+raw OK 1024
sharp webp OK 140

ripgrep --version: OK ripgrep 14.1.1
ripgrep --files: OK .../resources/app/tsconfig.json
可用 shell: /bin/sh
sh OK "sh-ok\npipe=HI"
node-pty 加载 OK 导出=spawn,fork,createTerminal,open,native
node-pty 退出 code=0 输出="PTY_OK\r\naarch64"
vectorizer 加载 OK 导出=29
vectorizer 矢量化 OK 292 字节 path=1
```

### 逐模块详情

#### 1. C++ NAPI 基础设施 —— 已打通（这是其他模块的前提）

之前判断「C++ 原生模块在鸿蒙不可用」是**错的**。用三个最小样本对照后定位到两个纯链接层的问题：

| 样本 | 编译方式 | 修复前 | 修复后 |
|---|---|---|---|
| `addon.node` | `clang` 编 C | ✅ | ✅ |
| `addon-cvia.node` | `clang++` 编同一份 C | ❌ 崩 | ✅ |
| `addon-cpp.node` | `clang++` 编 C++（含 std） | ❌ 崩 | ✅ |

> 这三个对照产物不随 hap 分发，见 `docs/native-modules.md`。

两条必须遵守的规则：

1. **不要用 `patchelf`** —— 它重写 ELF（12KB → 66KB），鸿蒙加载器 SIGSEGV 且 `catch` 进不去
2. **`clang++` / `rustc` 链接加 `-Wl,-z,max-page-size=4096`** —— 否则多出一个 0x10000 对齐的 RW 段

#### 2. `ripgrep` —— 零改动可用

ohmyagent 把 rg 以 gzip 内嵌，运行时解压到用户数据目录执行——鸿蒙不允许。
从内嵌 asset 解出预置到 `libs/arm64/rg`，加 `OHMYAGENT_RIPGREP_BIN` 环境变量指向即可。

rg 是完全静态链接的 ARM aarch64 ELF（无 NEEDED、无重定位），和 Go 静态二进制同类。

> 注意：hvigor 打包会 strip `libs/` 下的 ELF，hash 会变，预置路径的校验只看「普通文件 + 执行位」。

#### 3. `shell` —— 一处 Go 改动

鸿蒙只有 toybox 的 `/bin/sh`（无 bash / 无 zsh）。`bash_unix.go` 原来硬编码 `"bash"`，
改为候选链 `["bash", "sh"]`。toybox sh 实测支持管道、`&&`、变量、子 shell、重定向、
glob、后台、heredoc、`[[ ]]`、数组、`local`，只缺进程替换与 `{1..3}` 展开。

**不修的话模型完全无法执行 shell 命令**，是影响最大的一处。

#### 4. `@neplex/vectorizer` —— 根因是 napi-rs 的 `dyn-symbols`

**根因**：napi-rs 3.x 默认启用 `dyn-symbols` feature：

```toml
# napi-3.14.2/Cargo.toml
default = ["napi4", "dyn-symbols"]
dyn-symbols = ["napi-sys/dyn-symbols"]
```

它让模块在**运行时用 `dlopen`/`dlsym` 解析 `napi_*` 符号**，而不是静态链接引用。
鸿蒙的 musl 有 library namespace 隔离（见第五节坑 2），`dlopen` 找不到 `libelectron.so`
→ 拿到 NULL 函数指针 → 调用时 SIGSEGV，**没有任何错误日志**。

诊断依据：`vectorizer.node` 的动态符号表里 **0 个 `UND napi_*`**，却有 `UND dlopen` / `UND dlsym`
——而正常 NAPI 模块（如 node-pty）有 39 个 `UND napi_*`。

**修复**：

```toml
# 关掉 default-features，显式保留需要的 feature
napi = { version = "3.0.0", default-features = false, features = ["serde-json", "napi4"] }
```

改完 `UND napi_*` 从 0 个变成 60 个，模块正常加载并成功矢量化。

实测：64×64 图形（红方块 + 蓝圆）→ 292 字节 SVG、1 个 `<path>`。

#### 5. `node-pty` —— 两个坑：libc++ 与 TTY 初始化

**坑 A：`libc++_shared.so` 会引入第二份 C++ 运行时**

第一版编译产物 NEEDED `libc++_shared.so`，但 Electron 自己已经用了一份 libc++，
同进程两份运行时 → 加载即 SIGSEGV。改为静态链接：

```bash
clang++ ... -nostdlib++   <src>/src/unix/pty.cc   $SDK/llvm/lib/aarch64-linux-ohos/libc++.a   $SDK/llvm/lib/aarch64-linux-ohos/libc++abi.a   $SDK/llvm/lib/aarch64-linux-ohos/libunwind.a
```

产物只依赖 `libc.so`。

**坑 B：`uv_tty_init` 对 pty fd 返回 EINVAL**

```js
// node-pty/lib/unixTerminal.js
this._socket = new tty.ReadStream(term.fd)   // → uv_tty_init(fd) → EINVAL
```

鸿蒙的 libuv 不认 pty master fd 为 TTY。而 `net.Socket({fd})` 走 `uv_pipe` 也不行
（`Unsupported fd type: UNKNOWN`）。

**修复**：绕过 libuv 的 handle 类型探测，直接用 `fs.read` 轮询（写入流本来就是 `fs.write` 直写 fd）：

```js
function openPtyStream(fd) {
    if (process.platform === "ohos") {
        var r = new stream.Readable({ read: function () {} });
        var buf = Buffer.alloc(65536);
        var pump = function () {
            fs.read(fd, buf, 0, buf.length, null, function (err, n) {
                if (err) { if (err.code === "EAGAIN") { setTimeout(pump, 10); return } r.destroy(err); return }
                if (n > 0) r.push(Buffer.from(buf.subarray(0, n)));
                setTimeout(pump, 0);
            });
        };
        setTimeout(pump, 0);
        return r;
    }
    return new tty.ReadStream(fd);
}
```

实测：PTY 执行 `echo PTY_OK; uname -m` → `code=0`，输出 `"PTY_OK
aarch64"`（行结束符也正确）。

#### 6. `sharp` —— WASM 可用，JPEG 编码不稳定

用官方 `@img/sharp-wasm32`（libvips 8.18.6 编进 WASM，架构无关）。

**可用**（实测）：PNG / WebP / TIFF / GIF / SVG / HEIF 编解码，`resize`、`composite`、
`raw`、`extractChannel`、`ensureAlpha`、`metadata`、`stats`。

**JPEG 编码不稳定**——5 组参数实测：

| 尺寸 | 通道 | 质量 | 结果 |
|---|---|---|---|
| 8px | 3ch | 80 | ❌ `VipsJpeg: DCT coefficient out of range` |
| 32px | 3ch | 80 | ❌ 同上 |
| 256px | 4ch | 95 | ✅ 3631 B |
| 512px | 4ch | 85 | ❌ 同上 |
| 1024px | 3ch | 75 | ✅ 50959 B |

失败时跟一条 `wbuffer_write: write failed`，之后 SIGSEGV。**同一参数可能成或败**，
是 Emscripten MEMFS 在这个 runtime 上的问题，不是参数问题（本机 wasm 完全正常）。

**处置**：`sharp/dist/output.cjs` 里让 `jpeg()` 在该平台降级为 `png()`，
应用层的 `design-provider/canvas/service.ts` 也已把输出改为 PNG。

**为什么不用原生 sharp**：需要从源码编 glib + 全套图像库（详见
[native-modules.md 第七节](native-modules.md#七原生-sharp-的编译调研未完成)）。

### 一致性评估

| 维度 | 结论 |
|---|---|
| **可复现性** | 所有构建都脚本化：`build-runtime.sh`（Go/Rust）、`build-native.sh`（.node + rg）、`build-app.sh`（前端/主进程产物） |
| **上游侵入性** | 15 处改动全部集中在平台适配，其他平台行为不变；`ripgrep`/`shell` 两处用了可覆盖的环境变量 |
| **跨平台回归风险** | 低。所有改动都有 `process.platform === 'ohos'` / `target_env = "ohos"` / `runtime.GOOS` 门控或候选链回退 |
| **未知风险** | `sharp` 的 JPEG 不稳定提示 WASM 在该 runtime 上的内存/文件系统桥接不可靠，其他库若也走 Emscripten 需重新验证 |

## 七、当前状态

### 已完成并真机验证

| 项 | 状态 |
|---|---|
| 应用启动、窗口、托盘、`app://` 协议 | ✅ |
| 登录界面渲染（React + Tailwind on Chromium 144） | ✅ |
| preload 宿主桥 IPC | ✅ |
| 登录、对话（模型 deepseek-v4-flash） | ✅ |
| Go runtime + 引擎（`monkeyai-runtime` + `ohmyagent`） | ✅ |
| Office 预览（Rust 二进制 + `/system/fonts` 字体） | ✅ 中英文渲染正常 |
| ripgrep 14.1.1 | ✅ 实测搜出 3116 个文件 |
| shell（`/bin/sh` toybox） | ✅ 管道/变量可用 |
| 自绘标题栏（拖动 + 三键） | ✅ 代码完成，待真机确认手感 |
| C++ 原生模块（NAPI） | ✅ 三个对照样本全部加载成功 |
| `@neplex/vectorizer`（矢量化） | ✅ 实测 64×64 图形 → 292 字节 SVG |
| `node-pty`（终端 PTY） | ✅ 曾实测 `echo`/`uname` 执行成功；已随桌面端删除，终端改由 runtime 持有 |
| `sharp`（除 JPEG 外的全部操作） | ✅ PNG/WebP/TIFF/GIF/SVG/HEIF + resize/composite/raw |

### 部分可用 / 未解决

| 项 | 状态 | 说明 |
|---|---|---|
| `sharp` 的 JPEG 编码 | ⚠️ 不稳定 | 已降级为 PNG，业务无感 |
| 系统 `git` | ❌ 缺失 | worktree 失效；@ 引用文件退化为目录遍历（有 fallback） |
| 系统 `node` | ❌ 缺失 | 影响 `ppt-designer` 的 `.mjs`（`export_editable_pptx.mjs` 是 PPTX 导出必需） |
| 系统 `python3` | ❌ 缺失 | 影响 `ppt-designer` 的 22 个 `.py` |

### 能力降级的影响面

| 功能 | 影响 |
|---|---|
| 图像抠图 / 擦除 / 裁剪 | ✅ 可用 |
| 图片导出为 JPEG | ⚠️ 降级为 PNG，体积变大 |
| Logo 矢量化（`media_vectorize_image`） | ✅ **可用**（vectorizer 已修复） |
| 工作区终端 | 由 runtime 持有（原 node-pty 方案已删除） |
| 代码搜索（Grep / rg） | ✅ 可用 |
| PPT 导出 / 编辑 | ❌ 缺 node / python3 |
| git worktree | ❌ 缺 git |

## 八、复现步骤

```bash
cd /data/dev/projects/ct/inno/oh-electron-demo

# 1) 解压官方 runtime（首次，~1.4G）
./scripts/extract-runtime.sh

# 2) 编译随包二进制（Go runtime/引擎 + Rust office 预览 + ripgrep）
./scripts/build-runtime.sh

# 3) 编译原生模块（node-pty + vectorizer + 取 sharp wasm 依赖）
./scripts/build-native.sh

# 4) 构建应用产物（改了 monkeyai-desktop 源码后必须重跑）
./scripts/build-app.sh

# 5) 构建 hap + 签名 + 安装
./scripts/build-hap.sh monkeyai
./scripts/sign-hap.sh
hdc install -r ohos_hap/electron/build/default/outputs/default/electron-default-signed.hap

# 6) 启动（需先解锁设备屏幕）
hdc shell aa start -a EntryAbility -b com.chaitin.monkeyai

# 7) 验证原生模块（PROBE_NATIVE=1 在 bootstrap.js 里打开）
hdc shell hilog -x | grep native-probe
```

### 探针用法

`monkeyai/app/native-probe.js` 支持逐项隔离，崩溃时便于二分：

不设任何变量时探针不运行（`PROBE_NATIVE` 默认 `'0'`）。要验证时：

```js
// monkeyai/app/bootstrap.js
process.env.PROBE_NATIVE = '1'
process.env.PROBE_ONLY = 'sharp'   // 或 vectorizer / pty / rg / shell / cxx
```

| `PROBE_ONLY` | 验证内容 |
|---|---|
| `cxx` | 串行 dlopen 三个最小 NAPI 样本（C / clang++-编-C / 真 C++） |
| `sharp` | WASM 版的图像操作（含 JPEG 稳定性 5 组参数） |
| `vectorizer` | 加载 + 真实矢量化（64×64 图形 → SVG） |
| `pty` | 加载 + 真实 PTY 执行 `echo`/`uname` |
| `rg` | `--version` + `--files` 实际搜索 |
| `shell` | 探测可用 shell + `sh -c` 执行 |

留空则全部运行。

**注意**：`PROBE_ONLY` 留空时如果某个模块会崩（如原生 JPEG），后面的项跑不到。
排查时应逐项设置。

---

## 九、相关文档索引

| 主题 | 文档 |
|---|---|
| 原生模块深度调研（TLSDESC、namespace、libstdc++ vs libc++） | [native-modules.md](native-modules.md) |
| 窗口标题栏拖动与三键 | [window-titlebar.md](window-titlebar.md) |
| 自建 Electron 44 runtime 的可行性 | [electron-44-build-plan.md](electron-44-build-plan.md) |
| 本仓库 README（签名、权限、快速开始） | [../README.md](../README.md) |
