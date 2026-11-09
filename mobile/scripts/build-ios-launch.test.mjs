import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { versionedLaunchScreen } from './build-ios-launch.mjs';

const template = readFileSync(new URL('../ios/MonkeyAI/Base.lproj/MonkeySplashScreen.storyboard', import.meta.url), 'utf8');

test('每次构建使用当前包版本，保留布局与本地化标识', () => {
  for (const version of ['1.2.3', '26.1103.2']) {
    const result = versionedLaunchScreen(template, version);
    assert.ok(result.includes(`text="v${version}"`));
    assert.ok(result.includes('id="launch-version"'));
    assert.equal(result.replace(`text="v${version}"`, 'text="v$(MARKETING_VERSION)"'), template);
  }
});

test('拒绝空版本、非法版本与缺少或重复占位符，避免静默打入旧版本', () => {
  for (const version of ['', undefined, 'v1.2.3', '1.2.3<script>', '1.2.3.4']) {
    assert.throws(() => versionedLaunchScreen(template, version), /MARKETING_VERSION/);
  }
  assert.throws(() => versionedLaunchScreen('old text="v0.0.1"', '1.2.3'), /占位符/);
  assert.throws(() => versionedLaunchScreen(template + '$(MARKETING_VERSION)', '1.2.3'), /占位符/);
});
