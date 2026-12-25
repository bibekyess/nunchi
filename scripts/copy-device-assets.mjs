#!/usr/bin/env node
// Copies the WebGPU build of onnxruntime-web into public/ort, so the on-device models load it from
// our own origin. It is a different version from the one speech detection uses (public/vad): the one
// transformers.js needs. Runs on postinstall.
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const from = join(process.cwd(), 'node_modules', 'onnxruntime-web-device', 'dist');
const out = join(process.cwd(), 'public', 'ort');
const files = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];

await mkdir(out, { recursive: true });
for (const name of files) await copyFile(join(from, name), join(out, name));
console.log(`copied ${files.length} on-device runtime files to public/ort`);
