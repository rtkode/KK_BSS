/**
 * When the app last saved something. A page's unsaved work is whatever was typed after the
 * last successful write, so a page that saved and then moved on leaves no draft behind.
 * Checks and previews (they write nothing) don't count.
 */
let lastWrite = 0;
const NOT_A_SAVE = /\/(preview|previews|check|estimate|impact|test|test-send|send-test|validate|options|lookup|quote|search|logout)(\/|$|\?)/i;

export function noteWrite(method: string, url: string) {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return;
  try { if (NOT_A_SAVE.test(new URL(url, location.origin).pathname)) return; } catch { /* odd url */ }
  lastWrite = Date.now();
}

export const lastWriteAt = () => lastWrite;
