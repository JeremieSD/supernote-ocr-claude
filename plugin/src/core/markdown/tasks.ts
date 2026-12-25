/**
 * Ticking a task in the reader changes exactly one character of the note and
 * nothing else: line endings, indentation and every other line stay as they
 * are, so the edit merges cleanly with whatever Obsidian does to the file.
 */

const TASK_LINE = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)(.)(\].*)$/;

export interface TaskToggle {
  text: string;
  /** State of the task after the change. */
  checked: boolean;
}

/**
 * Toggles the task on the given line (0-based, as reported by the parser).
 * Returns null when that line is not a task, for example because the note
 * changed underneath the reader.
 */
export function toggleTask(source: string, line: number): TaskToggle | null {
  const lines = source.split('\n');
  if (line < 0 || line >= lines.length) {
    return null;
  }
  let raw = lines[line];
  let ending = '';
  if (raw.endsWith('\r')) {
    ending = '\r';
    raw = raw.slice(0, -1);
  }
  let prefix = '';
  if (line === 0 && raw.charCodeAt(0) === 0xfeff) {
    prefix = '\ufeff';
    raw = raw.slice(1);
  }
  const match = TASK_LINE.exec(raw);
  if (!match) {
    return null;
  }
  const checked = match[2] === ' ';
  lines[line] = prefix + match[1] + (checked ? 'x' : ' ') + match[3] + ending;
  return {text: lines.join('\n'), checked};
}

/** Whether the line is a task, and if so whether it is ticked. */
export function taskState(source: string, line: number): boolean | null {
  const lines = source.split('\n');
  if (line < 0 || line >= lines.length) {
    return null;
  }
  const match = TASK_LINE.exec(lines[line].replace(/\r$/, '').replace(/^\ufeff/, ''));
  return match ? match[2] !== ' ' : null;
}
