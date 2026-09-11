# 构建与发布

OhMyAgent 源码位于 `vendor/ohmyagent` Git submodule，主仓库记录经过验证的 commit。所有平台从同一指针构建，版本不会随引擎仓库的 `main` 自动漂移。

## 本地准备

```sh
git clone --recurse-submodules git@github.com:chaitin/MonkeyAI.git
cd MonkeyAI
pnpm install --frozen-lockfile
```

已经克隆过仓库时，先运行：

```sh
git submodule update --init --recursive
```

安装 Node.js 24、pnpm 11 和 Go 后，可以运行 `pnpm package:mac`、`pnpm package:win` 或 `pnpm package:linux`。`pnpm package --mac --x64` 生成 Intel Mac 包。macOS 安装包需要在 macOS 上构建；首次准备 Linux 终端模块可能需要 Docker。

默认构建要求子模块的工作区干净，且 checkout 的 commit 与主仓库记录的指针一致。高级开发仍可通过 `MONKEYAI_OHMYAGENT_SRC=/path/to/OhMyAgent` 使用独立源码，有本地修改时版本标记为 `-dirty`。发布构建不要使用这种覆盖。

## 更新引擎版本

```sh
git -C vendor/ohmyagent fetch origin
git -C vendor/ohmyagent checkout --detach <经过验证的commit>
git add vendor/ohmyagent
pnpm engine
git add packages/protocol/src/engine-thinking.json
git commit -m "chore: 更新内置 Agent"
```

`pnpm engine` 同步桌面的模型思考能力表。子模块指针及该能力表应在同一次提交中更新。

## GitHub Actions

工作流只在推送 `vYY.MDD.N` tag 时启动。先运行 `pnpm version:date`，填写 `release-notes/<版本>.md`，提交版本号和日志，再创建并推送对应 tag。CI 会检查三者一致，并递归检出子模块。

两个仓库为私有仓库时，创建一个可以读取 `chaitin/MonkeyAI` 和 `chaitin/OhMyAgent` 的 fine-grained PAT，仓库权限只需 `Contents: read`，将它保存为 MonkeyAI 的 Actions secret `OHMYAGENT_TOKEN`。也可以使用组织级同名 secret，并在访问策略中允许 MonkeyAI 使用。如果组织要求审批，需要先完成审批。

同一组织下的仓库也不会共享默认 `GITHUB_TOKEN` 的权限；该 token 只覆盖包含工作流的仓库。参见 [GitHub token 权限说明](https://docs.github.com/en/actions/concepts/security/github_token) 和 [checkout 私有仓库说明](https://github.com/actions/checkout#checkout-multiple-repos-private)。

配置入口：[仓库 Actions secrets](https://github.com/chaitin/MonkeyAI/settings/secrets/actions)。实际更新源用仓库 Actions variable `MONKEYAI_UPDATE_BASE_URL` 指定。签名与公证仍使用 README 中列出的 secrets；未配置签名时生成测试包。

CI 会构建 macOS arm64、macOS x64、Windows x64 和 Linux x64。完成后在 workflow run 的 Artifacts 中下载对应目录；此流程不自动上传到更新服务。
