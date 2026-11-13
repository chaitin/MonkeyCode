/**
 * 鸿蒙侧运行日志的落盘与崩溃订阅。
 *
 * [INPUT]: 依赖 CoreFileKit 的 fileIo/picker、BasicServicesKit 的 zlib/bundleManager/deviceInfo、
 *          PerformanceAnalysisKit 的 hiAppEvent，以及 UIAbilityContext 的沙箱目录。
 * [OUTPUT]: 按启动分文件的实时追加、列表、ZIP 导出，以及崩溃事件订阅。
 * [POS]: 鸿蒙端运行日志的唯一实现；TurboModule 与 EntryAbility 都只调这里。
 * [PROTOCOL]:
 *   1. 目录固定为沙箱 filesDir/app-logs，文件名 app-<13 位毫秒>-<launch 前 8 位>.log，
 *      字典序降序即时间降序，与 Android/iOS 一致（见 docs/APP-LOGGING.md 第 6 节）。
 *   2. 单文件上限 2 MB，写满后补一条 log.truncated 并停止写本文件；最多保留 20 个文件。
 *   3. 同步追加：进程随时可能被系统回收，异步队列里的内容会丢。
 *   4. **只有 RN worker 这一个写者**。RNOH 的 TurboModule 跑在 worker 的 ArkTS 上下文，
 *      与 UIAbility 主线程不是同一个 VM，模块级单例不共享；因此不在 EntryAbility
 *      里初始化本模块，避免两个线程各写一份文件。主线程只在 onDestroy 里删哨兵。
 *   5. 崩溃订阅按官方文档 dfx/hiappevent-watcher-crash-events-arkts.md：
 *      addWatcher + onReceive 订阅 domain.OS 的 APP_CRASH。崩溃事件在下次启动投递，
 *      因此 app.crash 落在新进程的日志文件里，时间戳取事件自身的 time。
 *   6. 系统故障日志（external_log）在沙箱内总量上限 5 MB，官方要求处理完及时删除。
 *      这里复制到 crash-logs/ 留档（最多 5 份）后删除原文件，避免占满配额。
 */

import { fileIo, picker } from '@kit.CoreFileKit';
import { deviceInfo, zlib } from '@kit.BasicServicesKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hiAppEvent, hilog } from '@kit.PerformanceAnalysisKit';
// bundleManager 归 AbilityKit（见 docs/reference/apis-ability-kit 的 import 示例），
// 不在 BasicServicesKit 里。
import { bundleManager } from '@kit.AbilityKit';
import type { common } from '@kit.AbilityKit';

/** 与 Android AppLogStore / iOS MonkeyAppLogs 保持一致。 */
export const MAX_FILES: number = 20;
export const MAX_BYTES: number = 2 * 1024 * 1024;
/** 崩溃留档份数：系统那份会被删除，所以这里要自己兜住。 */
const MAX_CRASH_FILES: number = 5;

const DOMAIN: number = 0x0000;
const TAG: string = 'MonkeyAppLogs';

/** 列表项：字段名必须与 JS 侧 AppLogFile 一致。 */
export interface AppLogEntry {
  name: string;
  size: number;
  timestamp: number;
}

/** 崩溃事件里我们真正要用的字段；正文留在系统故障文件里。 */
interface CrashSummary {
  crashType: string;
  foreground: boolean;
  releaseType: string;
  processLifeTime: number;
  exceptionName: string;
  framesCount: number;
}

function pad(value: number, width: number): string {
  let text: string = value.toString();
  while (text.length < width) {
    text = '0' + text;
  }
  return text;
}

function millisText(value: number): string {
  return pad(Math.floor(value), 13);
}

/** 只接受本模块生成的文件名，避免把任意路径交给压缩与读取。 */
export function isValidLogName(name: string): boolean {
  return new RegExp('^app-[0-9]{13}-[A-Za-z0-9]+\\.log$').test(name);
}

class AppLogsStore {
  private launchId: string = '';
  private startedAt: number = Date.now();
  private dirPath: string = '';
  private crashDirPath: string = '';
  private currentPath: string = '';
  private truncated: boolean = false;
  private appVersion: string = 'unknown';
  private build: string = '0';
  private started: boolean = false;

  private ensureDir(path: string): void {
    if (path.length > 0 && !fileIo.accessSync(path)) {
      fileIo.mkdirSync(path);
    }
  }

  /** 由 start() 注入真实沙箱路径；构造函数里拿不到 context。 */
  getLaunchId(): string {
    return this.launchId;
  }

  /** 本次启动的日志文件；必要时创建目录、清理旧文件。 */
  currentFile(): string {
    if (this.currentPath !== '') return this.currentPath;
    // start() 之前被 JS 调用时还没有沙箱路径，直接返回空串让 append 失败
    if (this.dirPath.length === 0) return '';
    this.ensureDir(this.dirPath);
    const short: string = this.launchId.replace('l-', '').substring(0, 8);
    this.currentPath = this.dirPath + '/app-' + millisText(this.startedAt) + '-' + short + '.log';
    if (!fileIo.accessSync(this.currentPath)) {
      const created = fileIo.openSync(this.currentPath,
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE);
      fileIo.closeSync(created);
    }
    this.trim(this.dirPath, MAX_FILES, '.log');
    return this.currentPath;
  }

  /** 时间倒序的全部日志文件。 */
  list(): AppLogEntry[] {
    this.ensureDir(this.dirPath);
    const names: string[] = fileIo.listFileSync(this.dirPath)
      .filter((name: string) => name.startsWith('app-') && name.endsWith('.log'));
    names.sort((left: string, right: string) => left < right ? 1 : left > right ? -1 : 0);
    const result: AppLogEntry[] = [];
    for (const name of names) {
      const parts: string[] = name.replace('app-', '').split('-');
      result.push({
        name: name,
        size: fileIo.statSync(this.dirPath + '/' + name).size,
        timestamp: Number(parts[0]) || 0,
      });
    }
    return result;
  }

  /** 只保留最新 keep 份；其余删除。 */
  private trim(dir: string, keep: number, suffix: string): void {
    if (dir.length === 0) return;
    const names: string[] = fileIo.listFileSync(dir)
      .filter((name: string) => name.endsWith(suffix));
    names.sort((left: string, right: string) => left < right ? 1 : left > right ? -1 : 0);
    for (let index = keep; index < names.length; index += 1) {
      try {
        fileIo.unlinkSync(dir + '/' + names[index]);
      } catch (error) {
        // 删除失败不影响写入
      }
    }
  }

  /**
   * 同步追加一批行。
   *
   * 单文件写满后只补一次截断记录，之后本文件不再写；下次启动是新文件。
   */
  append(text: string): boolean {
    if (text.length === 0 || this.dirPath.length === 0) return false;
    try {
      const path: string = this.currentFile();
      if (path.length === 0) return false;
      if (this.truncated) return false;
      if (fileIo.statSync(path).size >= MAX_BYTES) {
        this.writeTruncated(path);
        return false;
      }
      const file = fileIo.openSync(path,
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.APPEND);
      try {
        fileIo.writeSync(file.fd, text + '\n');
      } finally {
        fileIo.closeSync(file);
      }
      if (fileIo.statSync(path).size >= MAX_BYTES) {
        this.writeTruncated(path);
      }
      return true;
    } catch (error) {
      // 日志写不进去不能影响业务
      return false;
    }
  }

  private writeTruncated(path: string): void {
    this.truncated = true;
    try {
      const file = fileIo.openSync(path,
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.APPEND);
      try {
        fileIo.writeSync(file.fd,
          '{"ts":' + Date.now() + ',"event":"log.truncated","level":"warn",' +
          '"scope":"applog","reason":"size_limit","bytes":' + MAX_BYTES + '}\n');
      } finally {
        fileIo.closeSync(file);
      }
    } catch (error) {
      // 截断记录写失败也不影响主流程
    }
  }

  /** 写一条原生事件；字段只允许标量。 */
  emit(event: string, level: string, fields: Record<string, string | number | boolean>): void {
    const row: Record<string, string | number | boolean> = {
      'ts': Date.now(),
      'event': event,
      'level': level,
      'scope': 'native',
      'launch_id': this.launchId,
      'platform': 'harmonyos',
      'os_version': this.osVersion(),
      'app_version': this.appVersion,
      'build': this.build,
    };
    const keys: string[] = Object.keys(fields);
    for (const key of keys) {
      row[key] = fields[key];
    }
    try {
      this.append(JSON.stringify(row));
    } catch (error) {
      // 序列化失败也不抛
    }
  }

  private osVersion(): string {
    const display: string = deviceInfo.displayVersion;
    return display.length > 0 ? display : deviceInfo.osFullName;
  }

  private readVersion(): void {
    try {
      const info = bundleManager.getBundleInfoForSelfSync(
        bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      this.appVersion = info.versionName;
      this.build = String(info.versionCode);
    } catch (error) {
      this.appVersion = 'unknown';
      this.build = '0';
    }
  }

  /**
   * 初始化：定 launch id、读版本、写 app.start、订阅崩溃。
   *
   * 由 TurboModule 构造时调用（即 RN worker 上下文），只执行一次。
   * 退出归类靠哨兵文件 launch.json：正常收尾会删掉它（主线程 onDestroy），
   * 下次启动发现它还在，说明上次没有走完收尾。
   */
  attach(context: common.UIAbilityContext): void {
    if (this.started) return;
    this.started = true;
    this.launchId = 'l-' + pad(Math.floor(Date.now() / 1000) % 100000000, 8) +
      pad(Math.floor(Math.random() * 0xffff), 4);
    this.dirPath = context.filesDir + '/app-logs';
    this.crashDirPath = context.filesDir + '/crash-logs';
    this.ensureDir(this.dirPath);
    this.readVersion();
    const lastExit: string = this.classifyPreviousLaunch();
    this.emit('app.start', 'info', {
      'cold': true,
      'last_exit': lastExit,
      'process_start_ms': this.startedAt,
      'build': this.build,
    });
    // 哨兵还在只说明上次没走完收尾，具体是崩溃还是被划掉不猜
    if (lastExit === 'unknown') {
      this.emit('app.exit.summary', 'warn', {
        'reason': 'unknown',
        'timestamp': Date.now(),
      });
    }
    this.saveLaunch();
    this.subscribeCrash();
  }

  private sentinelPath(): string {
    return this.dirPath + '/launch.json';
  }

  private saveLaunch(): void {
    try {
      const file = fileIo.openSync(this.sentinelPath(),
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(file.fd, JSON.stringify({
          'launch_id': this.launchId,
          'started_at': this.startedAt,
          'version': this.appVersion,
        }));
      } finally {
        fileIo.closeSync(file);
      }
    } catch (error) {
      // 哨兵写失败只是失去下次的退出归类，不影响本次
    }
  }

  /**
   * 上次启动是否走完了收尾。
   *
   * 鸿蒙没有 Android ApplicationExitInfo 那样的历史退出原因接口，
   * 判不出来就不猜：只区分 first_run / clean / unfinished，具体是崩溃还是被
   * 划掉由 crash 事件是否送达决定。
   */
  private classifyPreviousLaunch(): string {
    try {
      const path: string = this.sentinelPath();
      // 第一次启动没有哨兵；有哨兵说明上次没走完 onDestroy，归为 unknown
      return fileIo.accessSync(path) ? 'unknown' : 'first_run';
    } catch (error) {
      return 'first_run';
    }
  }



  /** 按官方文档订阅崩溃事件：addWatcher + onReceive。 */
  private subscribeCrash(): void {
    try {
      const watcher: hiAppEvent.Watcher = {
        name: 'monkeyAppCrashWatcher',
        appEventFilters: [
          {
            domain: hiAppEvent.domain.OS,
            names: [hiAppEvent.event.APP_CRASH],
          },
        ],
        onReceive: (domain: string, appEventGroups: Array<hiAppEvent.AppEventGroup>) => {
          for (const group of appEventGroups) {
            for (const info of group.appEventInfos) {
              // params 的静态类型是 Record<string, ParamType>，这里按 Object 读取再做窄化
              this.handleCrash(info.params as Record<string, Object>);
            }
          }
        },
      };
      hiAppEvent.addWatcher(watcher);
    } catch (error) {
      const failure = error as BusinessError;
      hilog.warn(DOMAIN, TAG, 'crash watcher failed: %{public}s', String(failure.message));
    }
  }

  /** 崩溃参数归一；不记异常正文，只留类型、前后台与调用栈帧数。 */
  private handleCrash(params: Record<string, Object>): void {
    try {
      const summary: CrashSummary = this.summarizeCrash(params);
      this.emit('app.crash', 'error', {
        'kind': summary.crashType === 'NativeCrash' ? 'harmony-native-crash' : 'harmony-js-error',
        'fatal': true,
        'foreground': summary.foreground,
        'release_type': summary.releaseType,
        'process_life_time': summary.processLifeTime,
        'exception_name': summary.exceptionName,
        'frames_count': summary.framesCount,
        'occurred_at': Number(params['time'] ?? 0),
      });
      this.archiveCrashFiles(params);
    } catch (error) {
      hilog.warn(DOMAIN, TAG, 'crash handling failed: %{public}s', String(error));
    }
  }

  private summarizeCrash(params: Record<string, Object>): CrashSummary {
    const exception = params['exception'] as Record<string, Object> | undefined;
    let name: string = '';
    let frames: number = 0;
    if (exception !== undefined) {
      const rawName: Object | undefined = exception['name'];
      if (rawName !== undefined) {
        name = String(rawName);
      } else {
        // NativeCrash 的异常名在 signal.name 里
        const signal = exception['signal'] as Record<string, Object> | undefined;
        const signalName: Object | undefined = signal !== undefined ? signal['name'] : undefined;
        name = signalName !== undefined ? String(signalName) : '';
      }
      const rawFrames: Object | undefined = exception['frames'];
      frames = Array.isArray(rawFrames) ? (rawFrames as Object[]).length : 0;
    }
    return {
      crashType: String(params['crash_type'] ?? 'unknown'),
      foreground: params['foreground'] === true,
      releaseType: String(params['release_type'] ?? 'unknown'),
      processLifeTime: Number(params['process_life_time'] ?? 0),
      exceptionName: name,
      framesCount: frames,
    };
  }

  /**
   * 把系统故障日志复制进 crash-logs/ 后删除原文件。
   *
   * 系统侧这些文件总量上限 5 MB，占满后新的崩溃日志会写不进去；
   * 我们只保留最近 5 份，避免自己这边无限增长。
   */
  private archiveCrashFiles(params: Record<string, Object>): void {
    const raw: Object | undefined = params['external_log'];
    if (!Array.isArray(raw)) return;
    const paths: string[] = (raw as Object[]).map((item: Object) => String(item));
    if (paths.length === 0) return;
    this.ensureDir(this.crashDirPath);
    const stamp: string = millisText(Number(params['time'] ?? Date.now()));
    for (let index = 0; index < paths.length; index += 1) {
      try {
        const input = fileIo.openSync(paths[index], fileIo.OpenMode.READ_ONLY);
        try {
          const output = fileIo.openSync(
            this.crashDirPath + '/crash-' + stamp + '-' + index + '.log',
            fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE);
          try {
            fileIo.copyFileSync(input.fd, output.fd);
          } finally {
            fileIo.closeSync(output);
          }
        } finally {
          fileIo.closeSync(input);
        }
        fileIo.unlinkSync(paths[index]);
      } catch (error) {
        // 单个文件失败不影响其它文件
      }
    }
    this.trim(this.crashDirPath, MAX_CRASH_FILES, '.log');
  }

  /**
   * 打包成 ZIP 并交给系统保存面板。
   *
   * 本仓文档快照里没有 ShareKit（systemShare），无法核对签名用法，
   * 因此改用文档明确的 DocumentViewPicker.save()：用户选位置后把 ZIP 存到那里。
   */
  async share(name: string, context: common.UIAbilityContext): Promise<void> {
    if (!isValidLogName(name)) {
      throw new Error('invalid_log_name');
    }
    const source: string = this.dirPath + '/' + name;
    if (!fileIo.accessSync(source)) {
      throw new Error('log_not_found');
    }
    const zipName: string = name.replace('.log', '.zip');
    const zipPath: string = context.cacheDir + '/' + zipName;
    if (fileIo.accessSync(zipPath)) {
      fileIo.unlinkSync(zipPath);
    }
    const options: zlib.Options = {
      level: zlib.CompressLevel.COMPRESS_LEVEL_DEFAULT_COMPRESSION,
    };
    await zlib.compressFile(source, zipPath, options);
    const viewPicker = new picker.DocumentViewPicker(context);
    const saveOptions: picker.DocumentSaveOptions = {
      newFileNames: [zipName],
      fileSuffixChoices: ['ZIP|.zip'],
    };
    const uris: string[] = await viewPicker.save(saveOptions);
    if (uris.length === 0) {
      throw new Error('share_cancelled');
    }
    const output = fileIo.openSync(uris[0],
      fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
    try {
      const input = fileIo.openSync(zipPath, fileIo.OpenMode.READ_ONLY);
      try {
        fileIo.copyFileSync(input.fd, output.fd);
      } finally {
        fileIo.closeSync(input);
      }
    } finally {
      fileIo.closeSync(output);
    }
  }
}

/**
 * 正常收尾：删掉哨兵。
 *
 * 只做一次文件删除，不依赖模块单例——调用方是 UIAbility 主线程，
 * 与 worker 里的实例不是同一个上下文；文件系统是两者唯一的共享介质。
 */
export function markCleanExit(context: common.UIAbilityContext): void {
  try {
    const path: string = context.filesDir + '/app-logs/launch.json';
    if (fileIo.accessSync(path)) {
      fileIo.unlinkSync(path);
    }
  } catch (error) {
    // 删除失败最多让下次误报 unknown
  }
}

/** worker 上下文里的单例；由 TurboModule 构造时 attach。 */
export const appLogs: AppLogsStore = new AppLogsStore();
