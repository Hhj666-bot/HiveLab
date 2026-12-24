/** Read-only Git information shown in the tool sidebar's Git panel. */
export interface GitChange {
  path: string;
  /** Porcelain v1 status letters: index (staged) and worktree. '?' is untracked. */
  index: string; worktree: string;
  from?: string;
}
export interface GitCommit { hash: string; author: string; date: string; subject: string }
export interface GitStatus {
  repository: boolean; directory: string; top?: string;
  branch: string; upstream?: string; ahead: number; behind: number;
  changes: GitChange[]; commits: GitCommit[];
  error?: string;
}
export interface GitDiff { path: string; staged: boolean; text: string; truncated: boolean }
export const GIT_METHODS = ['git.status', 'git.diff'] as const;
