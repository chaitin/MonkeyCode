/**
 * [INPUT]: 依赖 src/native/file-transfer 的平台判定与 mock 的原生模块。
 * [OUTPUT]: 覆盖三端支持、未知平台与模块缺失时的降级。
 * [POS]: 附件入口的平台边界回归；判错会让按钮点了才报错，或该有的入口被藏掉。
 */

/** 由每个用例改写：模拟各平台 + 是否存在原生模块。 */
const mockEnv: { os: string; module: unknown } = {
  os: 'android',
  module: null,
};

jest.mock('react-native', () => ({
  Platform: {
    get OS() {
      return mockEnv.os;
    },
  },
  NativeModules: {
    get MonkeyFileTransfer() {
      return mockEnv.module;
    },
  },
  DeviceEventEmitter: {
    addListener: () => ({ remove: () => undefined }),
  },
}));

import {
  fileTransferSupported,
  pickFile,
  pickImage,
  resolvePrivateImageUri,
} from '../src/native/file-transfer';

const moduleStub = {
  pick: async () => ({ uri: 'file://docs/a.txt', name: 'a.txt', size: 12 }),
  pickImage: async () => ({
    uri: 'file://private/avatars/x.jpg',
    name: 'x.jpg',
    size: 34,
  }),
  digest: async () => 'a'.repeat(64),
  upload: async () => ({ offset: 12, total: 12 }),
};

beforeEach(() => {
  mockEnv.os = 'android';
  mockEnv.module = moduleStub;
});

describe('fileTransferSupported', () => {
  it('Android 且模块存在 → 支持', () => {
    expect(fileTransferSupported()).toBe(true);
  });

  /*
    鸿蒙侧的实现见 harmony/entry/src/main/ets/filetransfer/。
    之前这里只认 android，鸿蒙被当成「没有选择器」，附件入口直接藏掉。
  */
  it('鸿蒙且模块存在 → 支持', () => {
    mockEnv.os = 'harmony';
    expect(fileTransferSupported()).toBe(true);
  });

  /*
    iOS 的实现见 ios/MonkeyFileTransfer/（本地 pod）。
    判据是「平台 + 模块存在」：模块没注册上时仍要如实报告不支持，
    不能等调用时崩。
  */
  it('iOS 且模块存在 → 支持', () => {
    mockEnv.os = 'ios';
    expect(fileTransferSupported()).toBe(true);
  });

  it('iOS 但模块没注册（忘了 pod install）→ 不支持', () => {
    mockEnv.os = 'ios';
    mockEnv.module = null;
    expect(fileTransferSupported()).toBe(false);
  });

  it('平台支持但模块没注册 → 不支持（不能等调用时崩）', () => {
    mockEnv.module = null;
    expect(fileTransferSupported()).toBe(false);
    mockEnv.os = 'harmony';
    expect(fileTransferSupported()).toBe(false);
  });
});

describe('pickFile', () => {
  it('把原生返回原样交给上层', async () => {
    mockEnv.os = 'harmony';
    await expect(pickFile()).resolves.toEqual({
      uri: 'file://docs/a.txt',
      name: 'a.txt',
      size: 12,
    });
  });

  it('用户取消时返回 null，不抛错', async () => {
    mockEnv.os = 'harmony';
    mockEnv.module = { ...moduleStub, pick: async () => null };
    await expect(pickFile()).resolves.toBeNull();
  });

  it('未知平台时抛 uploads_unavailable', async () => {
    mockEnv.os = 'windows';
    await expect(pickFile()).rejects.toMatchObject({
      code: 'uploads_unavailable',
    });
  });
});

/*
  头像走 pickImage（相册），附件走 pickFile（文档）。
  两者不能混用：文档选择器进不了相册，而附件要上传原文件、不能复制。
*/
describe('pickImage', () => {
  it('调原生 pickImage 并返回私有目录路径', async () => {
    mockEnv.os = 'android';
    await expect(pickImage()).resolves.toEqual({
      uri: 'file://private/avatars/x.jpg',
      name: 'x.jpg',
      size: 34,
    });
  });

  it('取消时返回 null', async () => {
    mockEnv.os = 'harmony';
    mockEnv.module = { ...moduleStub, pickImage: async () => null };
    await expect(pickImage()).resolves.toBeNull();
  });

  it('平台不支持时抛 uploads_unavailable', async () => {
    mockEnv.os = 'windows';
    await expect(pickImage()).rejects.toMatchObject({
      code: 'uploads_unavailable',
    });
  });

  it('原生返回缺字段时按 upload_source_unavailable 报错', async () => {
    mockEnv.os = 'ios';
    mockEnv.module = {
      ...moduleStub,
      pickImage: async () => ({ uri: '', name: 'x.jpg', size: 1 }),
    };
    await expect(pickImage()).rejects.toMatchObject({
      code: 'upload_source_unavailable',
    });
  });
});

describe('persisted private images', () => {
  const oldImage =
    'file:///var/mobile/Containers/Data/Application/OLD/Documents/avatars/photo.jpg';
  it('resolves an existing photo against the current iOS container after an update', () => {
    mockEnv.os = 'ios';
    mockEnv.module = {
      ...moduleStub,
      documentsDirectory:
        'file:///var/mobile/Containers/Data/Application/NEW/Documents/',
    };
    expect(resolvePrivateImageUri(oldImage)).toBe(
      'file:///var/mobile/Containers/Data/Application/NEW/Documents/avatars/photo.jpg',
    );
  });

  it('keeps Android/Harmony paths and non-private iOS sources unchanged', () => {
    for (const os of ['android', 'harmony']) {
      mockEnv.os = os;
      expect(resolvePrivateImageUri(oldImage)).toBe(oldImage);
    }
    mockEnv.os = 'ios';
    mockEnv.module = {
      ...moduleStub,
      documentsDirectory: 'file:///new/Documents/',
    };
    for (const uri of [
      null,
      'https://example.com/image.jpg',
      'file:///tmp/photo.jpg',
    ])
      expect(resolvePrivateImageUri(uri)).toBe(uri);
  });

  it('supports older native builds without the directory constant', () => {
    mockEnv.os = 'ios';
    expect(resolvePrivateImageUri(oldImage)).toBe(oldImage);
  });
});
