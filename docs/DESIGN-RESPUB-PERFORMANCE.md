# Desktop 设计资源性能修复

范围：`feat/respub-design-local` 的 Desktop/provider/Web。保留工作区已有修改，不修改 respub 服务，不提交、推送或部署。证据来自本地替身，不进行线上压测，不写入真实凭据。

## 已实现

1. 媒体以规范化受信 URL（origin、路径、snapshot、publisher、digest 及其他查询参数）复用进程内随机句柄，最多 2000 个。JWT 不进入浏览器 URL，配置身份变化关闭旧代理并清空缓存与短 token。
2. 本机代理通过流 pipeline 传输，背压限制读取，浏览器断开触发 AbortController 并取消 reader。尽早发送响应头；中途出错销毁响应，不伪装成完整成功。支持 GET/HEAD、200/206/304/416，仅白名单转发 Range/If-Range/If-None-Match/If-Modified-Since；浏览器 Cookie、Authorization 不透传。上游 MIME、ETag、Last-Modified、Content-Range、Content-Length、Accept-Ranges 保留；metadata 与实际流字节均受 100MiB 限额保护。
3. 无进程完整二进制缓存或新增全量复制。浏览器使用 private、max-age=0、must-revalidate，上游 no-store 时继续 no-store；包括 304 在内的每次请求均由上游鉴权。小 Range 不作为整文件保存。
4. list/detail 按规范化 URL 与完整调用参数合并在途请求，成功后缓存 3 秒、最多 128 项，每位调用者获取独立 JSON 副本。key 包含 snapshot/publisher、查询分页参数及完整请求作用域。404/409 清空快照、短缓存与旧媒体句柄；旧引用不静默替换。
5. respub 列表绕过无关 mcpServers/configGet，默认源保持原路径。搜索 250ms 防抖，清理旧 effect 时取消计时器和 MCP SDK 请求，并忽略迟到结果；分页重置在发送前合并。风格缩略图启用浏览器 lazy loading，仅渲染当前页。不修改默认 render topology。

## 本地证据

| 场景 | 结果 |
| --- | --- |
| 同参数 20 个并发列表 | 1 次上游目录请求，减少 95%（不计初次 snapshot） |
| 同媒体 20 个并发引用 | 1 个随机句柄，生成引用不下载媒体 |
| 上游只发 3 字节、尚未结束 | 本机 30.3ms 收到首块；旧完整缓冲实现必须等待上游结束 |
| 暂停接收 64MiB 流 | 拉取停在 67/1024 个 64KiB 块，继续暂停不增长；断开取消上游 |
| 第 3 页连续输入 a、ab、abc | 防抖期间 0 次，结束后仅 1 次 abc/page=1 请求 |

以上为一次本机 fixture 观察值，不代表线上延迟或吞吐承诺。

## 验证

1. provider 完整测试：709/709；覆盖默认模式、401 刷新重试、版本/摘要、目录缓存过期及失效、稳定句柄、首块、背压/取消、Range/HEAD/304/416、凭据隔离、超限与流中断。
2. Web 相关选择器/预览：30/30；能力客户端：8/8，新增取消单次请求不影响共享客户端的测试。
3. provider、Web、Desktop 三包 typecheck 通过；三包范围 ESLint 与层间依赖检查通过；Web production build 与 Desktop build 通过。
4. 根目录 `pnpm lint` 失败：本机 `.github/ci-image/vendor.hap-builder` 内第三方 SDK JavaScript 有 9 处解析错误，未修改这些文件。Web 构建仍有第三方注释与既有大 chunk 提示。

## 剩余边界

MCP SDK 已支持并接收调用方 signal；取消不关闭共享客户端。provider 的目录缓存尚未按订阅者计数中止共享 fetch，取消 UI 后底层目录请求可能继续到完成或 60 秒超时，其他订阅者不受影响。没有扩展 RPC cancel 框架；媒体代理断开则会真实取消上游下载。

浏览器 lazy loading 由浏览器决定预取距离，靠近可视区域的图片仍可能提前加载；未渲染页面不会创建图片请求。媒体缓存目前选择每次重验证，以维持短 token 的上游鉴权，未用进程缓存绕过鉴权。
