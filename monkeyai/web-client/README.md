# MonkeyAI Web Client

这个工程负责浏览器里的 Client 工作台、设备连接与会话。源码、依赖锁、样式和静态资源都在本目录内。第一阶段只拆工程；原站点的登录、管理后台和生产流量尚未切换。

在本目录使用与原工程相同的 Node 和 pnpm 10.12.4：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开开发服务器输出地址的 `/client/` 路径。会话、登录和设备 OAuth 仍依赖现有站点。开发时可用 `MONKEYAI_DEV_BACKEND_URL` 指向完整测试站点（默认 `http://localhost:8080`）；若设备 API 使用不同上游，另设 `MONKEYAI_DEV_API_URL`。

`pnpm test` 运行客户端单测；`pnpm build` 类型检查并生成 `dist/`，静态资源前缀是 `/client/`。路由保留 `/client/devices/:machineId` 和 `/client/oauth/callback`，不额外设置路由前缀。
