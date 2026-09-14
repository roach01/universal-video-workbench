import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, rename, readdir, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cli, libtvDetail, libtvSettings, validateLibTvInputs, wanDetail, wanArguments, videoFiles } from './adapters.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const home = path.resolve(process.env.HOST_CLI_DATA_DIR || path.join(root, '.host-cli'));
await mkdir(path.join(home, 'jobs'), { recursive: true });
await mkdir(path.join(home, 'media'), { recursive: true });
const tokenPath = path.join(home, 'access-token');
try { await writeFile(tokenPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
const token = (await readFile(tokenPath, 'utf8')).trim();
const cache = new Map(), jobs = new Map();
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const safe = value => /^[a-f0-9]{64}$/.test(value);
const limited = max => { let size = 0; return new Transform({ transform(chunk, _, cb) { size += chunk.length; cb(size > max ? new Error('文件超过限制') : null, chunk); } }); };
async function body(req) { let chunks = []; for await (const chunk of req.pipe(limited(1024 * 1024))) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString()); }
async function cached(key, action) {
  const previous = cache.get(key);
  if (previous && Date.now() - previous.time < 60000) return previous.value;
  const value = await action(); cache.set(key, { time: Date.now(), value }); return value;
}
async function models() { return cached('models', async () => (await cli('libtv', ['model', 'search', '-t', 'video'], home)).matches); }
async function detail(provider, model) {
  if (provider === 'wan') return wanDetail;
  const match = (await models()).find(m => m.modelKey === model);
  if (!match) throw new Error('LibTV 模型不在当前目录中');
  return cached(`model:${model}`, async () => libtvDetail(await cli('libtv', ['model', model], home), match.pricingRule));
}
async function status(provider) {
  try {
    if (provider === 'wan') {
      const auth = await cli('wan', ['auth', 'status'], home);
      if (!auth.authenticated) return { provider, available: false, message: '请在宿主机执行 wan auth login' };
      const credits = await cli('wan', ['credits'], home);
      const version = (await cli('wan', ['--version'], home)).version;
      return { provider, available: true, message: '宿主机 CLI 已登录', version, credits: credits.availableCount };
    }
    const account = await cli('libtv', ['account', 'info'], home);
    if (!account.activeAccount?.accountId && !account.accountId && !account.data?.accountId) throw new Error('LibTV 未返回有效账号，请在宿主机重新登录');
    const version = (await cli('libtv', ['--version'], home, { json: false })).stdout;
    return { provider, available: true, message: '宿主机 CLI 已登录；当前版本不提供余额查询', version };
  } catch (e) { return { provider, available: false, message: e.message }; }
}
async function save(job) {
  jobs.set(job.id, job);
  const temporary = path.join(home, 'jobs', `${job.id}.tmp`);
  await writeFile(temporary, JSON.stringify(job));
  await rename(temporary, path.join(home, 'jobs', `${job.id}.json`));
}
async function generate(job) {
  const dir = path.join(home, 'jobs', job.id);
  await mkdir(dir, { recursive: true });
  const media = job.input.media.map(m => ({ ...m, filePath: path.join(home, 'media', m.file) }));
  let paidSubmissionStarted = false;
  try {
    const { provider, options, prompt } = job.input;
    if (provider === 'wan') {
      const args = wanArguments(prompt, options, media);
      // Let the official CLI validate its complete request before any paid call.
      await cli('wan', [...args, '--dry-run'], dir);
      job.state = 'submitting'; await save(job);
      paidSubmissionStarted = true;
      const submitted = await cli('wan', args, dir, { generation: true });
      job.remoteId = submitted.taskId || submitted.data?.taskId;
      if (!job.remoteId) throw new Error('Wan 未返回任务 ID，请到任务列表核对');
      job.state = 'running'; await save(job);
      await cli('wan', ['task', 'wait', job.remoteId, '--timeout', '7200'], dir, { generation: true });
      await cli('wan', ['result', 'get', job.remoteId, '--save', '--save-dir', dir], dir, { generation: true });
    } else {
      const model = await detail(provider, options.model || 'star-video2.5');
      const preferredMode = media.length ? 'image2video' : 'text2video';
      const mode = options.mode || (model.modes.includes(preferredMode) ? preferredMode : model.modes[0]);
      const args = libtvSettings(model, mode, options.parameters || {});
      validateLibTvInputs(model, mode, prompt, media);
      const project = await cli('libtv', ['project', 'create', `UVB ${job.id.slice(0,12)}`, '-w', '0'], dir);
      job.projectId = project.projectMeta?.uuid || project.uuid;
      if (!job.projectId) throw new Error('LibTV 未返回画布 ID');
      await save(job);
      const bindings = new Map(), keys = [];
      const sorted = mode === 'frames2video' ? [...media].sort((a,b) => (options.references?.[a.nodeId]?.role === 'last-frame' ? 1 : 0) - (options.references?.[b.nodeId]?.role === 'last-frame' ? 1 : 0)) : media;
      for (const [index, m] of sorted.entries()) {
        const result = await cli('libtv', ['upload', `ref-${index + 1}`, '-f', m.filePath, '-t', m.kind, '-p', job.projectId], dir);
        const key = result.nodeKey || (Array.isArray(result) && result.at(-1)?.nodeKey);
        if (!key) throw new Error('LibTV 上传未返回素材节点');
        keys.push(key); bindings.set(m.nodeId, [...(bindings.get(m.nodeId) || []), `{{Node ${key}}}`]);
      }
      const rendered = prompt.replace(/\{\{node:([^{}]+)\}\}/g, (_, id) => {
        if (!bindings.has(id)) throw new Error('提示词引用缺少实际素材');
        return bindings.get(id).join(' ');
      });
      const created = await cli('libtv', ['node', 'create', 'output', '-p', job.projectId, '-t', 'video', ...args, '--prompt', rendered, ...keys.flatMap(key => ['--left', key])], dir);
      job.remoteId = created.nodeKey || created.newNodeKey || created.reactFlowNode?.id;
      if (!job.remoteId) throw new Error('LibTV 未返回生成节点 ID');
      job.state = 'submitting'; await save(job);
      paidSubmissionStarted = true;
      // --run blocks and polls internally. Do not launch another run or own polling loop.
      const result = await cli('libtv', ['node', job.remoteId, '-p', job.projectId, '--run'], dir, { generation: true });
      job.result = result; job.state = 'downloading'; await save(job);
      await cli('libtv', ['download', '-n', job.remoteId, '-p', job.projectId, '-o', dir], dir, { generation: true, json: false });
    }
    job.files = await videoFiles(dir);
    if (!job.files.length) throw new Error('CLI 未下载到视频文件');
    job.state = 'succeeded';
  } catch (e) {
    job.state = paidSubmissionStarted && !e.definitive ? 'uncertain' : 'failed';
    job.error = e.message;
  }
  await save(job);
}
async function recover(job) {
  if (job.state !== 'uncertain' || !job.remoteId) return;
  const directory = path.join(home, 'jobs', job.id);
  if (job.input.provider === 'libtv') {
    const snapshot = await cli('libtv', ['node', job.remoteId, '-p', job.projectId], directory);
    if (!snapshot.data?.url?.length || snapshot.data?.taskInfo?.loading) return;
    await cli('libtv', ['download', '-n', job.remoteId, '-p', job.projectId, '-o', directory], directory, { generation: true, json: false });
  } else {
    const snapshot = await cli('wan', ['result', 'get', job.remoteId], directory);
    if (!snapshot.ok) return;
    await cli('wan', ['result', 'get', job.remoteId, '--save', '--save-dir', directory], directory, { generation: true });
  }
  job.files = await videoFiles(directory);
  if (job.files.length) { job.state = 'succeeded'; delete job.error; await save(job); }
}
for (const file of await readdir(path.join(home, 'jobs'))) {
  if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
  const job = JSON.parse(await readFile(path.join(home, 'jobs', file), 'utf8'));
  if (!['succeeded','failed','uncertain'].includes(job.state)) {
    job.state = 'uncertain'; job.error = '宿主机执行服务曾中断；请通过记录的任务/画布 ID 核对，禁止重复提交';
    await save(job);
  } else jobs.set(job.id, job);
}
const server = http.createServer(async (req, res) => {
  const candidate = Buffer.from((req.headers.authorization || '').replace(/^Bearer /, ''));
  const expected = Buffer.from(token);
  if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return json(res, 401, { error: 'Unauthorized' });
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/status') return json(res, 200, await Promise.all(['wan','libtv'].map(status)));
    if (req.method === 'GET' && url.pathname === '/models') return json(res, 200, url.searchParams.get('provider') === 'wan' ? [{ id: 'wan3.0', name: 'Wan 3.0' }] : (await models()).map(m => ({ id: m.modelKey, name: m.modelName, pricingRule: m.pricingRule })));
    if (req.method === 'GET' && url.pathname === '/model') return json(res, 200, await detail(url.searchParams.get('provider'), url.searchParams.get('model')));
    if (req.method === 'POST' && url.pathname === '/media') {
      const ext = url.searchParams.get('extension');
      if (!/^(png|jpg|jpeg|webp|mp4|mov|webm|mp3|wav|m4a)$/.test(ext)) throw new Error('不支持此素材格式');
      const file = `${randomBytes(32).toString('hex')}.${ext}`;
      await pipeline(req, limited(1024 ** 3), createWriteStream(path.join(home, 'media', file), { flags: 'wx' }));
      return json(res, 200, { file });
    }
    if (req.method === 'POST' && url.pathname === '/jobs') {
      const input = await body(req);
      if (!['wan','libtv'].includes(input.provider) || typeof input.key !== 'string' || !Array.isArray(input.media) || typeof input.prompt !== 'string' || !input.options) throw new Error('任务参数不合法');
      for (const m of input.media) {
        if (!/^[a-f0-9]{64}\.[a-z0-9]+$/.test(m.file) || !['image','video','audio'].includes(m.kind)) throw new Error('素材句柄不合法');
        await stat(path.join(home, 'media', m.file));
      }
      const id = createHash('sha256').update(input.key).digest('hex');
      const fingerprint = createHash('sha256').update(JSON.stringify({ ...input, media: input.media.map(({file,...rest}) => rest) })).digest('hex');
      if (jobs.has(id)) {
        if (jobs.get(id).fingerprint !== fingerprint) return json(res, 409, { error: '相同任务键对应的参数不同' });
        return json(res, 200, { id });
      }
      const job = { id, fingerprint, input, state: 'queued', createdAt: new Date().toISOString() };
      await save(job); void generate(job).catch(e => console.error('Job persistence failed:', e.message));
      return json(res, 202, { id });
    }
    const match = url.pathname.match(/^\/jobs\/([a-f0-9]{64})(?:\/files\/(\d+))?$/);
    const recoveryMatch = url.pathname.match(/^\/jobs\/([a-f0-9]{64})\/recover$/);
    if (req.method === 'POST' && recoveryMatch) {
      const job = jobs.get(recoveryMatch[1]);
      if (!job) return json(res, 404, { error: 'Unknown job' });
      await recover(job);
      return json(res, 200, { id: job.id, state: job.state });
    }
    if (req.method === 'GET' && match && safe(match[1])) {
      const job = jobs.get(match[1]);
      if (!job) return json(res, 404, { error: 'Unknown job' });
      if (match[2] !== undefined) {
        const file = job.files?.[Number(match[2])];
        if (!file) return json(res, 404, { error: 'Unknown output' });
        const local = path.join(home, 'jobs', job.id, file);
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': (await stat(local)).size });
        return await pipeline(createReadStream(local), res);
      }
      const { input, result, fingerprint, ...publicJob } = job;
      return json(res, 200, publicJob);
    }
    json(res, 404, { error: 'Not found' });
  } catch (e) { if (!res.headersSent) json(res, 400, { error: e.message }); else res.destroy(); }
});
server.listen(Number(process.env.HOST_CLI_PORT || 55102), process.env.HOST_CLI_HOST || '0.0.0.0', () => console.log('UVB host CLI bridge listening on 55102'));
