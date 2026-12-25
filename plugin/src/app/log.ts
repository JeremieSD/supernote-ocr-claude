/**
 * A small log kept in memory and written to a file on the device. There is
 * no console to look at on a Supernote, so this is how problems are traced.
 */

import {atomicWriteText, readTextIfExists, type FsAdapter} from '../core/fs';
import type {Logger} from '../core/sync/types';

const MAX_LINES = 400;

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

function stamp(date: Date): string {
  return (
    date.getFullYear() +
    '-' +
    pad2(date.getMonth() + 1) +
    '-' +
    pad2(date.getDate()) +
    ' ' +
    pad2(date.getHours()) +
    ':' +
    pad2(date.getMinutes()) +
    ':' +
    pad2(date.getSeconds())
  );
}

/** Keeps anything that looks like a credential out of the log. */
export function scrub(message: string): string {
  return message
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1')
    .replace(/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, '$1\u2026')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/=._-]{8,}/gi, '$1 \u2026');
}

export class AppLog implements Logger {
  private lines: string[] = [];
  private dirty = false;
  private hidden: string[] = [];

  constructor(private readonly fs: FsAdapter, private readonly path: string, private readonly now: () => Date) {}

  /**
   * The stored password and token. They are not put into messages anywhere,
   * but a server may repeat one in an error, so they are also removed from
   * every line by value. Very short values are left alone: hiding "a" would
   * only make the log unreadable.
   */
  hide(values: string[]): void {
    this.hidden = values.filter(value => value.length >= 4);
  }

  private add(level: string, message: string): void {
    let text = scrub(message);
    for (const value of this.hidden) {
      text = text.split(value).join('\u2026');
    }
    this.lines.push(stamp(this.now()) + ' ' + level + ' ' + text.replace(/\s*\n\s*/g, ' '));
    if (this.lines.length > MAX_LINES) {
      this.lines.splice(0, this.lines.length - MAX_LINES);
    }
    this.dirty = true;
  }

  info(message: string): void {
    this.add('info ', message);
  }

  warn(message: string): void {
    this.add('warn ', message);
  }

  error(message: string): void {
    this.add('ERROR', message);
  }

  /** Newest last. */
  all(): string[] {
    return this.lines.slice();
  }

  async load(): Promise<void> {
    try {
      const text = await readTextIfExists(this.fs, this.path);
      if (text) {
        const old = text.split('\n').filter(line => line.length > 0);
        this.lines = old.concat(this.lines).slice(-MAX_LINES);
      }
    } catch {
      // A log that cannot be read is not worth failing over.
    }
  }

  /** Writes the log to its file. Never throws. */
  async flush(): Promise<void> {
    if (!this.dirty) {
      return;
    }
    this.dirty = false;
    try {
      await atomicWriteText(this.fs, this.path, this.lines.join('\n') + '\n');
    } catch {
      this.dirty = true;
    }
  }

  async clear(): Promise<void> {
    this.lines = [];
    this.dirty = true;
    await this.flush();
  }
}
