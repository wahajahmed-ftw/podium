#!/usr/bin/env node
// Puts MediaPipe's face model and WASM where the renderer serves them from (src/renderer/public/mediapipe/, gitignored), so
// nothing loads from a CDN at runtime. The WASM comes from the pinned @mediapipe/tasks-vision package; the model is downloaded
// once and kept only if its sha256 matches. Runs on npm install (postinstall); safe to re-run.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const MODEL_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff';
const out = new URL('../src/renderer/public/mediapipe/', import.meta.url);
const pkg = new URL('../node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

mkdirSync(new URL('wasm/', out), { recursive: true });
// The ES-module loader: the face worker is a module worker (FilesetResolver.forVisionTasks(…, true)).
for (const file of ['vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm']) copyFileSync(new URL(file, pkg), new URL(`wasm/${file}`, out));

const model = new URL('face_landmarker.task', out);
if (!existsSync(model) || sha256(readFileSync(model)) !== MODEL_SHA256) {
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`face_landmarker.task download failed: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (sha256(bytes) !== MODEL_SHA256) throw new Error('face_landmarker.task checksum mismatch; not saved');
  writeFileSync(model, bytes);
  console.log('mediapipe: face_landmarker.task downloaded');
}
