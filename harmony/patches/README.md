# OHOS 依赖补丁

鸿蒙构建需要对三个第三方包做运行时适配。补丁在 `harmony-hap-dep-seed.mjs` 把
`node_modules` 复制进 `web_engine/src/main/resources/resfile/resources/app/` **之后**应用，
只作用于这份随 HAP 分发的副本。`apps/desktop/node_modules` 保持原样，其它平台的打包链路不受影响。

## 为什么不用 pnpm patch

`pnpm-workspace.yaml` 的 `patchedDependencies` 对所有 job 生效，且会改写 `.pnpm` 目录名
（`<pkg>@<ver>_patch_hash=...`），连带影响 `pnpm-lock.yaml` 与任何硬编码该路径的脚本。
这里的改动只在鸿蒙产物上成立，用独立 diff 更贴近实际作用域。

## 应用方式

以 app 根为工作目录，`-p1` 剥掉 `a/` 前缀：

```sh
cd <app 根>                                    # 即 resfile/resources/app
git apply -p1 --reverse --check <patch>        # 已应用则跳过
git apply -p1 --check <patch>                  # 校验上下文，不匹配则失败
git apply -p1 <patch>
```

`git apply` 在非 git 目录下同样可用。第二步是关键：依赖升级导致上下文变化时立即失败，
不会像字符串替换那样静默跳过。

## 补丁清单

前缀表示所属包，一个前缀下可以有多个补丁文件。

| 文件 | 目标 | 改动 |
|---|---|---|
| `vectorizer-ohos-libs-path.patch` | `@neplex/vectorizer/js-bindings.js` | `requireNative()` 优先从 `libs/arm64/` 绝对路径加载 |
| `sharp-ohos-wasm-loader.patch` | `sharp/dist/sharp.cjs` | `runtimePlatform` switch 增加 `ohos-arm64` → WASM 构建 |
| `sharp-ohos-format-compat.patch` | `sharp/dist/utility.cjs` | `sharp.format` 函数/对象两种形态兼容，并补齐精简格式集 |
| `sharp-ohos-jpeg-as-png.patch` | `sharp/dist/output.cjs` | `jpeg()` 在 ohos 上降级为 `png()` |
| `node-pty-ohos-fd-stream.patch` | `node-pty/lib/unixTerminal.js` | 4 处 `tty.ReadStream` 换成 `openPtyStream()`（`fs.read` 轮询） |
| `node-pty-ohos-lib-dir.patch` | `node-pty/lib/utils.js` | `loadNativeModule()` 认 `MONKEYAI_NATIVE_LIB_DIR` |

## 各补丁的原因

### vectorizer：原生模块路径

`js-bindings.js` 按 `${process.platform}-${process.arch}` 拼包名查找 `.node`，鸿蒙拼出
`ohos-arm64`，没有对应包。设计能力跑在 `utilityProcess` 里，而鸿蒙上该进程既不继承也不接受
环境变量（`NAPI_RS_NATIVE_LIBRARY_PATH` 读到 `undefined`，局部 `process.env` 赋值同样无效），
只能硬编码绝对路径。

### sharp：走 WASM

原生 sharp 需要交叉编译整套 libvips，且必须用 OHOS 的 libc++ 重编。改用官方
`@img/sharp-wasm32`：纯 JavaScript 绑定层 + `.wasm` 字节码，不经过鸿蒙的 ELF 执行管控。

`sharp.cjs` 的 switch 在没有 `ohos-arm64` 分支时其实会落到文件末尾的
`require("@img/sharp-wasm32/sharp.node")` 兜底；显式加分支是为了不依赖兜底顺序。

**只覆盖 `.cjs`。** `dist/*.mjs` 是同一份逻辑的 ESM 版本，当前 electron-vite 产出的是 CJS，
`require("sharp")` 走 `main: ./dist/index.cjs`。若将来有代码改用 `await import('sharp')`，
需要同步补 `.mjs` 的对应补丁。

### sharp：format 形态兼容

WASM 构建把 `format` 暴露为**对象**，原生版是**函数**，`sharp.format()` 会抛 TypeError。
另外 WASM 版格式集精简，`heif`/`jp2` 等键缺失，而 `utility.cjs` 紧接着无条件写
`format.heif.output.alias = [...]`，访问 `undefined.output` 直接崩溃。

补丁把函数/对象两种形态都接住，并为缺失的格式补空对象。实测原生 sharp 里 `format.magick`
等键存在（值为 `{file:false,...}` 的对象），只有 `avif` 是 `undefined`，所以这段在原生平台上
只会新增 `format.avif = {}`，影响可忽略——但补丁只作用于鸿蒙副本，原生平台根本不加载它。

### sharp：JPEG 降级为 PNG

libvips 的 mozjpeg 走 Emscripten 的 MEMFS，鸿蒙上 `wbuffer_write` 失败后 **SIGSEGV**，
不是抛异常，`catch` 进不去，整个 design-provider 进程消失。

实测按尺寸不稳定：

```
jpeg(8px,   3ch, q80)  FAILED
jpeg(32px,  3ch, q80)  FAILED
jpeg(256px, 4ch, q95)  OK
jpeg(512px, 4ch, q85)  FAILED
jpeg(1024px,3ch, q75)  OK
```

PNG / WebP / resize / raw / metadata 全部稳定。应用层已改为统一输出 PNG 且扩展名同步为
`.png`，这层补丁是第二道防线，防止未预料的 `jpeg()` 调用拖垮进程。

### node-pty：pty fd 读取

鸿蒙的 libuv 对 pty master fd 调 `uv_tty_init` 返回 **EINVAL**，`tty.ReadStream` 抛
"TTY initialization failed"。`net.Socket` 走 `uv_pipe_open` 同样报
`Unsupported fd type: UNKNOWN`。

补丁改用 `fs.read` 轮询：`stream.Readable` + `setTimeout` 循环，`EAGAIN` 时 10ms 后重试。
写入侧本来就直写 fd，不受影响。改动集中在 `openPtyStream()` 内部，用
`if (process.platform === "ohos")` 门控，非鸿蒙直接走原来的 `new tty.ReadStream(fd)`。

### node-pty：原生模块路径

`loadNativeModule()` 只认包内的相对目录 `prebuilds/<platform>-<arch>/`，到不了
`libs/arm64-v8a/node-pty/`。补丁在函数开头读 `MONKEYAI_NATIVE_LIB_DIR`。

这里能读环境变量，是因为 node-pty 在 Electron **主进程**里加载，`bootstrap.js` 设置的环境变量
生效。这与 vectorizer 的情况不同（后者在 `utilityProcess` 里）。

## 验证

补丁应用后的六个文件与真机验证过的产物逐字节一致：

```sh
for f in sharp/dist/sharp.cjs sharp/dist/utility.cjs sharp/dist/output.cjs \
         node-pty/lib/unixTerminal.js node-pty/lib/utils.js \
         @neplex/vectorizer/js-bindings.js; do
  diff -q "<resfile 副本>/$f" "<patch 应用后>/$f"
done
```

升级依赖版本后：先跑 `git apply -p1 --check`，上下文不匹配会明确指出哪个 hunk 失败；
确认改动是否仍需要（上游可能已修复），再重新生成补丁。
