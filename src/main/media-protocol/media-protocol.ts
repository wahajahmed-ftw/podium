import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { protocol, type CustomScheme } from 'electron';
import { RECORDING, sessionDir } from '@main/session-store/session-store';

/** Standard + stream, so <audio> can seek with range requests; the CSP allows `media:` in media-src only. */
export const MEDIA_SCHEME: CustomScheme = { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } };

/** The only files the renderer may load, by name. */
// audio.wav is the decoded 16 kHz copy the transcript was timed on, so the report replays from exact word times.
const FILES: Record<string, string> = { [RECORDING]: 'audio/webm', 'audio.wav': 'audio/wav' };

/** media://session/<uuid>/<allowlisted file> → that file under `root`, or null for anything else. */
export function mediaFile(root: string, url: string): { file: string; type: string } | null {
  try {
    const u = new URL(url);
    const [, id, name, ...rest] = u.pathname.split('/');
    if (u.host !== 'session' || rest.length || !Object.hasOwn(FILES, name)) return null;
    return { file: path.join(sessionDir(root, id), name), type: FILES[name] };
  } catch {
    return null; // a bad URL, or an id that is not a uuid
  }
}

/** One `bytes=` range, clamped to the file. null means send the whole file (no range, or a form we don't serve). */
export function parseRange(header: string | null, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end ? 'unsatisfiable' : { start, end };
}

export function serveMedia(root: string): void {
  protocol.handle('media', (request) => {
    const target = mediaFile(root, request.url);
    const size = target ? statSync(target.file, { throwIfNoEntry: false })?.size : undefined;
    if (!target || size === undefined) return new Response('Not found', { status: 404 });
    const range = parseRange(request.headers.get('range'), size);
    if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const { start, end } = range ?? { start: 0, end: size - 1 };
    const body = end >= start ? (Readable.toWeb(createReadStream(target.file, { start, end })) as ReadableStream) : null;
    const headers: Record<string, string> = { 'Content-Type': target.type, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes' };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    return new Response(body, { status: range ? 206 : 200, headers });
  });
}
