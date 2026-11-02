# AGENTS.md

## 开发 worktree

后续所有开发、修改和验证默认在以下 worktree 进行：

- 路径：`/Users/caiqj/project/company/MonkeyAI/MonkeyAI-design-others`
- 分支：`monkeyai-design-web-pptx`

不要在其他 worktree（包括 `main` 或 `MonkeyAI-ohmydesign-client`）中进行项目修改，除非任务明确指定。

## 引擎子模块

更新了 agent 版本，也就是更新了 `vendor/ohmyagent` 子模块时，提交并推送之前必须先在仓库根目录执行 `pnpm engine`，把当前平台的引擎二进制编出来。

## 界面改动必须在 Win7 上可用

兼容版是 Windows 7 SP1 上的 Electron 22 / Chromium 108。改 `apps/web` 或 `packages/ui` 的界面时，现代浏览器里能看不算做完。同一套界面要能看清、能点、能输入、能滚动。不要另做一版缺按钮的界面应付。

该怎么做：

- 新颜色如果用了 oklch、oklab 或 color-mix，必须能被现有 Win7 样式转换算成 Chromium 108 认识的颜色。主题色只用已经登记的变量。
- 滚动条、输入框随内容增高、lh、subgrid 这类旧内核不认识的写法，要走已有回退，不能只留新属性。
- 弹层继续用现有 Dialog、DropdownMenu。不要新写只靠原生 popover 属性才打得开的浮层。
- 生成完成的图片去掉滤镜和变换，包括 blur(0)。否则同一张图会画两遍。
- 改完先构建兼容版前端，再跑严格样式检查。有待适配项就不算完成。

不该怎么做：

- 不要只在当前 Chrome 里看一眼就说界面可用。
- 不要为了过检查删掉按钮，或给 Win7 做一版缺功能的界面。
- 不要新写转换器不认识的颜色变量再拿去混色。这种声明会被丢掉，按钮会没有背景。
- 不要用 color-mix 配 currentColor 当边框还指望转换器能算出来。继承色边框要单独画一层。

```bash
pnpm --filter @monkeyai/web build:win7
pnpm check:win7-css --input apps/web/dist-win7 --output .cache/win7-css-strict.json --strict
```

样式检查通过，不代替在 Windows 7 SP1 上点开、输入、滚动，以及看完成态图片没有重影。交互改动至少核对这四件事。
