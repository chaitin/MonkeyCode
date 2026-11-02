# mobile/

> L2 | 父级: [guidelines.md](../guidelines.md)

手机远程控制端；开发和出包命令见 [README.md](README.md)。不运行本机 runtime、设备执行服务或 Electron。

## 模块边界

- `src/api/`、`src/lib/contract.ts`：REST 请求、边界解码与归一；不要用类型断言代替运行时校验。
- `src/acp/`、`src/session/`：连接、票据使用、会话通知和写操作；执行状态属于远端 runtime。
- `src/store/`、`src/types.ts`：客户端状态和 UI 视图；线协议类型优先 `import type` 复用 `@monkeyai/protocol`，不维护重复结构体。
- `src/screens/`、`src/components/`、`src/ui/`：RN 界面和平台差异；不要直接依赖 Web DOM 或桌面宿主。
- `android/`、`ios/`、`harmony/`：原生实现；鸿蒙自有 TurboModule、手动链接和 headerblur 副本不可被模板覆盖。

## 构建约束

独立 pnpm 10 锁文件与补丁；根 workspace 不收录 mobile。不得复制凭据、依赖、缓存或旧包。
Android Gradle 需要顶层 codegen 与 hermes-compiler，显式开发依赖不可作为“传递依赖重复”删除。
`scripts/build.mjs` 同步原生版本并调用 `scripts/rn.mjs`；上游
`scripts/build-ohos-mobile.mjs` 是正式手机 HAP 入口，固定 prod + release。
必须通过 RN 自身依赖定位 hermes-compiler；CLI 返回 0 不代表 bundle 成功。
构建检查 HBC 魔数，最终 HAP 再验证内嵌 HBC；hvigor 的重复 Metro bundler 明确禁用。
JS 版本、上报版本、清单版本来自上游桌面版本，versionCode 使用上游日期推导，不另立编码。
统一升版由根 scripts/version.mjs 同时更新手机 package.json、鸿蒙、Android 和 iOS 所有配置，
release:prepare 自动提交全部版本文件；不得要求先构建鸿蒙再打 Android/iOS 才能取得新版本。

鸿蒙模块 `entry` 只声明 phone；桌面 `electron` 声明 2in1/tablet，两者不交叠。
两端 minAPI 20 / targetAPI 26，统一 bundleName，英文 MonkeyAI、中文百智办公。
两端应用级 multiAppMode 也必须一致；保留桌面 multiInstance/maxCount=1 声明，仅在 2in1 生效。
官方 multiApp 先统一两端 pack.info，再签内层 HAP，原样替换回官方模板后签外层。
不得在 HAP 签名后再调用会重写 pack.info 的 multiApp，不得编辑已签 HAP 内容。

## 验证

手机独立运行 typecheck、Jest、ESLint；根打包测试验证版本、构建参数与合包约束。
真实 HAP 验收检查 module.json 的 buildMode/debug/API/version、内嵌 Hermes，
以及 `.app` 的两个 HAP 和 pack.info。没有签名与真机证据时，不宣称已完成安装或上架验收。

[PROTOCOL]: 变更时更新相关说明并检查父级 guidelines.md。
