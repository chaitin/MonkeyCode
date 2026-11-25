import { execFileSync } from 'node:child_process'

/** 不受用户的 status.showUntrackedFiles 或 diff.ignoreSubmodules 设置影响。只检查，不替用户清理。 */
export function requireCleanOemWorktree(root) {
  const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'], { encoding: 'utf8' })
  if (dirty) throw new Error('OEM 操作需要干净的 Git 工作区，未执行任何注入或还原。请使用独立工作树。\n' + dirty.trimEnd())
}
