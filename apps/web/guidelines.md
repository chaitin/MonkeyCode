# apps/web/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `.DS_Store`：本目录的配置或资源文件。
- `components.json`：本目录的配置或资源文件。
- `index.html`：本目录的配置或资源文件。
- `package.json`：模块命令与依赖版本。
- `tsconfig.json`：模块 TypeScript 配置。
- `tsconfig.test.json`：测试 TypeScript 配置。
- `vite.config.ts`：绝对根路径：app://monkeyai/ 是带 host 的标准协议，深链接（/sessions/x）下资源仍从根解析；Web 版同样按根部署。

子模块：

- [src/app/guidelines.md](src/app/guidelines.md)
- [src/entities/branding/guidelines.md](src/entities/branding/guidelines.md)
- [src/entities/image-preview/guidelines.md](src/entities/image-preview/guidelines.md)
- [src/features/auth/guidelines.md](src/features/auth/guidelines.md)
- [src/features/settings/guidelines.md](src/features/settings/guidelines.md)
- [src/features/sessions/guidelines.md](src/features/sessions/guidelines.md)
- [src/features/projects/guidelines.md](src/features/projects/guidelines.md)
- [src/features/workspace/guidelines.md](src/features/workspace/guidelines.md)
- [src/widgets/capabilities/guidelines.md](src/widgets/capabilities/guidelines.md)
- [src/widgets/session-controls/guidelines.md](src/widgets/session-controls/guidelines.md)
- [src/pages/guidelines.md](src/pages/guidelines.md)
- [src/shared/i18n/guidelines.md](src/shared/i18n/guidelines.md)
- [src/pages/settings/sections/guidelines.md](src/pages/settings/sections/guidelines.md)
- [src/shared/i18n/locales/guidelines.md](src/shared/i18n/locales/guidelines.md)
- [test/guidelines.md](test/guidelines.md)

产品名和团队名按服务器地址读取公开品牌接口。
登录页、侧栏、首页、账号设置和窗口标题共用品牌实体。
品牌失败不阻塞登录；安装包身份和设备数据目录保持稳定。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
