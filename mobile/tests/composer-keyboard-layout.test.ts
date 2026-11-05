import { composerPinnedLayout } from '../src/ui/app-design';

function layout(
  currentHeight: number,
  targetHeight: number,
  targetOriginY: number,
) {
  return composerPinnedLayout({
    currentOriginX: 12,
    targetOriginX: 12,
    currentOriginY: 700,
    targetOriginY,
    currentWidth: 380,
    targetWidth: 380,
    currentHeight,
    targetHeight,
  } as Parameters<typeof composerPinnedLayout>[0]);
}
it('keyboard-only movement immediately follows the new available bottom edge', () => {
  const value = layout(100, 100, 420);
  expect(value.initialValues.originY).toBe(420);
  expect(value.animations.originY).toBe(420);
});
it('composer expansion starts and ends on the same bottom edge', () => {
  const value = layout(48, 136, 650);
  expect(
    Number(value.initialValues.originY) + Number(value.initialValues.height),
  ).toBe(786);
  expect(
    Number(value.animations.originY) + Number(value.animations.height),
  ).toBe(786);
});
it('composer collapse stays pinned to the bottom of its resized parent', () => {
  const value = layout(136, 48, 0);
  expect(value.initialValues.originY).toBe(-88);
  expect(
    Number(value.initialValues.originY) + Number(value.initialValues.height),
  ).toBe(48);
  expect(
    Number(value.animations.originY) + Number(value.animations.height),
  ).toBe(48);
});
it('keyboard movement and expansion start at the new keyboard boundary', () => {
  const value = layout(48, 136, 320);
  expect(value.initialValues.originY).toBe(408);
  expect(
    Number(value.initialValues.originY) + Number(value.initialValues.height),
  ).toBe(456);
  expect(
    Number(value.animations.originY) + Number(value.animations.height),
  ).toBe(456);
});
