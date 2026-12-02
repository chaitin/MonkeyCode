import { execFileSync } from 'node:child_process'

/** OEM 不修改子模块；只检查主仓库的文件，不清理 runner 复用的子模块工作区。 */
export function requireCleanOemWorktree(root) {
  const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=all'], { encoding: 'utf8' })
  if (dirty) throw new Error('OEM 操作需要干净的 Git 工作区，未执行任何注入或还原。请使用独立工作树。\n' + dirty.trimEnd())
}
