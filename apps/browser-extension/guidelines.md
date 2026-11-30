# apps/browser-extension/

> L2 | 父级: [guidelines.md](../../guidelines.md)

Chrome / Edge MV3 扩展通过 Native Messaging 接收桌面命令。
工具契约来自 `packages/protocol/src/browser.ts`。
扩展通过 CDP 执行命令；`browser_evaluate` 接受脚本，在页面隔离上下文执行。

成员清单：

- `build.mjs`：esbuild 构建 worker 与 popup，复制 _locales，生成开发版或发行版扩展目录；清单引用的消息在默认语言里缺失时构建失败。
- `manifest.json`：MV3 权限、后台入口、popup 与发行版扩展身份；名称和描述引用 _locales 的消息，默认语言 en。
- `manifest.development.json`：开发版清单覆盖项，由 build.mjs 合并。
- `_locales/`：十语 Chrome 清单名称和描述。目录使用 Chrome 的语言标签，中文品牌名遵循现有写法。默认英文，浏览器决定安装清单语言。
- `package.json`：工作区依赖及构建、类型检查、单元测试和真实浏览器测试命令。
- `tsconfig.json`：浏览器源码的 TypeScript 与 Chrome 类型配置。
- `tsconfig.test.json`：在源码配置上增加 Node 测试类型。

子目录：

- [src/guidelines.md](src/guidelines.md)：桥接、页面、frame、下载与 popup。
- [test/guidelines.md](test/guidelines.md)：扩展执行器与共享协议的回归测试。
- `icons/`：16、32、48、128 像素的 PNG 扩展图标。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
