/**
 * SCRIPTED: Simple exclusive lock so overlapping overnight runs exit cleanly.
 * Uses mkdir atomic create (works on macOS / Linux without flock).
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface LockHandle {
  lockDir: string;
  release: () => void;
}

export class LockBusyError extends Error {
  constructor(lockDir: string, holderPid?: string) {
    super(
      holderPid
        ? `lock busy: ${lockDir} (holder pid ${holderPid})`
        : `lock busy: ${lockDir}`,
    );
    this.name = "LockBusyError";
  }
}

export function defaultLockPath(configDir: string): string {
  return join(configDir, "run.lock");
}

/**
 * Acquire an exclusive lock directory. Throws LockBusyError if held.
 * Stale locks (dead PID) are removed automatically when possible.
 */
export function acquireLock(lockDir: string, pid = process.pid): LockHandle {
  mkdirSync(dirname(lockDir), { recursive: true });
  try {
    mkdirSync(lockDir);
  } catch {
    const holder = readHolderPid(lockDir);
    if (holder != null && !pidAlive(holder)) {
      // Stale lock from a crashed run — clear and retry once.
      rmSync(lockDir, { recursive: true, force: true });
      try {
        mkdirSync(lockDir);
      } catch {
        throw new LockBusyError(lockDir, readHolderPid(lockDir) ?? undefined);
      }
    } else {
      throw new LockBusyError(lockDir, holder ?? undefined);
    }
  }
  writeFileSync(join(lockDir, "pid"), `${pid}\n`);
  return {
    lockDir,
    release: () => {
      try {
        rmSync(lockDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

function readHolderPid(lockDir: string): string | null {
  try {
    const raw = readFileSync(join(lockDir, "pid"), "utf8").trim();
    return raw || null;
  } catch {
    return null;
  }
}

function pidAlive(pidStr: string): boolean {
  const pid = Number.parseInt(pidStr, 10);
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function lockExists(lockDir: string): boolean {
  return existsSync(lockDir);
}
