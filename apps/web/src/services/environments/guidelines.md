# apps/web/src/services/environments/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：
- `index.ts`：分页读取授权宿主。云设备身份扫描复用首批实例，满页时续读。镜像查询用 null 表示缺少接口，空数组表示目录为空。新建保存规格版本、可选镜像 ID 与宿主。停机更新绑定代次和版本。同一写事务内先查当前参数，再查已发送的旧无镜像申请供用户恢复，均未命中时才保存新键。用户显式另建时跳过旧申请，仍复用当前镜像的匹配记录。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
