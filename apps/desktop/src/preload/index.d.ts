export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  runtime: 'starting' | 'ready' | 'exited'
}

export interface MonkeyAIApi {
  getAppInfo: () => Promise<AppInfo>
}

declare global {
  interface Window {
    monkeyai: MonkeyAIApi
  }
}
