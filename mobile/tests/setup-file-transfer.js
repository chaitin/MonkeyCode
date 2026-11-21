/**
 * [INPUT]: 依赖 jest 的 mock 能力。
 * [OUTPUT]: 把 native/file-transfer 的下载类方法替换成「原样返回地址」的桩。
 * [POS]: 测试环境的原生边界替身；单测跑在 Node 里，没有 TurboModule。
 * [PROTOCOL]:
 *   1. RemoteImage 会先调 cacheRemoteImage 把图片落到本地再渲染，而真实实现
 *      依赖原生模块。测试里让桩直接把远端地址当成本地地址返回，断言仍然看
 *      <Image source> 的 uri，不必关心下载过程。
 *   2. 只替换有网络/文件副作用的三个方法；断言用的工具函数保持原样。
 */

jest.mock('../src/native/file-transfer', () => {
  const actual = jest.requireActual('../src/native/file-transfer');
  return {
    ...actual,
    // 图片「下载」在测试里等于直接用原地址
    cacheRemoteImage: jest.fn(async (_name, url) => url),
    downloadDocument: jest.fn(async () => null),
    openRemoteDocument: jest.fn(async () => undefined),
  };
});
