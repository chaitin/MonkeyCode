# 五、默认背景、强调色与锁定开关

> 依赖 [02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md) 的 `accent`、`background`、
`allowUserAccent`、`allowUserBackground`。桌面侧见 [03](03-DESKTOP-INJECTION.md) §3.1，
手机侧见 [04](04-MOBILE-INJECTION.md) §4.4。

## 5.0 与名称/Logo 的关系：同一套三态，不同字段

本章只管**外观**（强调色、背景）。名称、团队名、Logo 走 [00 §1.3](00-OVERVIEW.md) 的三态链路，两者共同点是同一条优先级哲学：

```text
服务端有可用值  >  构建期值  >  内置默认
```

差别在于**「服务端值」如何判定可用**：

| 项 | 服务端「未配置」长什么样 | 判定方式 |
|---|---|---|
| 强调色 / 背景 | 字段缺失或 null | 直接判空 |
| 产品名 / 团队名 | **返回非空默认值**（`MonkeyAI` / `Monkey AI`） | 需与内置默认集合比对，见 00 §1.3 |
| Logo | `logo_url` 为空 | 直接判空 |

⚠️ 两者不能合并成一套实现：外观是「用户偏好 + 锁定」，名称是「部署身份」；前者的锁语义（不读用户值）在后者上没有对应物。

## 5.1 优先级链

```text
服务端 branding（若下发 accent_color / background_url）
   > 构建期 OEM 值
   > 用户显式选择（仅 allowUser* = true 时参与）
   > 内置默认（现状）
```

「锁」的语义是**不读用户值**，不是删除用户值。这样将来换成可编辑构建，用户原来的选择还在。

## 5.2 桌面端

### 现状

| 位置 | 现状 |
|---|---|
| `apps/web/src/shared/prefs/store.ts:13` | `Theme = 'system' | 'light' | 'dark' | 'century-blue' | 'textured-gray'` |
| 同文件 `:15` | `ACCENTS = ['ink','clay','green','teal','blue','indigo','purple','pink']` |
| 同文件 `:67` | `accent: 'ink'` |
| 同文件 `:65` | `customBackground: null` |
| `ThemeProvider.tsx:56-68` | 把 `accent` 写进 `document.documentElement.dataset.accent` |
| `ThemeBackground.tsx:17-20` | 从 `prefs.customBackground` 取图 |

### 新增一个有效外观的计算层

新建 `apps/web/src/shared/theme/useEffectiveAppearance.ts`，输入三个来源，输出实际值：

```ts
export interface EffectiveAppearance {
  accent: string          // 预设标识或 hex
  accentKind: 'preset' | 'custom'
  background: string | null
}

export function useEffectiveAppearance(): EffectiveAppearance {
  const oem = __MONKEYAI_OEM__
  const brand = useBranding()                    // 服务端值
  const prefs = usePrefs()
  const accent =
    brand.accentColor ??
    (oem.allowUserAccent ? resolveUserAccent(prefs) : null) ??
    oem.accent ??
    'ink'
  // background 同理：服务端 > 用户（仅解锁）> OEM > null
}
```

### 渲染层接线

`ThemeProvider.tsx:56-68` 的 `useLayoutEffect` 里，强调色分支要区分三种情况：

| 值 | 处理 |
|---|---|
| 预设标识（`ink`…） | `dataset.accent = value`（现有行为） |
| 用户自定义 hex | `dataset.accent = 'custom'` + `customAccentVars()` 写 CSS 变量（现有行为） |
| OEM / 服务端 hex | `dataset.accent = 'custom'` + `customAccentVars()` |

⚠️ **不要给品牌色新增 `data-accent` 取值。** `packages/ui/src/styles/theme.css:272+` 的选择器只认
固定的八档标识；把 hex 写进 `data-accent` 会让 `var(--primary)` 全落到兜底值，界面整体失色。
正确做法是复用已有的 `custom` 通道。

### 背景：不能复用 `customBackground`

这是一个**会导致静默失败**的坑：

`packages/host-bridge/src/theme-background.ts:31-40` 的 `isCustomBackground()` 只接受
data URL 或 `wallpaper:` 引用，并且要求**恰好 5 个键**（`image`、`opacity`、`blur`、`x`、`y`）。

所以品牌背景（一个普通 `/oem/background.webp` URL）**不能**塞进 `prefs.customBackground`——
`store.ts:102` 的 `sanitize()` 会在每次启动时把它静默丢掉，表现为「设置里显示有背景，重启就没了」。

正确做法：品牌背景走独立字段 `brandBackground`，不经过 `isCustomBackground` 校验；
`ThemeBackground.tsx` 先读品牌背景，没有再读用户背景。

### 锁定时的界面

`apps/web/src/pages/settings/SettingsSection.tsx` 的外观分区：

| 条件 | 表现 |
|---|---|
| `allowUserAccent === false` | 不渲染 `AccentControl` |
| `allowUserBackground === false` | 不渲染 `BackgroundControl` |
| 任一为 false | 分区顶部显示一句「本版本外观由 XX 统一配置」 |

**隐藏而不是灰显**：灰显会让用户反复点击、以为是 bug；一句话说明比禁用态更省支持成本。

## 5.3 手机端

### 现状的语义缺陷

`mobile/src/store/ui.ts:239`：

```ts
chatBackground: resolvePrivateImageUri(map[UI_KEYS.chatBackground] || null),
```

`|| null` 把「键不存在」和「用户清空了背景」压成同一个值。要区分「用户没表过态」必须新增标记键。

### 两个标记键（照搬现有双键模式）

`mobile/src/store/ui.ts:29-33` 已有成熟先例：

```ts
/** 用户是否手动改过「精简动效」。自动性能检测只能写 motionReduced，不能写这个标记 */
motionReducedUserSet: 'ui.motionReducedUserSet',
```

新增两个同构键：

| 键 | 含义 |
|---|---|
| `ui.accentUserSet` | 用户手动选过强调色 |
| `ui.chatBackgroundUserSet` | 用户手动设置**或清空**过背景 |

写入点：`setAccent`（`:350`）、`setChatBackground`（`:357`）在写值的同时写标记。

### 有效值计算

```ts
export function effectiveAccent(ui: UIState, oem: OemBrand): AccentName | string {
  if (!oem.allowUserAccent || !ui.accentUserSet) return oem.accent ?? DEFAULT_ACCENT
  return ui.accent
}
```

### 界面

`mobile/src/screens/AppearanceScreen.tsx`：

| 分区 | 行 | 锁定时的处理 |
|---|---|---|
| 明暗模式 | `:104-140` | 保留（`allowUser*` 不管明暗） |
| 强调色 | `:141-171` | `allowUserAccent === false` 时不渲染 |
| 自定义背景 | `:172-265` | `allowUserBackground === false` 时不渲染 |
| 显示比例 | `:266-287` | 保留 |

### 背景读取

`mobile/src/components/ConversationBackground.tsx:50` 的 `useUI()` 之后插一层合并：

```ts
const { chatBackground, chatBackgroundOpacity } = useUI()
const uri = ui.chatBackgroundUserSet || !OEM.backgroundModule
  ? chatBackground
  : Image.resolveAssetSource(OEM.backgroundModule)?.uri ?? chatBackground
```

不透明度与模糊始终取本机值（手机 10–50%、桌面 0–100%），品牌不能覆盖——这是本机观感问题，
见 [02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md) §2.2 的取舍说明。

## 5.4 锁定开关的传播路径

```text
brand.json (allowUserAccent / allowUserBackground)
   │
   ├─ 桌面：Vite define → __MONKEYAI_OEM__ → useEffectiveAppearance → SettingsSection
   └─ 手机：Babel inline → OEM → effectiveAccent → AppearanceScreen
```

**两端都不经过服务端。** 锁定是构建决策，服务端无权解锁——否则客户可以拿一个通用包，
再靠改服务器配置把锁定绕过去，这与「OEM 固化」的初衷矛盾。

技术支持联系方式不参与这条优先级链：它是纯构建期内容（02 §2.8），服务端无权覆盖，
也不受 `allowUser*` 影响。理由与锁定开关相同——联系方式是客户对外的服务承诺，
不应该被部署方的配置改掉。

## 5.5 服务端扩展（可选，后续）

当前 `GET /api/auth/v1/branding` 只提供三个字段（`packages/host-bridge/src/branding.ts:9-16`）。
若将来希望「同一套包、不同部署显示不同主色」，可扩展：

| 字段 | 类型 | 说明 |
|---|---|---|
| `accent_color` | `^#[0-9a-f]{6}$` | 可空；空表示未配置 |
| `background_url` | 受限路径，末尾为 `/api/auth/v1/branding/background` | 与 `logo_url` 同一套校验（`branding.ts:69`） |

这与本方案不冲突：OEM 值是「客户没配服务器时用什么」，服务端值是「部署方改主意时用什么」。
但要注意 `logo_url` 的既有约束——它必须指向**同一个公开端点前缀**，不接受任意 URL。
背景图放开任意地址等于让服务端能往渲染层注入任意来源的内容（`theme-background.ts:1` 明确禁止）。

> 冷知识：`data-accent` 的八档取值对应 `theme.css` 里八组 `--primary` 变量，CSS 选择器无法匹配
> 任意 hex——所以所有「任意颜色」的能力都必须走 `data-accent='custom'` + 内联 CSS 变量这条路。
> 这也是 Windows 7 兼容版要单独生成混色脚本（`scripts/win7-css-runtime.mjs`）的原因：
> 老 Chromium 不支持 `color-mix()`，必须把混色结果预计算成静态值。
