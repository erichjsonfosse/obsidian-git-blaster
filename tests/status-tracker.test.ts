import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatStatusBadge, StatusState, StatusTracker } from '../src/status-tracker';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('StatusTracker', () => {
  it('formats all status badge states accurately', () => {
    assert.strictEqual(formatStatusBadge('idle'), '💤 Git: Idle');
    assert.strictEqual(formatStatusBadge('pending'), '📝 Git: Changes pending');
    assert.strictEqual(formatStatusBadge('syncing'), '🔄 Git: Syncing...');
    assert.strictEqual(formatStatusBadge('synced'), '✅ Git: Synced');
    assert.strictEqual(formatStatusBadge('offline'), '⚠️ Git: Push pending');
    assert.strictEqual(formatStatusBadge('conflict'), '❌ Git: Conflict!');
  });

  it('initializes to idle when clean and transitions to pending when dirty on startup', async () => {
    const cleanRenders: StatusState[] = [];
    const cleanTracker = new StatusTracker(
      async () => false,
      (_text, state) => cleanRenders.push(state),
      { coalesceMs: 20 }
    );
    await cleanTracker.initialize();
    assert.deepStrictEqual(cleanRenders, ['idle']);
    cleanTracker.cleanup();

    const dirtyRenders: StatusState[] = [];
    const dirtyTracker = new StatusTracker(
      async () => true,
      (_text, state) => dirtyRenders.push(state),
      { coalesceMs: 20 }
    );
    await dirtyTracker.initialize();
    assert.deepStrictEqual(dirtyRenders, ['idle', 'pending']);
    dirtyTracker.cleanup();
  });

  it('does not overwrite syncing if sync starts while initialize is awaiting checkChanges', async () => {
    let resolveCheck!: (val: boolean) => void;
    const renders: StatusState[] = [];
    const tracker = new StatusTracker(
      () => new Promise<boolean>((r) => { resolveCheck = r; }),
      (_text, state) => renders.push(state),
      { coalesceMs: 20 }
    );

    const initPromise = tracker.initialize();
    tracker.setState('syncing');
    resolveCheck(true);
    await initPromise;

    assert.strictEqual(tracker.getState(), 'syncing');
    assert.deepStrictEqual(renders, ['idle', 'syncing']);
    tracker.cleanup();
  });

  it('coalesces rapid vault events into a single checkChanges call and transitions synced -> pending', async () => {
    let checkCalls = 0;
    let dirty = false;
    const renders: string[] = [];

    const tracker = new StatusTracker(
      async () => {
        checkCalls++;
        return dirty;
      },
      (text) => renders.push(text),
      { coalesceMs: 30 }
    );

    await tracker.initialize();
    await tracker.completeSync();
    checkCalls = 0;
    renders.length = 0;

    dirty = true;
    tracker.notifyVaultChange();
    tracker.notifyVaultChange();
    tracker.notifyVaultChange();

    assert.strictEqual(checkCalls, 0);
    await wait(55);

    assert.strictEqual(checkCalls, 1);
    assert.strictEqual(tracker.getState(), 'pending');
    assert.deepStrictEqual(renders, ['📝 Git: Changes pending']);
    tracker.cleanup();
  });

  it('ignores gitignored file events without badge flicker and reverts pending on undo', async () => {
    let dirty = false;
    const states: StatusState[] = [];
    const tracker = new StatusTracker(
      async () => dirty,
      (_text, state) => states.push(state),
      { coalesceMs: 20 }
    );

    await tracker.initialize();
    states.length = 0;

    // Git-ignored change while idle -> no state transition
    tracker.notifyVaultChange();
    await wait(40);
    assert.deepStrictEqual(states, []);

    // Real edit before any sync -> pending, then undone -> back to idle
    dirty = true;
    tracker.notifyVaultChange();
    await wait(40);
    dirty = false;
    tracker.notifyVaultChange();
    await wait(40);
    assert.deepStrictEqual(states, ['pending', 'idle']);

    // Complete a sync -> synced, then edit -> pending, then undone -> back to synced
    await tracker.completeSync();
    states.length = 0;
    dirty = true;
    tracker.notifyVaultChange();
    await wait(40);
    dirty = false;
    tracker.notifyVaultChange();
    await wait(40);
    assert.deepStrictEqual(states, ['pending', 'synced']);
    tracker.cleanup();
  });

  it('protects syncing, conflict, and offline states from background vault change checks', async () => {
    const tracker = new StatusTracker(
      async () => true,
      () => {},
      { coalesceMs: 20 }
    );

    for (const protectedState of ['syncing', 'conflict', 'offline'] as const) {
      tracker.setState(protectedState);
      tracker.notifyVaultChange();
      await wait(40);
      assert.strictEqual(tracker.getState(), protectedState);
    }

    tracker.cleanup();
  });

  it('transitions syncing -> pending when edits happened mid-sync during completeSync()', async () => {
    let dirty = true;
    const tracker = new StatusTracker(
      async () => dirty,
      () => {},
      { coalesceMs: 20 }
    );

    tracker.setState('syncing');
    await tracker.completeSync();
    assert.strictEqual(tracker.getState(), 'pending');

    // Subsequent undo should know a sync already completed and return to synced
    dirty = false;
    tracker.notifyVaultChange();
    await wait(40);
    assert.strictEqual(tracker.getState(), 'synced');
    tracker.cleanup();
  });

  it('queues a follow-up check when notifyVaultChange fires during an in-flight checkChanges call', async () => {
    let callCount = 0;
    let resolveFirst!: (val: boolean) => void;
    const tracker = new StatusTracker(
      () => {
        callCount++;
        if (callCount === 1) {
          return new Promise<boolean>((r) => { resolveFirst = r; });
        }
        return Promise.resolve(true);
      },
      () => {},
      { coalesceMs: 15 }
    );

    tracker.setState('synced');
    tracker.notifyVaultChange();
    await wait(25);
    assert.strictEqual(callCount, 1);

    // Trigger another change while first checkChanges is still in-flight
    tracker.notifyVaultChange();
    await wait(25);

    // First check saw clean (false), follow-up check sees dirty (true)
    resolveFirst(false);
    await wait(20);

    assert.strictEqual(callCount, 2);
    assert.strictEqual(tracker.getState(), 'pending');
    tracker.cleanup();
  });

  it('recovers from sync error into pending when dirty and idle when clean, and stops rendering after cleanup', async () => {
    let dirty = true;
    let renderCount = 0;
    const tracker = new StatusTracker(
      async () => dirty,
      () => { renderCount++; },
      { coalesceMs: 20 }
    );

    tracker.setState('syncing');
    await tracker.recoverFromError();
    assert.strictEqual(tracker.getState(), 'pending');

    dirty = false;
    tracker.setState('syncing');
    await tracker.recoverFromError();
    assert.strictEqual(tracker.getState(), 'idle');

    const countBeforeCleanup = renderCount;
    dirty = true;
    tracker.notifyVaultChange();
    tracker.cleanup();
    await wait(40);
    assert.strictEqual(renderCount, countBeforeCleanup);
  });

  it('discards stale pre-sync checkChanges result if sync starts and finishes before it resolves', async () => {
    let callCount = 0;
    let resolveInitCheck!: (val: boolean) => void;
    const states: StatusState[] = [];

    const tracker = new StatusTracker(
      () => {
        callCount++;
        if (callCount === 1) {
          return new Promise<boolean>((r) => { resolveInitCheck = r; });
        }
        return Promise.resolve(false);
      },
      (_text, state) => states.push(state),
      { coalesceMs: 15 }
    );

    const initPromise = tracker.initialize();
    tracker.setState('syncing');
    await tracker.completeSync();
    assert.strictEqual(tracker.getState(), 'synced');

    // Stale pre-sync check resolves dirty=true after sync already completed cleanly
    resolveInitCheck(true);
    await initPromise;

    assert.strictEqual(tracker.getState(), 'synced');
    assert.deepStrictEqual(states, ['idle', 'syncing', 'synced']);
    tracker.cleanup();
  });

  it('does not overwrite a new syncing state if setState("syncing") runs while completeSync awaits checkChanges', async () => {
    let resolveCompletionCheck!: (val: boolean) => void;
    const states: StatusState[] = [];

    const tracker = new StatusTracker(
      () => new Promise<boolean>((r) => { resolveCompletionCheck = r; }),
      (_text, state) => states.push(state),
      { coalesceMs: 15 }
    );

    tracker.setState('syncing');
    const completePromise = tracker.completeSync();

    // Another sync starts before completeSync's checkChanges settles
    tracker.setState('syncing');
    resolveCompletionCheck(false);
    await completePromise;

    assert.strictEqual(tracker.getState(), 'syncing');
    assert.deepStrictEqual(states, ['syncing']);
    tracker.cleanup();
  });

  it('re-checks working tree if vault change coalesces while completeSync is awaiting a slow checkChanges', async () => {
    let callCount = 0;
    let resolveSlowCompletionCheck!: (val: boolean) => void;

    const tracker = new StatusTracker(
      () => {
        callCount++;
        if (callCount === 1) {
          return new Promise<boolean>((r) => { resolveSlowCompletionCheck = r; });
        }
        return Promise.resolve(true);
      },
      () => {},
      { coalesceMs: 15 }
    );

    tracker.setState('syncing');
    const completePromise = tracker.completeSync();

    // Vault edit arrives and its coalesce timer elapses while completeSync is still awaiting call #1
    tracker.notifyVaultChange();
    await wait(25);

    // Call #1 (snapshotted before the edit) resolves clean (false)
    resolveSlowCompletionCheck(false);
    await completePromise;
    await wait(10);

    assert.strictEqual(callCount, 2);
    assert.strictEqual(tracker.getState(), 'pending');
    tracker.cleanup();
  });

  it('handles rejected checkChanges promises safely and suppresses renders from in-flight checks after cleanup', async () => {
    let resolveInFlight!: (val: boolean) => void;
    let shouldReject = true;
    const renders: StatusState[] = [];

    const tracker = new StatusTracker(
      () => {
        if (shouldReject) {
          return Promise.reject(new Error('git status failed'));
        }
        return new Promise<boolean>((r) => { resolveInFlight = r; });
      },
      (_text, state) => renders.push(state),
      { coalesceMs: 15 }
    );

    await assert.doesNotReject(() => tracker.initialize());
    assert.strictEqual(tracker.getState(), 'idle');

    shouldReject = false;
    renders.length = 0;
    tracker.notifyVaultChange();
    await wait(25);

    // Check is now in-flight; unload plugin before it resolves
    tracker.cleanup();
    resolveInFlight(true);
    await wait(10);

    assert.deepStrictEqual(renders, []);
  });
});
