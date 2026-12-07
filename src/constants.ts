import type { GitBlasterSettings } from './interfaces/git-blaster-settings';

export const DEFAULT_SETTINGS: GitBlasterSettings = {
  triggerMode: 'both',
  intervalSeconds: 300,
  debounceSeconds: 5,
  pullBeforeSync: true,
  pullStrategy: 'rebase',
  commitMessageTemplate: '{{vault_name}} backup: {{datetime}} - {{num_files}} files changed',
  remoteName: 'origin',
  branchName: 'main',
};
