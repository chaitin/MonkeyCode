/**
 * [INPUT]: 消息所属会话、跨轮次的文件记录与页面注入的打开入口。
 * [OUTPUT]: 正文与搜索共用稳定的现有连接文件验证适配器与去重的工作区相对路径；重连和一轮结束刷新验证，打开保留来源会话，临时引用还原实际路径。
 * [POS]: 会话正文与 ACP 文件元数据的接线，不直接依赖工作区 feature。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import type { SessionFileChange } from '@monkeyai/protocol'
import { onConnection } from '@/services/acp'
import { clientFileReferences } from '@/services/acp/file-references'
import type { MarkdownFiles } from '@/shared/markdown/Markdown'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import { workspaceAbsolutePath, workspaceRelativePath } from '@/shared/workspace-path'

export function useMessageFiles(sessionId: string | undefined, cwd: string, knownFiles: readonly SessionFileChange[] | undefined, running: boolean, open?: OpenWorkspaceFile): MarkdownFiles | undefined {
  const [connection, setConnection] = useState({ available: true, revision: 0 })
  useEffect(() => onConnection(available => setConnection(value => ({ available, revision: value.revision + 1 }))), [])
  useEffect(() => { if (sessionId) clientFileReferences.invalidate(sessionId) }, [sessionId, running, knownFiles])
  return useMemo(() => sessionId && open ? {
    contextKey: JSON.stringify([sessionId, cwd, connection.revision]),
    root: cwd,
    paths: knownFiles && [...new Set(knownFiles.filter(file => file.operation !== 'deleted').map(file => workspaceRelativePath(file.path, cwd)).filter((path): path is string => Boolean(path)))],
    resolve: async (path, refresh) => {
      // Session connection management owns retries; rendering historical links must not reconnect after logout.
      if (!connection.available) throw new Error('runtime_unavailable')
      return clientFileReferences.resolveCurrent(sessionId, path, refresh)
    },
    open: (file, position) => open(file.path.startsWith('@temporary/') ? workspaceAbsolutePath(file.path, cwd) : file.path, { fileRef: file.fileRef, kind: file.kind, origin: { sessionId, cwd }, position, ...(position && file.kind === 'file' ? { mode: 'content' } : {}) }),
  } : undefined, [sessionId, cwd, knownFiles, open, connection])
}
