# markstream-react 2.0.8：可见性变化后刷新正文

`markstream-react@2.0.8.patch` 修复公共 `NodeRenderer` 的延迟节点显示。原回调只修改
`nodeVisibilityStateRef.current[index]`，没有触发 React 更新；回答结束后，第 40 块以后的
节点即使收到可见性通知也可能一直显示占位块。嵌套引用内部的渲染器同样受影响。

应用的 `Markdown` 组件另外通过 `maxLiveNodes={0}` 禁用内置虚拟窗口。该窗口超过 320 块后只会
向后推进：较早的正文被换成 spacer，向上滚动无法恢复，空闲加载也可能触发窗口推进。
应用保留分批渲染，加载过的正文持续挂载；稳定的 `indexKey` 防止流式追加时把已加载批次重置为占位块。
下面的依赖补丁仍覆盖嵌套引用等内部渲染器的默认延迟显示行为。

补丁保留默认的按需渲染和超过 320 块时的虚拟化，只在节点首次变为可见时增加一次状态更新。
发布包只包含构建产物，所以补丁作用于 `dist/Tooltip-BewSWdvo.js`。其可读等价改动为：

```tsx
const [, setNodeVisibilityVersion] = useState(0)

const markNodeVisible = useCallback((index: number, visible: boolean) => {
  if (deferNodes && visible && !nodeVisibilityStateRef.current[index]) {
    nodeVisibilityStateRef.current[index] = true
    setNodeVisibilityVersion(version => version + 1)
  }
  if (visible && virtualizationEnabled) {
    setFocusIndex(prev => index > prev ? index : prev)
  }
}, [deferNodes, virtualizationEnabled])
```

依赖精确固定为 `2.0.8`；`pnpm-workspace.yaml` 的 `patchedDependencies` 和锁文件负责在安装时
自动应用补丁。后续升级时应确认官方已修复该回调，通过下面的回归测试后再删除补丁及版本固定。

```sh
corepack pnpm --filter @monkeyai/web exec node --test test/markdown.test.ts
```

测试使用真实 React DOM、StrictMode 和渲染器，模拟尺寸、IntersectionObserver 和空闲回调，覆盖停止输出后的
可见性刷新、流式尾部、嵌套引用、39/40/41/100/320 块边界，以及依赖默认窗口的 321/1000 块向后加载。
应用组件另验证 442/1000 块长回复的首尾正文同时保留，以及流式追加不会重置已加载的批次。
异步代码高亮由纯文本组件隔离。这些是组件回归测试，不代替 Electron 的实际布局和滚动验收。

## Mermaid 标签换行

同一补丁也修复 Mermaid 标签的换行：`markstream-react` 的严格配置只设置了旧的
`flowchart.htmlLabels: false`，当前 Mermaid 的 HTML 标签路径仍可能启用；SVG 专用的清理规则
随后移除了标签中的 `<br/>`，并把 HTML 标签转成了单行 SVG text，原来的节点尺寸却未重新计算。

补丁在严格配置中增加全局 `htmlLabels: false`，让 Mermaid 直接计算 SVG 文字的分行和节点尺寸，
并在标签解析阶段保留 `br` 换行标记。`securityLevel: strict`、事件属性清理和最终 SVG 清理均保留。
最终图形使用 SVG text/tspan，不依赖 HTML 标签布局；预览和放大弹窗共用这个结果。

`apps/web/test/mermaid-rendering.test.ts` 使用实际 Mermaid 与渲染器，覆盖中英文标签、显式换行、
长文本自动换行、明暗主题和弹窗复制后的行位置。JSDOM 仅代替浏览器的文本测量和 stylesheet API。

## @electron/asar 3.4.1：归档写完再返回

`@electron/asar@3.4.1.patch` 修复 `createPackage()` 在数据写完之前就返回的问题。

`lib/disk.js` 的 `writeFileListToStream` 和 `streamFilesystem` 结尾都写成 `return out.end()`。
`WriteStream.end()` 返回的是流对象本身，不是 Promise，所以 `await createPackage()` 拿到控制权时，
写流尾部可能还在缓冲区里没落盘。紧接着读归档的调用方——例如
`apps/desktop/scripts/installer-payload-defines.mjs` 的 `asarPackageVersion()`——会读到截断的文件头，
拿到 `null` 而不是版本号。

补丁把两处改成 `closeStream()`：等 `finish` 事件再 resolve，出错时 reject。行为其余部分不变。

本机复现（同一份输入，只改读取时机）：不打补丁时 20 次里有 4 次读到不完整的归档（577 字节的包只写了 539 字节）；
打完补丁后 20 次全部完整。`apps/desktop/scripts/installer-payload-defines.test.mjs` 在打补丁前连跑 5 次 5 次失败，
打补丁后连跑 5 次全过。

依赖精确固定为 `3.4.1`；后续升级时应确认上游已把写流结束改成可等待，再删除补丁。
