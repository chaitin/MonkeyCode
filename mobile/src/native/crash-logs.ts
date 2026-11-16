/** 本机崩溃归档；不连接任何上报服务，只有用户主动操作才调系统分享。 */
import { NativeModules, Platform } from 'react-native';
import { t } from '../i18n';

export interface CrashArchive {
  name: string;
  timestamp: number;
  size: number;
}

interface CrashLogsNative {
  captureJS(stack: string, fatal: boolean): boolean;
  list(): Promise<CrashArchive[]>;
  share(name: string): Promise<void>;
}

function native(): CrashLogsNative | undefined {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return undefined;
  return NativeModules.MonkeyCrashLogs;
}

export function crashLogsSupported(): boolean {
  return Boolean(native());
}

export async function listCrashArchives(): Promise<CrashArchive[]> {
  const module = native();
  if (!module) return [];
  return module.list();
}

export async function shareCrashArchive(name: string): Promise<void> {
  const module = native();
  if (!module) throw new Error(t('vx.crashShareUnsupported'));
  await module.share(name);
}

/** 去掉错误正文，只保留堆栈帧；不采集 URL、查询参数或错误对象的业务字段。 */
export function crashStack(error: unknown): string {
  if (!(error instanceof Error)) return 'JavaScript error (no stack)';
  const frames = (error.stack ?? '').split('\n').filter(line =>
    /^\s*at\s/.test(line) || /^[^\s@]*@/.test(line),
  );
  return frames.slice(0, 100).join('\n')
    .replace(/https?:\/\/[^\s)]+/g, url => {
      const position = /:\d+:\d+$/.exec(url)?.[0] ?? '';
      return `<bundle>${position}`;
    })
    .slice(0, 32_000) || 'JavaScript error (no stack)';
}

type GlobalErrorHandler = (error: unknown, fatal?: boolean) => void;
type ErrorUtilsType = {
  getGlobalHandler(): GlobalErrorHandler;
  setGlobalHandler(handler: GlobalErrorHandler): void;
};

let installed = false;
export function installCrashCapture(): void {
  if (installed || !native()) return;
  const utils = (globalThis as typeof globalThis & { ErrorUtils?: ErrorUtilsType }).ErrorUtils;
  if (!utils) return;
  const previous = utils.getGlobalHandler();
  utils.setGlobalHandler((error, fatal) => {
    try {
      native()?.captureJS(crashStack(error), Boolean(fatal));
    } catch {
      // 采集是旁路；原来的错误处理、红屏或退出行为必须照常执行。
    } finally {
      previous(error, fatal);
    }
  });
  installed = true;
}
