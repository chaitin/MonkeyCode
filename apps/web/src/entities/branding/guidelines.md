# apps/web/src/entities/branding/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `BrandLogo.tsx`：应用内唯一 Logo 组件，默认订阅当前服务器；登录页可传入完整品牌，不额外查询当前账号。保持比例，图片失败回退内置图标，仅默认图标悬停眨眼。

- `store.ts`：按服务器地址保存品牌并合并并发请求；成功结果复用一分钟，失败不延长新鲜期。
- `useBranding.ts`：订阅当前账号或显式服务器的品牌；支持输入防抖、焦点刷新、网络恢复重试与窗口标题同步；没有服务器品牌、或服务器产品名留空时，渲染时按界面语言兜底。

缓存只驻留当前页面内存，不写账号和凭据文件。
登录页优先使用待登录历史账号的服务器。
没有待登录账号时，登录页使用输入草稿。
工作台使用当前账号的服务器。
名称与 Logo 共用同一缓存；名字按语言兜底时保留图片。
成功刷新覆盖完整品牌，服务端删除 Logo 后移除旧图片。
未知品牌或服务器产品名留空时按界面语言显示：中文「百智办公」，英文 MonkeyAI；切换语言立即生效。
失败保留同服务器缓存，恢复网络后可以立即重试。
迟到请求只写原地址的缓存，不能覆盖别的服务器。

展示入口：

| 入口 | 品牌来源 | 展示内容 |
| --- | --- | --- |
| `pages/LoginPage.tsx` | 待登录账号或输入草稿 | Logo、产品名、团队名、页面标题 |
| `app/shell/SidebarBrand.tsx` | 当前账号服务器 | Logo、产品名、团队名 |
| `pages/HomePage.tsx` | 当前账号服务器 | Logo、产品名 |
| `pages/settings/sections/UpdatesSection.tsx` | 当前账号服务器 | Logo、产品名；版本仍由宿主提供 |
| `features/updates/UpdateDialog.tsx` | 当前账号服务器 | Logo；更新提示插值产品名 |
| `app/shell/AppShell.tsx` | 当前账号服务器 | 页面标题，由当前工作台同步原生窗口标题 |
| `pages/settings/sections/AccountSection.tsx` | 当前账号服务器 | 团队名 |
| `widgets/session-controls/SessionControls.tsx` | 当前账号服务器 | 团队模型分组名 |
| `entities/account/AccountAvatar.tsx` | 头像所属账号服务器；省略时为当前账号 | 个人头像缺失、加载中或失败时的回退 Logo |

默认图片只由 BrandLogo 导入，页面不直接读取图片资源。
原生菜单、托盘与安装图标属于安装包身份。
个人头像优先；隐私遮蔽时同样使用品牌回退。
专家头像和模型图标保留各自来源。
启动前的页面标题使用语言默认值，品牌读取后覆盖。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
