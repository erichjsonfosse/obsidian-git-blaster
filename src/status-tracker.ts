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
  private transitionId = 0;
  private changeSeq = 0;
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

    this.changeSeq++;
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

    this.transitionId++;

    if (this.isStateProtected(state)) {
      this.clearCoalesceTimer();
      this.recheckNeeded = false;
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

    const idAtStart = ++this.transitionId;
    const changeSeqAtStart = this.changeSeq;
    this.hasSyncedOnce = true;
    const dirty = await this.safeCheckChanges();
    if (this.disposed || this.transitionId !== idAtStart) {
      return;
    }

    this.applyState(dirty ? 'pending' : 'synced');
    if (!dirty && this.changeSeq !== changeSeqAtStart && this.coalesceTimer === null) {
      void this.runBackgroundCheck();
    }
  }

  async recoverFromError(): Promise<void> {
    if (this.disposed) {
      return;
    }

    const idAtStart = ++this.transitionId;
    const changeSeqAtStart = this.changeSeq;
    const dirty = await this.safeCheckChanges();
    if (this.disposed || this.transitionId !== idAtStart) {
      return;
    }

    this.applyState(dirty ? 'pending' : 'idle');
    if (!dirty && this.changeSeq !== changeSeqAtStart && this.coalesceTimer === null) {
      void this.runBackgroundCheck();
    }
  }

  cleanup(): void {
    this.disposed = true;
    this.clearCoalesceTimer();
  }

  private isStateProtected(state: StatusState): boolean {
    return state === 'syncing' || state === 'conflict' || state === 'offline';
  }

  private isProtectedState(): boolean {
    return this.isStateProtected(this.currentState);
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
        const idBeforeCheck = this.transitionId;
        const dirty = await this.safeCheckChanges();

        if (this.disposed || this.isProtectedState()) {
          return;
        }

        if (this.transitionId !== idBeforeCheck) {
          continue;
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
