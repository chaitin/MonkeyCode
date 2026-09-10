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
