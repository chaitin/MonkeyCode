// 客户端 ↔ 运行时（ACP 扩展）、main ↔ renderer（IPC contracts）的类型与 schema 放这里。
export const PROTOCOL_VERSION = '0.1.0'
export type {
  SessionStatus,
  SessionPermissionMode,
  ToolStatus,
  StoredToolCall,
  MessagePart,
  StoredMessage,
  SessionInfo,
  NewSessionOptions,
  EngineMessage,
  SessionEvent,
  SessionHistoryPage,
  SessionStateNotification,
} from './sessions'
export type { ResourceCategory, ResourceOwnership, ShareResourcesInput } from './resources'
export type { HttpRequestTrace } from './diagnostics'
export type {
  AgentModel,
  ModelCapabilities,
  ModelDirectory,
  ModelListing,
  ModelProtocol,
  ModelThinking,
  ThinkingEffort,
  UserModel,
  UserModelInput,
  CreateUserModelInput,
  UserSummary,
  SearchUsersResponse,
  GatewayKey,
  ConfigStatus,
} from './models'
export type { Project, ProjectInput } from './projects'
