import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { libtvDetail, libtvSettings, validateLibTvInputs, wanArguments, wanCommand, parseOutput } from './adapters.mjs';

for (const location of ['node', 'path', 'appdata', 'override']) {
  test(`Wan finds the ${location} installation without a command shell`, t => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'uvb-wan-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const prefix = path.join(directory, 'npm prefix');
    const entry = path.join(prefix, 'node_modules/@wan-ai/cli/dist/index.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, '');
    const execPath = path.join(location === 'node' ? prefix : directory, 'node.exe');
    const env = location === 'path' ? { Path: prefix }
      : location === 'appdata' ? { APPDATA: directory }
        : location === 'override' ? { WAN_CLI_ENTRY: entry } : {};
    const expectedEntry = location === 'appdata' ? path.join(directory, 'npm/node_modules/@wan-ai/cli/dist/index.js') : entry;
    if (location === 'appdata') {
      mkdirSync(path.dirname(expectedEntry), { recursive: true });
      writeFileSync(expectedEntry, '');
    }
    assert.deepEqual(wanCommand({ env, execPath, platform: 'win32' }), { command: execPath, prefix: [expectedEntry] });
  });
}

test('Wan reports missing installations and invalid overrides clearly', () => {
  const execPath = path.join(os.tmpdir(), 'uvb-missing-wan', 'node.exe');
  assert.throws(() => wanCommand({ env: {}, execPath, platform: 'win32' }), /未找到 Wan CLI/);
  assert.throws(() => wanCommand({ env: { WAN_CLI_ENTRY: `${execPath}.missing` }, execPath, platform: 'win32' }), /WAN_CLI_ENTRY/);
  assert.deepEqual(wanCommand({ env: {}, execPath, platform: 'linux' }), { command: 'wan', prefix: [] });
});

test('Wan binds mixed references by media kind without shell interpretation', () => {
  const media = [{ nodeId: 'clip', kind: 'video', duration: 8, filePath: 'C:/clip.mp4' }, { nodeId: 'cat', kind: 'image', filePath: 'C:/cat.png' }];
  const args = wanArguments('{{node:cat}} follows {{node:clip}}; $(echo nope)', { mode: 'omni2video', parameters: { site: 'intl', duration: 5 }, references: {} }, media);
  assert.equal(args[args.indexOf('--prompt') + 1], '@Image1 follows @Video1; $(echo nope)');
  assert.equal(args[args.indexOf('--video-ranges') + 1], '0:8');
  assert.ok(args.includes('--audio-output=true'));
});
test('Wan validates reference crops and total duration before submission', () => {
  const video = { nodeId: 'clip', kind: 'video', duration: 30, filePath: 'clip.mp4' };
  assert.throws(() => wanArguments('x', { mode: 'omni2video' }, [video]), /片段/);
  assert.throws(() => wanArguments('x', { mode: 'omni2video', parameters: { duration: 20 }, references: { clip: { start: 0, end: 15 } } }, [video]), /时长/);
  assert.doesNotThrow(() => wanArguments('x', { mode: 'omni2video', references: { clip: { start: 5, end: 10 } } }, [video]));
});
test('Wan first/last frames follow explicit roles', () => {
  const args = wanArguments('x', { mode: 'frame2video', references: { b: { role: 'first-frame' }, a: { role: 'last-frame' } } }, [{ nodeId: 'a', kind: 'image', filePath: 'a.png' }, { nodeId: 'b', kind: 'image', filePath: 'b.png' }]);
  assert.equal(args[args.indexOf('--first-frame') + 1], 'b.png');
  assert.equal(args[args.indexOf('--last-frame') + 1], 'a.png');
  assert.ok(!args.includes('--ratio'));
});
test('LibTV uses schema defaults, modes, original field names and rejects unsupported options', () => {
  const detail = libtvDetail({ modelKey: 'test', schema: { modelName: '测试模型', properties: { duration: { min: 4, max: 30, step: 1, default: 5, component: 'slider' }, ratio_auto: { originalField: 'ratio', enum: [{ value: 'adaptive', displayName: '自动' }], default: 'adaptive' }, modeType: { items: {} } }, config: { settings: { text2video: ['duration', 'ratio_auto'] } } } });
  assert.deepEqual(detail.modes, ['text2video']);
  assert.ok(libtvSettings(detail, 'text2video', {}).includes('ratio="adaptive"'));
  assert.ok(libtvSettings(detail, 'text2video', {}).includes('model=测试模型'));
  assert.throws(() => libtvSettings(detail, 'text2video', { duration: 3 }), /范围/);
  assert.throws(() => libtvSettings(detail, 'text2video', { ratio_auto: '16:9' }), /选项/);
  assert.throws(() => libtvSettings(detail, 'frames2video', {}), /模式/);
});
test('parse CLI JSON and NDJSON; reject malformed output', () => {
  assert.deepEqual(parseOutput('{"taskId":"1"}'), { taskId: '1' });
  assert.deepEqual(parseOutput('{"a":1}\n{"a":2}\n'), [{ a: 1 }, { a: 2 }]);
  assert.throws(() => parseOutput('not json'));
});
test('LibTV counts inputs by modality and honors cross-media limits and required inputs', () => {
  const detail = { schema: { properties: { modeType: { items: { videoEdit2video: [1,1], audio2video: [1,1] }, videoEdit2videoConfig: { videoMax: 1, imageMaxWithVideo: 2 } } }, rules: [{ require: ['image','audio'], forModeTypes: ['audio2video'] }] } };
  assert.doesNotThrow(() => validateLibTvInputs(detail, 'videoEdit2video', 'edit', [{kind:'video'}, {kind:'image'}, {kind:'image'}]));
  assert.throws(() => validateLibTvInputs(detail, 'videoEdit2video', 'edit', [{kind:'video'}, ...Array(3).fill({kind:'image'})]), /最多/);
  assert.doesNotThrow(() => validateLibTvInputs(detail, 'audio2video', 'sing', [{kind:'image'}, {kind:'audio'}]));
  assert.throws(() => validateLibTvInputs(detail, 'audio2video', 'sing', [{kind:'audio'}]), /需要/);
});
