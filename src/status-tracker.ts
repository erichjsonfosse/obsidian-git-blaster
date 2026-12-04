export type StatusState = 'idle' | 'pending' | 'syncing' | 'synced' | 'offline' | 'conflict';

export interface StatusTrackerOptions {
  coalesceMs?: number;
}

export function formatStatusBadge(state: StatusState): string {
  switch (state) {
    case 'idle':
      return '💤 Git: Idle';
    case 'pending':
      return '📝 Git: Changes pending';
    case 'syncing':
      return '🔄 Git: Syncing...';
    case 'synced':
      return '✅ Git: Synced';
    case 'offline':
      return '⚠️ Git: Push pending';
    case 'conflict':
      return '❌ Git: Conflict!';
  }
}

export class StatusTracker {
  private readonly checkChanges: () => Promise<boolean>;
  private readonly onRender: (badgeText: string, state: StatusState) => void;
  private readonly coalesceMs: number;

  private currentState: StatusState = 'idle';
  private hasSyncedOnce = false;
  private coalesceTimer: NodeJS.Timeout | null = null;
  private isChecking = false;
  private recheckNeeded = false;
  private disposed = false;

  constructor(
    checkChanges: () => Promise<boolean>,
    onRender: (badgeText: string, state: StatusState) => void,
    options?: StatusTrackerOptions
  ) {
    this.checkChanges = checkChanges;
    this.onRender = onRender;
    this.coalesceMs = options?.coalesceMs ?? 250;
  }

  getState(): StatusState {
    return this.currentState;
  }

  async initialize(): Promise<void> {
    this.applyState('idle', true);
    await this.runBackgroundCheck();
  }

  notifyVaultChange(): void {
    if (this.disposed) {
      return;
    }

    this.clearCoalesceTimer();
    this.coalesceTimer = setTimeout(() => {
      this.coalesceTimer = null;
      void this.runBackgroundCheck();
    }, this.coalesceMs);
  }

  setState(state: StatusState): void {
    if (this.disposed) {
      return;
    }

    if (state === 'syncing') {
      this.clearCoalesceTimer();
    }

    if (state === 'synced') {
      this.hasSyncedOnce = true;
    }

    this.applyState(state);
  }

  async completeSync(): Promise<void> {
    if (this.disposed) {
      return;
    }

    this.hasSyncedOnce = true;
    const dirty = await this.safeCheckChanges();
    if (this.disposed) {
      return;
    }

    this.applyState(dirty ? 'pending' : 'synced');
  }

  async recoverFromError(): Promise<void> {
    if (this.disposed) {
      return;
    }

    const dirty = await this.safeCheckChanges();
    if (this.disposed) {
      return;
    }

    this.applyState(dirty ? 'pending' : 'idle');
  }

  cleanup(): void {
    this.disposed = true;
    this.clearCoalesceTimer();
  }

  private isProtectedState(): boolean {
    return (
      this.currentState === 'syncing' ||
      this.currentState === 'conflict' ||
      this.currentState === 'offline'
    );
  }

  private clearCoalesceTimer(): void {
    if (this.coalesceTimer) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = null;
    }
  }

  private applyState(nextState: StatusState, forceRender = false): void {
    if (this.disposed) {
      return;
    }
    if (!forceRender && this.currentState === nextState) {
      return;
    }
    this.currentState = nextState;
    this.onRender(formatStatusBadge(nextState), nextState);
  }

  private async safeCheckChanges(): Promise<boolean> {
    try {
      return await this.checkChanges();
    } catch {
      return false;
    }
  }

  private async runBackgroundCheck(): Promise<void> {
    if (this.disposed || this.isProtectedState()) {
      return;
    }

    if (this.isChecking) {
      this.recheckNeeded = true;
      return;
    }

    this.isChecking = true;
    try {
      do {
        this.recheckNeeded = false;
        const dirty = await this.safeCheckChanges();

        if (this.disposed || this.isProtectedState()) {
          return;
        }

        if (dirty) {
          this.applyState('pending');
        } else if (this.currentState === 'pending') {
          this.applyState(this.hasSyncedOnce ? 'synced' : 'idle');
        }
      } while (this.recheckNeeded && !this.disposed && !this.isProtectedState());
    } finally {
      this.isChecking = false;
    }
  }
}
