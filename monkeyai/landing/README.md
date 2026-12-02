# 百智办公官网首页

## 首页语言

首页为十种语言分别生成静态 HTML。根路径为简体中文；首次打开根路径时按浏览器语言列表匹配，无匹配使用英语。页头的语言菜单会记住手动选择，优先于浏览器偏好。直接打开带语言前缀的链接不会跳转。服务协议、隐私政策和用户协议提供九种语言的完整参考译本，保留简体中文原文。扫码地址保持不变，按同一语言偏好打开本地化页面，并保留配对参数。

语言和路由在 `src/i18n/languages.ts`；中文为源文案，其他语言在 `src/i18n/locales/`。React 交互组件所需词条按组件列在 `src/i18n/islands.json`，页面不加载其他语言的词库。修改源文案后同步所有词库，运行 `npm test` 和 `npm run build` 校验。

`homepage` 是即应官网的静态生成实现。页面使用 Astro 构建，正文和 SEO 元信息直接输出为 HTML，不依赖客户端路由或 JavaScript 渲染。

## 添加博客文章

在 `src/blog/<slug>/zh-CN.md` 新增中文原文，文件头填写 `title` 和 `summary`，可选填 `seoTitle`。文件夹名决定文章的永久路径 `/blog/<slug>/`。列表按文件夹名排序，构建时自动生成文章页并更新站点地图。

译本放在同一目录，按语言代码命名（例如 `en-US.md`），只需提供本语言的标题、摘要和正文。还没有译本时，页面会明确标注正文为简体中文。可参考 `src/blog/monkeyai-vs-workbuddy/`。

## 本地开发

本目录统一使用 npm 和 `package-lock.json`，与 CI、Docker 构建保持一致。不要生成 `pnpm-lock.yaml` 或 `pnpm-workspace.yaml`，部署配置检查会拒绝这些文件。

```bash
npm ci
npm run dev
```

`astro.config.mjs` 按 Astro 命令将 Vite 缓存隔离到 `node_modules/.vite/astro-*`。开发服务运行期间执行检查（`sync`）或构建不会覆盖其预打包依赖，避免 Water 等延迟加载组件请求失效并返回 504。

## 生产构建

```bash
npm run check
npm run build
npm run preview
```

生产文件输出到 `dist/`。正式部署时设置站点域名和部署路径，用于生成 canonical、sitemap 与静态资源地址：

```bash
SITE_URL=https://example.com PUBLIC_BASE_PATH=/ npm run build
```

## 样式与字体

项目使用 Astro、React 集成和 Tailwind CSS v4。`BaseLayout.astro` 统一加载独立的 `SiteHeader.astro`、`SiteFooter.astro` 组件，所有内容页只提供正文。页头导航为帮助文档，快捷入口为 GitHub 和在线体验。

页头和首页底部的“在线体验”共用 `OnlineExperienceButton.tsx`，使用 Radix Dialog 介绍两种方式：下载客户端并连接演示服务器，或在新标签页查看演示管理后台。客户端体验分为下载客户端、使用邮箱验证码登录演示服务器两步，两侧直接展示对应服务器地址，并展示管理后台的演示账号和密码。点击地址、账号或密码时，先完整选中该字段文本，再复制并使用 Radix Toast 提示结果，复制失败时保留选区供手动复制；支持 Escape、点击遮罩关闭、焦点约束和关闭后返回触发按钮，选择下载时则将焦点移到下载区。下载入口使用 `BASE_URL`，从协议页也能返回首页的下载区域。

页面最顶部的广告横条由 `PromotionBanner.tsx` 提供，位于导航上方，点击后使用 Radix Dialog 展示详情。活动文案和目标链接集中在 `src/lib/promotion.ts`，当前活动为“企业专享 1000 元算力补贴”：百智办公可免费使用，企业用户在线登记并安装使用，销售联系并确认企业身份后赠送百智云“满 2000 减 1000”优惠券。留资入口为 `https://baizhi.cloud/consult`，百智云链接为 `https://baizhi.cloud/`。弹窗支持 Escape、点击遮罩和关闭按钮关闭、焦点约束及关闭后返回横条，移动端可滚动阅读完整内容。横条采用橘红与浅金配色，与导航统一包在 `SiteTopbar.astro` 中吸顶，滚动时两者始终保留。顶部实际高度通过 ResizeObserver 同步到 `--site-topbar-height`，用于锚点跳转及协议页目录的避让；手机端横条换行后也会自动更新。

Hero 的第二个按钮为 `WeChatCommunityButton.tsx`：鼠标悬停时展示微信交流群二维码卡片，指针移入卡片后保持显示；键盘可用 Enter/Space 打开、Escape 关闭，触屏可点击打开并点击外部关闭。卡片使用 Radix Popover Portal 避免被 Hero 裁切，复用页脚的 `wecom-community-qr.png`，图片路径跟随 `BASE_URL`。

基础样式位于 `src/styles/global.css`；整站配色、点阵背景和页头页脚位于 `src/styles/site.css`；首页内容使用 `src/styles/homepage.css`，协议页面的阅读布局使用 `src/styles/legal.css`。

全站文字按 [字号规范](TYPOGRAPHY.md) 使用六个语义角色，变量集中在 `src/styles/typography.css`：Hero 品牌大字 72px、分区标题 32px、小标题 20px、品牌文字 24px、正文 16px、辅助文字 14px。800px 及以下仅将 Hero 大字、分区标题改为 48px、24px；正文、按钮和导航保持 16px，Header 品牌文字复用小标题角色的 20px，Footer 品牌文字为 24px。组件只引用语义字号变量，不新增独立字号。产品预览作为界面插画，使用三个局部比例字号随容器缩放。

静态区块与七个平台按钮使用 `@iconify-json/hugeicons`，通过 `astro-icon` 的显式图标白名单及构建时提取 SVG 数据渲染，不在浏览器加载整个图标集。Linux 两个入口使用终端图标，仍以 AMD / ARM 文字区分；React 交互组件原有的 Lucide 图标保持不变。Hugeicons 的 MIT 许可证位于 `public/licenses/hugeicons.txt`。

shadcn/ui 配置位于 `components.json`，组件源码保存在 `src/components/ui/`，`@/` 指向 `src/`。`ui/button.tsx` 按源码接入 [beUI Button](https://beui.dev/components/motion/button)，保留官方胶囊尺寸、悬停缩放、弹簧按压及可选 ripple；本地适配补充主题选择器、图标尺寸、禁用保护和共享样式函数；悬停保留官方 `1.02` 倍缩放，不上浮，并通过 CSS 增加主题色边框光晕（不依赖 React hydration）。`Button` 用于实际操作，`ButtonLink` 保留原生链接语义；默认变体为 `primary`、尺寸为 `md`。源码版权声明随站点发布在 `public/licenses/beui.txt`。

`HeaderActions.tsx`、`ActionButton.tsx`、`ClientPlatforms`、`CopyCommandButton.tsx` 和 `WorkspaceTabs` 使用 `client:load` 激活 React / Motion。部署命令文本使用 pointer 光标，点击或按 Enter/Space 会先完整选中命令，再自动复制；与原复制按钮、体验对话框字段共用 `ClipboardFeedback.tsx` 的复制逻辑和 Toast 结果通知。复制按钮使用 `components/motion/action-swap-cascade.tsx` 中按需接入的 beUI Action Swap Cascade 文本/图标原语，在真实复制结果返回后逐字滚动切换状态；保留失败时手动选择命令和重试，减少动态效果时直接更新内容，并保持 SSR 首次渲染一致。复制状态和标签页键盘交互由 React 管理，下载清单在客户端列表完成 hydration 后只请求一次，避免旧 DOM 脚本与 hydration 冲突。系统开启减少动态效果时关闭缩放与 ripple，触屏不启用悬停缩放。`FaqQuestion.tsx` 的 `FaqAccordion` 通过 `client:visible` 接入 beUI Bouncy Accordion，使用图标行、单项展开、分组圆角及弹簧高度/位置过渡，问题文字不截断，仍不套用全站按钮边框或 hover 光晕。保留键盘 Enter/Space、方向键及 Home/End 导航；关闭内容设置 `aria-hidden` 和 `inert`，减少动态效果时立即切换。SSR 和 hydration 前保留可操作的原生 `details/summary`，避免无 JavaScript 时丢失答案；无 JavaScript 时 FAQ、链接和所有场景正文仍可使用。普通导航和正文链接继续使用语义化链接，产品示意图里的控件仅作展示。

Hero 标语通过 `components/motion/text-cascade.tsx` 使用 beUI Text Cascade（复用 Action Swap 的逐字滚动原语）。固定文案在 hydration 后播放，并以原始速度每 5 秒重播一次；SSR 保留完整可见文字，减少动态效果时静态显示，字号复用分区标题角色，保留主题配色。

Hero 关系图的 13 条曲线各有正反两向 SVG 光点，共 26 个可复用节点；每 500ms 启动一个单次动画，到达终点后隐藏。调度按完整轮次打乱顺序，覆盖所有方向且不会重启仍在运行的节点。页面隐藏或减少动态效果时暂停，恢复时不补发积压动画；连线和光点路径随节点尺寸变化同步更新。

首页正文的 7 个区块主标题共用 `SectionTitle.astro`，标题统一正体，保留后半句主题色。标题前的 `loader-dither.tsx` 按需接入 beUI Loader 的 Dither 变体（4×4 Bayer 点阵），通过 `client:visible` 启动，使用 24px 主题色装饰，不播报加载状态；减少动态效果时改为较柔和的透明度脉动。

开放能力区域使用四张 Shader Background 卡片，统一使用 beUI 的 Water 水波变体及接近页面底色的低速黑灰背景，底层依赖 `@paper-design/shaders-react`。背景通过 `client:visible` 加载，卡片文案始终由 Astro 输出；遮罩保证阅读对比度，无 WebGL2 或 JavaScript 时保留静态底色。渲染像素上限为每张 350,000，离开视口或页面隐藏时由 Paper Shaders 暂停渲染，减少动态效果时将速度置零。相关 Apache-2.0 许可证及 NOTICE 随站点保存在 `public/licenses/`。

`src/styles/shadcn.css` 提供 Tailwind utilities、深色变体和映射到 Tailwind teal 主题的语义颜色。保留现有 CSS reset，不重复引入 Tailwind Preflight；utilities 使用非分层输出，以便覆盖现有非分层基础样式。新增交互组件时，在完整的 React 组件边界上按需使用 `client:load` 或 `client:visible`。

在 `homepage` 目录添加后续组件：

```bash
npx shadcn@latest add dialog
```

组件主题统一在 `shadcn.css` 中维护，页面配色继续由 `site.css` 提供。

全站采用近黑背景、Tailwind v4 `teal-500` 强调色与细边框，设计变量集中在 `site.css` 开头；深色使用 `teal-600` / `teal-950`，半透明背景、边框和光晕通过 `color-mix` 从主色派生。页脚使用浅白栏目标题、冷灰链接及主题色品牌。`StudioHero.astro` 展示消息到任务确认的协作示意，`StudioWorkspace.astro` 提供支持键盘切换的四组场景标签页。FAQ 使用原生展开列表；禁用 JavaScript 时仍可阅读全部场景。移动端布局在 800px、520px 处调整，并遵循系统减少动态效果的设置。

正文、标题和按钮使用小米官方 [MiSans](https://hyperos.mi.com/font/)，字体本地加载，不请求外部字体 CDN。仅使用官方 Normal、Regular、Semibold 三个静态字重：正文用 `--weight-body: 350`（Normal），标题、按钮和导航用 `--weight-heading: 400`（Regular），品牌文字默认用 `--weight-brand: 600`（Semibold），页头、页脚及产品预览内的品牌文字使用 Regular / 400。字重变量集中在 `global.css`，页面和组件复用这些变量。字体与来源元信息位于 `src/assets/fonts/misans/`；字体使用声明与许可协议随站点发布在 `public/licenses/misans.txt`。

命令和代码区域（`pre`、`code`、`kbd`、`samp`）使用本地 [JetBrains Mono v2.304](https://github.com/JetBrains/JetBrainsMono/tree/v2.304)，包含 400、500、600、700 四个字重，单个 WOFF2 约 90–92 KiB。`--font-mono` 定义等宽字体栈，`--studio-mono` 复用该变量，命令提示符和命令正文保持一致。中文缺字回退到 MiSans。原始字体与来源校验值位于 `src/assets/fonts/jetbrains-mono/`，SIL OFL-1.1 许可证位于 `public/licenses/jetbrains-mono.txt`。

本项目直接使用官方 MiSans 4.009 的完整 WOFF2 原文件，不修改字体或生成切片。每个字重约 4.6–4.9 MiB，浏览器根据页面实际使用的字重加载；`font-display: swap` 允许加载期间先显示系统字体。Vite 为字体资源生成内容哈希并适配 `PUBLIC_BASE_PATH`。

普通开发和生产构建直接使用已入库文件。需要重新导入时，先从小米官方地址下载 `https://hyperos.mi.com/font-download/MiSans.zip`，再使用 Python 3.11+ 执行（无第三方 Python 依赖）：

```bash
npm run fonts:sync -- --archive /path/to/MiSans.zip
```

脚本校验官方归档的 SHA-256，直接提取三个字重的 WOFF2 文件并清理已移除的字重，并生成 CSS、来源元信息及各文件校验值。更新官方字体版本时，需同步核对版本、归档校验值及官方许可协议。

## Google Analytics

官网默认使用 GA4 Measurement ID `G-8T3M5CWFM4`，页面加载后直接启用统计。需要切换到其他 GA4 属性时，可在构建或部署环境中覆盖：

```bash
PUBLIC_GA_ID=G-XXXXXXXXXX npm run build
```

格式无效的 Measurement ID 不会加载 Google Analytics。

## SEO

- 静态 HTML、语义化标题结构与可抓取正文
- canonical、robots、Open Graph、Twitter Card 与 `hreflang`
- Organization 与 SoftwareApplication JSON-LD
- 构建生成 `/sitemap.xml` 和 `/robots.txt`
- 独立 `/user-service/` 服务协议页，以及 `/privacy-policy/`、`/user-agreement/` 文档页

## Docker 部署

GitHub Actions 在 `main` 分支和版本标签更新时构建并推送官网镜像：

```text
ghcr.io/chaitin/magicchat/homepage
```

生产服务器默认通过 `ghcr.1ms.run/chaitin/magicchat/homepage:latest` 镜像代理拉取。

部署前确保 `jiying.chat` 的 A/AAAA 记录指向服务器，并开放 TCP 80 和 443。然后在服务器保存 `compose.yml`，创建持久化目录并启动：

```bash
mkdir -p data/caddy/data data/caddy/config data/caddy/logs data/releases
docker compose pull
docker compose up -d
```

如果 GHCR 包不是公开的，需要先使用具有 `read:packages` 权限的 Token 登录：

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u USERNAME --password-stdin
```

持久化目录用途：

- `data/caddy/data`：证书、私钥、ACME 账户和续期状态
- `data/caddy/config`：Caddy 运行配置
- `data/caddy/logs`：`access.log` 与 `error.log`
- `data/releases`：通过 `https://jiying.chat/releases/<文件名>` 发布的静态文件

`data/releases` 以只读方式挂载进容器。默认不启用目录列表，只允许访问明确的文件路径。容器健康检查会通过 Caddy 实际读取构建后的首页文件；建议另外使用外部监控定期请求 `https://jiying.chat/healthz`，覆盖 DNS、网络和证书状态。

升级使用：

```bash
docker compose pull
docker compose up -d
```

## 自动更新

仓库提供 systemd oneshot 服务和定时器，每小时检查一次 `latest` 镜像 digest。镜像没有变化时保留当前容器；有变化时执行 `docker compose up -d --pull always --remove-orphans`，证书与日志挂载不受影响。

在服务器安装并启用：

```bash
sudo install -m 0755 systemd/jiying-homepage-update /usr/local/sbin/jiying-homepage-update
sudo install -m 0644 systemd/jiying-homepage-update.service /etc/systemd/system/jiying-homepage-update.service
sudo install -m 0644 systemd/jiying-homepage-update.timer /etc/systemd/system/jiying-homepage-update.timer
sudo systemctl daemon-reload
sudo systemctl enable --now jiying-homepage-update.timer
```

查看下次执行时间和运行日志：

```bash
systemctl list-timers jiying-homepage-update.timer
journalctl -u jiying-homepage-update.service
```
