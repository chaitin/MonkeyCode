# apps/runtime/internal/controlplane/

> L2 | 父级: [guidelines.md](../../guidelines.md)

- `knowledge_permissions.go`：按服务端独立权限校验写入，旧服务端回退创建者；授权数组校验主体与读写级别，按原 ETag 整体保存，不自动重试。按提交的主体、权限和审核单核对逐项结果。
- `knowledge_permissions_test.go`：真实 HTTP 验证协作者读写、管理隔离、权限撤回、版本透传和授权冲突不重放。

成员清单：

- `knowledge_avatar_test.go`：真实 HTTP 验证创建、更换、JSON 保留、multipart 字节与原 ETag；坏图片零请求、权限和失败不重放。
- `knowledge_avatar.go`：复用专家头像校验，转换知识库保存请求；有图发送 metadata/avatar multipart，无图保留 JSON；拒绝 null 删除，不改变输入。

- `pairing.go`：创建、查询和批准手机配对；校验响应、二维码服务器归属与配对码，禁止重定向，凭据只在内存流转。
- `pairing_test.go`：真实 HTTP 验证配对响应、二维码归属、状态与配对码校验，非法输入不发送请求。
- `knowledge_operations.go`：移动、删除和重学转换为服务端原生 ids/expected_revisions 请求；校验权限和逐项回执，单篇失败返回错误，批量保留部分成功；不补读文档或重放写入。
- `knowledge_operations_test.go`：验证原生路由、版本映射、调用方输入不变和每次仅一次写入；拒绝单篇失败、缺失、重复和外部节点回执。

知识库列表的 all 查询返回当前账号有权限的库，供会话多选；分类设置页仍用 team/mine/shared。


- `knowledge.go`：知识库及文档的账号 API；图标随元信息保存，JSON/multipart 编码委托 knowledge_avatar；校验路径、分页、正文预算、节点标识和有效权限；保存保留编辑器 ETag 和原文档版本；移动、删除、重学及批量操作委托 knowledge_operations，不重放写入。整库保存区分正式版本与待审草稿。原件读取和文件导入交给 knowledge_files。 文档改名只提交标题和读取版本，单篇回执可容纳 16 MiB 正文的 JSON 转义。 JSON 读取对目录与大正文使用相同的重定向限制。 新建和修改共用 16 MiB UTF-8 正文上限。
- `knowledge_test.go`：真实 HTTP 验证原 ETag、只读权限、分页、文档归属、文件夹与父节点契约、移动路径和排序邻居、批量部分失败、数量上限及失败不重放。 验证大正文文档仅改标题，拒绝以空正文创建。 验证文档读取保留重定向响应。 覆盖 16 MiB 正文写入与回执，拒绝超限及无效文本。

- `expertimport_avatar_test.go`：真实 ZIP 到 HTTP 请求验证头像保真、创建顺序、预检失败零写入及依赖上传后头像能力失效的结果；不连接真实账号。

- `environment_catalog.go`：读取版本化规格、可用系统镜像、分页授权宿主及实例更新能力。镜像目录保留 HTTP 状态，空目录返回空切片。架构字段必须存在，空架构数组原样返回。校验 CPU 和内存单价，透传旧版可选计费开关和本人预付账务。
- `environments.go`：读取账号实例、用量和历史。创建按原键透传可选镜像 ID，提交启停、删除与运行时更新，核对归属和回执。
- `environments_test.go`：HTTP 夹具验证规格、宿主与镜像目录，区分无支持架构的条目、缺少架构字段、空镜像目录、缺失接口及读取失败。验证版本、原键重放、更新回执、DELETE 正文和账号隔离。

- `expertavatar.go`：个人专家头像 data URL 校验，复用 store 的完整图片校验；保存前查询服务端能力，旧服务端或存储不可用时拒绝写入。
- `expertavatar_test.go`：验证头像创建、保留、替换、移除、版本锁、坏输入与不支持头像的服务端零写入。
- `resourceinput.go`：保存和专家导入共用资源字段白名单与校验，区分省略与 null。拒绝空白规则正文，保留有效正文原文。个人连接器仅在调用方传入布尔值时转发 skip_tls_verify。
- `resourceinput_test.go`：验证规则新建与更新拒绝空白正文、保留 Markdown 原文。验证连接器 TLS 开关的缺省、开启、关闭与非法类型。
- `resourcepreview.go`：技能及专家公开清单的校验、依赖投影和多语言字段；与所有者编辑详情分开。

- `design.go`：设计资源 config 读取与短期 token；config 与 token 都用服务端固定控制面路径（token 不读 config，服务端没有 config 接口时仍能签发 hub token），资源请求用 config 返回的 base；缓存 30 秒提前刷新、同目标 singleflight，切账号即失效。token 的命中/刷新/合并/签发/失败各写一行 `design resources:` 诊断，另记 `machine_id + target` 的请求体与失败时的响应正文（经 `RequestOptions.CaptureErrorBody`，压缩截断到 512 字，与 device register 口径一致）；不含 token、OAuth 或会话内容。 401 与 403 分别报告登录失效与权限不足，均清除该目标旧 token。
- `design_test.go`：base 形态、快照组合与配置边界的回归。 验证拒绝分类、凭据淘汰与在途刷新隔离。
- `account_recovery.go`：同账号请求共享恢复动作。只采用最终鉴权结果，旧请求晚返回时保留新状态。
- `api.go`：控制面传输入口；默认不透传服务端错误正文，每个失败请求写一行日志：方法、路径、状态码、服务端 code 与净化到 200 字的 message，不含 token、查询参数和请求体；网络失败通过 network_errors.go 记录错误分类、操作、系统错误码与耗时，不丢弃传输诊断；显式 CaptureErrorBody 将净化且截到 512 字的正文放进 Error.Body，仅用于指定接口诊断；读图片可指定 Accept。AfterReady 共享传输与关闭信号，业务请求等待设备证明且可取消。续期暂时失败返回 Status 0 / token_refresh_failed，取消不转成鉴权失败；token 和 401 恢复绑定 API 生命周期，HTTP 超时及正文关闭独立释放。 请求完成时发布账号恢复状态，自动换令牌期间不发中间通知。 HTTP 发送请求体时可按字节报告进度。
- `network_errors.go`：API 与远程能力发现共用的网络错误诊断；穿透包装与合并错误识别超时，按类型区分取消、DNS、证书、连接关闭与连接失败。日志只输出固定分类、白名单操作、数字错误码与耗时，不输出底层错误原文；界面文案和 Status 0 保持兼容。
- `network_errors_windows.go`：用 Windows 常量补充 Winsock 与系统 I/O 超时判定，支持包装错误。
- `network_errors_unix.go`：非 Windows 平台仅使用共用的标准超时判定，不解释 Windows 数字。
- `network_errors_test.go`：真实连接拒绝、超时、取消与断连验证诊断；传输替身覆盖包装及合并超时、平台错误码隔离，以及 URL、代理凭据、请求头与错误原文脱敏；虚拟时钟验证 401 正文关闭和令牌恢复期间的父请求超时，不被内部清理误记为取消。
- `branding.go`：无凭据读取公开产品名/团队名；禁用重定向、限制响应大小和时间，只接受既有品牌字段。
- `branding_test.go`：公开品牌路径、无凭据、字段清洗、错误形状和重定向回归。
- `localized.go`：展示字段清洗；多语言映射只留合法语言标签到非空文本，标签按 id 去重，读取路径只认本服务器路径。
- `localized_test.go`：验证多语言、标签与读取路径的清洗只丢异常条目，解码不连累整行。
- `api_test.go`：控制面传输契约验证；令牌刷新、错误字段及分页目录回归测试；失败日志带服务端原因摘要且不含 token。
- `auth_test.go`：真实登录、凭据落盘与设备票据集成，验证发现暂时失败后首次登录即可连接设备；身份续期遇到断连、限流、服务端故障和异常响应不会误报重新登录，网络恢复后直接重试；验证 401 后续期失败、取消、错误脱敏、有效旧 token 兜底和 invalid_grant 保留网关密钥。 验证等待设备证明的客户端共享状态，迟到的成功和资源权限错误不清除恢复提示。
- `readiness_test.go`：验证业务等待、调用方取消及原握手不受阻；共享 Stop 同时取消等待和证明后的认证。
- `resourceclient.go`：资源读写、共享与凭证接口；kb 共享从知识库详情核对所有权和授权，再复用统一共享接口，不将知识库纳入通用编辑接口。输入校验和公开预览委托同包模块，编辑器的 ETag 原样提交，冲突时不自动覆盖。头像通过同一保存请求提交，先核对服务端支持。 个人资源修改和删除直接携带已确认版本，所有者与版本由服务端在事务内校验。成员资源写入按正式详情或待审回执返回。 按账号客户端隔离在途上传计数。
- `skillupload.go`：技能创建、导入与替换；上传前复用 store 预检与规范化。替换直接向个人技能写入端点发送原 ETag。400/413 拒绝保留至多 200 字的服务端 message 摘要，不透传 JSON 正文；无摘要的 413 单独报告上传大小限制。 技能上传预算为两分钟，包含读取响应。上传受理时保留审核单号。
- `skillupload_test.go`：验证 multipart、Windows 路径和文件保真、有效替换只上传一次、无效替换零 HTTP 请求，以及具体拒绝原因、未知拒绝和 413 的区别。
- `member_policy.go`：账号代理与专家包提交共用六类资源策略读取。只接受原端点的完整响应，直接返回 404/405 时兼容旧服务端。
- `expertimport_dependencies.go`：预检和提交共用个人依赖核对。按所有者、名称、技能包摘要或规则全文确定复用 ID，报告首个受阻依赖。
- `expertimport_resume_test.go`：模拟服务端保存后超时，验证再次导入只发一次技能 POST，覆盖同名冲突和上传预算。
- `catalog_save.go`：按修订合入个人资源回执，在途分页保留读取期间确认的新版本。目录决定必选属性。增删行时同步旧格式缓存的总数。
- `catalog_delete.go`：从当前目录快照撤下已删除编号，保留原始分页以核对 304；过滤迟到快照，直至服务端确认缺项。
- `expertimport.go`：已预检专家包的个人资源顺序导入；校验输入及头像能力。含依赖时重新读取账号策略，受限依赖全部核对成功后再写入，并随专家正文保存头像；预检失败零写入，部分失败保留结果与头像拒绝原因，408 或回执未知时禁止自动重试。 新客户端在每类依赖首次写入前核对个人目录，复用匹配内容。最终专家回执未知时禁止继续。依赖待审时停止后续创建并返回审核单。
- `expertimport_test.go`：HTTP mock 验证完整 ZIP、依赖 UUID、个人所有权、零写入校验、部分失败、技能拒绝摘要、取消和技能/规则/专家三阶段 408。
- `api_lifecycle_test.go`：可控屏障验证 Stop 取消阻塞 token、401 恢复前后取消及取消诊断，保留正常续期重试与响应体关闭/Stop/超时生命周期。
- `sharing.go`：共享对象校验、请求体构造与分组授权投影；用户和分组分别保留，不展开成员。SearchGroups 以无查询参数的 GET 读取全部分组，仅在关键词搜索时限制结果数，保留虚拟根组作为树根并容忍 parent_id 为 null；ValidateShareTargets 允许根组作为共享对象，服务端把它存为 all_users 授权；旧服务端回 400 时返回 ErrGroupListUnsupported，由 app 转成 group_list_unsupported 原因码。
- `write_attempt.go`：持久操作与对话创建专家共用写入结果判定；发出前失败或收到明确拒绝不算结果未知。
- `runtime.go`：HTTP/HTTPS issuer 的远程能力与公钥发现；桥接和文件地址跟随 server 协议，不跟跳转，身份不匹配和不兼容版本报错；网络失败复用脱敏诊断；404、网关拦截（跳转、401、403）和非 JSON 响应视为未提供扩展；按登记版本撤销设备。
- `runtime_test.go`：双协议发现、地址协议匹配、身份与版本边界、不发送 token、禁止跳转和响应预算回归；网关拦截、登录页与非文档响应视为旧服务端，服务端故障仍报错。
- `devices.go`：用 X-MAI-Runtime-API 读取平铺目录并核对跨页版本和账号；PATCH 别名前校验 UTF-8 字节预算，成功回执须匹配设备和名称。控制端以账号 OAuth 删除指定设备的远程登记，收到 204 才确认成功。票据代理基址固定到 server 与设备路径，文件域名由本机身份层附加。目录透传可选 runtimeVersion，缺省或异常时仍可打开设备。
- `devices_test.go`：真实 HTTP/HTTPS 验证目录分页、账号、票据身份与禁止重定向；覆盖别名字节边界、请求内容、服务端拒绝和无效写入回执。覆盖版本有值、为空、缺省及类型异常的列表行。
- `sharing_test.go`：HTTP 回归覆盖含知识库的直接授权查询、用户与分组追加和撤销、非创建者及团队资源零写入、对象数量限制、完整返回 101 个分组、关键词搜索上限、根组保留和旧服务端列表兼容。

- `knowledge_assets.go`：按已校验库 ID 和内容摘要文件名读取正文图片；使用账号 OAuth，每次由服务端验权，拒绝跳转和非位图，保留 100 MiB 原图预算。
- `knowledge_assets_test.go`：真实 HTTP 验证原图字节、撤权无缓存、坏路径零请求、超限与假图片及跳转拒绝。

- `resource_review.go`：解析待审创建与逐项分享结果。核对资源、接收者、审核单与 HTTP 状态。旧分享接口的 204 表示已生效，模型 202 缺少审核单时保留未确认状态。

- `resource_review_test.go`：HTTP 夹具验证待审草稿、依赖停止、混合分享、知识库授权错配与策略拒绝。

- `knowledge_files.go`：验证原件资源路径，按账号读取含 WebP 在内的最多 100 MiB 原件；编码 multipart 或上下文请求，查询导入状态。原件提交最多等待十五分钟。导入标题独立于原件名，按库与上传键查询本机发送字节。
- `knowledge_files_test.go`：真实 HTTP 校验账号、原件字节、多次导入身份、转换上下文，拒绝错库及错文档。 校验标题、在途进度、键隔离与结束清理。覆盖 100 MiB 文件和 Base64 等长的超限输入。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
