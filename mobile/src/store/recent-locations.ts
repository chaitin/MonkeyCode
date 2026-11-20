import AsyncStorage from '@react-native-async-storage/async-storage';

export interface TaskLocation {
  cwd: string;
  name: string;
  id?: string;
}

export async function readLocations(key: string): Promise<TaskLocation[]> {
  const data: unknown = JSON.parse((await AsyncStorage.getItem(key)) || '[]');
  return Array.isArray(data)
    ? data
        .filter(
          x =>
            x &&
            typeof x.cwd === 'string' &&
            typeof x.name === 'string' &&
            (!x.id || typeof x.id === 'string'),
        )
        .slice(0, 30)
    : [];
}

export function prependLocation(previous: TaskLocation[], item: TaskLocation) {
  return [item, ...previous.filter(x => x.cwd !== item.cwd)].slice(0, 30);
}

export async function rememberLocation(
  key: string,
  previous: TaskLocation[],
  item: TaskLocation,
) {
  await AsyncStorage.setItem(
    key,
    JSON.stringify(prependLocation(previous, item)),
  );
}
