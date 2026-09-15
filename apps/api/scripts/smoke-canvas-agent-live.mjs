// Real-provider acceptance against an isolated workbench instance.
// UVB_AGENT_TOKEN_FILE supplies an existing user's access token; never print it.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
const provider = process.argv[2];
assert(['codex', 'deepseek'].includes(provider), 'Choose codex or deepseek');
const base = process.env.UVB_AGENT_BASE_URL ?? 'http://127.0.0.1:55001/api/v1/';
const token = (await readFile(process.env.UVB_AGENT_TOKEN_FILE, 'utf8')).trim();
async function api(path, body) {
  const response = await fetch(new URL(path, base), { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(70000) });
  const value = await response.json();
  if (!response.ok) throw new Error(path + ': ' + JSON.stringify(value));
  return value;
}
async function history(sessionId) {
  const response = await fetch(new URL('canvas-agent/sessions/' + sessionId + '/events', base), { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000) });
  assert(response.ok && response.body, 'Session event subscription failed');
  const reader = response.body.getReader(), decoder = new TextDecoder(), events = [];
  let buffer = '';
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) return events;
      buffer += decoder.decode(chunk.value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (frame.startsWith(': heartbeat')) return events;
        if (frame.startsWith('data: ')) { const payload = JSON.parse(frame.slice(6)); if (payload.event) events.push(payload.event); }
      }
    }
  } finally { await reader.cancel(); }
}
const projects = await api('projects');
const projectId = projects[0].id;
const canvas = await api('projects/' + projectId + '/canvases', { name: 'Agent 验收 · ' + provider + ' · ' + new Date().toISOString().slice(11, 19) });
let brain;
if (provider === 'codex') {
  const models = await api('agent-providers/codex/models');
  const model = models.find(model => model.id === process.env.UVB_AGENT_MODEL) ?? models[0];
  brain = { provider, modelId: model.id, reasoningEffort: 'low' };
} else {
  const config = (await api('text-provider-configs')).find(config => config.kind === 'deepseek');
  assert(config, 'DeepSeek is not configured');
  brain = { provider, providerConfigId: config.id, modelId: process.env.UVB_AGENT_MODEL ?? config.models[0].id, reasoningEffort: 'high' };
}
const assets = await api('assets?kind=image&pageSize=1');
const reference = assets.items?.[0];
const graph = { nodes: [reference ? { id: 'reference', type: 'asset.reference', name: '参考图片', position: { x: 0, y: 0 }, config: { assetIds: [reference.id] } } : { id: 'reference', type: 'input.text', name: '参考要求', position: { x: 0, y: 0 }, config: { text: '一只在咖啡店窗边看雨的猫。' } }], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
await api('projects/' + projectId + '/canvases/' + canvas.id + '/operations', { requestId: 'seed-' + canvas.id, baseRevision: 0, changes: [{ entity: 'node', id: 'reference', path: [], after: graph.nodes[0] }] });
const session = await api('canvas-agent/sessions', { projectId, canvasId: canvas.id, brain });
const output = { provider, model: brain.modelId, projectId, canvasId: canvas.id, sessionId: session.id };
console.log(JSON.stringify({ ...output, phase: 'started' }));
let finished = false, lastStatus = '', answers = 0;
try {
  await api('canvas-agent/sessions/' + session.id + '/messages', { text: '这是集成验收任务：基于当前参考节点帮我做三个方案。先读取画布，再主动用官方提问工具对齐颗粒度；收到我接下来的真实回答后，通过原生子智能体协助创建节点并连好引用。不要运行任何节点。', selectedNodeIds: ['reference'] });
  const deadline = Date.now() + 8 * 60000;
  while (Date.now() < deadline) {
    const state = await api('canvas-agent/sessions/' + session.id);
    if (state.status !== lastStatus) { lastStatus = state.status; console.log(JSON.stringify({ provider, status: state.status, children: state.threads.filter(thread => thread.parentThreadId).length })); }
    if (state.questions.length) {
      for (const question of state.questions) {
        const before = await api('projects/' + projectId + '/canvases/' + canvas.id);
        await sleep(300);
        const after = await api('projects/' + projectId + '/canvases/' + canvas.id);
        assert.equal(before.revision, after.revision, 'Canvas changed while the team awaited an answer');
        const reply = Object.fromEntries(question.questions.map(item => [item.id, { answers: [(item.isOther || !item.options?.length)
          ? '三个方案是三种视觉风格：写实摄影、水彩插画、黏土动画；每种风格一个图片生成节点，共三个，共用当前参考节点。使用默认生图服务即可，可保留草稿。请创建原生子智能体，按当前工具签名继承上下文和模型，至少由一个子智能体直接调用 canvas_apply 修改画布。无需再确认，不运行节点。'
          : item.options.find(option => /风格|三种/.test(option.label))?.label ?? item.options[0].label] }]));
        await api('canvas-agent/sessions/' + session.id + '/answers/' + question.id, { answers: reply });
        answers++; console.log(JSON.stringify({ provider, phase: 'answered', questionCount: question.questions.length }));
      }
    }
    if (['FAILED', 'STOPPED', 'PAUSED'].includes(state.status)) {
      throw new Error('Agent stopped: ' + state.status + '. Inspect the persisted conversation for details: ' + session.id);
    }
    if (state.status === 'IDLE') {
      const saved = await api('projects/' + projectId + '/canvases/' + canvas.id);
      const events = await history(session.id);
      const rootId = state.threads.find(thread => !thread.parentThreadId)?.id;
      assert(answers > 0, 'No official questions');
      assert(state.threads.some(thread => thread.parentThreadId), 'No native subagent');
      assert.equal(saved.graph.nodes.filter(node => node.type === 'generate.image').length, 3, 'Expected three image drafts');
      assert.equal(saved.graph.edges.filter(edge => edge.source === 'reference').length, 3, 'Expected shared reference connections');
      assert(events.some(event => event.type === 'tool.completed' && event.data.tool === 'canvas_apply' && event.data.success && event.threadId !== rootId), 'No successful child canvas write');
      assert(events.some(event => event.type === 'tool.completed' && event.data.tool === 'canvas_capabilities' && event.data.success), 'Capabilities were not read successfully');
      assert(!events.some(event => event.type === 'error'), 'Unexpected runtime errors in conversation');
      Object.assign(output, { status: 'passed', officialQuestions: answers, children: state.threads.filter(thread => thread.parentThreadId).length, childCanvasWrite: true, capabilities: true, revision: saved.revision, imageNodes: 3 });
      finished = true; break;
    }
    await sleep(1000);
  }
  assert(finished, 'Timed out waiting for live Agent');
  console.log(JSON.stringify(output));
  if (process.env.UVB_AGENT_SMOKE_OUTPUT) await writeFile(process.env.UVB_AGENT_SMOKE_OUTPUT, JSON.stringify(output, null, 2));
} finally {
  if (!finished) await api('canvas-agent/sessions/' + session.id + '/stop', {}).catch(() => {});
}
