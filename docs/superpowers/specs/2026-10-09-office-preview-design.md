# Office 文件预览集成设计（mso-preview-server → monkeyai-desktop）

日期：2026-10-09
状态：已批准，待实现
涉及仓库：
- `monkeyai-desktop`（当前仓库）：desktop main、web、host-bridge、runtime(Go)、protocol
- `mso-preview-server`（`../mso-preview-server`）：新增预览 server bin crate

## 1. 背景与目标

文件面板目前只能预览 `text/HTML/Markdown/image`。`docx/pptx/xlsx` 在 runtime 侧被判为 `binary` 不可预览（`apps/runtime/internal/workspace/workspace.go:221`）。

本设计在 desktop 集成 `mso-preview-server`，实现 office 文件预览：

```
docx/pptx → PDF（页面内嵌 pdf.js 渲染）
xlsx      → HTML（sandbox iframe 展示）
```

desktop 从 runtime 流式取原始字节，流式喂给本地 preview-server；server 边收边转换，同时给出预览页 URL 立即在 WebContentsView 打开，页面异步等 server 完成自动展示。

参考 workbuddy 形态：本地 HTTP 服务 + 预览页（`127.0.0.1:39099/static/<type>/pc.html`）。

## 2. 范围

**范围内**
- docx/pptx → PDF、xlsx → HTML（复用 `pure-o2p`）
- desktop 源文件缓存（path + 指纹，TTL 10 分钟）
- runtime 轻量指纹接口 + office 文件流式下发
- 预览页（server 托管）、SSE 状态、pdf.js 渲染

**范围外（YAGNI）**
- 编辑/写回
- `.doc/.ppt/.xls` 旧格式
- desktop 产物缓存（server 无产物缓存，desktop 只缓存源字节）
- 浏览器宿主真渲染（降级提示）
- 非 office/PDF 类型的渲染

## 3. 进程模型

- **新 bin crate**（在 `mso-preview-server` workspace 内），复用 `pure-o2p`、`o2p-markdown`、`font-substitution` 库；**独立于现有 `mso-preview-server` 主二进制**，互不影响。
- **随 desktop 打包**，由 `apps/desktop/src/main` 按需拉起并监督：
  - 监督模式照 `apps/desktop/src/main/design-provider.ts`（spawn + 指数退避重启 + 熔断 + `before-quit` 优雅关闭）。
  - 二进制定位照 `apps/desktop/src/main/runtime-bin.ts`（打包后 `Resources/bin/`，开发时 `resources/bin/<os>-<arch>/`，支持环境变量覆盖）。
- 启动参数：`--port 0`（动态端口）+ `--token <随机>` + 字体目录配置；server 就绪后经 stdout 报实际端口，main 缓存 `baseUrl`。
- **loopback + token**：只绑 `127.0.0.1`；`/p/*` 请求校验 token（WebContentsView 加载 URL 带不了 header，故 token 放 URL，见 §5.3）。

## 4. 端到端数据流

```
FileViewer(office 分支)
 └─ host.officePreview.create(scope, path): Promise<{ id, url }>
      main:
       a. 指纹/大小:  _monkeyai/workspace/stat → { exists, size, mtimeMs }
                      size > 200 MiB → 直接报错（不缓存、不拉、不上传）
       b. 缓存:       命中(path+指纹未变) → 用缓存源字节(临时文件)
                      未命中 → 流式 GET runtime /files/<grant>/... → 边收边写缓存
       c. 生成 id(uuid)，url = http://127.0.0.1:<port>/p/<id>?t=<token>
       d. 后台流式 POST /p/<id> 上传源字节（不等待转换）
      → 返回 { id, url }
 └─ <OfficePreviewViewport url=...> 立即加载（页面显示“解析中”）
 server:
   POST /p/<id>        收流写临时文件 → 后台 pure-o2p 转换
   GET  /p/<id>        预览页 HTML（内嵌 JS + pdf.js）
   GET  /p/<id>/events SSE: waiting→parsing→ready|error
   GET  /p/<id>/doc    产物：PDF(application/pdf, 支持 Range) 或 HTML(text/html)
   DELETE /p/<id>      释放会话 + 临时文件
   页面 ready → PDF 用 pdf.js 渲染 /doc；HTML 用 sandbox iframe 载入 /doc
```

## 5. preview-server 设计

### 5.1 HTTP 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/healthz` | 就绪探测 |
| `POST` | `/p/{id}` | 请求体 = 原始文件字节（chunked）。Header `X-Filename`（决定引擎/扩展名）。收完即 `202`，转换后台进行 |
| `GET` | `/p/{id}` | 预览页。任意合法 id 返回页面骨架（id 未注册时显示「等待上传」） |
| `GET` | `/p/{id}/events` | SSE；会话不存在时推 `waiting` 并挂起等待（带超时） |
| `GET` | `/p/{id}/doc` | 产物。PDF 支持 `Range`（pdf.js 分块）；HTML 直接返回 |
| `DELETE` | `/p/{id}` | 显式释放 |

- `{id}` 格式校验（如 `^[A-Za-z0-9_-]{8,64}$`），非法 400。
- 请求体上限 200 MiB；缺失/超限 `Content-Length` 直接 `413`。

### 5.2 会话状态机与生命周期

```
pending(页面已开, 未收到上传) → uploading → parsing → ready | error
```

- `ready` 后页面从 `/p/{id}/doc` 取产物。
- 释放：`DELETE /p/{id}`，或空闲 TTL（默认 30 分钟）到期。
- `error` 会话保留到 TTL，供页面重试读取。
- SSE 事件：`state{phase}`、`error{code,message}`、`ready{mime,docUrl}`。

### 5.3 鉴权与安全

- 只绑 `127.0.0.1`；启动时 main 生成随机 token 经参数传入。
- `/p/*` 与 `/healthz` 校验 token（query `?t=` 或路径段）；页面 JS 把 token 传播给 fetch/EventSource。
- 页面路径带 token 时设 `Referrer-Policy: no-referrer`，避免泄露。
- 产物 HTML 返回时带 `X-Content-Type-Options: nosniff`。

### 5.4 字体

| 优先级 | 来源 |
|---|---|
| 1 | **文档内嵌字体**（`.odttf`；pure-o2p 已支持 docx/pptx，见 `crates/pure-o2p/src/flow/docx/mod.rs:338`、`flow/render.rs:285`；**xlsx 不支持**） |
| 2 | **系统字体**（`font_paths` 指向平台目录：Linux `/usr/share/fonts`、macOS `/System/Library/Fonts`、Windows `%WINDIR%\Fonts`） |
| — | `DISABLE_REMOTE_FONTS=1`，不访问远程字体服务 |

- 不依赖打包 `office2pdf/fonts` 目录。
- 字体替换映射 `font_subtitution.yaml` 随 bin 内置（映射不到回退系统字体）。

### 5.5 转换引擎

- `pure-o2p`：docx/pptx → PDF、xlsx → HTML（`crates/pure-o2p/src/lib.rs`）。
- 转换在阻塞线程执行（`spawn_blocking` 语义），失败经 SSE 报 `error`。

## 6. 预览页

- 同源页面，加载即显示骨架 + 进度文案。
- 打开 SSE；`ready` 时：
  - `application/pdf` → pdf.js 渲染 `/p/{id}/doc`（翻页/缩放）。
  - `text/html` → `<iframe sandbox="allow-same-origin" src="/p/{id}/doc?...">`，隔离产物样式。
- `error` → 显示原因 + 「重试」。
- 静态资源（pdf.js 等）放 `static/vendor/`，与现有 `marked.min.js`/`purify.min.js` 一致。

## 7. desktop main 侧

| 文件 | 职责 |
|---|---|
| `main/office-preview-server.ts` | 子进程监督：spawn、端口/token、退避重启、退出清理 |
| `main/office-preview-host.ts` | 视图管理（与 `HtmlPreviewHost` 同构）；`create` 执行指纹→大小检测→缓存→流式上传→返回 URL |
| `main/office-preview-cache.ts` | `path → { fingerprint, sourceTempFile, lastUsed }`，TTL 10 分钟、每分钟清扫、超配额 LRU |
| `main/workspace-host.ts` | 注册 `workspace:office-preview:*` IPC |
| `preload/index.ts` | 暴露 `officePreview` |

**视图隔离**（复用 HTML 预览的安全姿势，`html-preview-host.ts`）：
- 独立分区 `persist:monkeyai-office-<accountId>`；`sandbox:true`、`contextIsolation:true`、`nodeIntegration:false`。
- 只放行 preview-server origin；`will-navigate`/`will-frame-navigate`/`will-redirect` 拦截跨 origin；`setWindowOpenHandler` deny；权限一律拒绝。
- 复用前端 `NativeViewport`（测尺寸/遮挡/截图占位）。

## 8. 缓存（desktop main）

- 键：`path` + 指纹（`size + mtimeMs`）。值：源文件字节，落 `app.getPath('temp')` 下临时文件。
- TTL 10 分钟；每 1 分钟清扫过期项；超配额 LRU。
- **命中且指纹不变** → 跳过 runtime，直接把缓存临时文件流式 `POST` 给 server（仍重转）。
- 指纹变化/过期 → 重新流式拉并覆盖缓存。
- 效果：省 runtime→desktop 传输（尤其 remote-runtime 经网络那段），**不省转换 CPU**。

## 9. runtime（Go）改动

- **新增** `_monkeyai/workspace/stat`：返回 `{ path, exists, size, mtimeMs }`，路径校验同 `workspace.Read`（realpath 在 cwd 内、拒符号链接）。desktop 用它做指纹与大小检测。
- **`/files` 类型表**（`apps/runtime/internal/httpserver/files.go:45`）加 `.docx/.pptx/.xlsx` MIME，使 `_monkeyai/workspace/link` 签发的 URL 能流式下发 office 文件。
- **`maxFileBytes`**（`files.go:31`）从 64 MiB 提到 **200 MiB**。
- 注册：`apps/runtime/internal/app/methods_table.go`、`packages/protocol/src/methods.ts`；更新 `packages/contract/goldens`。

## 10. host-bridge / web

- `host-bridge`：新增 `OfficePreviewHost` 接口（`create/show/hide/capture/revoke`）；浏览器宿主返回 unsupported。
- `web/features/workspace/FileViewer.tsx`：按扩展名（`.docx/.pptx/.xlsx`）识别 office，`modes` 增加 `preview`，渲染新组件 `OfficePreview` + `OfficePreviewViewport`（复用 `NativeViewport`）。
- 错误/加载/不可用状态沿用 file-panel 现有样式。

## 11. 错误、超时、取消

- 服务未就绪：`create` 等就绪或返回错误码，前端显示重试。
- 上传中断 / 转换失败 / 转换超时（默认 120s）：会话 `error`，SSE 通知，页面显示原因 + 重试。
- 关闭/切换面板：desktop `DELETE /p/<id>` + 中止上传（`AbortController`）。
- 文件 > 200 MiB 或不支持扩展名：不发预览，提示。
- server spawn 失败：按 `design-provider` 退避重启；熔断后前端提示。

## 12. 打包

- Rust bin 四平台交叉编译进 `Resources/bin/`，与 Go runtime 同流程；打包脚本校验产物存在。
- 字体见 §5.4（无远程依赖）。

## 13. remote-runtime 兼容

- desktop 从 runtime 取字节走 `_monkeyai/workspace/stat` + `/files` URL，remote 时该地址经控制面/反代，desktop 代码不变。
- preview-server 跑在 desktop 本地（Q1），因此 remote 下是「远端 runtime → 本地 server」。
- 缓存（§8）在 remote 下收益最大。

## 14. 测试

- **Rust（mso-preview-server bin）**：ingest 流式、SSE 状态序列、产物 mime/Range、TTL/`DELETE` 释放、上传中断、并发、413/200MiB。
- **desktop**：server 监督（起/崩/重启）、cache 命中与过期、host 视图（mock electron，照 `apps/desktop/scripts/html-preview-host.test.mjs`）。
- **web**：FileViewer office 分支、viewport 挂载、错误态。
- **runtime**：`workspace/stat` 与 `/files` office MIME 的 contract（goldens）。
- **e2e**：真 server 子进程 + 真 docx → 页面进 `ready`。

## 15. 决策回执

| # | 决策 |
|---|---|
| 1 | 进程由 desktop main 托管（打包、动态端口、token、退避重启、退出清理） |
| 2 | preview-server 全托管预览页 + 产物，同源 |
| 3 | HTTP：desktop 生成 `previewId`，先开 URL，`POST /p/<id>` chunked 流式上传，SSE 报状态 |
| 4 | docx/pptx→PDF 用内嵌 pdf.js；xlsx→HTML 用 sandbox iframe |
| 5 | 会话 TTL + `DELETE`；server 不缓存产物 |
| 6 | desktop 缓存源字节：path+指纹，TTL 10 分钟，每分钟清扫；命中仍重传重转 |
| 7 | 指纹用 `_monkeyai/workspace/stat`（size+mtimeMs） |
| 8 | 上限 200 MiB，stat 后传输前直接拒；runtime `/files` 上限同步 200 MiB |
| 9 | 字体：文档内嵌 + 系统 + `DISABLE_REMOTE_FONTS` |

## 16. 未来（不做）

- desktop 产物缓存（按内容 hash）以省转换 CPU。
- 编辑/写回。
- 浏览器宿主内联渲染降级。
