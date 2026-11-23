# 六、打包流水线接线与产物门禁

> 依赖 [02](02-PROFILE-CONTRACT.md)、[03](03-DESKTOP-INJECTION.md)、[04](04-MOBILE-INJECTION.md)。
> 本文描述本地与 CI 共用的构建入口改动；CI 的手动触发外壳见
> [07-CI-WORKFLOW-DISPATCH.md](07-CI-WORKFLOW-DISPATCH.md)。

## 6.1 现有桌面包顺序

`scripts/package.mjs:42-70` 的 `packageCommands()` 决定了实际顺序：

```text
编译 agent / runtime / office / browser-host / node / dpapi / 浏览器扩展
  → apps/web build           ← Vite（D1 注入点）
  → desktop typecheck
  → desktop build            ← electron-vite（D2 注入点）
  → electron-builder         ← D3/D4/D5 消费点
  → verify* 系列 + 签名 + SHA256SUMS + stageUpdateFeed
```

## 6.2 需要新增的步骤

在 `main()` 里、`verifyDiskSpace`（`:461`）之前插两步：

```js
const brand = process.env.MONKEYAI_OEM_PROFILE?.trim() || 'default'
// 1) 严格校验：profile 与素材不合规就失败，不浪费后续 40 分钟
execFileSync(process.execPath, [join(root, 'scripts/oem.mjs'), 'verify', '--brand', brand, '--strict'], { stdio: 'inherit' })
// 2) 生成桌面注入产物到 oem/generated/<brand>/desktop/
execFileSync(process.execPath, [join(root, 'scripts/oem.mjs'), 'apply', '--target', 'desktop', '--brand', brand], { stdio: 'inherit' })
```

随后在 `packageCommands()`（`:42`）里三处改动：

| 步骤 | 现状 | 改法 |
|---|---|---|
| `构建前端`（`:65`） | `['--run', 'build']`，env 由 `buildEnvironment()` 给 | 额外传 `MONKEYAI_OEM_PROFILE: brand` |
| `构建 desktop`（`:67`） | 同上 | 额外传 `MONKEYAI_OEM_PROFILE: brand` |
| `生成安装包`（`:68`） | 直接调 `electron-builder/cli.js` | 追加 `--config oem/generated/<brand>/desktop/electron-builder.yml` |

`buildEnvironment()`（`package-config.mjs:27`）会过滤签名凭据，但**不过滤** OEM 变量，所以
`MONKEYAI_OEM_PROFILE` 天然能进子进程；只需确认它不在 `SIGNING_ENVIRONMENT` 正则里（`:25`）——不在。

### 更新源的两档优先级

`packageCommands()` 现在把 `feedUrl` 直接传给 `--config.publish.url`（`:68`）。接入 OEM 后：

```text
MONKEYAI_UPDATE_BASE_URL（发行参数，最高优先级，行为不变）
  > brand.json 的 update.url（OEM 默认）
  > 不传（沿用 electron-builder.yml 的占位地址，只能本地试装）
```

实现点在 `resolveUpdateFeed()`（`package-config.mjs:71`）的调用方：

```js
// scripts/package.mjs
const feed = resolveUpdateFeed(process.env.MONKEYAI_UPDATE_BASE_URL, target) ?? oemFeed(brand, target)
```

`oemFeed()` 需要复用 `updateFeedUrl()`（`:80`）拼 `${platform}/${arch}/`，
**不要另写一份拼接**——否则 CI 与本地出包会写出不同的目录结构。

⚠️ 仍要注意 `resolveUpdateFeed` 的既有行为：未设 `MONKEYAI_UPDATE_BASE_URL` 且没有
`--no-update` / `--dir` 时它会直接抛错（`:75`）。OEM 分支提供默认值后，这条错误不再触发——
但发部门禁（`assertReleaseGate`）仍要求 tag 与干净工作区，所以不会让「随手打个包就能发」变成可能。

## 6.3 为什么这条路不破坏发行门禁

`scripts/release-gate.mjs:23-43` 要求：工作区干净、HEAD 打了 `v<version>` tag、HEAD 在 `origin/main` 上。

桌面端的全部注入产物都落在 `oem/generated/`（gitignore），因此：

- `git status --porcelain` 仍为空（`:27`）
- 不需要在 CI 里 checkout 后立刻 apply，也不需要打完包 `git checkout --` 还原

**这条是桌面方案能成立的核心。** 任何"直接改 `electron-builder.yml`"的实现都会让 OEM 包
无法走发行的同一套门禁，最后只能维护两条打包路径。

## 6.4 手机端只能走「测试包」路径

手机端 `oem:apply` 会写 tracked 文件（见 04 §4.6），因此**不能**与 `release-gate` 共存。

两种处理：

| 方案 | 做法 | 适用 |
|---|---|---|
| **A（推荐）** | OEM 构建强制走测试包路径（`--no-update` / 不签正式证书），不打 tag | 验收、POC |
| B | 在独立 worktree 或临时分支上构建，把 `oem:apply` 的写入算作该分支的提交 | 需要正式 tag 的客户交付 |

B 的代价是每个客户一个长期分支，维护成本高。首版建议 A。

## 6.5 产物门禁

现有门禁（`scripts/package.mjs` 尾部 `:511-537`）之外，OEM 需要五道：

### G1：profile 与素材（打包前）

`oem:verify --brand <id> --strict`。检查项见 [02](02-PROFILE-CONTRACT.md) §2.4。

### G2：产物内嵌凭据（打包后）

把 `oem/generated/<brand>/desktop/oem-manifest.json` 复制进
`Resources/oem-manifest.json`（通过 D3 的 `extraResources`），打包后读回比对：

```js
// 与 scripts/build-info.mjs:53-58 的 readPackagedBuildInfo 同一套路
const packed = JSON.parse(readFileSync(join(resources, 'oem-manifest.json'), 'utf8'))
if (packed.id !== brand) throw new Error(`产物里的品牌是 \${packed.id}，期望 \${brand}`)
```

⚠️ **两个白名单必须同时加**，否则立刻失败：

| 文件 | 常量 | 现状 |
|---|---|---|
| `scripts/package-manifest.mjs` | `COMMON_ENTRIES`（`:85`） | 会拒绝 Resources 顶层清单外条目 |
| `scripts/package-contents.mjs` | `APP_ENTRIES`（`:13`） | 只允许 `package.json` / `out` / `node_modules` |

处理：前者加入 `'oem-manifest.json'`；后者**不要动**——manifest 放在 `Resources/`，不进 `app.asar` 根。

### G3：图标

| 端 | 检查 | 现成工具 |
|---|---|---|
| macOS | `.icns` 容器与小尺寸兼容帧 | `scripts/package-icons.mjs:43`（已有） |
| Windows | `.exe` 图标资源存在 | `scripts/pe-file.mjs`（已能解析 PE 资源目录） |
| 手机 | 从 APK/HAP 解出图标与 manifest 比对 sha256 | `aapt`（`mobile-release-info.mjs` 已在用） |

### G4：显示名

| 端 | 读取方式 |
|---|---|
| Windows | `pe-file.mjs` 读版本资源（`ProductName` / `FileDescription`） |
| macOS | `PlistBuddy -c 'Print :CFBundleDisplayName'`（CI 已有同类用法，`build.yml:440`） |
| Android | `aapt dump badging` 的 `application-label` |
| HarmonyOS | HAP 内 `module.json` + `resources.index` |

### G5：应用内三态（可选但建议）

起一个**未配置品牌**的服务端（或 stub 返回 `MonkeyAI` / `Monkey AI`），用 OEM 包连上去，断言界面显示的是 profile 的品牌，不是服务端的默认值。

这一条只能靠端到端跑一次，单测覆盖不到「服务端返回默认值」这个具体形态。

G4 是唯一能证明「装出来的确实是这个客户品牌」的检查；G5 是唯一能证明「服务端没配品牌时不会露出厂商默认值」的检查。
建议至少先做 Android 与桌面——这两端的读回工具项目里都已经有了。

## 6.6 本地等价命令

CI 里跑的每一步都要能在本地复现，否则排障只能靠猜：

```sh
# 桌面（Linux x64 示例）
MONKEYAI_OEM_PROFILE=bankx node scripts/package.mjs --linux --x64 --no-update

# 手机
node scripts/oem.mjs apply --target android --brand bankx
cd mobile/android && APP_OEM_ID=bankx APP_OEM_JSON="$(node -p "JSON.stringify(require('../../oem/bankx/brand.json'))")" ./gradlew assembleRelease
cd ../.. && node scripts/oem.mjs restore --target mobile
```

## 6.7 需要修改的文件清单

| 文件 | 改动 | 备注 |
|---|---|---|
| `scripts/oem.mjs` | 新增：verify / apply / restore / list | 主入口 |
| `scripts/oem.test.mjs` | 新增：字段校验、生成结果、restore 幂等 | 进 `test:package` |
| `scripts/package.mjs` | 两处前置调用 + 三处命令调整 | 见 6.2 |
| `scripts/package-config.mjs` | `parsePackageArgs` 增加 `--oem-profile` | 或只用环境变量，二选一 |
| `scripts/package-config.mjs` | `resolveUpdateFeed` 的调用方增加 OEM 兜底 | 见 6.2 |
| `scripts/package-manifest.mjs` | `COMMON_ENTRIES` 加 `oem-manifest.json` | G2 |
| `scripts/brand.mjs` | 增加 `--source` / `--out` | D5 |
| `apps/web/vite.config.ts` | OEM 插件（define + emitFile：背景图与 `logo.png`） | D1 |
| `apps/web/src/oem/types.d.ts` | 新增类型声明 | D1 |
| `apps/desktop/electron.vite.config.ts` | 增加 `__MONKEYAI_OEM__` define | D2 |
| `apps/desktop/src/main/locale.ts` | 读注入值 | D2 |
| `apps/desktop/src/main/desktop-entry.ts` | `NAME_ZH` / `COMMENT` 读注入值 | D2 |
| `apps/desktop/src/main/index.ts` | `setupUpdater` 的 `override` 增加 `__MONKEYAI_OEM__.updateUrl` 兜底 | D6 |
| `apps/web/src/features/auth/servers.ts` | `DEFAULT_SERVER_URL` 读注入值 | D6 |
| `apps/web/src/entities/branding/merge.ts` | **新增**：三态合并（含服务端内置默认集合判定） | 00 §1.3 |
| `apps/web/src/entities/branding/useBranding.ts` | 改为调用 `mergeBranding`，恒返回非空 | 00 §1.3 |
| `apps/web/src/entities/branding/BrandLogo.tsx` | 接受构建期 Logo；接上 `winkLogo` | 03 §D1.1 |
| `mobile/src/api/branding.ts` | `parseBranding` 增加 `logo_url`（只解析，不下载） | 04 §4.4 |
| `mobile/src/oem/branding-store.ts` | **新增**：产品名/团队名/Logo 三态 store + Logo 落盘缓存 | 04 §4.4 |
| `mobile/src/store/account-groups.ts` | 团队名回落从 host 改为 OEM 团队名 | 04 §4.4 |
| `apps/web/src/shared/support/SupportContacts.tsx` | 有 OEM 支持信息时渲染受限 Markdown | D7 |
| `apps/web/src/shared/support/OemSupportMarkdown.tsx` | 新增：独立 customId 的受限渲染 | D7 |
| `mobile/src/screens/SettingsScreen.tsx` | 新增联系方式分区；有支持信息时隐藏「加入交流群」 | 04 §4.6 |
| `mobile/src/oem.ts` | 新增：`OEM_SUPPORT`（按语言取 zh/en） | 04 §4.6 |
| `apps/desktop/scripts/windows-installer.nsh` | `:291` 改 `!include` + 变量 | D4 |
| `apps/desktop-win7/build/installer.nsh` | `:17` 同上 | D4 |
| `apps/desktop/scripts/installer-fixtures.test.mjs` | `:83` 断言改变量 | D4 |
| `mobile/android/app/build.gradle` | `appOemId` 任务输入 | M1 |
| `mobile/babel.config.js` | `APP_OEM_JSON` + 缓存键加 brandId | M4 |
| `mobile/scripts/build.mjs` | `syncNativeBrand()` | 04 §4.7 |
| `mobile/scripts/build-ios-launch.mjs` | storyboard 占位符替换 | M2 |
| `.gitignore` | 加 `oem/generated/` | — |

> 冷知识：`scripts/package.mjs` 的 `cleanBuildInputs()`（`:192`）每次打包都会清空
> `apps/web/dist`、`apps/browser-extension/dist`、`apps/desktop/out` 与 `resources/bin/<os>-<arch>`。
> 所以 OEM 的生成产物**不能**放进这几个目录，否则会被清掉——`oem/generated/` 刻意放在仓库根，
> 就是为了避开这条清理逻辑。
