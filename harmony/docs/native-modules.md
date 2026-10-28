# 鸿蒙原生模块移植 — 调查结论与方案

调研目标：MonkeyAI 里哪些原生组件在 OpenHarmony/arm64 上不可用，以及可行的修复路径。

> **2026-10 更新：** 桌面端已删除 node-pty 与 TerminalHost，工作区终端改由 Go runtime 持有。下文 node-pty 的编译、补丁与实测段落保留为移植历史，当前 HAP 不再编译或携带 `pty.node`，也不再设置 `MONKEYAI_NATIVE_LIB_DIR`。

## 一、清点：三个原生模块，全是 x86-64

| 模块 | 版本 | 随包的原生文件 | 架构 | 用途 |
|---|---|---|---|---|
| `sharp` | 0.35.4 | `@img/sharp-linux-x64/lib/*.node` | x86-64 | 图像处理（抠图、裁剪、合成） |
| `@neplex/vectorizer` | 0.1.0 | `@neplex/vectorizer-linux-x64-gnu/*.node` | x86-64 | 位图矢量化（vtracer） |
| `node-pty` | 1.1.0 | `prebuilds/linux-x64/pty.node` | x86-64 | 终端 PTY |

全量扫描确认**只有这三个**包含原生代码（按 `gypfile` / `binding.gyp` / `prebuilds` / `.node` / `binary` 字段排查）。

对应应用侧影响：

- `sharp` → `apps/design-provider/src/media/cutout.ts`（抠图）、`erase.ts`、`media-service.ts`
- `vectorizer` → `apps/design-provider/src/media/vectorize.ts`（`media_vectorize_image` 工具）
- `node-pty` → 原 `apps/desktop/src/main/terminal-host.ts`（工作区终端，已删除）

> 生图工具报的错「sharp 只提供了 linux-x64 版本」来自我们加的降级替身
> （`monkeyai/stubs/sharp.cjs`）——它让模块可加载、把失败推迟到调用时，避免
> design-provider 启动即崩。

## 二、尝试过的方案与结果

### 方案一：用官方 musl-arm64 预编译包（失败）

sharp 与 vectorizer 都官方提供 `linuxmusl-arm64` 预编译包，而鸿蒙是 musl 环境。
下载后做了一次完整尝试：

| 步骤 | 结果 |
|---|---|
| 换用 `@img/sharp-linuxmusl-arm64` + `@img/sharp-libvips-linuxmusl-arm64` | 包存在 |
| 换用 `@neplex/vectorizer-linux-arm64-musl` | 包存在 |
| `patchelf --replace-needed libc.musl-aarch64.so.1 libc.so` | 成功（鸿蒙的 libc 不叫这个名） |
| 补齐 `libstdc++.so.6` + `libgcc_s.so.1`（从 Alpine 取） | 成功 |
| 符号检查：vectorizer 需要 81 个符号，设备 libc.so 全部提供 | 通过 |
| **实际加载** | **全部失败** |

失败暴露了**两个鸿蒙特有的限制**：

#### 限制 1：库命名空间隔离 —— `resfile/` 下的 ELF 不能 dlopen

```
MUSL-LDSO: load absolute_path .../sharp-linuxmusl-arm64-0.35.4.node:
           check ns accessible failed namespace=moduleNs_default.
MUSL-LDSO: load ... failed, namespace=default no inherits, errno=0
MUSL-LDSO: dlopen_impl load library header failed
```

鸿蒙的 musl 链接器实现了 **library namespace 隔离**（类似 Android 的 namespace）。
应用资源目录（`resfile/resources/app/node_modules/`）里的 ELF 属于 `moduleNs_default`，
而 Node 的 `process.dlopen` 在 `default` namespace 里，**跨 namespace 被拒绝**。

这与可执行文件的规则一致（`resfile/` 下不能 execve，只有 `libs/arm64/` 可以）。
**结论：任何 .node 都必须放在 `libs/arm64-v8a/`，不能放在应用资源目录。**

#### 限制 2：`TLSDESC` 重定位不被支持

放到 `libs/arm64/` 后，dlopen 成功了（没有 namespace 警告），但进程 **SIGSEGV**。

对比三者的 TLS 模型：

| 库 | TLS 重定位 |
|---|---|
| 鸿蒙自带 `libadapter.so` / `libffmpeg.so` | 无 TLSDESC |
| OHOS clang 编译的测试代码 | 无 TLSDESC（用 JUMP_SLOT/GLOB_DAT） |
| **vectorizer（Alpine musl 预编译）** | **17 × `R_AARCH64_TLSDESC`** |

Alpine 的现代工具链默认用 TLSDESC 优化 TLS 访问，**OHOS 的 musl 不支持**——
符号都能找到（符号差集为 0），但一访问 TLS 变量就崩。

#### 限制 3（sharp 独有）：libstdc++ 与 Electron 的 libc++ 冲突

sharp/libvips 是 C++，依赖 `libstdc++.so.6`；而 **OHOS SDK 只提供 libc++**（Electron 用的也是 libc++）。
两套 C++ 运行时同进程共存，dlopen 成功后初始化即崩。

## 三、三个 .node 模块的方案与落地

### node-pty —— 已编译通过

源码是单文件 `src/unix/pty.cc` + node-addon-api，用 OHOS clang 直接编译：

```bash
clang++ --target=aarch64-linux-ohos --sysroot=$SDK/sysroot \
  -shared -fPIC -O2 -std=c++17 \
  -DNODE_GYP_MODULE_NAME=pty -DNAPI_VERSION=8 \
  -I$SDK/sysroot/usr/include -I<node-addon-api> \
  -Wl,--unresolved-symbols=ignore-all \
  -o pty.node <node-pty>/src/unix/pty.cc
```

几个坑：

- `forkpty`/`openpty` 由**鸿蒙 libc.so 提供**（`pty.h` 里有声明）。
  陷阱：`sysroot/.../libutil.a` 是个 **8 字节的空桩**，不要按 Linux 习惯去链它。
- 必须定义 `NODE_GYP_MODULE_NAME`，否则 `NODE_API_MODULE` 宏生成不出注册代码。
- `--unresolved-symbols=ignore-all` 让 39 个 `napi_*` 符号留给宿主解析。
- 注册走**构造函数**（`NAPI_C_CTOR` + `napi_module_register`），不导出 `napi_register_module_v1`。

### vectorizer —— 已编译通过

用 Rust 官方的 `aarch64-unknown-linux-ohos` target 从源码编译（源码
`github.com/neplextech/vectorizer`，tag `v0.1.0`）：

```bash
CARGO_TARGET_AARCH64_UNKNOWN_LINUX_OHOS_LINKER=$SDK/llvm/bin/clang \
CARGO_TARGET_AARCH64_UNKNOWN_LINUX_OHOS_RUSTFLAGS="-Clink-arg=--target=aarch64-linux-ohos -Clink-arg=--sysroot=$SDK/sysroot -Clink-arg=-Wl,--unresolved-symbols=ignore-all" \
cargo +1.96.0 build --release --target aarch64-unknown-linux-ohos
```

三个必须处理的问题：

**1. 工具链版本错配**

本机 `stable` 工具链是坏的：rustc 是 1.92.0，但 `aarch64-unknown-linux-ohos` 的 std
是 1.96.0 编译的，直接用会报 `E0514 found crate std compiled by an incompatible version`。
装一个一致的工具链即可：

```bash
rustup toolchain install 1.96.0 --profile minimal
rustup target add aarch64-unknown-linux-ohos --toolchain 1.96.0
```

（1.89.0 虽然一致，但太旧，lightningcss 编不过。）

**2. 仓库不跟踪 Cargo.lock，依赖解析出互相不兼容的版本**

必须锁两个包：

```bash
cargo update -p parcel_selectors --precise 0.28.1   # 0.28.3 要求 cssparser 0.37，lightningcss 用 0.33
cargo update -p oxvg_path --precise 0.0.5           # 约束是 ">=0.0"，会拉到 0.0.9 的 oxvg_parse
```

**3. TLS 模型**

用 rustc 的 ohos target 编出来的产物**没有 TLSDESC**（`R_AARCH64_TLSDESC` 数量为 0），
正是 Alpine 预编译包崩溃的原因。

产物特征：只依赖 `libc.so`、导出 `napi_register_module_v1`、0 个 TLSDESC。

### sharp —— 已解决：改用官方 WebAssembly 构建

原生路线评估后放弃，原因不是编译难度，而是**运行时不兼容**：

**（1）尝试 Alpine 的 musl-arm64 预编译包（失败）**

先量化排查了崩溃原因，结果推翻了先前假设：

| 库 | TLSDESC | 结论 |
|---|---|---|
| `sharp-linuxmusl-arm64.node` | **0** | 不是 TLS 问题 |
| `libvips-cpp.so.8.18.6` | **0** | 不是 TLS 问题 |
| `libstdc++.so.6` / `libgcc_s.so.1` | 0 | — |
| `vectorizer.linux-arm64-musl.node` | **17** | 只有它有 |

即 TLSDESC 只是 vectorizer 的问题，**sharp 的崩溃是 C++ 运行时冲突**：
sharp 重度使用 libvips 的 C++ API（`vips::VImage` / `VOption` / `VError`），
`std::string`、异常、RTTI 都会穿过库边界。官方预编译是 libstdc++，
而 OHOS 只有 libc++（Electron 用的也是 libc++）——两套 C++ ABI 不兼容，
dlopen 成功但初始化即 SIGSEGV。

**（2）自编译 libvips（放弃）**

必须用 OHOS libc++ 重编 libvips 及其 C++ 包装层，且需要一整套 C 依赖
（glib、expat、jpeg、png、tiff、webp、lcms、orc…）。这是「一整套图像库」的
交叉编译工程，不是单个模块。

**（3）最终方案：官方 WASM 构建（已落地）**

sharp 官方提供 `@img/sharp-wasm32`（libvips 编译成 WebAssembly）。架构无关，
不需要交叉编译。实测其**功能是完整的**：

```
libvips 8.17.3，编解码含:
  png, spng, mozjpeg, tiff, webp, heif, gif, svg(rsvg), lcms,
  freetype, harfbuzz, pango, fontconfig, glib, expat, zlib-ng, ...
输入格式: jpeg png webp tiff gif svg heif vips raw
输出格式: jpeg png webp tiff gif heif dz vips
```

本机实测 6 项真实操作全部通过：PNG 生成 / metadata / resize+jpeg /
ensureAlpha+extractChannel+raw / composite / webp。

OHOS 的 Electron 启用了 WASM（`libelectron.so` 里 `v8_enable_webassembly: 1`），
所以可以直接跑。

需要两处产物适配（由 `sync-monkeyai.sh` 自动施加）：

| 文件 | 改动 | 原因 |
|---|---|---|
| `sharp/dist/sharp.cjs` | 加 `case "ohos-arm64":` → require wasm 包 | 平台判定为 `ohos-arm64`，无对应原生产物 |
| `sharp/dist/utility.cjs` | `format` 支持「函数或对象」两种形态；补齐缺失格式键 | wasm 把 `format` 暴露为**对象**（原生是函数）；且会因缺 `jp2` 等键解引用崩溃 |

**代价（需知悉）**：

1. **性能低于原生**——图像运算在 WASM 里跑，纯 JS/WASM 无原生 SIMD 优化路径
2. **坚盾守护模式下不可用**——该模式禁用 JIT 与 WASM，sharp 会整体失效
3. `sharp.format` 形态与原生不同（对象 vs 函数），MonkeyAI 未使用该 API，无影响

依赖 `@emnapi/runtime` + `tslib`，已由 `build-native.sh` 一并获取到
`monkeyai/app/node_modules/`。

## 四、ripgrep（ohmyagent 内嵌，容易漏掉）

`ohmyagent` 把 ripgrep **以 gzip 内嵌在 Go 二进制里**（`internal/ripgrep/assets/rg_linux_arm64.gz`，
1.8 MB，解压后 4.4 MB），运行时解压到用户数据目录再执行：

```go
dir := filepath.Join(config.UserConfigDir(), "bin", "ripgrep-"+Version)  // 解压目标
target := filepath.Join(dir, "rg")
// ... 解压、校验 sha256、chmod 0700，然后返回路径给调用方去 spawn
```

**鸿蒙上必然失败**：解压到的是应用数据目录，而内核只允许执行 `libs/arm64/` 下、且在
`module.json5` 的 `executableBinaryPaths` 声明过的 ELF。这与 `.node` 的 namespace 限制同源。

影响面：
- `internal/tools/grep.go` —— `Grep` 工具（模型搜代码的主路径）
- `internal/tools/bash.go` —— 通过 `prependPathEnv` 把 rg 目录加进 Bash 的 PATH，
  让模型在 shell 里也能用 `rg`

两者都有 fallback（PATH 找 rg → 系统 `grep`），所以不会崩，但搜索能力显著退化。

### 解法：预置 + 放宽校验

1. 从内嵌 asset 解出 rg，放到 `libs/arm64-v8a/rg`（由 `build-native.sh` 完成）
2. `module.json5` 的 `executableBinaryPaths` 声明 `libs/arm64-v8a/rg`
3. 给 `ripgrep.Path()` 加环境变量分支，优先返回随包路径
4. `bootstrap.js` 设 `OHMYAGENT_RIPGREP_BIN`

**一个必须注意的坑**：hvigor 打包时会对 `libs/` 下的 ELF 做 strip，rg 从 4590272 变成
4590088 字节，**sha256 变了**（`40ac83ad…` → `a49a0ade…`）。
所以预置路径的校验只看「是普通文件 + 有执行位」，不做 hash 比对——
随包内容的完整性由 HAP 签名保证，hash 校验对它是冗余的。
（解压出来那份仍保留原有的 sha256 校验。）

rg 本身是**完全静态链接**的 ARM aarch64 ELF（无 NEEDED、无重定位），
和已验证的 Go 静态二进制同类，执行没有问题。

**真机实测**（`libs/arm64-v8a/rg`，应用进程内）：

```
lstat OK regular=true size=4590088 mode=755
exec  OK ripgrep 14.1.1
files OK lines=3114
```

值得记一笔：`Lstat` 在这个路径上是**放行**的，和 `/system/bin/sh` 的情况不同。
`/system/bin` 属于系统分区，应用沙箱只给 access/exec、getattr 一律 EACCES；
而 `libs/arm64/` 是应用自己的 bundle 目录，属性可读。所以 `presetExecutable`
用 Lstat 判断是安全的，不需要像 shell 那样退回执行探测。

但主进程探针通过，**不代表 ohmyagent 里也能用**。第一版 `presetExecutable`
复用了既有的 `secureExecutableMode`：

```go
func secureExecutableMode(mode os.FileMode) bool {
    return mode.Perm() == 0o700   // 恰好等于 0700
}
```

那个判据是给"解压到用户私有目录的副本"用的（解压后 chmod 700）。随包的 rg
是只读包内容，装出来是 **0755**，`== 0o700` 永远不成立，于是被判为不可用。
真实日志：

```
[tools] embedded ripgrep unavailable to Bash: preset ripgrep is unusable:
        /data/storage/el1/bundle/libs/arm64/rg
```

**后果是静默降级**：Glob 退回 Go 目录遍历、Grep 退回系统 grep、
Bash 拿不到 rg 的 PATH 前缀，三者都不报错，界面看起来完全正常。

修复：预置路径只要求"任意执行位"，与解压副本的 0700 策略分开：

```go
return info.Mode().Perm()&0o111 != 0, nil
```

教训：**"文件存在且能执行"要通过被测对象自己的调用链验证**，不能在主进程里
另写一条探针就下结论。这条链跨了 Electron → runtime → ohmyagent 三个进程。

代码改动（`vendor/ohmyagent/internal/ripgrep/ripgrep.go`）：

```go
func Path() (string, error) {
    if preset := os.Getenv("OHMYAGENT_RIPGREP_BIN"); preset != "" {
        if ok, err := presetExecutable(preset); err != nil { ... } else if ok {
            return preset, nil
        }
        ...
    }
    // 原有解压逻辑
}
```

## 五、shell：没有 bash / zsh，只有 toybox sh（影响最大）

`ohmyagent` 的 Bash 工具在 unix 上**硬编码 bash**：

```go
// vendor/ohmyagent/internal/tools/bash_unix.go
func bashCommandPath() (string, error) { return "bash", nil }
```

实测鸿蒙设备上的 shell 情况：

```
$ hdc shell 'for p in /bin/zsh /bin/bash /bin/sh; do ...; done'
  no   /bin/bash
  no   /usr/bin/zsh
FOUND /bin/sh          # toybox 提供，306 KB
```

没有 bash，也没有 zsh，只有 `/bin/sh`（toybox，`/bin` 下共 387 个命令）。
即执行任何命令都会失败：`/bin/sh: bash: inaccessible or not found`。
**这是所有缺失项里影响最大的一个** —— 模型完全无法执行 shell 命令。

### toybox sh 的实际能力（实测）

| 特性 | 支持 |
|---|---|
| 管道 `\|`、`&&`/`\|\|`、变量、子 shell | ✅ |
| 重定向、glob、后台 `&`、heredoc | ✅ |
| `[[ ]]`、数组、`local` | ✅（意外地支持） |
| 函数 | ✅ |
| 进程替换 `<(…)` | ❌ |
| `{1..3}` 展开 | ❌（输出字面量） |

作为 Bash 工具的兜底完全够用。

### 修复：候选链 + 环境变量覆盖

```go
var shellCandidates = []string{"bash", "sh"}

func bashCommandPath() (string, error) {
    if override := os.Getenv("OHMYAGENT_SHELL"); override != "" { ... }
    for _, candidate := range shellCandidates { ... }
    return "", fmt.Errorf("no usable shell found (tried %v); set OHMYAGENT_SHELL", tried)
}
```

- 其他 unix 上仍然优先 `bash`，行为不变
- 鸿蒙上自动落到 `/bin/sh`
- `OHMYAGENT_SHELL` 可显式指定，便于排查
- 解析结果统一转绝对路径（Bash 工具会把它直接交给 `exec.Command`）

新增 4 个单测覆盖：回退到 sh、显式覆盖生效、覆盖不可用时报错、无任何 shell 时的错误提示。
四平台（linux amd64/arm64、darwin arm64、windows amd64）交叉编译通过。

### 真机仍然报 `no usable shell found`：PATH 查找不可靠

只加候选链还不够。真机上 Bash 工具依旧报错，而终端里 `/bin/sh` 明明能起来。
两者的差别在于解释器的定位方式：

| 入口 | 定位方式 | 结果 |
|---|---|---|
| 终端（node-pty） | `process.env.SHELL \|\| '/bin/sh'`，绝对路径 | ✅ |
| Bash 工具（Go） | `exec.LookPath("bash")` → `exec.LookPath("sh")`，走 PATH | ❌ |

`hdc shell` 里 `PATH` 是 `/usr/local/bin:/bin:/usr/bin:/system/bin:/vendor/bin`，
但那是 shell 会话自己的环境，不能代表 Electron 拉起的进程树。实测鸿蒙上
**Electron 的子进程拿不到父进程的 env**（`utilityProcess.fork` 里
`process.env.NAPI_RS_NATIVE_LIBRARY_PATH` 为 `undefined`，显式传 `env:` 也不生效），
所以引擎进程里的 `PATH` 很可能根本不存在，`exec.LookPath` 自然一无所获。
这也解释了为什么 `rg`、`node-pty` 这些能正常工作 —— 它们都走绝对路径。

两层修复，互不依赖：

1. **桌面宿主显式指定**（`apps/desktop/src/main/runtime-env.ts`）
   ```ts
   export function runtimeEnv(env = process.env) {
     if (process.platform !== 'ohos') return undefined  // 不改其它平台的调用形态
     return { ...env, OHMYAGENT_SHELL: env.OHMYAGENT_SHELL || '/bin/sh' }
   }
   ```
   运行时与引擎都继承它，第一条路径就命中绝对解释器。

2. **引擎自己兜底**（`internal/tools/bash_unix.go`）
   ```go
   // 只在鸿蒙（/system/bin/sh 存在）上按绝对路径再试一次
   func shellFallbacks() []string {
       if info, err := os.Stat("/system/bin/sh"); err == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
           return []string{"/system/bin/sh"}
       }
       return nil
   }
   ```
   即使 env 完全丢失也能起 shell；其它平台（含 Linux 测试机）行为与原来一致，
   `TestBashCommandPathReportsWhenNoShell` 仍然成立。

### 真正的根因：沙箱允许 exec，但拒绝 stat

前面两处修复都不够。加了 `OHMYAGENT_SHELL=/system/bin/sh` 之后报错变成
`OHMYAGENT_SHELL is not executable: /system/bin/sh`，可应用**自带终端**里
`sh` 明明能起、能跑 `ps -ef`。同一个 UID（`20020160`）、同一个进程树，差别只在判定方式。

在应用主进程里对同一批路径做三件事，答案就出来了：

```
[shell-probe] stat /system/bin/sh FAIL EACCES EACCES: permission denied, stat '/system/bin/sh'
[shell-probe] access X_OK /system/bin/sh ok
[shell-probe] stat /bin/sh         FAIL EACCES EACCES: permission denied, stat '/bin/sh'
[shell-probe] access X_OK /bin/sh         ok
[shell-probe] exec /system/bin/sh -> EXEC_OK
[shell-probe] exec /bin/sh         -> EXEC_OK
```

| 操作 | SELinux/沙箱判定 | 需要的权限 |
|---|---|---|
| `stat`（getattr） | ❌ EACCES | file: `getattr` |
| `access(X_OK)` | ✅ | 只需 `search` |
| `execve` | ✅ | file: `execute`/`execute_no_trans` |

也就是说鸿蒙应用沙箱对系统分区**只放了执行权，没放属性读取权**。

于是两个入口的命运分岔：

| 入口 | 判定方式 | 结果 |
|---|---|---|
| 应用自带终端（node-pty） | 直接 `execve` | ✅ 能跑 |
| Bash 工具（Go `resolveShell`） | 先 `os.Stat` 看可执行位 | ❌ 拿到 EACCES 就判死 |

`os.Stat` 失败被当成"这文件不能用"，实际它完全能用。

### 修复：能用 exec 判定，就不要用 stat

`internal/tools/bash_unix.go`：

```go
func resolveShell(name string) (string, error) {
	if filepath.IsAbs(name) {
		info, err := os.Stat(name)
		switch {
		case err == nil && info.IsDir():
			return "", fmt.Errorf("is a directory: %s", name)
		case err == nil && info.Mode()&0o111 == 0:
			if shellRuns(name) { return name, nil }   // 没有执行位但跑得起来
			return "", fmt.Errorf("not executable (mode %v): %s", info.Mode(), name)
		case err != nil:
			if shellRuns(name) { return name, nil }   // stat 被沙箱拒绝，交给执行判定
			return "", fmt.Errorf("stat: %w", err)
		}
		return name, nil
	}
	...
}

// 真的跑一次 `shell -c "exit 0"`，结果按路径缓存（Bash 工具每次调用都会走这里）
func shellRuns(path string) bool {
	if cached, ok := shellRunsCache.Load(path); ok { return cached.(bool) }
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ok := exec.CommandContext(ctx, path, "-c", "exit 0").Run() == nil
	shellRunsCache.Store(path, ok)
	return ok
}
```

配套改动：

- 候选链直接 `["bash", "sh", "/system/bin/sh"]`，**不再**先用 `os.Stat` 决定要不要试
  （那个 stat 门控本身也会被 EACCES 挡住，等于兜底从来没生效）
- 错误信息带上底层原因，下次一眼能看出是 `stat: permission denied` 还是 `ENOENT`
- `TestBashCommandPathReportsWhenNoShell` 仍然成立：不存在的路径 exec 立刻返回 ENOENT

**通用教训**：鸿蒙上任何 `os.Stat("/system/...")` 都不可靠。判断"能不能用"要用
能用的那件事本身（access / exec）去问，不要绕过一层间接指标。

### 显式指定的解释器完全不 stat

`OHMYAGENT_SHELL` 是"我知道这个路径能用"的声明，再拿文件属性复核只会引入误判：

```go
func resolveOverride(name string) (string, error) {
	if !filepath.IsAbs(name) {
		found, err := exec.LookPath(name)   // 命令名仍按 PATH 解析
		...
	}
	if shellRuns(name) {                    // 绝对路径只跑一次，不 stat
		return name, nil
	}
	return "", fmt.Errorf("cannot run %s", name)
}
```

- 路径写错会停在这一次探测上，报错明确，不会拖到工具调用才暴露
- 沙箱不放 `getattr` 也不影响判断
- 相对名（`sh`、`bash`）仍走 `LookPath`，和候选链行为一致
- 探测结果按路径缓存，Bash 工具每次调用不会重复 fork

候选项（`bash` → `sh` → `/system/bin/sh`）保留 stat 快速路径：正常平台上一次
`stat` 就能定，不必 fork；stat 失败时才退回执行探测。

### 真机结果：Bash 工具可用，能力边界如下

修好之后模型实际跑了一轮探测，`$0` 是 `/system/bin/sh`，确认
`OHMYAGENT_SHELL=/system/bin/sh` 生效：

| 维度 | 结论 |
|---|---|
| Shell | Toybox 0.8.12，`uname -m` → `aarch64`（`uname` 显示 `Toybox`） |
| 文本处理 | `grep sed awk sort uniq head tail wc cut tr md5sum base64` ✅ |
| 文件/打包 | `ls cat cp mv rm mkdir find tar gzip` ✅ |
| 系统 | `ps netstat ping ifconfig df env` ✅ |
| 网络 | `wget`（精简版，不支持 `-q`），HTTP/HTTPS 都通 ✅ |
| 语法 | 重定向、管道、`$()`、后台 `&`、`wait`、`for`、`set -e` ✅ |
| 运行时/编译器 | `node python java git gcc make ffmpeg sqlite3 zip unzip` ❌ 全缺 |
| `/tmp` | ❌ 不存在；可写目录只有工作区与 `/data/storage/el2/base/files` |
| 自写脚本执行 | ❌ `chmod +x` 成功但执行返回 `Permission denied`（rc=126），hdc 挂载点 noexec |
| 子进程再调 shell | ❌ 命令里再调 `/system/bin/sh` 报 `inaccessible or not found`（rc=127） |

最后一条尤其反直觉：**只有 ohmyagent 自己 exec 得到 shell，它拉起的 shell 再拉 shell 会失败。**
原因是应用沙箱按进程的域（domain）判权限，ohmyagent 所在的域有 `execute_no_trans`，
但 `sh -c` 起子进程时域不变而路径匹配不通过。所以：

- 单层 `sh -c "命令"` 完全正常，这是 Bash 工具的实际形态
- 脚本里若显式 `#!/system/bin/sh` 或调用 `/system/bin/sh`，会 rc=127
- 需要多段逻辑时用 `sh -c 'a; b; c'` 而不是写脚本文件

对应影响：PPTX 导出（依赖 `export_editable_pptx.mjs` 的 node）、ppt-designer 的 22 个 `.py`、
git worktree 都仍然不可用。这些是缺运行时，不是 shell 的问题。

### 为什么必须是 `/system/bin/sh`，不能写 `/bin/sh`

真机上两者是同一个文件：

```
$ ls -li /bin/sh /system/bin/sh
75606609 -rwxr-xr-x 1 root shell 306288 /bin/sh
75606609 -rwxr-xr-x 1 root shell 306288 /system/bin/sh
$ readlink -f /bin
/system/bin
```

但 `/bin` 这个目录的权限是 `drwxr-x--x`（other 只有 `x`，没有 `r`）：

```
$ ls -ld /bin /system/bin
ls: /bin: Permission denied
drwxr-x--x 5 root shell 7525 /system/bin
```

后果分两层：

- **能执行**：路径解析只需要目录的 `x` 权限，所以 `/bin/sh` 作为命令是可用的
  （终端里 `process.env.SHELL` 恰好是 `/bin/sh`，能跑起来）。
- **不能读**：任何需要遍历或 `stat` 目录本身的操作都会 `EACCES`；
  某些沙箱实现按路径前缀做白名单判断时，软链路径也可能被挡。

用真实路径 `/system/bin/sh` 两件事都不依赖软链。修改了三处：

| 位置 | 之前 | 之后 |
|---|---|---|
| `apps/desktop/src/main/runtime-env.ts` | `OHMYAGENT_SHELL=/bin/sh` | `OHMYAGENT_SHELL=/system/bin/sh`（导出 `OHOS_SHELL`） |
| `vendor/ohmyagent/internal/tools/bash_unix.go` | 兜底 `["/bin/sh", "/system/bin/sh"]` | 只兜底 `["/system/bin/sh"]`，并检查可执行位 |
| `apps/desktop/src/main/terminal-host.ts` | `SHELL \|\| '/bin/sh'` | 鸿蒙上兜底 `/system/bin/sh`，其它平台不变 |

### 仍未解决：模型可能用 bash 专有语法

Bash 工具的描述仍写着 "The bash command to execute"。模型若使用进程替换
（`diff <(a) <(b)`）会失败。可选改进：检测到非 bash 时，在工具描述里声明实际解释器与可用特性。

## 六、两个致命的链接细节（真机验证）

在真机上逐项对照（C / clang++-编-C / 真 C++ 三个最小 NAPI 模块）后，定位到两个
**与代码无关、只与 ELF 布局有关**的坑。任意一个踩中都会让 `.node` 在 `dlopen` 时
直接 SIGSEGV，且**没有任何错误日志**（连 `catch` 都进不去）。

### 坑 1：`patchelf --set-rpath` 会毁掉 ELF

用 patchelf 给 `.node` 改 RPATH 后，文件从 12920 字节膨胀到 66425 字节——
它把新的动态段追加到文件末尾并重写程序头。鸿蒙的加载器对这种布局直接崩。

**症状**：`require()` 无声 SIGSEGV，`catch` 进不去，日志里只有 `signo(11)`。

**结论**：**不要对 `.node` 用 patchelf**。需要同目录依赖时，用静态链接
（见下面 node-pty 的 libc++ 处理），或把库放到系统能找到的路径。

> 排查过程中这个坑伪装得很像"C++ 不能加载"——因为出问题的样本恰好都是 C++ 的，
> 而没跑 patchelf 的 C 样本能跑。实际与语言无关。

### 坑 2：clang++ / rustc 默认的重叠段布局

用 `clang++` 或 `rustc` 链接出的 `.so`，程序头与 `clang` 不同：

```
clang   (正常)：4 个 LOAD，NOTE 在低地址 0x270
clang++ (崩)  ：5 个 LOAD，多出一段位于 0x10000、对齐 0x10000 的 RW 段，
                NOTE 被挪到 0x10000
```

**修复**：链接时加 `-z max-page-size=4096`。

```bash
# C++
-Wl,-z,max-page-size=4096
# Rust（CARGO_TARGET_..._RUSTFLAGS 里）
-Clink-arg=-Wl,-z,max-page-size=4096
```

加完之后程序头与 `clang` 版本完全一致，加载正常。

### 验证结果（真机）

三个最小 NAPI 模块，同一个 `hello()` 函数：

| 样本 | 编译方式 | 之前 | 修复后 |
|---|---|---|---|
| `addon.node` | `clang` 编 C | ✅ OK | ✅ OK |
| `addon-cvia.node` | `clang++` 编同一份 C | ❌ 崩 | ✅ **OK** |
| `addon-cpp.node` | `clang++` 编 C++（含 std） | ❌ 崩 | ✅ **OK** |

> 这三个 `addon-test/*.node` 是排查期的对照产物，**不随 hap 分发**（已从
> `ohos_hap/electron/libs/arm64-v8a/` 删除，`native-probe.js` 的 `cxx` 分支也一并移除）。
> 需要复现这组对照实验时重新编译放回 `libs/arm64-v8a/addon-test/` 即可。

**C++ 原生模块在鸿蒙上是完全可用的**，前提是链接参数正确、且不要 patchelf。

## 七、原生 sharp 的编译调研（未完成）

目标：用真原生 libvips 替掉崩溃的 WASM JPEG 编码。

### 已确认的有利条件

Alpine **edge** 提供 `vips-8.18.7` + `vips-cpp-8.18.7`（aarch64/musl），
版本刚好满足 sharp 0.35.4 的 `>=8.18.6` 要求（`src/common.h:20` 有编译期断言）。
实测这两个库都是 **0 个 TLSDESC**，比 Alpine 的 sharp 预编译包干净。

### 三个卡死的障碍

**1. C++ ABI 不匹配**

`libvips-cpp` 用 libstdc++ 编译，而 Electron/OHOS 用 libc++。sharp 绑定通过
`vips::VImage` / `VOption` / `VError` 与它交换 `std::string`、异常、RTTI，
**必须同一种 C++ 运行时**。所以 `libvips-cpp` 必须自己用 libc++ 重编。

**2. libstdc++ 头文件与 OHOS 冲突**

想直接用 Alpine 的 libstdc++ 头编译也不行：

```
cstdlib:187: error: declaration conflicts with target of using declaration already in scope
cmath:100:  error: constexpr function never produces a constant expression
```

前者是 libstdc++ 头与 OHOS 的 musl 头（`math.h`/`stdlib.h`）重复声明冲突；
后者是 Alpine edge 的 GCC 15 头需要 clang ≥ 16，而 **OHOS SDK 只有 clang 15.0.4**
（系统里有 clang 18，可以试，但仍需解决头冲突）。

**3. patchelf 不可用 → 库改名无解**

Alpine 的 `libvips.so` 硬编码 `NEEDED libc.musl-aarch64.so.1`，OHOS 上叫 `libc.so`。
唯一改法 `patchelf --replace-needed` 会**重写整个 ELF**（实测 2600424 → 2677753 字节），
而鸿蒙加载器对这种布局直接 SIGSEGV（见第六节坑 1）。所以改名这条路彻底堵死。

**结论**：不能复用任何预编译产物，**所有库都必须用 OHOS 工具链从源码编**：

```
glib（+ pcre2、libffi、zlib）   ← glib 需要 meson + python
jpeg / png / webp / tiff / gif / expat / lcms2
libvips
libvips-cpp（必须用 libc++）
sharp 绑定
```

工作量估计 4-8 小时，且 glib 的 meson 交叉编译是常见卡点。

## 八、加载路径：`.node` 必须放 libs/arm64/

这是鸿蒙最反直觉的一条限制。实测：

```
# 从应用资源目录加载
MUSL-LDSO: load absolute_path .../resfile/resources/app/node_modules/.../sharp-...node:
           check ns accessible failed namespace=moduleNs_default.
MUSL-LDSO: load ... failed, namespace=moduleNs_default, errno=0
```

鸿蒙的 musl 链接器有 **library namespace 隔离**，应用资源目录里的 ELF 无法 dlopen，
只有随包原生库目录 `libs/arm64/` 下的允许加载（和可执行文件规则一致）。

因此两个模块的加载路径都做了处理：

| 模块 | 机制 | 改动 |
|---|---|---|
| `vectorizer` | napi-rs 支持 `NAPI_RS_NATIVE_LIBRARY_PATH` | bootstrap.js 设环境变量 |
| `node-pty` | `loadNativeModule` 只认相对目录 | patch `lib/utils.js`，加环境变量分支 |

bootstrap.js 里（必须在加载 main 之前，design-provider 会继承 env）：

```js
const NATIVE_LIB_DIR = '/data/storage/el1/bundle/libs/arm64'
process.env.NAPI_RS_NATIVE_LIBRARY_PATH = `${NATIVE_LIB_DIR}/vectorizer/vectorizer.node`
process.env.MONKEYAI_NATIVE_LIB_DIR = `${NATIVE_LIB_DIR}/node-pty`
```

node-pty 的 patch（由 `sync-monkeyai.sh` 自动施加，源文件不改）：

```js
function loadNativeModule(name) {
    if (process.env.MONKEYAI_NATIVE_LIB_DIR) {
        try {
            var base = process.env.MONKEYAI_NATIVE_LIB_DIR;
            return { dir: base, module: require(base + "/" + name + ".node") };
        }
        catch (e) { /* 落到下面的默认查找 */ }
    }
    // Check build, debug, and then prebuilds.
    var dirs = [...];
```

### 关于 hvigor 的 strip

`hvigor` 打包时会对 `libs/` 下的 ELF 做 strip（`DoNativeStrip`）。
对 `.node` 是**安全的**：只删静态符号表，动态符号表保留。
实测 hap 内 vectorizer.node 仍导出 `napi_register_module_v1`，pty.node 的构造函数与
39 个 `napi_*` undefined 符号都完好。

## 九、构建与验证

```bash
./scripts/build-native.sh        # 编译 node-pty + vectorizer 到 libs/arm64-v8a/
./scripts/build-hap.sh monkeyai  # sync 会自动 patch 加载路径
./scripts/sign-hap.sh
hdc install -r ohos_hap/electron/build/default/outputs/default/electron-default-signed.hap
```

真机验证（`PROBE_NATIVE=1`，结果前缀 `[native-probe]`）：

```
hdc shell hilog -x | grep native-probe
```

探针会真跑一遍：vectorize 一张 1x1 PNG 出 SVG；用 node-pty 开一个 PTY 执行
`echo PTY_OK; uname -m`。

## 十、剩余问题与处置

| 组件 | 类型 | 方案 | 状态 |
|---|---|---|---|
| `@neplex/vectorizer` | .node（Rust/napi） | 用 OHOS 工具链自编译 | ❌ 加载仍崩（待查） |
| `node-pty` | .node（C++/NAPI） | 用 OHOS 工具链自编译 | ⚠️ 加载成功，`uv_tty_init` EINVAL |
| `sharp` | .node（C++/libvips） | 改用官方 WebAssembly 构建 | ⚠️ PNG/WebP/composite 可用，JPEG 崩 |
| `ripgrep` | 可执行二进制（Go 内嵌） | 预置到 `libs/arm64/` + 放宽校验 | ✅ 已落地 |
| `bash`（shell） | 系统外部命令 | 候选链回退到 `/bin/sh`（toybox） | ✅ 已落地 |
| `git` | 系统外部命令 | 缺失；有目录遍历 fallback | ⚠️ 未处理 |
| `node` | 系统外部命令 | 缺失；影响 ppt-designer 的 .mjs | ⚠️ 未处理 |
| `python3` | 系统外部命令 | 缺失；影响 ppt-designer 的 .py | ⚠️ 未处理 |
| `xdg-open` | 系统外部命令 | 缺失；登录跳浏览器会失败 | ⚠️ 未处理 |

三个模块的降级替身已全部移除（`monkeyai/stubs/` 目录已删除），
design-provider 不再需要靠替身维持稳定。

**sharp 的已知代价**：性能低于原生；坚盾守护模式（禁用 WASM）下不可用。
