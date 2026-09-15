import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export function parseOutput(text) {
  try { return JSON.parse(text); } catch {
    const rows = text.split(/\r?\n/).filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    if (rows.length) return rows.length === 1 ? rows[0] : rows;
    throw new Error('CLI 未返回有效 JSON');
  }
}
export function wanCommand({ env = process.env, execPath = process.execPath, platform = process.platform } = {}) {
  const directories = [path.dirname(execPath), ...(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean)];
  if (env.APPDATA) directories.push(path.join(env.APPDATA, 'npm'));
  const entries = env.WAN_CLI_ENTRY ? [env.WAN_CLI_ENTRY] : directories.map(directory => path.join(directory, 'node_modules/@wan-ai/cli/dist/index.js'));
  const entry = entries.find(candidate => existsSync(candidate));
  // Run the JavaScript entry directly so Windows npm shims never interpret prompt text as shell code.
  if (entry) return { command: execPath, prefix: [entry] };
  if (env.WAN_CLI_ENTRY) throw new Error('WAN_CLI_ENTRY 指向的 Wan CLI 文件不存在，请检查宿主机配置');
  if (platform === 'win32') throw new Error('未找到 Wan CLI，请在宿主机安装 @wan-ai/cli，并重启宿主机 CLI 服务');
  return { command: 'wan', prefix: [] };
}
export function cli(provider, args, cwd, { generation = false, json = true } = {}) {
  let command, prefix = [];
  if (provider === 'wan') {
    ({ command, prefix } = wanCommand());
    args = [...args, '--output', 'json'];
  } else command = process.env.LIBTV_CLI_PATH || path.join(os.homedir(), '.libtv', process.platform === 'win32' ? 'libtv.exe' : 'libtv');
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...prefix, ...args], { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    // LibTV --run owns its polling lifecycle; never time out a paid generation.
    const timer = generation ? null : setTimeout(() => child.kill(), 120000);
    child.stdout.on('data', chunk => { stdout += chunk; if (stdout.length > 16 * 1024 * 1024) child.kill(); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.on('error', reject);
    child.on('close', code => {
      if (timer) clearTimeout(timer);
      if (code !== 0) {
        const error = new Error((stderr || stdout || `CLI exit ${code}`).slice(-2000));
        try { const data = parseOutput(stdout); error.definitive = data.statusLabel === 'failed'; } catch { /* Unknown errors remain uncertain after submission. */ }
        return reject(error);
      }
      try { resolve(json ? parseOutput(stdout) : { stdout: stdout.trim() }); } catch (error) { reject(error); }
    });
  });
}
const option = value => typeof value === 'object' ? { value: value.value, label: value.displayName || String(value.value) } : { value, label: String(value) };
export function libtvDetail(raw, pricingRule) {
  const schema = raw.schema, props = schema.properties || {}, config = schema.config || {};
  const modes = [...new Set([...Object.keys(props.modeType?.items || {}), ...(!Array.isArray(config.settings) ? Object.keys(config.settings || {}) : ['text2video'])])];
  const fields = Object.fromEntries(modes.map(mode => [mode, [...new Set(['settings', 'advancedSettings'].flatMap(group => Array.isArray(config[group]) ? config[group] : config[group]?.[mode] || []))].flatMap(key => {
    const p = props[key];
    if (!p || typeof p !== 'object') return [];
    return [{ key, label: p.displayName || key, default: p.default, options: p.enum?.map(option), min: p.min, max: p.max, step: p.step, type: p.component === 'switch' ? 'boolean' : p.min !== undefined ? 'number' : 'text', description: p.tips }];
  })]));
  return { id: raw.modelKey, name: schema.modelName, modes, fields, pricingRule, schema };
}
export function libtvSettings(detail, mode, parameters) {
  if (!detail.modes.includes(mode)) throw new Error('所选模型不支持此生成模式');
  const fields = detail.fields[mode], props = detail.schema.properties;
  const values = fields.map(field => {
    const value = parameters[field.key] ?? field.default;
    if (value === undefined) return null;
    if (field.options && !field.options.some(o => o.value === value)) throw new Error(`${field.label}选项无效`);
    if (field.min !== undefined && (typeof value !== 'number' || value < field.min || value > field.max)) throw new Error(`${field.label}超出范围`);
    if (field.step && typeof value === 'number' && Math.abs((value - (field.min || 0)) / field.step - Math.round((value - (field.min || 0)) / field.step)) > 1e-6) throw new Error(`${field.label}步长无效`);
    const original = props[field.key].originalField || field.key;
    return `${original}=${JSON.stringify(field.type === 'boolean' ? Number(Boolean(value)) : value)}`;
  }).filter(Boolean);
  return ['-s', `model=${detail.name}`, '-s', `modeType=${mode}`, '-s', 'count=1', ...values.flatMap(value => ['-s', value])];
}
export function validateLibTvInputs(detail, mode, prompt, media) {
  const counts = Object.fromEntries(['image','video','audio'].map(kind => [kind, media.filter(m => m.kind === kind).length]));
  const limits = detail.schema.properties.modeType || {};
  const range = limits.items?.[mode];
  const counted = ['singleImage2video','frames2video','image2video'].includes(mode) ? counts.image
    : ['video2video','videoEdit2video'].includes(mode) ? counts.video : mode === 'audio2video' ? counts.audio : media.length;
  if (mode === 'text2video' && media.length) throw new Error('文生视频模式不接受参考素材');
  if (range && (counted < range[0] || counted > range[1])) throw new Error(`此模式对应媒体输入需要 ${range[0]}–${range[1]} 个参考素材`);
  const config = limits[`${mode}Config`] || {};
  for (const kind of ['image','video','audio']) {
    const max = kind === 'image' && counts.video && config.imageMaxWithVideo !== undefined ? config.imageMaxWithVideo : config[`${kind}Max`];
    if (max !== undefined && counts[kind] > max) throw new Error(`${kind} 参考最多 ${max} 个`);
  }
  const present = { prompt: Boolean(prompt.trim()), image: counts.image > 0, video: counts.video > 0, audio: counts.audio > 0, media: media.length > 0 };
  for (const rule of detail.schema.rules || []) {
    if (rule.forModeTypes?.length && !rule.forModeTypes.includes(mode)) continue;
    const required = rule.require || [];
    if (!(rule.mode === 'any' ? required.some(key => present[key]) : required.every(key => present[key]))) throw new Error(rule.message || `此模型需要 ${required.join(' / ')} 输入`);
  }
}
export const wanDetail = {
  id: 'wan3.0', name: 'Wan 3.0', modes: ['text2video', 'frame2video', 'reference2video', 'omni2video', 'videoedit'], fields: {},
};
const wanFields = [
  { key: 'duration', label: '时长（秒）', type: 'number', min: 2, max: 30, step: 1, default: 5 },
  { key: 'resolution', label: '分辨率', default: '720P', options: ['480P', '720P', '1080P'].map(option) },
  { key: 'ratio', label: '画幅', default: 'adaptive', options: ['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16'].map(option) },
  { key: 'smartDuration', label: '智能时长', type: 'boolean', default: false },
  { key: 'audioOutput', label: '生成音频', type: 'boolean', default: true },
  { key: 'site', label: '账号站点', default: 'intl', options: ['intl', 'cn'].map(option) },
];
wanDetail.fields = Object.fromEntries(wanDetail.modes.map(mode => [mode, wanFields.filter(f => mode !== 'videoedit' || !['ratio', 'duration', 'smartDuration'].includes(f.key))]));
export function wanArguments(prompt, options, media) {
  const mode = options.mode || (media.length ? 'omni2video' : 'text2video');
  if (!wanDetail.modes.includes(mode)) throw new Error('Wan 生成模式无效');
  const p = Object.fromEntries(wanFields.map(f => [f.key, options.parameters?.[f.key] ?? f.default]));
  if (!['480P','720P','1080P'].includes(p.resolution) || !['intl','cn'].includes(p.site)) throw new Error('Wan 分辨率或站点无效');
  const groups = Object.fromEntries(['image', 'video', 'audio'].map(kind => [kind, media.filter(m => m.kind === kind)]));
  const counters = { image: 0, video: 0, audio: 0 }, tags = new Map();
  for (const m of media) {
    const label = p.site === 'cn' ? { image: '图片', video: '视频', audio: '音频' }[m.kind] : { image: 'Image', video: 'Video', audio: 'Audio' }[m.kind];
    const tag = `@${label}${++counters[m.kind]}`;
    tags.set(m.nodeId, [...(tags.get(m.nodeId) || []), tag]);
  }
  prompt = prompt.replace(/\{\{node:([^{}]+)\}\}/g, (_, id) => {
    if (!tags.has(id)) throw new Error('提示词引用缺少实际素材');
    return tags.get(id).join(' ');
  });
  const args = [mode, '--prompt', prompt, '--model', 'wan3.0', '--site', p.site, '--resolution', p.resolution, `--audio-output=${Boolean(p.audioOutput)}`];
  const ranges = list => list.map(m => {
    const r = options.references?.[m.nodeId] || {};
    const start = r.start ?? 0, end = r.end ?? m.duration;
    if (end === undefined || !Number.isFinite(end) || start < 0 || end <= start || end - start > 15 || end - start < 1 || (m.duration && end > m.duration + 0.05)) throw new Error('视频/音频参考必须明确选择 1–15 秒的有效片段');
    return { text: `${start}:${end}`, duration: end - start };
  });
  const videoRanges = ranges(groups.video), audioRanges = ranges(groups.audio);
  const videoSeconds = videoRanges.reduce((sum, r) => sum + r.duration, 0);
  if (videoSeconds > 15 || audioRanges.reduce((sum,r)=>sum+r.duration,0) > 15) throw new Error('参考视频或音频总时长最多 15 秒');
  if (mode !== 'videoedit') {
    if (!p.smartDuration && (!Number.isInteger(p.duration) || p.duration < 2 || p.duration > Math.floor(30 - videoSeconds))) throw new Error('生成时长须为 2 至 (30－参考视频时长) 秒的整数');
    args.push('--duration', String(p.duration), `--smart-duration=${Boolean(p.smartDuration)}`);
  }
  if (mode === 'text2video') {
    if (media.length) throw new Error('文生视频模式不接受参考素材，请切换全能参考或首尾帧');
    args.push('--ratio', p.ratio);
  } else if (mode === 'frame2video') {
    if (groups.video.length || groups.audio.length || groups.image.length < 1 || groups.image.length > 2) throw new Error('首尾帧模式需要 1–2 张图片');
    const first = groups.image.find(m => options.references?.[m.nodeId]?.role === 'first-frame') || groups.image[0];
    const last = groups.image.find(m => options.references?.[m.nodeId]?.role === 'last-frame') || groups.image.find(m => m !== first);
    if (first === last) throw new Error('首帧与尾帧不能是同一引用');
    args.push('--first-frame', first.filePath);
    if (last) args.push('--last-frame', last.filePath);
  } else if (mode === 'videoedit') {
    if (groups.video.length !== 1 || groups.image.length > 4 || groups.audio.length) throw new Error('视频编辑需要一个源视频和最多 4 张图片');
    if (videoSeconds < 2) throw new Error('源视频片段至少 2 秒');
    const [start, end] = videoRanges[0].text.split(':');
    args.push('--video', groups.video[0].filePath, '--start', start, '--end', end);
    if (groups.image.length) args.push('--images', groups.image.map(m => m.filePath).join(','));
  } else if (mode === 'reference2video') {
    if (media.length > 5 || groups.audio.length || !media.length) throw new Error('主体参考需要 1–5 个图片/视频素材，音频请使用全能参考模式');
    args.push('--assets', media.map(m => m.filePath).join(','), '--ratio', p.ratio);
    if (videoRanges.length) args.push('--video-ranges', videoRanges.map(r=>r.text).join(','));
  } else {
    if (groups.image.length > 10 || groups.video.length > 5 || groups.audio.length > 5) throw new Error('全能参考最多 10 张图、5 个视频和 5 个音频');
    args.push('--ratio', p.ratio);
    for (const kind of ['image','video','audio']) if (groups[kind].length) args.push(`--${kind}s`, groups[kind].map(m => m.filePath).join(','));
    if (videoRanges.length) args.push('--video-ranges', videoRanges.map(r=>r.text).join(','));
    if (audioRanges.length) args.push('--audio-ranges', audioRanges.map(r=>r.text).join(','));
  }
  return args;
}
export async function videoFiles(directory) {
  const files = await readdir(directory, { withFileTypes: true });
  return files.filter(f => f.isFile() && /\.(mp4|mov|webm)$/i.test(f.name)).map(f => f.name);
}
