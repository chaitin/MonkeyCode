/**
 * @format
 * [INPUT]: 依赖 react-native-get-random-values 提供的 crypto.getRandomValues。
 * [OUTPUT]: 注册 MonkeyAI 根组件。
 * [POS]: JS 入口；polyfill 必须在任何业务模块之前加载。
 * [PROTOCOL]: PKCE 的 code_verifier 依赖该 polyfill，顺序不可调换。
 */

// 必须第一行：src/lib/encoding 的 randomBytes 依赖全局 crypto.getRandomValues，
// 而 Hermes 默认不提供它。放在业务 import 之后会拿到 undefined。
//
// 这里引上游包名即可：鸿蒙由 Metro 的 harmony alias 自动切到
// @react-native-ohos/react-native-get-random-values（其 package.json 的
// harmony.alias 指向本包名）。与 react-native-screens 同一套机制。
// 直接写 @react-native-ohos/... 会让 Android / iOS 拿不到原生实现
// ——那一份没有 podspec，iOS 自动链接会跳过。
import 'react-native-get-random-values';
// 运行日志先装：后面任何模块的失败都要有地方落盘
import './src/install-logging';
import './src/crash-capture';
import './global.css';

import { AppRegistry } from 'react-native';
import { BootstrapApp } from './src/BootstrapApp';
import { name as appName } from './app.json';
AppRegistry.registerComponent(appName, () => BootstrapApp);
AppRegistry.registerComponent('MonkeyNativePage', () => require('./src/ui/NativePage').NativePage);
