import { appTasks } from '@ohos/hvigor-ohos-plugin';
import { createRNOHProjectPlugin } from '@rnoh/hvigor-plugin';

export default {
  system: appTasks,
  // bundle 由 scripts/build.mjs 统一生成并验证，避免插件再次生成普通 JS 覆盖构建意图。
  plugins: [createRNOHProjectPlugin({ bundler: { enabled: false } })],
};
