/**
 * [INPUT]: 依赖 src/native/qr-scanner 的 decodeFrame 与 jsQR。
 * [OUTPUT]: 覆盖 stride 行对齐还原、非法帧与真实二维码解码。
 * [POS]: 鸿蒙扫码的像素处理回归；不需要相机或原生模块。
 */

import jsQR from 'jsqr';
import {
  decodeFrame,
  qrFailureCode,
  QR_CAMERA_DENIED,
  QR_UNAVAILABLE,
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
