# docs/research/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `.gitattributes`：保留 unified diff 补丁的语法空白；补丁本身以 git apply 校验。
- `LAUNCHER-ICON-2026-11-07.md`：Android / iOS / 鸿蒙三端启动器图标切换的可行性、门槛与副作用；记录 activity-alias 入口改造、iOS 系统 alert 硬约束、鸿蒙 API 26 备用图标与双 HAP 合包实测，全部未在真机验证。
- `CLIENT-BRANDING.md`：客户端品牌内容清单与 iOS 定制图标/名称的分发可行性；区分服务端运行时下发与构建期静态资源，对比 App Store、ABM 自定 App、TestFlight、Ad Hoc、Enterprise 的边界，未修改代码。
- `CLIENT-BRANDING/`：OEM 定制实施方案。profile 契约（含服务器地址与更新源）、桌面与手机三端逐项注入方式、默认外观与锁定开关、打包接线、`workflow_dispatch` 出包与门禁；全部为方案，未修改代码。
  其中 `09-BUNDLE-ID-SPLIT.md` 单独评估按 profile 独立 Bundle ID 对各端签名与发布的影响，未实施。
  入口是 `00-OVERVIEW.md`（十份分册的总览）；`10-CLIENT-RESOURCE-PACK.md` 定义安装包如何装进资源包、服务端导入/分发与两端 ES256 验签，手机端走系统验签 API、不引 JS 密码学库。

- `REMOTE-RUNTIME-REVIEW-2026-10-15.md`：首期实现 review 的缺陷、修复证据、检查结果和剩余审查范围。
- `REMOTE-RUNTIME-INTEROP-AUDIT-2026-10-16.md`：522557ce 的缺陷复现及 d7e04187 的正式源码复验；记录八项竞态回归、115 开发来源及 Windows 会话和文件读取通过，保留未验收范围。
- `AGENT-RESOURCE-API-2026-09-11.md`：代理资源 API 的调查记录。
- `SESSION-STORAGE-2026-09-12.json`：会话存储调查数据。
- `CANCEL-EXECUTION-2026-10-13.md`：条件取消的历史跨仓契约、补丁基线、验证和未完成集成；当前交付要求见上级目录的 `OHMYAGENT-CANCEL-EXECUTION-REQUIREMENTS.md`。
- `CANCEL-EXECUTION-2026-10-13.patch`：OhMyAgent 独立工作树的条件取消补丁，供上游评审应用。
- `CANCEL-EXECUTION-2026-10-14.patch`：基于历史 `38d940a` 基线的条件取消补丁；补齐结束标识、定时轮次完成等待及无效目标拒绝，供当前基线重新集成参考。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
