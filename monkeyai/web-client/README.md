# MonkeyAI Web Client

这个工程负责浏览器里的 Client 工作台、设备连接与会话。源码、依赖锁、样式和静态资源都在本目录内。登录页、授权页和管理后台仍在老 web 工程；生产部署尚未切换。

在本目录使用与原工程相同的 Node 和 pnpm 10.12.4：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开开发服务器输出地址的 `/client/` 路径。会话、登录和设备 OAuth 仍依赖现有站点。开发时可用 `MONKEYAI_DEV_BACKEND_URL` 指向完整测试站点（默认 `http://localhost:8080`）；若设备 API 使用不同上游，另设 `MONKEYAI_DEV_API_URL`。

`pnpm test` 运行客户端单测；`pnpm build` 类型检查并生成 `dist/`，静态资源前缀是 `/client/`。路由保留 `/client/devices/:machineId` 和 `/client/oauth/callback`，不额外设置路由前缀。

## 本地双 Vite 联调

只开发 Client 时，可以单独启动本工程。要从本地登录页验证「个人工作台 / 管理后台」分流，需要同时运行两个 Vite：老 `web` 是浏览器入口（5173），`web-client` 提供工作台（5174）。浏览器始终使用 5173，因为当前测试后端登记的本机 OAuth 回调来源是 `http://localhost:5173`。

首次联调请在本机 `monkeyai/web/vite.config.ts` 的 `server.proxy` 中补上这条规则（已有则跳过）。它不在仓库默认配置中；只设环境变量不会自动开启转发：

```ts
...(process.env.MONKEYAI_DEV_CLIENT_URL ? {
  "^/client(?:/|[?]|$)": { target: process.env.MONKEYAI_DEV_CLIENT_URL, changeOrigin: true, ws: true },
} : {}),
```

分别在两个终端启动；老 `web` 沿用平时的测试后端配置：

```sh
# 终端一，在 monkeyai/web-client 下
pnpm install --frozen-lockfile && pnpm dev --port 5174 --strictPort

# 终端二，在 monkeyai/web 下
pnpm install --frozen-lockfile && MONKEYAI_DEV_CLIENT_URL=http://localhost:5174 pnpm dev --port 5173 --strictPort
```

从 `http://localhost:5173/login` 登录。普通成员在当前窗口进入 `/client/`；分组主管和超管点 Client 开新窗口，点管理后台留在原窗口。只有 `/client` 和 `/client/` 下的请求转给 5174，`/client-login` 和 API 仍走原路径。

## 测试服务器与生产部署

双 Vite 只用于本地源码联调。测试服务器和生产环境采用相同的部署方案：两个工程分别构建，将产物放进同一个前端镜像，由同一个 Nginx 容器提供页面，不运行 Vite。当前分支尚未接入这一步，不能直接用现有镜像部署新 Client。
