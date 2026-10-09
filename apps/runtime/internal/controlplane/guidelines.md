# apps/runtime/internal/controlplane/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `api.go`：控制面传输入口；不透传服务端错误正文；控制面请求、分页目录和安全错误字段。
- `api_test.go`：控制面传输契约验证；令牌刷新及错误字段回归测试。
- `resourceclient.go`：资源读写（与 server/resource-client.ts 对应）；只读预览走公开接口，编辑器持有的 ETag 原样提交，冲突时不自动覆盖。
- `sharing.go`：实现 sharing 的模块边界；入口 ValidateShareTargets、Body、GroupRecipients、SearchGroups。
- `sharing_test.go`：验证 sharing 的行为；入口 TestShareTargetsValidateCombinedLimitAndKeepSubjectsSeparate、TestResourceSharingReadsAndMutatesDirectUsersAndGroups、TestGroupSearchValidatesResponseAndExcludesRoot。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
