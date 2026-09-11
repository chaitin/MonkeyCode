# 2026-09-11 四类资源接口核对

核对结论：技能包与规则正文的主要接口延续现有设计；四类资源都需要更新归属字段，连接器和专家有结构性变更。客户端现已按以下版本直接适配，不保留旧字段、Provider 模板或单数凭证接口。本文先记录核对发现与适配原则，实施结果见末节。

核对基线：

- 最新接口文件对应提交 [`df4a3ca1ad91`](https://github.com/chaitin/MonkeyCode/commit/df4a3ca1ad91a4fd7a8d88d82b1ea1847b3a7952)，提交时间 2026-09-11 15:10:40（UTC+8）。已校验下载的 main 分支文件与该提交的 Git blob SHA 一致。
- 结构比较基线为该文件前一次修改 [`01d8c9498a9a`](https://github.com/chaitin/MonkeyCode/commit/01d8c9498a9a8c905d562d0a169e99e5fbade979)，2026-09-10。
- 证据包含固定提交的 [agent.yaml](https://github.com/chaitin/MonkeyCode/blob/df4a3ca1ad91a4fd7a8d88d82b1ea1847b3a7952/monkeyai/backend/api/agent.yaml)、[API 说明](https://github.com/chaitin/MonkeyCode/blob/df4a3ca1ad91a4fd7a8d88d82b1ea1847b3a7952/monkeyai/backend/api/README.md)、[资源解析实现](https://github.com/chaitin/MonkeyCode/blob/df4a3ca1ad91a4fd7a8d88d82b1ea1847b3a7952/monkeyai/backend/internal/agentconfig/resources.go) 和 [连接器目录实现](https://github.com/chaitin/MonkeyCode/blob/df4a3ca1ad91a4fd7a8d88d82b1ea1847b3a7952/monkeyai/backend/internal/mcp/agent.go)。

## 四类资源的变化

| 资源 | 最新接口 | 当前接入影响 |
| --- | --- | --- |
| 规则 | 列表、正文、CRUD、ETag 与 `required` 延续；个人规则仅创建者使用，不分享 | 会话规则选择保留；更新归属读取和所有者校验 |
| 技能 | 列表、ZIP 上传/下载、摘要校验、manifest、分享延续 | 下载缓存和 `/技能名` 调用路径保留；更新归属读取和所有者校验 |
| 工具／连接器 | 删除 Provider 模板层，连接直接保存 URL 与认证配置；独立认证允许多份凭证，每份有自己的工具和网关 | 创建/编辑、凭证管理、测试、OAuth、工具查看、会话凭证选择和挂载均需更新 |
| 专家 | `providers` 改为 `connectors: [{connector_id, required, tool_allowlist, tool_denylist}]`；manifest 不再提供 providers | 更新专家编辑和执行适配；用解析结果确认凭证、必需依赖及工具范围 |

以上是本次版本差异。个人规则不分享的变更已在前一天的基线中，当前桌面也已排除规则分享，不是今天新增的任务。

## 所有资源共同的归属变更

公开响应统一使用 `user: {id, name, email}`，移除 `owner_user_id`、`owner_name`。系统资源的 `user` 表示创建者；个人资源的 `user` 表示所有者。归属应由 `ownership_type` 与 `user.id` 判断。

适配前的 `ResourceSync`、`ResourceClient.owner()`、前端 `resourceCategory()` 及编辑/分享入口仍读取旧字段。最新响应会让个人资源被归入“共享给我”，详情的所有者校验也会失败。模型同步已有独立的 `user.id` 处理，四类资源未复用该处理。

应直接以最新 wire 类型接入；统一更新列表、详情、创建返回、共享入口和所有者展示，避免不同入口采用不同归属判断。内部视图字段可以由明确的映射生成，不需要保留旧服务端分支。

## 工具：从一份认证改为可选择的凭证

旧 `/api/v1/connector-providers` 及相关详情、图标路由已删除。`ConnectorInput` 直接提交 URL、认证方式和 OAuth 配置；个人连接仍只允许免认证或独立认证。

| 操作 | 最新接口／要求 |
| --- | --- |
| 列出／新增 Header 凭证 | `GET/POST /api/v1/connectors/{id}/credentials`；新增提交 `name` 和 `http_headers` |
| 读取／修改／撤销凭证 | `GET/PATCH/DELETE .../credentials/{credential_id}`；修改、撤销携带该凭证的 `If-Match` |
| 新增 OAuth 凭证 | `POST .../oauth/authorizations`，请求体包含凭证名称 |
| OAuth 重新授权 | `POST .../credentials/{credential_id}/oauth/authorizations`，携带凭证 `If-Match`，保留 ID |
| 独立认证的测试／工具目录 | `.../credentials/{credential_id}/test`、`.../credentials/{credential_id}/tools` |
| OAuth 结果 | `pending / processing / succeeded / failed / expired`，附 `credential_id`、`expires_at` |

旧单数 `/credential` 已删除。独立认证继续调用无凭证的测试／工具接口会返回 `400 credential_selection_required`。集中认证的测试只向管理员开放，普通用户的菜单应隐藏该操作。Header 保存和测试分开；测试失败时保留已保存凭证，不能显示成保存失败。

独立认证目录的 `tools`、`tools_version`、`mcp_gateway` 位于各份 `credentials[]` 内，顶层不提供隐式合并目录或网关。适配前的工具设置页直接读取 `connector.tools.length`，新响应会触发空值访问；适配前的 `isCallableConnector` 也会忽略这些已有有效凭证的连接。

MCP 地址规则：

- 免认证：`/mcp/connectors/{id}`。
- 集中、独立认证：`/mcp/connectors/{id}/credentials/{credential_id}`。
- 使用服务端返回的 `mcp_gateway.url` 和全局 `mcp:invoke` API Key；无需给每份凭证创建新 Key。上游 Header/Token 继续留在服务端。

## 会话解析与专家约束

`POST /api/v1/resources/resolve` 仍返回 `ExpertManifest`，请求字段改变：

```json
{
  "expert_id": "专家 UUID（可选）",
  "rule_ids": ["规则 UUID"],
  "skill_ids": ["技能 UUID"],
  "connector_ids": ["专家依赖之外选择的连接 UUID"],
  "connector_bindings": {
    "已选独立连接 UUID": "凭证 UUID"
  }
}
```

`connector_bindings` 已从旧的 Provider 到连接映射，改为连接到凭证映射；它本身不选择额外连接。无显式绑定时，一份有效凭证可自动选择；零份产生认证问题，多份产生 `credential_selection_required`。这类问题可随 HTTP 200 的 `issues` 返回，并由 `blocking` 与 `available` 表示能否开始，不能只检查 HTTP 状态。显式绑定无效时直接拒绝，不改用其他凭证。

运行时应保存解析得到的 `connector_id → credential_id`，一个会话对同一连接使用一份凭证。保存首次自动选中的 ID，恢复时明确带回；凭证撤销或配置失效后提示重新选择，不能自动换到账户的另一份凭证。

专家工具过滤有额外接入要求：后端会在 manifest/resolve 中筛选 `tools`，实际响应还携带 `tool_allowlist`、`tool_denylist`，但 `AgentConnector` 的 YAML 属性尚未列出这两个字段。MCP 网关校验连接、凭证权限和实时工具启停，不知道当前专家身份。因此桌面必须将专家范围落实到引擎过滤中，不能把完整连接目录重新覆盖到已筛选结果上。空工具集合也应表示没有工具，不能变成“不限制”。

适配前的执行适配只从 `manifest.providers` 生成必需依赖和过滤，新 manifest 会导致这部分配置为空。OhMyAgent 内部仍有 `connector_providers` 概念，它是引擎协议；服务端删除模板层不等于直接删除引擎字段，应在适配层以稳定的 Connector ID 映射依赖。

规则产品语义继续遵循已确定的需求：所有可见团队规则默认生效，个人规则按会话选择。服务端 resolve 只自动加入标记 required 的系统规则，并合并专家引用的规则，所以不能用返回的 rules 数组直接覆盖当前选择。接入时明确纳入全部团队规则，并在最终物化时保留个人规则开关，包括关闭专家预选的可见个人规则；专家专属规则沿用现有处理。

## 用户操作与接入顺序

保持输入框的低频入口及“规则／专家／技能／工具”分类。凭证的新增、改名、重授权和撤销放在设置页的工具详情。对话中的工具菜单只承担本次选择：选工具，有多份可用凭证时再选一份，并显示所选名称；只有一份时直接使用。原有规则与技能操作无需改成新的大弹窗。

已按以下依赖顺序适配，不保留旧接口兼容层：

1. 协议与归属：`packages/protocol/src/resources.ts`、资源同步、管理客户端、前端归属与所有者入口。
2. 管理接口：删除 Provider 流程，连接直接编辑；增加凭证 CRUD、OAuth 名称/状态、凭证测试与工具查看。
3. 会话运行时：增加凭证绑定的持久化和会话变更；使用 resolve，处理 `available/issues`，保持规则选择，并正确物化专家限制。
4. 对话和设置 UI：工具详情管理凭证，对话工具菜单选择凭证，专家编辑器直接选连接。
5. 回归：新归属回包的查看/编辑/分享；零/一/多凭证；两个会话不同凭证；撤销后不回退；重授权后目录刷新；专家必需依赖与空/非空工具范围；规则默认和个人开关；技能 ZIP 与 slash 调用。

## 本次验证范围

完成 YAML 路由/类型结构对比，并阅读对应提交的后端实现。使用本地构造的新格式响应调用适配前的真实客户端函数，确认：

- `user.id` 归属被误分到 shared，且 `ResourceClient` 拒绝实际所有者读取详情。
- 独立连接具有有效凭证时，适配前的顶层网关判断仍返回不可调用。
- 新版专家直接引用连接时，适配前生成的必需依赖为空，MCP 工具过滤未写入。

这些记录属于初始缺口复现；适配后的验证另列如下。全部使用临时目录、构造的接口数据和测试网关，未操作真实账号或凭证。

## 适配完成

- 四类资源及模型统一读取 `user.id`；删除旧归属归一化分支、Provider 管理类型/路由/界面和单数凭证接口。
- 新连接直接填写地址、认证方式与 OAuth 配置。设置页按凭证查看工具，支持新增、改名、替换 Header、撤销与 OAuth 重新授权；使用独立凭证 ETag，保存与测试分开。
- 服务器与本机专家直接引用 Connector ID，并保持必需依赖、允许/排除列表。resolve 的有效工具集合与角色原始限制共同作用于引擎，零工具不放宽范围。
- 会话独立持久化凭证 ID；只有一份时自动选定，多份明确选择，撤销后不回退。切换时清除上一凭证的工具选择，迟到的目录响应不覆盖新选择。凭证失效时仍能查看历史并重新选择。
- 对话菜单保留规则、专家、技能、工具四类；凭证在工具展开项内单选。团队规则默认生效、个人规则可选和 slash 技能调用继续保留。
- 同 URL 下的重新授权和工具 schema 变化会刷新实际 MCP 连接与目录，不沿用旧工具缓存。

真实引擎用例覆盖零/一/多凭证、两个会话分别选择、首次自动选择的持久化、必需专家过滤、同凭证重新授权后的工具与 schema 更新、撤销后不回退，以及恢复历史后重新选择。真实 Electron 界面验证了菜单选择与保持展开、按凭证显示/测试工具、改名只提交名称和打开编辑时的 ETag、直接连接配置和 400px 窗口布局。

最终检查：运行时全量 138 项通过；补充专家包在异步解析期间保留后，7 项相关回归通过。前端输入、模型选择、技能与凭证选择等 46 项定向测试通过，另完成真实 Electron 交互和截图检查。7 个包类型检查、Web/desktop 构建及构建产物的 Electron utilityProcess 冒烟通过。临时预览页面和服务已清理。本轮不声明前端全量测试或真实部署服务端的账号联调已完成。
