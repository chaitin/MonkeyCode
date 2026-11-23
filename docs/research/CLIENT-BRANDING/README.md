# 客户端 OEM 定制实施方案

> 当前品牌配置已改用 [v2 契约](02-PROFILE-CONTRACT.md#当前构建契约v2)；下文及其他研究分册中的旧字段仅供追溯。

> **先读 [00-OVERVIEW.md](00-OVERVIEW.md)**：十份分册的总览，一页纸结论与全部关键决策。
> 品牌内容清单、渲染层露出面与 iOS 分发可行性见 [CLIENT-BRANDING.md](../CLIENT-BRANDING.md)；
> 本目录只回答「如何把客户品牌注入进安装包与运行时」。全部是方案，不是完成记录。

## 结论

OEM 信息收敛到一个构建期 profile（`oem/<id>/`），由 `scripts/oem.mjs` 按平台分发到各注入点：

| 目标 | 手段 | 是否动 tracked 文件 |
|---|---|---|
| 安装包/桌面图标、应用显示名、安装器名、托盘 | 构建期注入（oem profile） | 桌面：否；手机：是（配 verify/restore） |
| 应用内名称、团队名、Logo | 运行时由服务端 branding 覆盖，构建期值只作兜底 | 否 |
| 默认背景图、强调色、是否允许用户改 | 构建期常量 + 偏好优先级链 + 隐藏控件 | 否 |
| 默认服务器地址、客户端更新服务地址 | 构建期常量（桌面更新源另写运行期 override） | 否 |
| 技术支持联系方式（Markdown） | 构建期常量 + 受限 Markdown 渲染 | 否 |

## 边界：明确不做

以下标识**不随品牌变化**，本方案不改动。理由与牵连范围见 [01-CONTENT-INVENTORY.md](01-CONTENT-INVENTORY.md) 第二节。

- `productName`（Windows exe 名、安装目录、macOS `.app` 名）
- `appId` / Bundle ID / Android 包名 / 鸿蒙 bundleName（影响评估见 [09](09-BUNDLE-ID-SPLIT.md)，未实施）
- URL scheme（`monkeyai` / `monkeyai-mobile`）与 OAuth client id
- 更新**通道**（`publish.channel`，固定 `latest`）

注意区分：更新**地址**是可定制的（`brand.json` 的 `update.url`），更新**通道**不是。
多品牌靠不同的源目录隔离，而不是靠 channel——`GenericProvider` 的 channel 只影响索引文件名，
不改变目录，用 channel 做隔离会让同一目录堆多份索引。

这条边界不是保守，而是必要的：`scripts/package.mjs` 有十五处靠 `package.json` 的 `productName` 定位产物路径，
`writePackageChecksums` 与 `stageUpdateFeed` 又按 `artifactNamePrefixes` 过滤文件。改它等于同时改校验链、
更新链、mac 包目录名与校验和前缀。当前取舍与 [CLIENT-BRANDING.md](../CLIENT-BRANDING.md) 一致：
包名与标识不变，只换显示层。

## 文档索引

| 文件 | 内容 |
|---|---|
| [00-OVERVIEW.md](00-OVERVIEW.md) | **总览**：两条品牌链路、profile、各端注入、门禁、资源包与验签、分期与决策 |
| [01-CONTENT-INVENTORY.md](01-CONTENT-INVENTORY.md) | 可自定义内容清单、注入时机、明确不做的项 |
| [02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md) | `oem/<id>/` 目录布局、`brand.json` 字段、校验规则、CLI 契约 |
| [03-DESKTOP-INJECTION.md](03-DESKTOP-INJECTION.md) | 桌面端：Web、主进程、electron-builder、NSIS、图标、服务器地址与更新源 |
| [04-MOBILE-INJECTION.md](04-MOBILE-INJECTION.md) | 手机端：Android、iOS、HarmonyOS、RN JS |
| [05-DEFAULT-APPEARANCE.md](05-DEFAULT-APPEARANCE.md) | 默认背景/强调色、优先级链、锁定开关 |
| [06-BUILD-PIPELINE.md](06-BUILD-PIPELINE.md) | 打包入口接线与产物门禁 |
| [07-CI-WORKFLOW-DISPATCH.md](07-CI-WORKFLOW-DISPATCH.md) | 用 `workflow_dispatch` 产出指定 profile 的各端安装包 |
| [08-RISKS-AND-ROLLOUT.md](08-RISKS-AND-ROLLOUT.md) | 风险清单、分期、待决策项 |
| [09-BUNDLE-ID-SPLIT.md](09-BUNDLE-ID-SPLIT.md) | 按 profile 独立 Bundle ID 的影响评估：各端签名、发布链路断点、两步建议 |
| [10-CLIENT-RESOURCE-PACK.md](10-CLIENT-RESOURCE-PACK.md) | 安装包如何装进资源包、服务端导入与分发、两端验签与防篡改 |

## 阅读顺序

0. 只想快速了解全貌，读 [00-OVERVIEW.md](00-OVERVIEW.md) 这一份就够。
1. 先看 01 与 02：确认「能定制什么」和「profile 长什么样」。
2. 再看 03 或 04：按实际要交付的平台挑一份。两份都依赖 02 定的字段。
3. 05 与 06 是横切面：默认外观与打包接线，两端都适用。
4. 07 只在需要 CI 出包时读。
5. 08 是决策清单，动手前先过一遍。
6. 10 回答「包打出来之后怎么送到客户设备上」：资源包结构、服务端导入/分发、客户端验签。

## 待决策项

动手前需要产品/交付确认，未确认前按括号内默认值执行：

1. `appId` / Bundle ID / URL scheme 是否按品牌独立？（默认：继承，一机一品牌）
2. 手机端是否接受「原地写 tracked 文件 + verify/restore」？（默认：接受）
3. 鸿蒙背景图首版是否降级为纯色/强调色？（默认：降级）
4. OEM 流水线的签名路线 S1/S2/S3？（默认：S1，只出验收包）
5. Win7 兼容版是否纳入 OEM？（默认：只支持强调色）
6. 客户是否自建更新源？（默认：沿用公司统一更新根；否则 `update.url` 指向客户域名）
7. 技术支持信息是否只放设置页？（默认：只放；反馈弹窗保留内置卡片）
8. 客户端更新是否强制要求签名信封？（默认：OEM 包强制；现网包允许退回无签名源，见 [10](10-CLIENT-RESOURCE-PACK.md) §10.8）

## 验收口径

一个 profile 算实施完成，需要同时满足：

- `node scripts/oem.mjs verify --brand <id> --strict` 通过。
- 桌面：安装后图标、应用名、安装器名、托盘提示都是客户品牌；应用内名称随服务端变化。
- 手机：桌面图标与启动器名称是客户品牌；锁定时设置页不出现强调色/背景分区。
 - 支持信息为空时联系卡片与现在完全一致；非空时表格、链接、加粗正常，且不含图片与 mermaid。
- 从产物里读回的品牌与 profile 一致（见 06 的门禁 G2–G5）。
- 资源包：`client-release --verify` 通过；篡改包在服务端预览阶段被拒，且在客户端被再次拒绝（见 [10](10-CLIENT-RESOURCE-PACK.md) §10.11）。

> 冷知识：`CFBundleDisplayName` 只影响主屏与 Finder 显示，系统「设置 → 应用」列表与推送标题读的是
> `CFBundleName`，所以 iOS 侧的品牌名必须在 `InfoPlist.strings` 里同时覆盖两个键，否则会出现
> 「图标下改了、通知里没改」。
