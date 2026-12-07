import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { GitManager } from '../src/git-manager';

describe('GitManager', () => {
  const testDir = path.join(__dirname, 'test-sandbox-repo');
  let git: GitManager;

  beforeEach(() => {
    fs.mkdirSync(testDir, { recursive: true });
    execSync('git init', { cwd: testDir });
    execSync('git config user.name "Tester"', { cwd: testDir });
    execSync('git config user.email "test@tester.com"', { cwd: testDir });
    git = new GitManager(testDir);
  });

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  it('detects that initial state has no changes', async () => {
    const hasChanges = await git.hasChanges();
    assert.strictEqual(hasChanges, false);
  });

  it('detects untracked changes after creating a file', async () => {
    fs.writeFileSync(path.join(testDir, 'note.md'), 'Hello world');
    const hasChanges = await git.hasChanges();
    assert.strictEqual(hasChanges, true);
  });

  it('matches modified files count exactly', async () => {
    fs.writeFileSync(path.join(testDir, 'note.md'), 'Hello world');
    const count = await git.getModifiedFilesCount();
    assert.strictEqual(count, 1);
  });

  it('cleans status after committing modifications', async () => {
    fs.writeFileSync(path.join(testDir, 'note.md'), 'Hello world');
    await git.commit('Initial note commit');
    const hasChanges = await git.hasChanges();
    assert.strictEqual(hasChanges, false);
  });

  it('saves commits in git log', async () => {
    fs.writeFileSync(path.join(testDir, 'note.md'), 'Hello world');
    await git.commit('Initial note commit');
    const logOutput = execSync('git log -n 1 --oneline', { cwd: testDir }).toString();
    assert.match(logOutput, /Initial note commit/);
  });

  it('runs abortMerge cleanly without throwing errors when no merge is active', async () => {
    await assert.doesNotReject(async () => {
      await git.abortMerge();
    });
  });

  it('identifies offline errors when pulling from unreachable remote', async () => {
    execSync('git remote add origin https://unreachable.invalid/repo.git', { cwd: testDir });
    const result = await git.pull('origin', 'main');
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.conflict, false);
    assert.strictEqual(result.offline, true);
  });

  it('ignores uncommitted changes in sibling directories outside the vault path', async () => {
    const vaultDir = path.join(testDir, 'vault-a');
    const siblingDir = path.join(testDir, 'vault-b');
    fs.mkdirSync(vaultDir, { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });

    fs.writeFileSync(path.join(siblingDir, 'outside.md'), 'Sibling vault change');

    const vaultGit = new GitManager(vaultDir);
    assert.strictEqual(await vaultGit.hasChanges(), false);
    assert.strictEqual(await vaultGit.getModifiedFilesCount(), 0);
  });
});
