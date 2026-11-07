jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  accountArchiveBytes,
  clearAccountArchives,
} from '../src/store/archive';
test('cache cleaning spans current account devices and leaves other accounts and preferences intact', async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem('archive.chat.https://a#u#device1.task', '中文');
  await AsyncStorage.setItem('archive.chat.https://a#u#device2.task', 'body');
  await AsyncStorage.setItem('archive.chat.https://b#u#device1.task', 'other');
  await AsyncStorage.setItem(
    'archive.chat.https://a#u2#device1.task',
    'other user',
  );
  await AsyncStorage.setItem('ui.customAccent', '#123456');
  expect(await accountArchiveBytes('https://a', 'u')).toBe(10);
  await clearAccountArchives('https://a', 'u');
  expect(await accountArchiveBytes('https://a', 'u')).toBe(0);
  expect(
    await AsyncStorage.getItem('archive.chat.https://b#u#device1.task'),
  ).toBe('other');
  expect(
    await AsyncStorage.getItem('archive.chat.https://a#u2#device1.task'),
  ).toBe('other user');
  expect(await AsyncStorage.getItem('ui.customAccent')).toBe('#123456');
});
