import fs from 'fs';
import path from 'path';

it('ArkUI 页面显示时明确关闭自动键盘避让，避免和 JS padding 叠加', () => {
  const source = fs.readFileSync(path.join(__dirname, '../harmony/entry/src/main/ets/pages/Index.ets'), 'utf8');
  expect(source).toMatch(/onPageShow\(\): void/);
  expect(source).toContain('setKeyboardAvoidMode(KeyboardAvoidMode.NONE)');
  expect(source).toContain('getKeyboardAvoidMode()');
});
