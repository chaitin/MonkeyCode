# 八、风险、分期与待决策项

> 依赖前七节。本文是动手前的检查清单。

## 8.1 风险清单（按严重度）

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| 1 | 两个品牌共用 `appId` / Bundle ID | 同机互覆盖安装、钥匙串与数据目录共用、更新 feed 抢同一个 | 首版明确「一机一品牌」；`identity.inherit` 留位 |
| 2 | URL scheme 冲突 | OAuth 回调串台、扫码深链指向别的 App | 同上，首版不改 scheme |
| 3 | `--config` 副本的相对路径基准未验证 | 打不出包，或图标静默丢失 | 用 `--dir` 实测一次，必要时生成绝对路径 |
| 4 | 手机端写入 tracked 文件后忘记 restore | 本地 `git status` 脏、误提交客户品牌、release-gate 失败 | `oem:verify` 前置 + `oem:restore`；OEM 单独 CI |
| 5 | Babel / Metro 缓存 | 换品牌后名字、图标、背景不更新 | 缓存键加 brandId；`build.mjs` 默认 `--reset-cache` |
| 6 | 手机端 `require()` 大图三端行为未验证 | 背景不显示或崩溃 | 首版先 Android + iOS，鸿蒙降级纯色 |
| 7 | Win7 静态 CSS 配方 | 强调色/背景不生效 | 首版 Win7 只支持强调色 |
| 8 | `installer-fixtures.test.mjs:83` 正则 | 改 NSH 后测试红 | 与 D4 同批改 |
| 9 | 品牌背景塞进 `prefs.customBackground` | 每次启动被 `sanitize()` 静默丢弃 | 走独立字段（05 §5.2） |
| 10 | 品牌 hex 写进 `data-accent` | `var(--primary)` 全部落到兜底值，界面失色 | 复用 `custom` 通道（05 §5.2） |
| 11 | `Resources/oem-manifest.json` 未加白名单 | `verifyResources` 直接失败 | 06 §6.5 G2 |
| 12 | 客户只给一张图标 | 鸿蒙应用市场审核驳回 | 02 §2.3 强制三张源图 |
| 13 | 把 `update.url` 当完整文件地址 | `GenericProvider` 拼出 `release.json/latest.yml` 这类错误 URL，永远收不到更新 | 02 §2.7：它必须是目录；沿用 `updateFeedUrl` 拼平台/架构 |
| 14 | 只写 `app-update.yml` 不传运行时 override | 从快捷方式启动正常，但运维设了 `MONKEYAI_UPDATE_URL` 时静默指向别处 | 03 §3.6：两处都写 |
| 15 | `server.url` 覆盖了历史地址 | 换环境验证时被莫名拨回客户默认地址 | 只改「无历史」那一档，保留 `draftFrom` 的 `server?.url ??` 优先 |
| 16 | OEM 包设了 `APP_OTA_REQUIRED=1` 却没给 `update.url` | 构建直接失败 | 04 §4.5：纯内网部署必须显式不设该变量 |
| 17 | 支持信息里写了 `mailto:` / `tel:` | 桌面端点了没反应（`openExternal` 只放行 http(s)，且错误被吞） | 02 §2.8：桌面 profile 构建期拒绝这两种协议 |
| 18 | 复用了会话正文的 `customId` | 从组件表删掉 image/mermaid 会让模型输出的图变空白 | 03 §3.7：另建 `oem-support` 命名空间 |
| 19 | 只在渲染层拦图片 | markstream 会回退到内置渲染器，图片照样显示 | 02 §2.8：构建期 token 白名单是主防线 |
| 20 | 反馈弹窗跟着换了支持信息 | 反馈失败的用户被引导去打电话而不是重试 | 03 §3.7：只有设置页跟随 |
| 21 | 给 profile 独立 Bundle ID 但没同时改 productName / 数据目录 | 同机两个品牌互相覆盖安装目录与 userData；卸载记录重复且互删文件 | 09 §9.3：要么一起改，要么明确「同机只装一个品牌」 |
| 22 | 改了 Bundle ID 但没改 `MAC_RELEASE_REQUIREMENT` | macOS 发行包签名核对必然失败 | 09 §9.6 第 1 条 |
| 23 | 手机端换 Bundle ID 后沿用旧 Profile / 应用记录 | iOS 导出 IPA 失败、市场拒绝、老用户收不到更新 | 09 §9.4：Profile 与应用记录都要新建 |
| 24 | 服务端「未配置品牌」时返回非空默认值（`MonkeyAI` / `Monkey AI`），客户端直译「服务端有值就用」 | **OEM 包界面显示厂商默认品牌**，客户当场可见 | 00 §1.3：把等于内置默认集合的值视为未配置；并用 G5 端到端验收 |
| 25 | 应用内 Logo 未接构建期值（`BrandLogo` 硬编码 `logo.png`；`splash-icon.png` 不参与注入） | 定制包桌面与手机首页仍显示现网图标 | 02 §2.3.1 独立 `logo.png` + 03 §D1.1 / 04 §4.4 接线 |
| 26 | `winkLogo` 声明了但从未被读取 | `brand.json` 写 `false` 不生效，文档承诺落空 | 03 §D1.1：`BrandLogo` 接上该字段 |

## 8.2 分期

| 阶段 | 内容 | 关键文件 | 验收 |
|---|---|---|---|
| **P0** | `oem/` 契约 + `scripts/oem.mjs`（verify/apply/restore/list）+ `default` profile | `oem/`、`scripts/oem.mjs`、`scripts/oem.test.mjs` | 用 `default` 出包，产物与改动前**逐文件摘要一致** |
| P1 | 桌面显示面：D2 主进程名、D3 配置副本、D4 NSIS、D5 图标 | 03 §3.2–3.5 | 出安装包，人工确认图标/名称/托盘/安装器 |
| P2 | 桌面 Web：D1 注入 + 05 的锁定与默认外观 + **名称/团队名/Logo 三态合并** | 03 §3.1、D1.1、05 §5.2 | 设置页控件随 flag 显隐；服务端未配品牌时显示构建期值 |
| P3 | Android：M1 + M4 最小集 | 04 §4.1、§4.4 | 出 APK，启动器名称与图标正确 |
| P4 | iOS + HarmonyOS：M2、M3 | 04 §4.2–4.3 | 出 IPA / HAP |
| P4.5 | 技术支持 Markdown：桌面 `SupportContacts` + 手机分区 + 校验 | 02 §2.8、03 §3.7、04 §4.6 | `support` 为空时界面与现在逐像素一致；非空时表格与链接正常 |
| P5 | 手机 shell 完整化：品牌背景、**Logo**、锁定开关、**三态品牌 store** | 05 §5.3、04 §4.4 | 真机确认背景/Logo/锁定；服务端未配品牌时显示构建期值 |
| P6 | 门禁与文档（G2–G5、W1–W3） | 06 §6.5、07 §7.8 | `pnpm check` 绿 |
| P7 | CI 手动触发入口 | 07 | 用 `workflow_dispatch` 出一个完整 profile |

**P0 必须是「零行为变化」**，否则后面每加一个品牌都在赌。

## 8.3 待决策项

动手前需要产品/交付确认，未确认前按括号内默认值执行：

| # | 问题 | 默认值 | 影响面 |
|---|---|---|---|
| 1 | `appId` / Bundle ID / URL scheme 是否按品牌独立？ | 继承（一机一品牌） | 决定是否需要动数据目录、钥匙串、更新通道、推送 |
| 2 | 手机端是否接受「原地写 tracked 文件 + verify/restore」？ | 接受 | 若否，需要改成资源 overlay（Android）与独立 worktree（iOS） |
| 3 | 鸿蒙背景图首版是否降级？ | 降级为纯色/强调色 | 影响 P5 的真机验证范围 |
| 4 | OEM 流水线签名路线 S1/S2/S3？ | S1（只出验收包） | 决定 OEM 包能否直接交付客户真机 |
| 5 | Win7 兼容版是否纳入 OEM？ | 只支持强调色 | 影响 D4 与 Win7 profile 字段 |
| 6 | 客户图标是否强制提供三张源图？ | 强制 | 鸿蒙审核硬要求，省不掉 |
| 7 | 客户是否自建更新源？ | 沿用公司统一更新根 | `update.url` 指向谁，决定运维与审计归属 |
| 8 | 是否接受「服务端未配品牌时返回默认值」被客户端判为未配置？ | 接受（客户端按默认集合判定），同时记录服务端改返回空串的缺口 | 方法论见 00 §1.3；服务端改动需跨仓授权 |

## 8.4 验收清单

一个 profile 算实施完成，需同时满足：

- [ ] `node scripts/oem.mjs verify --brand <id> --strict` 通过
- [ ] 桌面：安装后图标、应用名、安装器名、托盘提示均为客户品牌
- [ ] 桌面：应用内产品名/团队名/Logo 仍随服务端变化
- [ ] 连一台未配置品牌的服务器时，应用内仍显示 profile 的值（G5）；首帧不闪厂商默认名
- [ ] 手机：启动器图标与名称是客户品牌（三端）
- [ ] 锁定时设置页不出现强调色/背景分区，并按 profile 的默认值生效
- [ ] 登录页在无历史地址时预填 profile 的 `server.url`；有历史时仍用历史地址
- [ ] 更新检查指向 profile 的 `update.url`，且 `APP_OTA_REQUIRED=1` 时该字段非空
- [ ] 从产物读回的品牌与 profile 一致（G2–G5 / W3）
- [ ] `default` profile 的产物与改动前逐文件摘要一致

## 8.5 与既有文档的关系

| 文档 | 关系 |
|---|---|
| [../CLIENT-BRANDING.md](../CLIENT-BRANDING.md) | 品牌内容清单、渲染层露出位置、iOS 分发可行性。本文不重复其分发渠道对比 |
| `docs/BUILDING.md` | 打包与发布步骤；OEM 接入后需要补充 profile 参数说明 |
| `docs/BUILD-ENV.md` | 环境变量总表；新增 `MONKEYAI_OEM_PROFILE`、`APP_OEM_ID`、`APP_OEM_JSON` |
| `scripts/guidelines.md` | 新增 `oem.mjs` 与 `brand.mjs` 的参数说明 |
| `mobile/guidelines.md` | 新增 `oem:apply/verify/restore` 的边界 |
| `.github/guidelines.md` | 新增 OEM 手动触发入口与产物落点 |

## 8.6 未验证事项

本文全部结论来自静态阅读，以下均**未实测**：

- `electron-builder --config` 副本的相对路径基准
- 手机端 1.4 MB 静态背景图在三端的打包与读取
- 鸿蒙分层图标用客户素材后的实际审核结果
- 多 profile 在同一台机器上共存的行为（按默认值本就不支持）
- CI 上 `secrets` 动态下标是否可行（S2 路线）

> 冷知识：Electron 打包后的 `app.getName()` 决定系统钥匙串条目名与默认 `userData` 目录。
> 因此「只改显示名、不动 `productName`」这条路能成立的前提是——老用户升级后仍是同一个
> 钥匙串条目，不会出现「要重新登录、旧密码还留在系统里」的现象。
