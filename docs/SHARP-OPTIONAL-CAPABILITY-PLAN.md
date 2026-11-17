<!--
[INPUT]: 依赖桌面启动链、设计能力服务、媒体任务阶段、MCP 信封及现行打包配置。
[OUTPUT]: 定义 sharp 隔离加载、执行端状态、提交前检查、画布任务恢复和发行验收。
[POS]: docs 的实现技术方案与发行验收边界；保留现有业务与进程边界。
[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
-->

# sharp 可选图像能力技术方案

> 状态：代码已实现，审阅修复及相关测试、类型检查通过；旧 CPU 与安装包仍待实机验收。实施日期：2026-11-13。
> 第 2 节保留实施前基线；当前代码结构与验证边界见第 16 节。

保留 sharp 和现有像素算法。桌面主进程不加载 sharp；图片功能不可用时，启动、登录和普通文字对话继续工作。需要图片加工的操作返回明确原因。

架构保留两个图片执行端：桌面图像 worker，以及已有设计进程。一次隔离加载检测提供启动基线；之后两端各自维护可用状态。业务先区分新提交、恢复和复用，再检查当前步骤需要的图片能力。

本次只增加具体业务需要的边界。共享协议不加载原生模块；不新增通用可选依赖框架、插件注册中心、任务调度器或数据库。

## 1 目标与范围

必须满足以下结果：

1. sharp 加载失败不得阻断主窗口、登录和普通文字对话。
2. 设计进程完成注册前不加载 sharp；确认不兼容后仍提供非图片工具。
3. 新图片任务在上传素材、提交模型和改写业务产物前完成检查。
4. 已完成结果和有效缓存可复用；已有画布任务只恢复原任务，不重新 POST。
5. 错误在 UI、Agent 和宿主通路保留原因及已知的受理信息。
6. 兼容设备保留编码参数、像素算法和质量门槛。
7. 运行时可以降级；发行检查仍拒绝缺包和架构错误。

恢复范围必须明确：现有画布生成任务具有持久化记录，本次完善其后处理恢复。普通 Agent 媒体调用只补齐存活请求内的受理及产物信息，不承诺进程退出后的自动恢复，详见第 8.4 节。

本次不更换 Go、WASM 或其他图片库，不维护 x86-64-v1 原生发行物，不修改服务端、引擎或 Go runtime 的任务调度。不新增远程设计权限，不迁移全部设计像素算法到 RPC。

这次改造只解除可选图片依赖的阻塞。Electron、Go runtime 等必需组件仍须在目标设备验证，不能据此宣称所有旧设备都能运行。

## 2 实施前基线与故障来源（2026-11-12）

### 2.1 已确认的启动链

桌面主进程存在以下静态依赖：

```text
main/index.ts
  -> workspace-host.ts
    -> pptx-export.ts
      -> pptx-layout-validation.ts
        -> sharp
```

[pptx-export.ts](../apps/desktop/src/main/pptx-export.ts) 的 `checkExportedPptx()` 已捕获校验执行异常。但是，模块求值时的 sharp 加载错误发生在该函数执行之前。

设计进程存在另一条独立的启动链：

```text
design-provider/index.ts
  -> capability.ts
    -> canvas/service.ts -> sharp
    -> media/media-service.ts -> sharp
```

[design-provider.ts](../apps/desktop/src/main/design-provider.ts) 随应用启动子进程。子进程异常退出后按退避和冷却策略重启。确定性的 CPU 不兼容目前会重复触发启动失败。

[browser-preview.ts](../apps/desktop/src/main/browser-preview.ts) 也导入 sharp。其上游 `html-preview-host.ts` 已使用动态导入，仅在选择独立浏览器截图通道时加载。

### 2.2 原生依赖基线

两个应用声明 `sharp ^0.35.4`，本地安装版本为 0.35.4。该版本的 Linux x64 预编译加载器检查 `_isUsingX64V2()`，不满足时记录 `Unsupported CPU` 和 `Prebuilt binaries for Linux x64 require v2 microarchitecture`。

该检查发生在加载依赖时。现有证据足以定位启动依赖问题，尚不能把用户描述的“装不上”直接认定为包管理器安装阶段失败。验收须分别记录安装、首次启动和功能调用三个阶段。

不按 CPU 型号名称维护黑名单。适配层只识别锁定版本的明确不兼容结果；模块缺失、ABI 错误、进程退出和超时使用不同原因。

### 2.3 直接调用清单

运行时代码共有 14 个文件直接导入 sharp。

| 所属进程 | 文件 | 职责 |
|---|---|---|
| 桌面 | `main/pptx-layout-validation.ts` | PPT 原稿与产物截图归一化、保存对照图 |
| 桌面 | `main/browser-preview.ts` | 截图尺寸、空白、透明度检查及 JPEG 编码 |
| 设计 | `canvas/service.ts` | 图片导入、GIF、缩略图、合成预览及尺寸读取 |
| 设计 | `canvas/markup-view.ts` | 文字、画笔、图形与遮罩合成 |
| 设计 | `media/chroma-key.ts` | 色键和透明像素分析 |
| 设计 | `media/cutout.ts` | 图片归一化、尺寸读取、去背景与 Alpha 合成 |
| 设计 | `media/cutout-refinement.ts` | 抠图边缘精修 |
| 设计 | `media/crop.ts` | 裁剪、切片和路径遮罩 |
| 设计 | `media/erase.ts` | 擦除选区及修复结果合成 |
| 设计 | `media/layer-bounds.ts` | 图层透明边界计算 |
| 设计 | `media/layer-mask.ts` | 图层蒙版、主体提取与背景准备 |
| 设计 | `media/layer-plan.ts` | 识别前缩图 |
| 设计 | `media/media-service.ts` | 图片修复尺寸对齐、白底去除 |
| 设计 | `media/vectorize.ts` | 矢量化前图片归一化 |

`vectorize.ts` 还静态导入原生模块 `@neplex/vectorizer`。本次将其改为功能内加载，并单独返回矢量化不可用错误；不据此断言它也要求 x86-64-v2。

`scripts/brand.mjs` 和 `mobile/scripts/generate-model-icons.mjs` 属于资源生成脚本，不参与安装后的启动。测试文件的 sharp 导入也不纳入生产加载入口计数。

### 2.4 影响降级正确性的现有行为

| 位置 | 当前行为 | 需要守住的边界 |
|---|---|---|
| `MediaService.runAndSave()` | 模型生成并保存后才调用 `imageDimensions()` | 新生图也必须提前检查 sharp |
| `CanvasGenerationService.generate()` | 执行前写入 `submitting` 记录 | 检查应早于新增任务记录和旧记录归档 |
| `ui.ts` 的 `canvas_generate_media` | 图片请求在进入任务协调器前触发 AI 标题生成 | 准入必须早于标题模型调用 |
| `DesignCanvasService.markedView()` | 合成异常后返回 `undefined` | 不得将能力错误变成未标注原图回退 |
| `vectorize.ts` 等图片函数 | 宽泛捕获后改报输入错误或返回原图 | 能力不可用错误必须向上传递 |
| `callCapability()` 与设计端 `renderHtml()` | MCP 错误只提取文本 | 两个接收边界都要保留结构化错误 |
| `CapabilityManifest` | 工具、白名单和预加载列表相互约束 | 不能只删除 tools/list 中的工具 |
| `saveSlideDeck()` | 独立保存已有 PPTX | 不增加图像校验依赖 |
| 普通 Agent 媒体工具 | 直接调用 MediaService，没有画布 SavedTask | 不把画布恢复保证扩写成所有 Agent 任务可恢复 |

源码入口：[媒体服务](../apps/design-provider/src/media/media-service.ts)、[任务协调器](../apps/design-provider/src/canvas/generation.ts)、[画布服务](../apps/design-provider/src/canvas/service.ts)、[MCP 客户端](../apps/web/src/services/capabilities/index.ts)、[文件另存](../apps/desktop/src/main/file-save.ts)。

## 3 功能降级规则

| 功能 | sharp 不可用时的行为 |
|---|---|
| 启动、登录、普通文字对话、历史读取 | 保持原有流程 |
| 已有画布、图片、文字和 HTML 展示 | 保留；读取已有文件不强制重新编码 |
| 文字与 HTML 节点编辑、位置与层级调整 | 不经图片加工的分支继续执行 |
| 图片导入、空白位图创建、图片尺寸读取 | 在依赖检查处返回不可用 |
| 生图、图片编辑、超分、修复 | 新任务在提交前拒绝；已有画布生成任务按第 8 节恢复 |
| 抠图、分层、裁剪、切图、标注合成、GIF | 在操作开始前拒绝，保留原图和原节点 |
| 原图附件 | 现有无需加工的读取路径可用 |
| 带标注或遮罩的图片附件 | 无可验证缓存时拒绝；不得悄悄发送原图 |
| 文生视频、音视频原文件操作 | 不因 sharp 状态统一关闭；需要图片转码的分支单独检查 |
| 普通桌面 HTML 截图 | 保留现有 Electron 通道；后续若需要合成缩略图，另按该步骤检查 |
| 独立浏览器截图备用通道 | 图片检查或编码不可用时明确失败，不静默切换用户选定通道 |
| PPTX 生成、已有文件预览和下载 | 不因图片校验不可用而统一关闭；沿用各入口现有规则 |
| PPT 排版校验 | 返回 `unavailable` 和兼容性原因，不记为通过 |
| 矢量化 | 同时要求 sharp 与 vectorizer；两种失败分别报告 |

已有生成图片的原文件、已完成的任务写回和匹配当前标注版本的缓存可以继续使用。不得为满足功能按钮状态而删除有效缓存或重新生成已有产物。

## 4 进程边界与加载流程

### 4.1 依赖方向

```mermaid
flowchart TD
    Main[桌面主进程 无 sharp] -->|启动 探测 有界图片请求| Worker[桌面图像 worker]
    Worker --> SharpA[sharp]
    Main -->|一次加载检测结论| Design[已有设计进程]
    Design --> Gate[本地图片入口]
    Gate --> SharpB[sharp]
    Worker -->|桌面操作结果| Main
    Design -->|设计功能状态与结果| Runtime[既有 ACP 与 MCP]
    Runtime --> Client[界面与 Agent]
```

主进程保留窗口、Office 预览、截图、文件授权与写入职责。图像 worker 只接收已授权、已读取的字节，不接收任意路径、URL 或脚本。

设计进程保留现有连续像素计算。两端共享纯数据契约，不共享可变健康状态，不相互调用对方的图片业务。

### 4.2 一次加载检测

宿主后台启动图像 worker，执行 `probe`：导入随包 sharp，完成固定小图 PNG 编码和解码。窗口和 runtime 不等待该工作。宿主将这一轮结果记为 `SharpPreflight`。

保留这次检测，是为了先在单用途进程中承接加载时的致命退出，避免设计服务第一次读取图片状态就被结束。该 worker 随后承接桌面图片工作，不另建探测专用进程。

```ts
type SharpPreflight =
  | { state: 'passed' }
  | {
      state: 'failed'
      reason: 'unsupported_cpu' | 'unsupported_platform'
        | 'load_failed' | 'probe_failed'
    }
```

该结论表示本次应用启动时的加载基线，不表示桌面 worker 当前是否健康。宿主只保存一份结束结果；应用重启后重做，不写账号配置或画布文件。

设计进程的 init 接收已结束的结论，或接收“结果待定”并等待一次专门消息。宿主必须结束所有等待者：同步 fork 失败、超时、异常退出均形成失败结果。消息只投递给当前设计进程实例。

初次检测失败时，两端保守禁用图片加工。明确 CPU 错误使用 `unsupported_cpu`；超时和异常退出只能使用 `probe_failed`。首期不实现应用运行期间重做这次公共检测；临时检测失败提示重启应用。

检测通过后，桌面业务超时、worker 崩溃、空闲回收都不得改写 `SharpPreflight`，也不得广播为设计图片不可用。这条规则切断后续故障传播。

旧宿主未提供新契约时，不无限等待。混装不属于受支持的发行方式，设计图片调用返回有界的检测失败，非图片工具仍注册。新界面连接旧服务时，缺少 features 只表示未知，继续由旧执行端判定调用。

### 4.3 设计进程的本地加载入口

新增 `media/image-processing.ts`，只暴露本地所需的三个方法：

```ts
interface ImageProcessing {
  snapshot(): ImageProcessingStatus
  check(): Promise<ImageProcessingStatus>
  require(): Promise<typeof import('sharp').default>
}
```

`snapshot()` 不加载依赖。`check()` 与 `require()` 合并同一进程中的首次检测；等待加载基线通过后，验证本地导入和小图读写。前者返回状态，后者在失败时抛出类型化错误。

12 个消费文件改为操作内获取 sharp。纯类型引用使用 `import type`；构造服务、注册工具、恢复会话和读取画布不调用 `require()`。首次打开图片功能区时的能力查询，或实际图片操作，才触发本地检测。

确定的加载失败在当前设计进程缓存。普通坏图、资源限制、取消不污染该缓存。新进程重新检测；宿主基线通过不能清除本地加载失败。

`vectorizer` 也改为矢量化操作内加载，并返回独立错误。包括枚举在内的运行时值都不能残留顶层原生导入。首期只做局部失败缓存，不为第二种依赖建立注册框架。

### 4.4 隔离保证的范围

桌面主进程不执行 sharp，因此其原生崩溃由 worker 边界承接。设计进程已有隔离，本次保证已识别的不兼容和可捕获的加载错误不会让整个设计服务退出。

PNG 检测不证明所有解码器和输入都安全。设计进程在后续原生操作中发生致命崩溃时，服务仍可能短暂离线，沿用现有监督恢复；不自动重放业务。首期不承诺所有设计原生故障都能维持 MCP 无中断，也不把全部算法迁入新进程。

## 5 执行端状态与错误契约

### 5.1 两端独立发布状态

```ts
type ImageUnavailableReason =
  | 'unsupported_cpu' | 'unsupported_platform'
  | 'load_failed' | 'probe_failed' | 'runtime_failed'

type ImageProcessingStatus = {
  executor: 'desktop_image' | 'design_image'
  instanceId: string
  revision: number
} & (
  | { state: 'unknown' | 'checking' | 'available' }
  | { state: 'unavailable'; reason: ImageUnavailableReason }
)
```

桌面状态由主进程控制器发布；设计状态由 DesignCapability 发布。`instanceId` 标识发布者生命周期，`revision` 只在同一实例递增。桌面 worker 重建另用内部 generation 区分请求，不需要重建设计状态。

| 事件 | 桌面状态 | 设计状态 |
|---|---|---|
| 初始检测明确 CPU 不支持 | unavailable / unsupported_cpu | unavailable / unsupported_cpu，禁止本地加载 |
| 初始检测未能完成 | unavailable / probe_failed | unavailable / probe_failed，保留非图片服务 |
| 基线通过，设计尚未本地检测 | available | unknown |
| 设计本地导入失败 | 保持原状态 | unavailable / load_failed |
| 桌面 worker 运行中崩溃 | unavailable / runtime_failed | 保持原状态 |
| 单张图片损坏、超限或取消 | 保持原状态 | 保持原状态 |
| 桌面 worker 正常空闲退出 | 保留已验证状态 | 保持原状态 |

这里的 available 表示最近一次加载和小图验证通过。工作执行前仍检查进程存活和本地加载结果，不把状态快照当成永久许可。

### 5.2 业务错误

```ts
interface ImageCapabilityFailure {
  schemaVersion: 1
  error: 'image_processing_unavailable' | 'image_vectorization_unavailable'
  executor: 'desktop_image' | 'design_image'
  reason: ImageUnavailableReason
  retryable: false
  submitted?: boolean
  task_id?: string
  source_path?: string
}
```

`retryable: false` 禁止自动重发业务，不表示每一种组件故障永久不可恢复。CPU 不兼容应调整执行环境；加载及初次检测失败提示检查诊断和重启。桌面 worker 运行故障可在用户再次主动操作时新建进程，不复用失败的业务请求。

`submitted` 只描述当前调用对应的图片生成任务。确认没有发出生成 POST 时为 false；已取得受理 ID 时为 true；POST 已发出但结果未知时省略。没有生成步骤的 PPT 校验和截图不附带该字段。

信封不携带密钥、堆栈、原始加载文本或绝对路径。`source_path` 仅指当前授权工作区内的原始产物。分类 sharp 英文错误只发生在首次探测适配层，业务与前端使用稳定枚举。

状态、错误码及严格的信封校验放在 `packages/protocol`。加载器留在具体执行端，不新增 `capability-kit/optional-dependency.ts`。

## 6 桌面图像 worker

### 6.1 只提供三个业务操作

```ts
type ImageJob =
  | { type: 'probe' }
  | { type: 'preparePptxImages'; source: Uint8Array; rendered: Uint8Array }
  | { type: 'prepareBrowserPreview'; png: Uint8Array; width: number; height: number }

type ImageWorkerRequest = {
  version: 1
  generation: number
  requestId: string
  timeoutMs: number
  job: ImageJob
}
```

请求及响应协议留在桌面模块内部。响应回传 version、generation、requestId 和判别字段 ok；成功数据按 job 类型区分，失败区分组件错误、输入错误及资源错误。两端都校验结构、标识、字节长度和数值范围。

PPT 返回两个 960×540×3 的 RGB 位图，以及报告需要的源图 PNG。保留原有白底、移除 Alpha、blur(1)、缩放和源图编码顺序。`visualDifference()` 与文字布局判断继续使用原来的纯逻辑。

浏览器返回 MIME 与编码字节。透明图片返回 PNG，不透明图片保留 JPEG 质量 95；空白判断复用 `preview-image.ts`。鸿蒙现有 JPEG 禁用与 PNG 回退规则继续生效。

使用现有 `?modulePath` 机制和平台注入路径。Linux 的图片 worker 与设计进程均由 child_process.fork 指定随包 Node 启动，避开 Electron 的系统 GLib；其他平台使用 utilityProcess.fork。Node 引导将 IPC 适配为 parentPort。两类入口不导入 Electron，RunAsNode 保持关闭。

Linux IPC 使用 JSON 和 Base64 字节编码，保留 Buffer、Uint8Array 与 undefined。Electron 与官方 Node 的 V8 版本不同，禁止使用依赖 V8 序列化版本的 advanced IPC。Base64 仅在实际发送时生成，队列预算仍按原始图片字节计算。宿主断连后先触发清理，最多等待 3 秒即退出；不依赖已退出的宿主强制回收。

### 6.2 有界执行

一个 worker、一个运行任务和一个有界等待队列足够；不引入进程池、优先级或持久队列。

等待探测的请求也持有图片字节，进入等待前须占用数量和字节预算。探测等待者与已排队任务共享预算；取消、超时或失败均释放占用。健康 worker 直接接收一个运行任务，其余请求按等待限额入队。

| 项目 | 首版规则 |
|---|---|
| 初次检测 | 10 秒总预算，包含启动与 PNG 验证 |
| 单次图片工作 | 最长 30 秒，且不超过上游剩余预算 |
| 并发与排队 | 运行 1 项，等待最多 4 项 |
| 请求与响应 | 分别最多 64 MiB；两张输入合计计数 |
| 排队内存 | 待发送编码字节合计最多 128 MiB，不另存重复副本 |
| 解码像素 | 单图最多 100,000,000 像素；调用方已有更小限制时从严 |
| 空闲回收 | 无运行及等待任务持续 30 秒后退出 |
| 应用退出 | 3 秒宽限后强制结束；停止接收新任务 |

这些数值是待设备验收的首版配置。实现集中定义常量；新限制导致的拒绝使用资源错误，不能假称 CPU 不兼容，也不能静默缩图。PPT 两张输入顺序解码；峰值测量须包含 IPC 拷贝和 libvips 缓存。

### 6.3 把请求期限与进程故障分开

| 事件 | 处理 |
|---|---|
| 队列已满、排队预算耗尽 | 只拒绝该请求；worker 与其他请求继续运行 |
| 等待请求取消 | 移除队列项并释放字节预算 |
| 运行请求取消或上游期限先到 | 回执一次；无法及时停止原生工作时结束 worker，按受控取消回收 |
| worker 自身执行超时或异常退出 | 标记桌面 runtime_failed；运行与等待请求均明确失败，不自动重放 |
| 受控退出后仍有未执行请求 | 可创建新 worker 执行这些请求；已取消请求绝不恢复 |
| 用户再次主动发起桌面操作 | 可新建 worker 并验证；单次业务调用不自动重复创建 |
| 迟到响应 | 按 generation 和 requestId 丢弃，不写文件、不再次完成 Promise |

PPT 批量校验在组件级失败后结束本轮图片工作，不能通过下一页继续拉起崩溃进程。正常坏图仍按原有逐页错误规则执行。

初次检测结果保持不变。后续 worker 重新加载失败，只更新桌面状态。设计进程若仍能工作，继续工作。

## 7 按任务阶段检查能力

### 7.1 由业务服务决定阶段

UI 负责展示，不独立判断“这是新任务还是恢复”。CanvasGenerationService 先在现有同节点互斥范围内读取旧记录，验证请求和目标，再进入相应分支。

| 当前阶段 | 是否要求 sharp | 允许的动作 |
|---|---|---|
| 已有完整 operation 或已完成结果 | 否 | 版本校验、幂等写回与结果复用 |
| 已有远端 task，尚无原始产物 | 否 | 查询原 ID、下载、保存原始字节 |
| 已有原始产物，等待后处理 | 到后处理时才要求 | 验证已保存文件，然后读尺寸或导入画布 |
| 准备提交新图片任务 | 是 | 检查通过后，才归档旧记录、记录 submitting、上传和提交 |
| 只有原图或当前版本有效缓存 | 否 | 复用已有结果，不重新加工 |
| 必须重新合成、裁剪或转码 | 是 | 检查通过后执行该步骤 |

`generate()` 和 `resume()` 复用相同的阶段选择。保留既有请求匹配、目标锁定、版本冲突和未知结果规则，不能把恢复分支重新解释成新提交。

### 7.2 新任务的副作用顺序

身份与作用域、参数、目标校验 → 图片能力检查 → 保存新任务记录 → 上传和提交 → 保存受理 ID → 后续结果与画布写回。

从 UI 移除图片 `generateTitle()` 的提前调用。图片标题改由协调器在新任务受理且 ID 持久化后触发，复用已有标题回调；恢复和结果复用不再触发图片标题请求。标题失败不影响已受理的图片任务，视频现有规则不变。

MediaService 的新提交分支仍执行相同检查，覆盖没有经过画布协调器的 Agent 调用。`options.resume` 分支只查询原任务，不受“新提交检查”拦截；进入本地后处理时再调用 `require()`。

底层像素函数也通过唯一入口获取 sharp。两层检查共享同一个加载 Promise 与失败缓存，不维护两套能力规则。

### 7.3 避免错误回退

`markedView()` 先确认缓存与标注指纹；缓存有效时直接复用，需要重新合成时才检查能力。能力错误不得被 catch 转成 undefined 并改发原图。

抠图精修、矢量化、图片导入和合成预览必须让类型化能力错误穿透。真实坏图仍使用现有输入错误。不要把所有异常统一改成能力不可用。

复合操作按实际分支检查。纯音频导入、文生视频和原文件读取不能被一个全局图片开关关闭。多阶段分层与修复在首次图片副作用前检查；本方案不把其已有写回流程扩成跨步骤事务。

## 8 原始产物与恢复边界

### 8.1 在现有任务接口增加一个保存回调

保留已有 `resume` 与 `accepted`，仅为任务化生图、编辑增加原始产物检查点：

```ts
interface ImageArtifactCheckpoint {
  sourcePath: string
  mimeType: string
  bytes: number
  sha256: string
}

interface MediaTaskOptions {
  resume?: MediaTaskReference
  accepted?(task: MediaTaskReference): Promise<void>
  artifact?: ImageArtifactCheckpoint
  artifactSaved?(artifact: ImageArtifactCheckpoint): Promise<void>
}
```

这是进程内接口，不接受 Agent 或 renderer 直接传来的可信检查点。artifact 只能与既有 task 一起使用。内部复用时校验会话和原任务身份、安全路径、普通文件属性、格式头、现有文件字节上限与摘要；这些校验不调用 sharp。

视频继续使用现有字段；图片字段不改变其行为。第一期不抽出跨媒体任务框架。

### 8.2 明确保存顺序

生图与图片编辑的返回链路调整为：

```text
已有检查点有效 → 复用原文件
否则 → 提交新任务或查询原任务 → 下载原始图片
     → 保存原始文件及现有媒体记录
     → await artifactSaved(checkpoint)
     → 检查本地图片能力
     → 读取尺寸与既有后处理
     → 准备 operation → 幂等写回
```

新提交在进入这条链路前已经完成准入。需要 transform 的流程先保留原始产物，变换结果另存，不能覆盖恢复来源。第一期优先落地现有画布生图、编辑所使用的无 transform 路径，不改变其他图片算法。

已有有效检查点时，后处理不重新请求远端模型凭据。只有需要查询旧任务时，才用现有 resumeModel 规则取得新凭据并核对原网关；不能把旧任务 ID 发给新的网关。

文件和检查点关联保存成功前，不能进入 sharp 后处理。原始文件仍保存于现有媒体目录；不创建新数据库或通用任务日志。

能力在模型提交后失效时，保留已下载文件、原任务 ID 和阻塞原因。记录结果上下文的时间必须早于调用持久化回调；回调失败也不能误报“未提交”。

### 8.3 画布任务复用现有 SavedTask

SavedTask 增加可选 `generatedArtifact`，其内容为 ImageArtifactCheckpoint；再增加可选 `blocked`，只记录 postprocess 阶段和规范化能力原因。保留 schemaVersion 1 和现有任务状态，阻塞任务可以仍为 failed。

仅本地能力错误设置 blocked。后处理成功时清除该字段；后续出现输入错误或版本冲突时，投影以当前错误为准，不能保留过期的能力提示。

协调器通过 `artifactSaved` 原子写入检查点。恢复先用完整 operation，再用有效原文件，最后才 GET 原任务。缺失文件可从原任务重新下载；摘要不符应报产物变更，不覆盖用户文件。查询、下载和后处理均不得重新 POST。

列表投影显示“生成已完成，本地图片处理不可用”，并提供已有原文件入口。能力恢复后，从原文件继续后处理；目标版本和锁定校验照常执行。旧记录没有检查点时，按既有 task ID 恢复。

原子写单个文件不是跨文件事务。如果进程恰好在产物落盘后、检查点写入前退出，可能留下未关联文件；恢复允许重新 GET 并保存一份，不保证磁盘恰好一次写入。这不会重复生成或付费。本期不为这个短窗口增加事务日志、自动清理或通用去重系统。

### 8.4 普通 Agent 入口的明确承诺

`media_generate_image`、`media_generate_user_prompt` 和 `media_edit_image` 没有画布 SavedTask。它们在当前请求内安装相同的 accepted 与 artifactSaved 回调，收集受理 ID 和原始产物位置。

新提交前能力不可用：返回 submitted=false。已受理后发生可捕获的能力错误：返回 submitted=true、task_id，以及已保存时的 source_path。POST 结果未知时省略 submitted；不能依据 workStarted 布尔值猜测受理状态。

请求存活期间取得的信息不能因后处理失败丢失。成功结果也可附带已知 task_id。其他错误保留原错误类别，通过现有媒体错误转换携带已知受理上下文，不改造成 CPU 错误。

Agent 进程退出后的跨请求任务发现与恢复仍是现有能力缺口。本期不新增持久任务目录、恢复工具或后台轮询，也不声称该缺口已解决。连接中断不得因本次错误分类新增业务重试；这项边界需写入验收。

将来确有普通 Agent 持久恢复需求，可给相同回调增加记录实现。无需改动图片依赖入口或桌面 worker；具体记录模型届时按产品需求设计。

## 9 状态查询与端到端错误传递

### 9.1 复用既有能力通路

新增 UI 查询 `design_features`。它调用本地 check 并返回 `{ features: { imageProcessing } }`；不会提交模型或修改画布。同时更新 DESIGN_UI_TOOLS、UI_TOOLS 和协议校验。

`CanvasGetResponse` 与 `media_get_image_model` 可附带当前 features 快照；这些只读调用本身不等待检测。图片功能区使用独立查询获得检测结果。远端模型配置与本地图片状态保持分离。

新增 `notifications/monkeyai/design/features`。界面先订阅再查询，用连接代次、instanceId 与 revision 排除迟到结果；设备或账号切换后清空旧快照并重新查询。

设计能力整体保持 ready。图片子功能失败不复用表示依赖服务离线的 CapabilityStatus.degraded。Agent 原有工具、schema、白名单和预加载关系不删除；不改 Go 能力注册协议。

### 9.2 所有经过的边界都保留信封

| 边界 | 需要完成的转换 |
|---|---|
| 设计 UI 工具出口 | 类型化能力错误 → structuredResult(failure)，isError=true |
| 设计 Agent 工具出口 | 同一错误 → agentResult(failure)，isError=true |
| 桌面 render_html 出口 | 捕获 worker 能力错误，显式返回 structuredResult(failure) |
| 设计 renderHtml 接收端 | 校验并解包信封，重建类型化错误；不能只 new Error(text) |
| Web callCapability 接收端 | 校验新信封，保留 code 和详情；其他服务沿用文本回退 |
| PPT 结果出口 | SlideDeckValidation.status=unavailable，问题项保留稳定 code 和原因 |

UI 的 structuredContent.result 与文本 JSON 一致；Agent 的 structuredContent 与文本 JSON 一致。共用纯信封校验，不能把任意 JSON 文本当成可信错误结构。

类型化能力错误不能触发 MCP 重连或自动业务重试。原有连接失效恢复规则保留，不扩大重试范围。浏览器路径必须测试“worker → render_html → 设计服务 → UI 或 Agent”的整条链，而非只测 Web 解包。

## 10 界面与宿主行为

设计区域显示一处内联状态，受影响按钮保留名称和可访问说明。checking 显示检测中；缺少 features 的旧服务显示未知，不提前判定硬件不兼容。启动不弹强制警告。

CPU 不兼容提示“此设备的处理器不支持该图片功能”，允许查看技术详情；不提示重启即可修复。加载失败提示查看诊断，仅确认组件缺失或损坏时建议修复安装。探测失败提示重启后检测。

已有产物、恢复任务和有效缓存的入口不能随“新图片操作”按钮一起禁用。界面无法判断某项缓存是否有效时，让服务按第 7 节判定，不在前端复制缓存规则。

状态属于实际执行端。本机 PPT 使用 desktop_image；设计功能使用目标设计进程的 design_image。保持现有远程设计访问限制，不根据本机 CPU 判断远端图片能力。

capabilities 只分发当前 MCP 客户端的通知。图片状态订阅在重连后重新查询，并按查询代次、实例与 revision 排除迟到结果；同一设计实例重连仍可恢复。

PPT 生成、校验、预览和下载分开。检查图片能力应早于仅供校验的 Office 渲染；校验不可用不记为通过，也不改报模型生成失败。`saveSlideDeck()` 下载已有文件不依赖 sharp。现有摘要校验、saveDialog 和保存门禁继续适用。

独立浏览器通道在启动浏览器前检查桌面图片能力。默认 Electron 截图不新增 sharp 依赖；后续需要图片合成时，单独报告该步骤不可用，不关闭整个截图功能。

## 11 文件改动边界

以下为本期改动边界。画布服务另拆出图片、音视频和预览协作者，共用原存储与上下文，保留上层接口。

| 位置 | 职责 |
|---|---|
| packages/protocol/src/image-processing.ts、errors.ts、index.ts | 状态、错误码与纯信封校验 |
| packages/protocol/src/design-canvas.ts | features 查询、通知与任务阻塞投影 |
| apps/desktop/src/image-worker/ | 私有协议、入口、两个图片操作；controller 负责一次检测、桌面状态和有界队列 |
| apps/desktop/src/main/image-worker.ts | Electron 装配、平台路径和应用退出回收 |
| desktop 平台接口与 install-modern.ts | 注入可选 worker 路径，隔离 Win7 |
| desktop main/index.ts、design-provider.ts | 后台检测和一次结论交付；不转发桌面运行健康状态 |
| desktop main/pptx-layout-validation.ts、browser-preview.ts | 图片工作移入 worker，保留原像素参数 |
| desktop main/pptx-export.ts、capabilities/render.ts | 校验提前检查，宿主错误信封 |
| design-provider media/image-processing.ts | 本地加载、首次验证与状态缓存 |
| design-provider 现有 12 个 sharp 消费文件、vectorize.ts | 操作内加载、能力错误穿透 |
| design-provider media/types.ts、media-service.ts、tools.ts | 阶段检查、产物回调与请求内受理上下文 |
| design-provider canvas/generation.ts、ui.ts | 分支决策、检查点、阻塞投影和标题时机 |
| design-provider index.ts、capability.ts、canvas/tools.ts | 一次结论接收、查询通知、渲染错误解包 |
| web services/capabilities、services/design 与现有画布状态层 | 结构化错误、功能快照与界面提示 |
| 现有 i18n、host-bridge 和构建检查 | 文案、PPT 可选原因字段、打包加载边界 |

不新增工作区包，不修改 capability-kit 的依赖加载机制，不把普通媒体任务改成统一调度平台。新职责放入小文件；涉及现有超长文件时只拆出本次职责，不借机扩大重构。

## 12 可扩展性与约束

扩展只沿现有边界发生：

- 新设计图片操作：调用本地 require，声明新提交与后处理的检查位置，补测试。
- 新桌面图片工作：增加一个业务级 job、结果类型和资源预算；不暴露任意 sharp 方法。
- 新图片依赖：先在使用处独立加载。出现实际重复的生命周期需求，再决定是否提取公共实现。
- 普通 Agent 持久恢复：复用受理和产物回调，另行定义记录及查询功能，不改变像素算法接口。

不提前设计多后端选择、CPU 型号黑名单、全局功能注册表、热插件、进程池或跨进程像素对象。明确错误类型和进程内小接口已能支撑当前扩展。

不把一次 PNG 探测当成全部格式兼容证明。不混淆原任务恢复与付费请求重试。不为了“原子性”引入覆盖全部文件和网络请求的事务系统。

## 13 分发与平台验证

worker 和设计进程必须解析到同一发行包预期的 sharp 版本及 native 包。系统 Node、开发目录的依赖和测试桩均不能替代安装包中的验证。

实际构建产物须满足：

1. main 及其启动依赖不加载 sharp；worker 入口通过 modulePath 定位。
2. 设计入口求值不加载 sharp 或 vectorizer；仅受控调用后加载。
3. 原生库按现有 ASAR 解包规则分发；纯辅助模块不反向导入 main/index。
4. 兼容机器上的 CI 缺包必须失败，不能只以窗口可启动判定通过。

Win7 保留现有不支持功能的适配，新增路径是可选平台字段，现代入口不进入兼容包。鸿蒙验证 utilityProcess、传输和退出，并保留 JPEG 例外。

日志沿用现有归集方式，记录组件、阶段、请求 ID、版本、平台、原因、耗时和退出结果。原始加载错误仅进入受控诊断，不记录图片内容、HTML、绝对素材路径或凭据。不新增遥测。

## 14 实施顺序与验收

先使每一阶段具有可单独验证的行为，再交付完整体验。

| 阶段 | 交付范围 | 完成条件 |
|---|---|---|
| 1 加载与进程边界 | 纯契约、worker、main 两处迁移、设计延迟加载 | 不兼容时启动与非图片服务正常 |
| 2 业务阶段与产物 | 新提交检查、标题时机、画布检查点、Agent 上下文 | 无误提交、旧任务可恢复、受理信息不丢失 |
| 3 错误与界面 | 宿主链路、MCP、状态与按钮 | 原因一致，允许恢复和已有产物入口 |
| 4 分发验证 | 构建图、故障注入、平台与真实 CPU | 真实安装包分别通过安装、启动、功能验收 |

| 编号 | 场景 | 必须观察到的结果 |
|---|---|---|
| A01 | 明确 CPU 不兼容 | 窗口和 runtime 就绪；设计非图片工具在线 |
| A02 | 缺包、ABI 错误 | load_failed；运行时降级，发行检查失败 |
| A03 | 首次 probe 退出、超时或 fork 同步抛错 | 等待者有界结束；无未处理拒绝或循环启动 |
| A04 | probe 通过后桌面 worker 崩溃 | 桌面请求失败，设计图片仍可执行 |
| A05 | 设计本地导入失败 | 设计图片禁用，桌面图片状态不变 |
| A06 | 等待请求超时或队列满 | 只影响该请求，不杀健康 worker |
| A07 | 运行取消、上游截止与原生执行超时 | 正确区分受控退出和组件故障；迟到结果不写回 |
| A08 | 并发首次调用与 worker 空闲重建 | 每进程合并加载；有界排队；代次隔离 |
| A09 | 不兼容时新图片任务 | 无素材上传、图片 POST、标题调用或新 submitting |
| A10 | 不兼容时恢复既有 task | 只 GET 原 ID，允许保存原文件，不重复 POST |
| A11 | 已完成 operation 与有效缓存 | 不要求 sharp；版本、目标与锁定校验仍生效 |
| A12 | 原文件保存后尺寸读取失败 | SavedTask 已关联产物；显示后处理阻塞并可访问原文件 |
| A13 | 文件保存与检查点写入间退出 | 保留已受理 ID；允许重复下载，不允许重复生成 |
| A14 | 原文件被替换、删除或路径非法 | 校验生效，不覆盖用户文件或读取工作区外文件 |
| A15 | Agent 已受理后发生可捕获能力错误 | submitted=true，保留已知 task_id 与 source_path |
| A16 | Agent POST 结果未知或进程断开 | 不误报 submitted=false，不新增自动业务重试或宣称持久恢复 |
| A17 | 标注合成不可用 | 无有效缓存时不改发原图；能力错误不被宽泛 catch 吞掉 |
| A18 | 坏图、超限、音视频非图片分支 | 原输入错误与非图片行为保留，不污染图片能力状态 |
| A19 | render_html 完整错误链路 | code、reason、executor 从 worker 传至 UI 与 Agent |
| A20 | PPT 校验不可用 | unavailable，不记通过；独立保存已有 PPTX 成功 |
| A21 | 断线、账号及设备切换 | 新查询覆盖当前实例；旧通知不能污染新状态 |
| A22 | 编码与像素回归 | JPEG 采样、透明度、中文标注、GIF、PPT 位图及鸿蒙例外不变 |
| A23 | Linux、Windows、macOS、Win7、鸿蒙发行物 | 入口、平台注入、原生包和已有平台边界符合约束 |
| A24 | Phenom 或等价受限执行环境的完整安装包 | 分别记录安装、首次启动、降级功能；不只模拟错误文本 |

单元测试注入加载函数、退出消息和时钟；复用现有图片 fixture，不修改期望图迁就迁移。进程和包内容测试使用真实入口。检查至少覆盖相关 typecheck、设计与桌面测试、pnpm check:layers、pnpm test:win7-source 和新增打包隔离测试。

预算须用旧设备和最大业务尺寸校验。构建使用隔离输出目录或工作树，避免覆盖正在使用的产物。真实目标设备验收不能用开发环境窗口启动代替。

## 15 发布与文档回环

新增持久化字段可选；新代码读取旧记录。回滚版本须验证能忽略新增字段，否则发布前明确任务恢复限制。图片能力状态与一次加载检测结果不持久化。

发布记录包含应用和 sharp 版本、平台、CPU 特性，以及安装、启动和具体功能结果。回滚使用完整上一发行包，不绕过 CPU 检查或忽略缺失依赖。

实现时检查 L3、所在目录 L2 和项目 L1。新增 image-worker 目录创建模块地图；进程职责、协议和任务字段变化同步现有架构文档。代码实现和本机测试不能替代旧 CPU、安装器与各目标平台的实机验收。

关联文档：[可靠性架构](RELIABILITY.md)、[运行时架构](RUNTIME-ARCHITECTURE.md)、[全局架构](ARCHITECTURE.md)、[构建说明](BUILDING.md)。

## 16 实施记录（2026-11-13）

实际边界：

- `protocol/src/image-processing.ts` 提供纯状态和严格错误信封。
- `desktop/src/image-worker` 只接收三个操作与字节数据。controller 保持纯监督逻辑，main/image-worker 负责装配，main/native-worker 按平台选择进程。
- `design-provider/src/media/image-processing.ts` 是设计进程唯一 sharp 加载入口。配置与订阅用于进程装配，业务调用 require/check/snapshot。
- 画布 service 拆出 image-assets、media-assets、previews、image-format、media-layout 与 service-context。没有新增通用依赖或任务框架。
- MediaService 在读取元数据前保存原图并调用 artifactSaved。Canvas SavedTask 保存检查点与 blocked，恢复有效原图不读取模型凭据。
- UI 通过 design_features 和通知同步设计进程状态。新图片操作可禁用，原图与显式恢复入口保留。
- PPT 校验问题携带 imageFailure。已有 PPTX 原样保存与默认 Electron 截图保持独立。

本机验证使用受控网关和模块加载拒绝注入。原生绑定不可用时，正式构建的设计 bundle 能完成初始化，worker 单独返回不兼容原因。该测试由 Node 执行，不能代替实际 Electron 与旧 CPU 验收。

初次实现的自动化验证记录：

- 设计服务全量测试：759 项通过，1 项条件跳过。
- 桌面全量测试：982 项通过，4 项条件跳过。后续截图重试调整通过 18 项回归，PPT 提示调整通过 49 项回归。
- Web 画布、错误和能力状态测试：188 项通过。覆盖禁用提交、保留草稿和迟到状态隔离。
- 包内容与 Win7 导入检查：50 项通过。Win7 构建边界与兼容层：17 项通过。
- Desktop、Design Provider、Win7 和 Web 源码类型检查通过。
- Web 测试类型检查首次因并行知识库工作报 TS2741；本轮复核已通过，修复未修改知识库文件。
- 变更源码的 Promise lint、层间依赖、Win7 CSS 和差异空白检查通过。
- 桌面正式构建使用临时目录；构建产物通过原生模块加载拒绝测试。

审阅修复与复验：

- 自动分层在创建 Agent 前检查图片能力。不兼容时返回 submitted=false，不查询会话模型或发送提示词。
- MCP 通知入口丢弃旧客户端通知，避免旧实例占据重连后的图片状态。
- 工程栅格素材导入保留结构化能力错误。坏图仍返回输入错误，安全 SVG 与音频导入保持可用。
- worker 在等待探测前预留数量与字节预算。取消、超时、探测失败释放预算；重建时与保留的队列共享限额。

新增回归在修复前复现了四处问题，修复后全部通过。设计边界、UI 生成、图层与工程素材测试共 36 项通过；Web 能力与状态测试 15 项通过；worker 14 项、浏览器预览与构建隔离 19 项、Win7 源码检查 6 项通过。Desktop、Design Provider、Web 源码及 Web 测试类型检查通过；变更源码的 Promise lint、层间依赖和差异空白检查通过。L3、模块地图和 L1 已核对，未新增架构模块。

提交前全量复核：设计服务 764 项通过、1 项条件跳过；桌面 991 项通过、4 项条件跳过；Web 2595 项全部通过。Web 首轮发现五组组件夹具缺少设备目标或账号 hook，补齐后全量复验通过。包内容、清单、fuse 与 Win7 源码检查共 19 项通过；Desktop、Design Provider、Web 测试与源码、Win7 类型检查通过。变更源码 Promise lint 和层间依赖检查通过；构建配置由类型检查与真实 bundle 测试覆盖。复核还清理了重复文件头与拆分后未使用的字段，并保留原有画布契约说明。

目标设备验证纳入现有发布流程：在 Phenom X4 9550 或等价 CPU 上运行实际使用的发行包，确认启动与功能降级；无需为本次变更新增一套全格式安装器验收。实际 utilityProcess 原生崩溃及各平台原生依赖仍按现有发布要求核验。Win7 本期仅完成构建边界、兼容层与类型检查。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
