# apps/web/src/entities/account/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `AccountAvatar.tsx`：用户头像经宿主读取并按地址缓存；缺失、加载中、抓取或解码失败时复用 BrandLogo，先显示所属服务器 Logo，再回退内置 Logo。列表传入每行服务器，省略时跟随当前账号；已有有效头像不额外加载品牌，个人头像失败不缓存、重挂载可重试。
- `identity.ts`：身份信息打码：maskName 留首字、maskEmail 留首字和域名；useIdentityMasked 合并偏好里的 hideIdentity 与 holdIdentityMask 的临时持有（反馈截图前持有、抓完放开）。
- `store.ts`：账号状态的界面投影与宿主登录操作；授权链接与取消沿用同一请求 ID，链接直接交给本次调用方，不写入账号状态；凭据和账号索引的权威保留在 main。
- `useKnowledgeClient.ts`：绑定当前账号的知识库客户端。设置页、资料选择器和聊天取图共用请求前后的身份核对。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
