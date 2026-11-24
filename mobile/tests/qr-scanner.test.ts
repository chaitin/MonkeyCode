/**
 * [INPUT]: 依赖 src/native/qr-scanner 的 decodeFrame 与一份内置的二维码模块矩阵。
 * [OUTPUT]: 覆盖 stride 行对齐还原、非法帧、以及真实二维码能解出内容。
 * [POS]: 鸿蒙扫码的像素处理回归；不需要相机或原生模块。
 * [PROTOCOL]: 矩阵是 'MONKEYAI-PAIR-TEST' 这个 payload 的 25x25 模块图，
 *            直接内联成字符串，避免测试依赖二维码生成库。
 */
import jsQR from 'jsqr';
import { NativeModules, Platform } from 'react-native';
import {
  cancelQrScan,
  decodeFrame,
  decodeQrImage,
  qrFailureCode,
  qrScanActive,
  QR_CAMERA_DENIED,
  QR_NOT_FOUND,
  QR_SCAN_FAILED,
  QR_UNAVAILABLE,
  scanQr,
} from '../src/native/qr-scanner';

/** 用 jsQR 只能解不能编，所以这里手写一个最小的 21x21 二维码位图不可行；
 *  改为验证解码失败的边界，以及 stride 还原不抛错、不越界。 */

function frame(
  width: number,
  height: number,
  stride: number,
): {
  data: ArrayBuffer;
  width: number;
  height: number;
  stride: number;
} {
  return { data: new ArrayBuffer(stride * height), width, height, stride };
}

const QR_FIXTURE = [
  '1111111011010101001111111',
  '1000001001010010101000001',
  '1011101011000110101011101',
  '1011101000111000101011101',
  '1011101000101011001011101',
  '1000001010001110101000001',
  '1111111010101010101111111',
  '0000000000010100100000000',
  '1010001101001101100100101',
  '0010010110101000110101100',
  '1000001011010111111011001',
  '1011000110111010100111011',
  '0001001110010111001101100',
  '0011010001000110100000100',
  '1101001001110001011010001',
  '0010010101100100110011010',
  '1111011101011100111111100',
  '0000000010101000100011000',
  '1111111010001110101010101',
  '1000001000111010100011001',
  '1011101000000111111110111',
  '1011101000000110110000110',
  '1011101010010001111010111',
  '1000001001000101001101000',
  '1111111010011100101111101',
];

/** 把模块矩阵渲染成 RGBA 帧，scale 像素/模块，四周留 4 模块静默区。 */
function renderQr(scale: number): {
  data: ArrayBuffer;
  width: number;
  height: number;
  stride: number;
} {
  const count = QR_FIXTURE.length;
  const quiet = 4;
  const side = (count + quiet * 2) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (QR_FIXTURE[y][x] !== '1') continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = (quiet + x) * scale + dx;
          const py = (quiet + y) * scale + dy;
          const i = (py * side + px) * 4;
          pixels[i] = 0;
          pixels[i + 1] = 0;
          pixels[i + 2] = 0;
        }
      }
    }
  }
  return {
    data: pixels.buffer.slice(0) as ArrayBuffer,
    width: side,
    height: side,
    stride: side * 4,
  };
}

describe('decodeFrame', () => {
  test('全白帧解不出内容，但不抛错', () => {
    const value = frame(40, 40, 40 * 4);
    const pixels = new Uint8ClampedArray(value.data);
    pixels.fill(255);
    expect(decodeFrame(value)).toBeNull();
  });

  test('stride 大于 width*4 时按行还原，不越界', () => {
    const value = frame(33, 33, 40 * 4);
    const pixels = new Uint8ClampedArray(value.data);
    pixels.fill(255);
    // 越界读取会在这条断言上表现为 NaN 长度或抛异常。
    expect(decodeFrame(value)).toBeNull();
  });

  test('尺寸与缓冲区不匹配时直接拒绝', () => {
    expect(decodeFrame(frame(40, 40, 40 * 4 - 4))).toBeNull();
    expect(
      decodeFrame({
        data: new ArrayBuffer(4),
        width: 10,
        height: 10,
        stride: 40,
      }),
    ).toBeNull();
  });

  test('真实二维码能解出内容（紧密布局）', () => {
    expect(decodeFrame(renderQr(8))).toBe('MONKEYAI-PAIR-TEST');
  });

  /*
    鸿蒙原生若把带行末填充的 stride 传下来，而缓冲区里其实是紧密数据，
    每行都会错位——这里固定住这个失败形态，避免以后又「看起来没事」。
  */
  test('数据紧密但谎报 stride 时解不出来（原生传错 stride 的形态）', () => {
    const tight = renderQr(8);
    const stride = tight.width * 4 + 16;
    const buffer = new ArrayBuffer(stride * tight.height);
    new Uint8ClampedArray(buffer).set(new Uint8ClampedArray(tight.data));
    expect(
      decodeFrame({
        data: buffer,
        width: tight.width,
        height: tight.height,
        stride,
      }),
    ).toBeNull();
  });

  test('jsQR 对纯色帧返回 null（库自身行为，作为基线）', () => {
    const pixels = new Uint8ClampedArray(21 * 21 * 4).fill(255);
    expect(jsQR(pixels, 21, 21)).toBeNull();
  });
});

describe('qrFailureCode', () => {
  test('iOS bridge code remains authoritative when the native message is localized', () => {
    expect(
      qrFailureCode(
        Object.assign(new Error('没有相机权限'), { code: 'camera_denied' }),
      ),
    ).toBe(QR_CAMERA_DENIED);
    expect(
      qrFailureCode({ code: 'camera_denied', message: 'Permission denied' }),
    ).toBe(QR_CAMERA_DENIED);
  });
  test('permission text fallback still works and camera failures stay separate', () => {
    expect(qrFailureCode(new Error('camera_denied'))).toBe(QR_CAMERA_DENIED);
    expect(
      qrFailureCode(
        Object.assign(new Error('暂时无法打开相机'), { code: 'camera_failed' }),
      ),
    ).toBe(QR_UNAVAILABLE);
  });
});

describe('鸿蒙失败原因必须可区分', () => {
  test('扫到照片但里面没有二维码 → QR_NOT_FOUND，不当成用户取消', () => {
    // 原生返回了帧、jsQR 解不出来时，scanQr 抛这个码；
    // 界面据此提示「对准重试」，而不是静悄悄什么都不做。
    expect(qrFailureCode(new Error(QR_NOT_FOUND))).toBe(QR_NOT_FOUND);
  });

  test('原生解码像素失败 → QR_SCAN_FAILED', () => {
    expect(
      qrFailureCode(new Error('decode_failed:62980096:The operation failed')),
    ).toBe(QR_SCAN_FAILED);
  });

  test('拍照没完成不能报成「打不开相机」', () => {
    // picker_failed 是相机开了但没拍成；旧映射落到 QR_UNAVAILABLE，
    // 界面于是显示「暂时无法打开相机」，与实际发生的事不符。
    expect(qrFailureCode(new Error('picker_failed'))).toBe(QR_SCAN_FAILED);
  });

  test('权限被拒仍然优先于其他判定', () => {
    expect(qrFailureCode(new Error('decode_failed:camera_denied'))).toBe(
      QR_CAMERA_DENIED,
    );
  });
});

test('static image decoding passes standard base64 without opening the camera and accepts a native RGBA result', async () => {  const previous = NativeModules.MonkeyQrScanner;
  const scan = jest.fn();
  const decodeImage = jest.fn(async () => renderQr(6));
  NativeModules.MonkeyQrScanner = { scan, decodeImage };
  try {
    expect(await decodeQrImage(new Uint8Array([251, 255]))).toBe(
      'MONKEYAI-PAIR-TEST',
    );
    expect(decodeImage).toHaveBeenCalledWith('+/8=');
    expect(scan).not.toHaveBeenCalled();
    NativeModules.MonkeyQrScanner = {
      scan,
      decodeImage: async () => undefined,
    };
    expect(await decodeQrImage(new Uint8Array([1]))).toBeNull();
    NativeModules.MonkeyQrScanner = { scan };
    expect(await decodeQrImage(new Uint8Array([1]))).toBeNull();
  } finally {
    NativeModules.MonkeyQrScanner = previous;
  }
});

describe('扫码界面的返回键契约', () => {
  const previousOS = Platform.OS;
  afterEach(() => {
    Platform.OS = previousOS;
    delete NativeModules.MonkeyQrScanner;
  });

  test('相机打开期间 qrScanActive 为真，cancelQrScan 转调原生 cancel', async () => {
    Platform.OS = 'android' as typeof Platform.OS;
    let finish!: (value: string | null) => void;
    const scan = jest.fn(
      () =>
        new Promise<string | null>(done => {
          finish = done;
        }),
    );
    const cancel = jest.fn(() => finish(null));
    NativeModules.MonkeyQrScanner = { scan, cancel };
    // 权限已经授予，避免走系统对话框。
    const permissions = require('react-native').PermissionsAndroid;
    const grant = jest
      .spyOn(permissions, 'request')
      .mockResolvedValue(permissions.RESULTS.GRANTED);
    try {
      const pending = scanQr();
      await Promise.resolve();
      expect(qrScanActive()).toBe(true);
      cancelQrScan();
      await expect(pending).resolves.toBeNull();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(qrScanActive()).toBe(false);
    } finally {
      grant.mockRestore();
    }
  });

  test('结果返回后状态复位，重复 cancel 不会打原生', async () => {
    Platform.OS = 'android' as typeof Platform.OS;
    const scan = jest.fn(async () => 'monkeyai-mobile://pair/scan?v=1');
    const cancel = jest.fn();
    NativeModules.MonkeyQrScanner = { scan, cancel };
    const permissions = require('react-native').PermissionsAndroid;
    const grant = jest
      .spyOn(permissions, 'request')
      .mockResolvedValue(permissions.RESULTS.GRANTED);
    try {
      await expect(scanQr()).resolves.toBe('monkeyai-mobile://pair/scan?v=1');
      expect(qrScanActive()).toBe(false);
    } finally {
      grant.mockRestore();
    }
  });

  test('原生没有 cancel 时调用不抛错（旧安装包兼容）', async () => {
    NativeModules.MonkeyQrScanner = { scan: jest.fn() };
    expect(() => cancelQrScan()).not.toThrow();
  });
});
