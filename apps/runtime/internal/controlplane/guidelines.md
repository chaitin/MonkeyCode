# apps/runtime/internal/controlplane/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `api.go`：控制面传输入口；不透传服务端错误正文；控制面请求、分页目录和安全错误字段；读图片时可指定 Accept。
- `localized.go`：展示字段清洗；多语言映射只留合法语言标签到非空文本，标签按 id 去重，读取路径只认本服务器路径。
- `localized_test.go`：验证多语言、标签与读取路径的清洗只丢异常条目，解码不连累整行。
- `api_test.go`：控制面传输契约验证；令牌刷新、错误字段及分页目录回归测试。
- `resourceclient.go`：资源读写（与 server/resource-client.ts 对应）；只读预览走公开接口并带上多语言文本，编辑器持有的 ETag 原样提交，冲突时不自动覆盖。技能上传被服务端以 400/413 拒绝时返回 ErrSkillPackageRejected，不带服务端正文。
- `skillupload_test.go`：验证新建与替换技能的 multipart 上传；Windows 路径在请求前规范化，文件内容保持一致；服务端拒绝包时只回哨兵，不泄露正文。
- `sharing.go`：实现 sharing 的模块边界；入口 ValidateShareTargets、Body、GroupRecipients、SearchGroups。SearchGroups 关键词为空时不带 q 列出分组，保留虚拟根组作为树根并容忍 parent_id 为 null；ValidateShareTargets 允许根组作为共享对象，服务端把它存为 all_users 授权；旧服务端回 400 时返回 ErrGroupListUnsupported，由 app 转成 group_list_unsupported 原因码。
- `sharing_test.go`：验证 sharing 的行为；入口 TestShareTargetsValidateCombinedLimitAndKeepSubjectsSeparate、TestResourceSharingReadsAndMutatesDirectUsersAndGroups、TestGroupSearchValidatesResponseAndExcludesRoot。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
