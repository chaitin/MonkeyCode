# 本地验证 respub 设计资源

## 默认来源

客户端**内置**云端设计资源 base `https://hub.monkeycode-ai.com/api/design`，不再使用服务端 `config` 下发的 `respub.base_url`：

1. 需要远程目录时，向固定路径 `POST /api/v1/design-resources/token` 申请 `target=respub` 的短期 token。用它探测内置 hub 的 `/catalog/snapshot`。
2. 签发失败或 hub 拒收 token 时尝试匿名公开目录。若签发返回 401 或 403 且匿名探测失败，远程素材分别报告 `design_unauthorized` 或 `design_forbidden`。并发和退避期重试复用同一次探测结论。
3. hub 网络失败、服务不可用，或 hub 拒收 token 且匿名目录不可达时，读取 `config` 中的服务端快照。读取该快照的媒体时申请 `target=monkeyai-media`。
4. 没有可用远程目录时，风格与设计系统列表可展示内置条目。已选的内置引用直接读取随包文件。清除选择始终在本机完成。

调试模式（见下）可用环境变量覆盖内置 base，便于联调其它部署。

## 本机直接验证 respub

仅在显式设置以下两项时启用。**这是非生产调试模式**：宿主只在未打包的开发构建里允许读取这两个变量；打包后即使环境变量存在也会被忽略。不设置时走服务端固定路径签发的 token 与内置 base，`config` 只在 hub 探测失败后才读取。

| 环境变量 | 用途 |
| --- | --- |
| `MONKEYAI_DESIGN_RESPUB_BASEURL` | 完整 respub base，例如 `https://hub.monkeycode-ai.com/api/design/`；不是裸 domain，不自动补 `/api/design` |
| `MONKEYAI_DESIGN_RESPUB_JWT_SECRET` | 本地验证所用的 respub HS256 secret，只从进程环境读取，不写入文件、日志或任务 |
| `MONKEYAI_DESIGN_RESPUB_INSTANCE_ID` | 可选，token 的 `instance_id`，默认 `debug-instance` |
| `MONKEYAI_DESIGN_RESPUB_CLIENT_ID` | 可选，token 的 `client_id`，默认 `debug-desktop` |

`MONKEYAI_DESIGN_RESPUB_URL` 作为旧名仍被接受，但新脚本统一使用 `..._BASEURL`。配置校验要求绝对 http(s) URL、完整 path、无 userinfo/query/fragment；尾斜杠只做归一化。请求路径必须位于该 base path 之下，不能用 domain + 固定 `/api/design` 重新拼。

启用后的行为：

- 用 `MONKEYAI_DESIGN_RESPUB_BASEURL` 覆盖内置 base（默认 `https://hub.monkeycode-ai.com/api/design`）。
- design-provider 不再向服务端申请 `target=respub` 的 token，改为在本地用 secret 签发 HS256 token：`iss=monkeyai`、`aud=respub-design`、有效期 10 分钟。这样可以直接对线上 respub 做真实验证。
- 云端发布者来自 `{BASEURL}/catalog/snapshot` 响应；服务端 `config` 不可用时仍可只走 hub。
- 服务端 `config` 里的本地渠道（`monkeyai`）保持原样，不被调试模式影响；`target=monkeyai-media` 仍走控制面签发。
- 生产环境不得设置 `MONKEYAI_DESIGN_RESPUB_JWT_SECRET` 自行签 token；生产 token 必须来自 MonkeyAI `POST /api/v1/design-resources/token`，`target=respub`。该端点属于 MonkeyAI 控制面，与 respub base 无关。

## Desktop 开发启动

使用仓库现有 pnpm 环境，不需要安装额外依赖。先按 README 准备开发依赖，在一个未设置上述凭据的终端运行 `pnpm dev:web`。
在另一个终端使用 Bash 执行：

```bash
read -r -s -p 'Respub JWT secret: ' respub_secret
MONKEYAI_WEB_URL=http://localhost:5180 \
MONKEYAI_DESIGN_RESPUB_BASEURL=https://hub.monkeycode-ai.com/api/design \
MONKEYAI_DESIGN_RESPUB_JWT_SECRET="$respub_secret" \
pnpm --filter @monkeyai/desktop dev
unset respub_secret
```

不要加 `VITE_` 前缀，不要写入 `.env`、任务文件或仓库配置。design-provider 直接继承 Electron 主进程的进程环境；主进程在 init 消息里告知本次是否允许调试（`!app.isPackaged`），打包构建下 provider 即使看到变量也不会读取 secret。

## 直接运行 provider

已有本机 runtime 时，在当前终端临时设置 `MONKEYAI_DESIGN_RUNTIME_URL=http://127.0.0.1:<端口>`、`MONKEYAI_DESIGN_RUNTIME_TOKEN` 与 `MONKEYAI_DESIGN_EXPERT_DIR`（`packages/design-expert` 的绝对路径），再用上面的临时设计变量执行：

```bash
node apps/design-provider/src/index.ts
```

runtime 凭据同样只通过进程环境提供，不写入命令示例或日志。独立 provider 向该 runtime 注册设计能力；退出用 Ctrl+C。

只验证线上资源而不启动 Electron/runtime，可用相同临时设计变量执行（不需要登录，也不需要 runtime）：

```bash
node apps/design-provider/respub-smoke.ts style
node apps/design-provider/respub-smoke.ts design-system
node apps/design-provider/respub-smoke.ts template
node apps/design-provider/respub-smoke.ts direction
node apps/design-provider/respub-smoke.ts taxonomy
```

每次只取一个样本，不做全库爬取。脚本使用实际 provider 客户端和物化函数，资源写入系统临时目录，结束时清理；只打印阶段与成功/失败，不打印 JWT、secret 或媒体 URL。线上服务超时时停止重复请求，可用本地 fixture 测试确认接线。

## MonkeyAI 本地资源渠道

通过 MonkeyAI 控制面使用本地资源时，不设置 `MONKEYAI_DESIGN_RESPUB_BASEURL` 也可工作。先由已认证的 Desktop runtime 调 `GET /api/v1/design-resources/config` 取得完整 base，再按同一套相对后缀请求 `/api/v1/design-resources/catalog/...` 和 `/api/v1/design-resources/design-systems/{id}/download`。本地媒体 token 由 `POST /api/v1/design-resources/token` 以 `target=monkeyai-media` 获取，与 `target=respub` 的 hub token 分离；不要把 hub base 或 hub secret 用于本地媒体。

config 未配置 respub 时 `respub` 为 `null`；本地快照未导入时 `monkeyai.available=false`、`snapshot=null`，但 `monkeyai.base_url` 仍指向 `/api/v1/design-resources`。Desktop 不从 domain 推导 base，也不自行把路径替换成 `/openapi/...`。

### config 与 token 的内存缓存

design-provider 在进程内存里缓存最近一次成功的 `config` 与各目标 token（不落盘、不写日志）。之后：

- token 端点不可达时，只有**仍在有效期内**的缓存 token 可继续用；已过期就按鉴权失败上抛，不发注定 401 的请求；
- `config` 端点不可达（含 404 `design_unsupported`）时，改用缓存里的配置继续连本地；没有缓存则本地渠道不可用。hub 探测失败才需要它，因此不影响云端可用时的行为；
- 只有 hub 明确返回 **401 或 403** 时，才作废缓存 token（连同 config），下一次重新探测 hub，失败再问 config；
- 两者都失败且没有可用缓存时，按原错误上抛，界面提示"无法获取设计资源"。

这样服务端尚未部署设计资源接口、但配置过 hub 的场景仍可工作；token 过期不会被缓存掩盖。缓存随进程重启清空。

## 行为与范围

### 查看请求日志

未打包的 development 构建自动输出 `[design-fetch]` JSON 行，无需额外开关；打包构建不创建这层包装，零开销。调试模式启动时会打印一行 `design respub debug mode: <base>`，不含 secret。每个请求记录 `start` 与 `end`，用 `id` 配对，401 刷新后的重试标记 `attempt: 2`；`end` 的 `phase` 为 `headers`（拿到响应头）或 `error`（`timeout` / `network`）。

日志只覆盖 provider 自己的 HTTP 请求（respub 直连、runtime 桥接），不覆盖走 ACP 的 `config` / `token` 调用；这两条在 provider 与 runtime 各有自己的诊断行，见下。

### token 流程日志

token 的获取过程在两层都有记录，都不含 token 本身：

`[design]` 行（provider，写 stderr 与 `logs/main.log`）：

- `design resources token <target> request started (cache miss | expiring soon | forced refresh)`
- `design resources token <target> issued in <n>ms, expires_at=<RFC3339>`
- `design resources token <target> request failed after <n>ms: <原因>`
- `design resources token <target> signed locally (debug), expires_at=<RFC3339>`（调试模式本地签发）
- `design resources token <target> cache hit, expires in <n>s` —— 只在 development 构建输出，避免每次预览刷屏

runtime 日志（`[runtime] design resources:` 前缀，走 runtime 的 Log 通路）：

- `design resources: token <target> request body {"machine_id":"...","target":"..."}`
- `design resources: token <target> request started (<原因>)`
- `design resources: token <target> issued in <n>ms, expires_at=<RFC3339>`
- `design resources: token <target> response body <非 2xx 正文>` —— 只在失败时，单行压缩并截到 512 字
- `design resources: token <target> request failed after <n>ms: design_unauthorized | design_forbidden | design_unsupported | design_unavailable | timeout | canceled`
- `design resources: token <target> cache hit, expires in <n>s` / `refresh joined`（singleflight 合并）

请求体只有 `machine_id` 与 `target`，与 `device register: machine_id=... body=...` 的口径一致：签发失败时服务端通常只回「配置缺失」「字段为空」这类信息，凭状态码分不清是服务端没配还是客户端发错了，把实际请求体记下来才能直接对照。任何日志行都不含 token、OAuth 或会话内容。

因此从日志可以还原一次资源请求的完整链路：token 是命中缓存还是新签发、耗时多少、失败是账号问题还是服务不可用，再看 `[design-fetch]` 判断 hub 请求本身的结果。provider 侧记录的原因取自 ACP 错误的 `data.reason`，不是固定的 `Invalid request` 文案。

Desktop 开发终端可直接搜索 `[design-fetch]`；现有 provider stderr 通路会回显为 `[design] [design-fetch] ...`，同时以 `design` 来源写入应用用户数据目录的 `logs/main.log`。独立 provider 或 smoke 的日志只写 stderr，可用 `2> /tmp/design-fetch.log` 单独保存，stdout 协议不受影响。

覆盖 respub 目录、详情、taxonomy、方向、任务模板/系统 ZIP、媒体代理及画布参考图；默认源覆盖 provider 目录 JSON、模板 JSON/ZIP 和画布参考图。浏览器直接加载的默认源图片不经过 Node helper，不记录；不涉及 LLM/工具请求。

日志只含受信 origin、pathname、method、attempt、HTTP status、已知 Content-Length 和安全失败分类；完全省略 query、headers、body、原始异常及堆栈，拒绝的地址不记录。`phase: "headers"` 的 `duration_ms` 仅为 fetch 收到响应头的耗时，不代表下载完成；`size_bytes` 是声明长度，不是实际读取量。日志不读取、克隆或锁定响应流，body 读取错误仍由原调用方处理。

虚构示例：

```text
[design-fetch] {"id":1,"method":"GET","origin":"https://respub.example","pathname":"/api/design/catalog/snapshot","attempt":1,"event":"start"}
[design-fetch] {"id":1,"method":"GET","origin":"https://respub.example","pathname":"/api/design/catalog/snapshot","attempt":1,"event":"end","phase":"headers","status":200,"duration_ms":12,"size_bytes":320}
```

JWT 使用 HS256，`iss=monkeyai`、`aud=respub-design`，有效期 10 分钟；401 最多重新签发并重试一次。本节的本地 secret 只用于直接验证 respub 的开发路径；生产 token 必须来自 MonkeyAI `POST /api/v1/design-resources/token`，不要把共享 secret 下发给 Desktop 或 provider。

模板、完整提示词、Logo 目录查询、风格建议、系统选择与任务物化都从配置的 provider 获取。列表按真实 `total_pages` 翻页；`RespubClient.taxonomy()` 与 `list('direction')` 支持分类和方向读取，不新增方向 UI。模板保留原生 ZIP；系统核对原生文件清单及逐文件 SHA256，不假定三个固定文件；风格按远程描述/完整提示生成 `STYLE.md`。

资源引用固定 `current:<64位小写十六进制>`、publisher 与内容 digest；缺少摘要拒绝使用，不本地伪造。404/409 提示重新选择，旧引用不会静默改成当前资源。资源目录使用完整引用的 SHA256 映射，允许目录 ID 包含点和冒号。

浏览器媒体不经过 provider 代理：`design_resource_media` 返回带短期 query token 的完整地址，Web 只在实际显示时请求。上游地址严格限制在已配置 origin 内，并且 pathname 必须位于完整 base path 之下；本示例即 `https://hub.monkeycode-ai.com/api/design/...`。拒绝重定向、外域凭据和用户信息 URL；画布目录参考图也使用相同受信规则。CSP 只放行内置 hub origin、服务端 config 下发的 origin 与本地回环，不扩大到任意域名；token 只在 URL 里，不写入状态或日志。

## 清除配置

退出本次 Desktop/provider 后，执行：

```bash
unset respub_secret MONKEYAI_DESIGN_RESPUB_BASEURL MONKEYAI_DESIGN_RESPUB_URL MONKEYAI_DESIGN_RESPUB_JWT_SECRET \
  MONKEYAI_DESIGN_RESPUB_INSTANCE_ID MONKEYAI_DESIGN_RESPUB_CLIENT_ID \
  MONKEYAI_DESIGN_RUNTIME_URL MONKEYAI_DESIGN_RUNTIME_TOKEN MONKEYAI_DESIGN_EXPERT_DIR
```

重新启动后恢复默认源。不要在应用运行时仅清除父 shell 变量并认为子进程中的配置已清除；必须退出并重启。
