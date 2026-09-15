// Run prepare, restart the isolated API container, then run finish with the
// same UVB_AGENT_SMOKE_OUTPUT file. The pending question must survive restart.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
const [mode, provider] = process.argv.slice(2);
assert(['prepare', 'finish'].includes(mode) && ['codex', 'deepseek'].includes(provider));
const token = (await readFile(process.env.UVB_AGENT_TOKEN_FILE, 'utf8')).trim();
const base = process.env.UVB_AGENT_BASE_URL ?? 'http://127.0.0.1:55011/api/v1/';
const file = process.env.UVB_AGENT_SMOKE_OUTPUT;
assert(file, 'UVB_AGENT_SMOKE_OUTPUT is required');
async function api(path, body) {
  const response = await fetch(new URL(path, base), { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(70000) });
  const result = await response.json();
  assert(response.ok, path + ': ' + JSON.stringify(result));
  return result;
}
async function waitFor(sessionId, predicate) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const session = await api('canvas-agent/sessions/' + sessionId);
    if (predicate(session)) return session;
    assert(!['FAILED', 'STOPPED'].includes(session.status), 'Unexpected state: ' + session.status);
    await sleep(1000);
  }
  throw new Error('Recovery test timed out: ' + sessionId);
}
if (mode === 'prepare') {
  const projectId = (await api('projects'))[0].id;
  const canvas = await api('projects/' + projectId + '/canvases', { name: '问题恢复验收 · ' + provider });
  let brain;
  if (provider === 'codex') {
    const model = (await api('agent-providers/codex/models'))[0];
    brain = { provider, modelId: model.id, reasoningEffort: 'low' };
  } else {
    const config = (await api('text-provider-configs')).find(config => config.kind === 'deepseek');
    brain = { provider, providerConfigId: config.id, modelId: config.models[0].id, reasoningEffort: 'high' };
  }
  const session = await api('canvas-agent/sessions', { projectId, canvasId: canvas.id, brain });
  await api('canvas-agent/sessions/' + session.id + '/messages', { text: '先用官方 request_user_input 问我新增文本节点的名字，等待我的实际回答后，创建一个名称和正文都为回答内容的 input.text 节点。只需这一个节点，不运行任何节点。', selectedNodeIds: [] });
  const waiting = await waitFor(session.id, value => value.status === 'WAITING' && value.questions.length > 0);
  const record = { provider, projectId, canvasId: canvas.id, sessionId: session.id, questionIds: waiting.questions.map(question => question.id), revision: canvas.revision };
  await writeFile(file, JSON.stringify(record, null, 2));
  console.log(JSON.stringify({ ...record, phase: 'waiting-before-restart' }));
} else {
  const record = JSON.parse(await readFile(file, 'utf8'));
  const path = 'canvas-agent/sessions/' + record.sessionId;
  let passed = false;
  try {
    const waiting = await api(path);
    assert.equal(waiting.status, 'WAITING');
    assert.deepEqual(waiting.questions.map(question => question.id), record.questionIds);
    assert.equal((await api(path + '/resume', {})).status, 'WAITING', 'Resume invented an answer');
    await sleep(1000);
    assert.equal((await api('projects/' + record.projectId + '/canvases/' + record.canvasId)).revision, record.revision);
    for (const question of waiting.questions) {
      const answers = Object.fromEntries(question.questions.map(item => [item.id, { answers: ['恢复验收文本'] }]));
      await api(path + '/answers/' + question.id, { answers });
    }
    await waitFor(record.sessionId, value => value.status === 'IDLE');
    const saved = await api('projects/' + record.projectId + '/canvases/' + record.canvasId);
    assert.equal(saved.graph.nodes.length, 1);
    assert.equal(saved.graph.nodes[0].name, '恢复验收文本');
    assert.equal(saved.graph.nodes[0].config.text, '恢复验收文本');
    passed = true;
    console.log(JSON.stringify({ ...record, status: 'passed', persistedQuestion: true, actualAnswerContinuation: true, revision: saved.revision }));
  } finally { if (!passed) await api(path + '/stop', {}).catch(() => {}); }
}
