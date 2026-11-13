import { decodeRelease, decodeVersionInfo, iosDownloadUrl, releaseFileUrl, selectArtifact, versionCode } from '../src/update/protocol';

const info = {
  version: '26.1111.1',
  publishedAt: '2026-11-11T08:00:00Z',
  changelog: { items: ['手机体验改进。'] },
  android: { applicationId: 'com.chaitin.monkeyai', versionCode: 26111101, minSdk: 24, artifacts: [{ abi: 'arm64-v8a', path: 'apk/app.apk', size: 12, sha256: 'a'.repeat(64) }] },
  ios: { bundleId: 'com.chaitin.monkeyai', appStoreUrl: 'https://apps.apple.com/cn/app/id123' },
};
it('所有相对路径始终基于 release.json 的目录，不能越界或带凭据', () => {
  expect(releaseFileUrl('https://example.invalid/mobile/', 'apk/app.apk')).toBe('https://example.invalid/mobile/apk/app.apk');
  expect(releaseFileUrl('https://example.invalid/mobile', 'release.json')).toBe('https://example.invalid/mobile/release.json');
  for (const path of ['../secret', '/root', '//evil/app', 'a/%2e%2e/b', 'https://evil/a', 'a\\b']) expect(() => releaseFileUrl('https://example.invalid/', path)).toThrow();
  for (const base of ['http://example.invalid/mobile/', 'https://u:p@example.invalid/mobile/', 'https://example.invalid/mobile/?key=a', 'https://example.invalid/mobile/#x', 'https://example.invalid/mobile/release.json', 'https://example.invalid/mobile/release-android.json']) {
    expect(() => releaseFileUrl(base, 'release.json')).toThrow();
  }
});
it('React Native 自带 URL 的相对路径解析不符合 WHATWG，更新路径不能依赖它', () => {
  const original = global.URL;
  // eslint-disable-next-line @react-native/no-deep-imports -- 回归必须使用 Hermes 的真实 RN URL，而不是 Node 实现
  const NativeURL = require('react-native/Libraries/Blob/URL').URL;
  try {
    global.URL = NativeURL;
    const releaseUrl = 'https://download.example.invalid/public/monkeyai/mobile/';
    expect(releaseFileUrl(releaseUrl, 'release.json')).toBe('https://download.example.invalid/public/monkeyai/mobile/release.json');
    expect(releaseFileUrl(releaseUrl, 'versions/26.1111.3.json')).toBe('https://download.example.invalid/public/monkeyai/mobile/versions/26.1111.3.json');
    expect(releaseFileUrl(releaseUrl, 'apk/app.apk')).toBe('https://download.example.invalid/public/monkeyai/mobile/apk/app.apk');
    expect(releaseFileUrl(releaseUrl.slice(0, -1), 'release.json')).toBe('https://download.example.invalid/public/monkeyai/mobile/release.json');
    expect(releaseFileUrl('https://example.invalid', 'release.json')).toBe('https://example.invalid/release.json');
    for (const path of ['../secret', '/root', '//evil/app', 'a/%2e%2e/b', 'https://evil/app', 'a\\b']) {
      expect(() => releaseFileUrl(releaseUrl, path)).toThrow();
    }
  } finally {
    global.URL = original;
  }
});
it('版本映射、包身份、系统兼容性和 ABI 必须一致', () => {
  expect(versionCode('26.1111.1')).toBe(26111101);
  expect(() => versionCode('26.230.1')).toThrow();
  const parsed = decodeVersionInfo(info, info.version);
  expect(selectArtifact(parsed, ['arm64-v8a'], 24)?.path).toBe('apk/app.apk');
  expect(selectArtifact(parsed, ['x86_64'], 36)).toBeNull();
  expect(selectArtifact(parsed, ['arm64-v8a'], 23)).toBeNull();
  expect(() => decodeVersionInfo({ ...info, ios: { ...info.ios, appStoreUrl: 'https://evil.invalid/id123' } }, info.version)).toThrow();
});
it('无手机变化时允许空日志数组，但仍拒绝空白条目或缺失数组', () => {
  const decoded = decodeVersionInfo({ ...info, changelog: { ...info.changelog, items: [] } }, info.version);
  expect(decoded.changelog.items).toEqual([]);
  expect(selectArtifact(decoded, ['arm64-v8a'], 24)?.path).toBe('apk/app.apk');
  for (const items of [undefined, null, [''], ['   '], '']) {
    expect(() => decodeVersionInfo({ ...info, changelog: { ...info.changelog, items } }, info.version)).toThrow();
  }
});
const feed = {
  platform: 'ios', updatedAt: info.publishedAt,
  latest: { version: info.version, versionCode: 26111101 },
  versions: { [info.version]: info },
};
it('单平台 latest 提供整数 versionCode，且版本详情直接内嵌', () => {
  const index = (versionCodeValue: unknown) => ({ ...feed, latest: { ...feed.latest, versionCode: versionCodeValue } });
  expect(decodeRelease(index(26111101), 'ios').latest).toEqual(feed.latest);
  expect(decodeRelease(feed, 'ios').versions[info.version].changelog.items).toEqual(info.changelog.items);
  for (const code of [undefined, 26111001, '26111101', 26111101.5, null]) {
    expect(() => decodeRelease(index(code), 'ios')).toThrow();
  }
});
it('未发布的 iOS 只认本平台 latest，不根据内嵌详情的发布时间猜测更新', () => {
  const index = decodeRelease({ ...feed, latest: null }, 'ios');
  expect(index.latest).toBeNull();
  expect(() => decodeRelease({}, 'ios')).toThrow();
  expect(() => decodeRelease(feed, 'android')).toThrow('当前平台不一致');
});

it('精简协议无需平台列表，仍严格校验更新时间和首次发布时间', () => {
  expect(decodeVersionInfo(info, info.version).changelog).toEqual({ items: ['手机体验改进。'] });
  const index = { platform: 'ios', updatedAt: '2026-11-11T08:00:00Z', latest: null, versions: {} };
  expect(decodeRelease(index, 'ios')).toEqual(index);
  for (const updatedAt of [undefined, null, '', '无效日期']) {
    expect(() => decodeRelease({ ...index, updatedAt }, 'ios')).toThrow();
  }
  for (const publishedAt of [undefined, '', '无效日期']) expect(() => decodeVersionInfo({ ...info, publishedAt }, info.version)).toThrow();
  expect(decodeVersionInfo({ ...info, publishedAt: null }, info.version).publishedAt).toBeNull();
});

it('直接从 versions 读取并数值降序排序，最多五版及窗口外 latest', () => {
  const index = { platform: 'ios', updatedAt: info.publishedAt, latest: null, versions: {} };
  expect(decodeRelease(index, 'ios')).toEqual(index);
  const detail = (name: string) => ({ version: name, publishedAt: null, changelog: { items: [] } });
  const versions = { ...feed.versions, '26.1111.2': detail('26.1111.2') };
  expect(Object.keys(decodeRelease({ ...feed, versions }, 'ios').versions)).toEqual(['26.1111.2', info.version]);
  const six = { ...feed.versions, ...Object.fromEntries([2, 3, 4, 5, 6].map(n => [`26.1111.${n}`, detail(`26.1111.${n}`)])) };
  expect(Object.keys(decodeRelease({ ...feed, versions: six }, 'ios').versions)).toHaveLength(6);
  for (const versionsValue of [undefined, null, [], { '../secret': info }, { ...six, '26.1111.7': detail('26.1111.7') }]) {
    expect(() => decodeRelease({ ...feed, versions: versionsValue }, 'ios')).toThrow();
  }
  expect(() => decodeRelease({ ...index, versions: six }, 'ios')).toThrow('窗口');
  expect(() => decodeRelease({ ...feed, versions: six, latest: { version: '26.1111.2', versionCode: 26111102 } }, 'ios')).toThrow('窗口');
});

it('latest 必须内嵌正确详情、发布时间及本平台下载元数据', () => {
  for (const versions of [{}, { [info.version]: { ...info, version: '26.1110.1' } }, { ...feed.versions, '26.1110.1': info }]) {
    expect(() => decodeRelease({ ...feed, versions }, 'ios')).toThrow();
  }
  for (const detail of [{ ...info, publishedAt: null }, { ...info, ios: undefined }]) {
    expect(() => decodeRelease({ ...feed, versions: { [info.version]: detail } }, 'ios')).toThrow('发布信息不完整');
  }
  expect(Object.keys(decodeRelease(feed, 'ios')).sort()).toEqual(['latest', 'platform', 'updatedAt', 'versions']);
  expect(decodeVersionInfo(info, info.version)).not.toHaveProperty('platforms');
});

it('iOS 支持 TestFlight 内测渠道，旧快照缺渠道仍按 App Store 处理', () => {
  const testflight = { bundleId: 'com.chaitin.monkeyai', channel: 'testflight', testFlightUrl: 'https://testflight.apple.com/join/AbCd1234' };
  const decoded = decodeVersionInfo({ ...info, ios: testflight }, info.version);
  expect(decoded.ios).toEqual(testflight);
  expect(iosDownloadUrl(decoded.ios!)).toBe('https://testflight.apple.com/join/AbCd1234');
  // 尚未上架时可以只给 TestFlight 邀请链接。
  expect(decoded.ios?.appStoreUrl).toBeUndefined();
  // 渠道缺省按 App Store，兼容旧快照。
  expect(decodeVersionInfo(info, info.version).ios).toEqual({
    bundleId: 'com.chaitin.monkeyai', channel: 'app-store', appStoreUrl: 'https://apps.apple.com/cn/app/id123',
  });
  for (const value of [
    { ...testflight, testFlightUrl: undefined },
    { ...testflight, testFlightUrl: 'https://evil.invalid/join/AbCd1234' },
    { ...testflight, channel: 'beta' },
    { bundleId: 'com.chaitin.monkeyai', channel: 'app-store', testFlightUrl: 'https://testflight.apple.com/join/AbCd1234' },
    { ...testflight, appStoreUrl: 'https://evil.invalid/id123' },
  ]) {
    expect(() => decodeVersionInfo({ ...info, ios: value }, info.version)).toThrow();
  }
  // 商店渠道不能填 TestFlight 链接。
  expect(() => decodeVersionInfo({ ...info, ios: { ...info.ios, channel: 'app-store', appStoreUrl: 'https://testflight.apple.com/join/AbCd1234' } }, info.version)).toThrow();
});

it('鸿蒙详情必须带可用的应用市场链接，latest 也要求该平台下载信息', () => {
  const harmonyos = { downloadUrl: 'https://appgallery.huawei.com/app/C123' };
  const decoded = decodeVersionInfo({ ...info, harmonyos }, info.version);
  expect(decoded.harmonyos).toEqual(harmonyos);
  // 字段可以整体缺省（只有 iOS 包），但一旦出现就必须是可信的 https 商店链接。
  expect(decodeVersionInfo(info, info.version).harmonyos).toBeUndefined();
  for (const value of [
    { downloadUrl: 'http://appgallery.huawei.com/app/C123' },
    { downloadUrl: 'https://u:p@appgallery.huawei.com/app/C123' },
    {},
  ]) {
    expect(() => decodeVersionInfo({ ...info, harmonyos: value }, info.version)).toThrow();
  }
  const feedHarmony = {
    platform: 'harmonyos', updatedAt: info.publishedAt,
    latest: { version: info.version, versionCode: 26111101 },
    versions: { [info.version]: { ...info, harmonyos } },
  };
  expect(decodeRelease(feedHarmony, 'harmonyos').latest?.version).toBe(info.version);
  expect(() =>
    decodeRelease({ ...feedHarmony, versions: { [info.version]: info } }, 'harmonyos'),
  ).toThrow('发布信息不完整');
});
