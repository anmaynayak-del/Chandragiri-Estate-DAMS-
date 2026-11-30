import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const ts = require('typescript');
const source = fs.readFileSync(new URL('../../frontend/src/lib/useRecordedVoice.ts', import.meta.url), 'utf8');
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function harness({ denied = false, fail = false, bytes = 150 } = {}) {
  const states: unknown[][] = []; const cleanups: Array<() => void> = []; const timers = new Map<number, () => void>();
  const requests: any[] = []; const transcripts: string[] = []; let stoppedTracks = 0; let last: FakeRecorder;
  class FakeRecorder {
    static isTypeSupported(type: string) { return type === 'audio/webm;codecs=opus'; }
    state = 'inactive'; ondataavailable: any; onerror: any; onstop: any; stopped: Promise<unknown> = Promise.resolve();
    constructor() { last = this; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob([Buffer.alloc(bytes, 1)]) }); this.stopped = Promise.resolve(this.onstop?.()); }
  }
  class Reader { result = ''; onload: any; onerror: any; readAsDataURL(blob: Blob) { void blob.arrayBuffer().then((buffer) => { this.result = `data:audio/webm;base64,${Buffer.from(buffer).toString('base64')}`; this.onload(); }); } }
  const module = { exports: {} as any };
  const context = vm.createContext({ exports: module.exports, module, Blob, FileReader: Reader, DOMException, Error, MediaRecorder: FakeRecorder,
    navigator: { mediaDevices: { getUserMedia: async () => { if (denied) throw new DOMException('Denied', 'NotAllowedError'); return { getTracks: () => [{ stop: () => stoppedTracks++ }] }; } } },
    setTimeout: (callback: () => void, duration: number) => { assert.equal(duration, 30000); timers.set(1, callback); return 1; }, clearTimeout: (id: number) => timers.delete(id),
    require: (name: string) => name === 'react' ? {
      useCallback: (callback: unknown) => callback, useRef: (current: unknown) => ({ current }),
      useState: (initial: unknown) => { const changes = [initial]; states.push(changes); return [initial, (value: unknown) => changes.push(value)]; },
      useEffect: (effect: () => (() => void)) => cleanups.push(effect()),
    } : { request: async (path: string, options: any) => { requests.push({ path, body: JSON.parse(options.body) }); if (fail) throw new Error('AI unavailable'); return { text: 'Asha full day' }; } },
  });
  vm.runInContext(javascript, context);
  const voice = module.exports.useRecordedVoice('kn-IN', (text: string) => transcripts.push(text));
  return { voice, states, timers, requests, transcripts, cleanup: () => cleanups.forEach((fn) => fn()), recorder: () => last!, stoppedTracks: () => stoppedTracks };
}
const normal = harness(); await normal.voice.toggle(); assert.equal(normal.recorder().state, 'recording');
await normal.voice.toggle(); await normal.recorder().stopped;
assert.deepEqual(normal.transcripts, ['Asha full day']); assert.equal(normal.requests.length, 1);
assert.equal(normal.requests[0].path, '/ai/transcribe'); assert.equal(normal.requests[0].body.language, 'kn-IN'); assert.equal(normal.requests[0].body.mimeType, 'audio/webm');
assert.equal(normal.stoppedTracks(), 1); assert.equal(normal.timers.size, 0); assert.equal(normal.states[0].at(-1), 'idle');
const auto = harness(); await auto.voice.toggle(); auto.timers.get(1)!(); await auto.recorder().stopped; assert.equal(auto.requests.length, 1);
const cancel = harness(); await cancel.voice.toggle(); cancel.cleanup(); await cancel.recorder().stopped; assert.equal(cancel.requests.length, 0); assert.equal(cancel.stoppedTracks(), 1);
const permission = harness({ denied: true }); await permission.voice.toggle(); assert.match(String(permission.states[1].at(-1)), /Allow microphone/); assert.equal(permission.requests.length, 0);
const oversized = harness({ bytes: 180001 }); await oversized.voice.toggle(); await oversized.voice.toggle(); await oversized.recorder().stopped; assert.equal(oversized.requests.length, 0); assert.match(String(oversized.states[1].at(-1)), /too large/);
const failure = harness({ fail: true }); await failure.voice.toggle(); await failure.voice.toggle(); await failure.recorder().stopped; assert.deepEqual(failure.transcripts, []); assert.match(String(failure.states[1].at(-1)), /AI unavailable/); assert.equal(failure.stoppedTracks(), 1);
console.log('PASS: recorded voice transcription, language/MIME, auto-stop, microphone cleanup, permission errors, size limits and provider failures.');
