# apps/web/src/entities/account/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `AccountAvatar.tsx`：账号头像：有地址就交给宿主抓成 data URL（渲染进程的 CSP 不放行外站图片），同一地址只抓一次、失败不缓存；没地址、还没抓到或抓不到都显示默认头像。
- `identity.ts`：身份信息打码：maskName 留首字、maskEmail 留首字和域名；useIdentityMasked 合并偏好里的 hideIdentity 与 holdIdentityMask 的临时持有（反馈截图前持有、抓完放开）。
- `store.ts`：账号状态的界面投影与宿主登录操作；授权链接与取消沿用同一请求 ID，链接直接交给本次调用方，不写入账号状态；凭据和账号索引的权威保留在 main。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
