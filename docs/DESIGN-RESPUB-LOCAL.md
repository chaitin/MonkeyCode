# 本地验证 respub 设计资源

## 默认来源

客户端**内置**云端设计资源 base `https://hub.monkeycode-ai.com/api/design`，不再使用服务端 `config` 下发的 `respub.base_url`：

1. 启动后先探测 `{内置 base}/catalog/snapshot`；
2. 探测成功即走云端，token 仍向 MonkeyAI 服务端 `POST {config.monkeyai.base_url}/token`（`target=respub`）申请；**整个流程不请求 `config`**；
3. 探测失败（网络、超时、5xx、404、非 JSON）才请求 `config`，改用 `monkeyai.base_url` 与服务端快照；
4. 本地快照也不可用时切内置离线资源；
5. `401` / `403` 直接报错，不切换到其他来源，避免权限问题被掩盖。

调试模式（见下）可用环境变量覆盖内置 base，便于联调其它部署。

## 本机直接验证 respub

仅在显式设置以下两项时启用。**这是非生产调试模式**：宿主只在未打包的开发构建里允许读取这两个变量；打包后即使环境变量存在也会被忽略。不设置时走 MonkeyAI `config` 下发的 base 与控制面签发的 token。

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

- `config` 端点不可达（含 404 `design_unsupported`）时，改用缓存配置继续连接它指定的 hub；
- token 端点不可达时，改用缓存 token；
- 只有 hub 明确返回 **401 或 403** 时，才同时作废缓存的 config 与 token，下一次重新向 config 端点索取；
- 两者都失败且没有缓存时，按原错误上抛，界面提示"无法获取设计资源"。

这样服务端尚未部署设计资源接口、但配置过 hub 的场景仍可工作；权限或凭据问题不会被缓存掩盖。缓存随进程重启清空。

## 行为与范围

### 查看请求日志

未打包的 development 构建自动输出 `[design-fetch]` JSON 行，无需额外开关；打包构建不创建这层包装，零开销。调试模式启动时会打印一行 `design respub debug mode: <base>`，不含 secret。每个请求记录 `start` 与 `end`，用 `id` 配对，401 刷新后的重试标记 `attempt: 2`；`end` 的 `phase` 为 `headers`（拿到响应头）或 `error`（`timeout` / `network`）。

日志只覆盖 provider 自己的 HTTP 请求（respub 直连、runtime 桥接），不覆盖走 ACP 的 `config` / `token` 调用——那两条失败会在 runtime 侧日志里以 `control plane: ... HTTP 404` 出现。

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

浏览器媒体使用 provider 的 `127.0.0.1` 随机句柄代理，仅在实际显示时请求，不向 Web 下发 JWT。上游请求严格限制在已配置 origin 内，并且 pathname 必须位于配置的完整 base path 之下；本示例即 `https://hub.monkeycode-ai.com/api/design/...`。拒绝重定向、外域凭据和用户信息 URL；画布目录参考图也使用相同受信规则。浏览器无需扩大 CSP 到任意域名。代理句柄只在进程内有效，不是资源的持久身份。

## 清除配置

退出本次 Desktop/provider 后，执行：

```bash
unset respub_secret MONKEYAI_DESIGN_RESPUB_BASEURL MONKEYAI_DESIGN_RESPUB_URL MONKEYAI_DESIGN_RESPUB_JWT_SECRET \
  MONKEYAI_DESIGN_RESPUB_INSTANCE_ID MONKEYAI_DESIGN_RESPUB_CLIENT_ID \
  MONKEYAI_DESIGN_RUNTIME_URL MONKEYAI_DESIGN_RUNTIME_TOKEN MONKEYAI_DESIGN_EXPERT_DIR
```

重新启动后恢复默认源。不要在应用运行时仅清除父 shell 变量并认为子进程中的配置已清除；必须退出并重启。
