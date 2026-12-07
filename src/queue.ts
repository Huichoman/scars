// Writing a proposal to a queue slot: docs/specification.md §5.1, items 3 to 6, and ADR-0004.
// The server has write access to the queue and no read access, so it never lists it: it finds a free
// slot by trying to create each one.
import { closeSync, fstatSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { LIMITS } from './limits.js';

export interface SlotStats { isFile(): boolean; isDirectory(): boolean; readonly nlink: number }

export interface SlotFiles {
  openSync(path: string, flags: string): number;
  fstatSync(fd: number): SlotStats;
  writeSync(fd: number, buffer: Uint8Array, offset: number, length: number): number;
  closeSync(fd: number): void;
}

export const NODE_FILES: SlotFiles = { openSync, fstatSync, writeSync, closeSync };

export type Written = { readonly ok: true; readonly slot: string } | { readonly ok: false; readonly reason: string };

const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

export class Queue {
  private stopped: string | undefined;

  constructor(
    private readonly folder: string,
    private readonly report: (message: string) => void,
    private readonly files: SlotFiles = NODE_FILES,
  ) {}

  write(bytes: Uint8Array): Written {
    if (this.stopped !== undefined) return { ok: false, reason: `proposals are refused until the server restarts: ${this.stopped}` };
    for (let n = 1; n <= LIMITS.queueSlots; n++) {
      const slot = `${String(n).padStart(4, '0')}.json`;
      let fd: number;
      try {
        fd = this.files.openSync(join(this.folder, slot), 'wx');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
        return { ok: false, reason: `could not create slot ${slot}: ${errorCode(e)}` };
      }
      return this.fill(fd, slot, bytes);
    }
    return { ok: false, reason: `queue full: all ${String(LIMITS.queueSlots)} slots are taken` };
  }

  // The slot is reported as written only after every byte is written and the file is closed. A failure
  // after creating it leaves a file a reviewer will find incomplete, so the reason says so.
  private fill(fd: number, slot: string, bytes: Uint8Array): Written {
    let failure: string | undefined;
    try {
      const stats = this.files.fstatSync(fd);
      if (!stats.isFile() || stats.nlink !== 1) failure = this.stop(slot, stats);
      else {
        for (let done = 0; done < bytes.length;) {
          const count = this.files.writeSync(fd, bytes, done, bytes.length - done);
          if (count <= 0) throw new Error('the system wrote no bytes');
          done += count;
        }
      }
    } catch (e) {
      failure = `could not write slot ${slot}: ${errorCode(e)}; it may hold a partial proposal`;
    }
    try {
      this.files.closeSync(fd);
    } catch (e) {
      failure ??= `could not close slot ${slot}: ${errorCode(e)}; it may hold a partial proposal`;
    }
    return failure === undefined ? { ok: true, slot } : { ok: false, reason: failure };
  }

  // What was opened is not a file this server created: another process is planting links in the queue
  // (on Windows, `wx` on a dangling junction creates a folder at its target). Stop proposals until restart.
  private stop(slot: string, stats: SlotStats): string {
    const found = stats.isDirectory() ? 'a folder' : stats.isFile() ? `a file with ${String(stats.nlink)} links` : 'not a file';
    this.stopped = `slot ${slot} is not a regular file with a single link (found ${found}); something else is writing to the queue`;
    this.report(`scars: proposals stopped: ${this.stopped}`);
    return this.stopped;
  }
}
