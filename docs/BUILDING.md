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

CI 会构建 macOS arm64、macOS x64、Windows x64 和 Linux x64，每个平台与架构各有一个 artifact。只上传 `dist/updates/` 中整理好的文件，避免与 `dist/` 根目录的副本重复。macOS 的一个 artifact 同时包含 DMG、自动更新使用的 ZIP、blockmap 和更新索引。下载后保留 `<平台>/<架构>/` 目录层次；此流程不自动上传到更新服务。

## macOS 签名与公证

在 MonkeyAI 的 **Settings → Secrets and variables → Actions → New repository secret** 中添加：

| Secret | 内容 |
| --- | --- |
| `MAC_CSC_LINK` | 包含私钥的 Developer ID Application `.p12` 证书的 Base64 内容 |
| `MAC_CSC_KEY_PASSWORD` | 导出 `.p12` 时设置的密码 |
| `APPLE_ID` | 所属开发者团队的 Apple 账号邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | 为公证生成的 Apple 应用专用密码 |
| `APPLE_TEAM_ID` | 与签名证书对应的开发者 Team ID |

在 macOS「钥匙串访问 → 我的证书」中选择 **Developer ID Application** 身份，导出包含私钥的 `.p12` 并设置导出密码。将证书转换为 Base64 并复制到剪贴板：

```sh
base64 -i /path/to/developer-id.p12 | pbcopy
```

把剪贴板内容填入 `MAC_CSC_LINK`，导出密码填入 `MAC_CSC_KEY_PASSWORD`。证书与密码保存在 Secrets，不提交到仓库。

Apple 应用专用密码在 [Apple 账号](https://account.apple.com/) 的「登录与安全 → 应用专用密码」中创建，参见 [Apple 操作说明](https://support.apple.com/en-us/102654)。该值填写到 `APPLE_APP_SPECIFIC_PASSWORD`；账号邮箱填写到 `APPLE_ID`。

arm64 和 x64 共用这组配置。工作流检测到 `MAC_CSC_LINK` 后自动启用签名，现有配置已启用 hardened runtime 并包含内置 Agent 的签名。提供全部公证凭据后，electron-builder 会在签名后提交 Apple 公证并附加公证票据，再生成分发文件；参见 [Electron 公证说明](https://github.com/electron/notarize)。仅配置证书会签名，仍会跳过公证。

配置完成后推送新的版本 tag 即可运行。可从下载的 ZIP 解压应用并验证：

```sh
codesign --verify --deep --strict --verbose=2 /path/to/MonkeyAI.app
xcrun stapler validate /path/to/MonkeyAI.app
spctl --assess --type execute --verbose=4 /path/to/MonkeyAI.app
```
