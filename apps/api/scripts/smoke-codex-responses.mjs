// Run after API build. The real pinned Codex process talks to a deterministic
// Responses fixture; no live model credentials or paid generation are used.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { CodexAppServerClient } from '../dist/codex/codex-app-server.client.js';
import { createCodexAppServerLaunch } from '../dist/codex/codex-runtime.manager.js';
import { canvasAgentToolDefinitions } from '../dist/canvas-agent/canvas-agent-tools.service.js';
import { canvasAgentDelegationInstructions, canvasAgentInstructions } from '../dist/canvas-agent/canvas-agent-instructions.js';
import { generateCanvasAgentTitle } from '../dist/canvas-agent/canvas-agent-title.js';

const dataDirectory = await mkdtemp(path.join(tmpdir(), 'uvb-codex-protocol-'));
const requests = [], calls = [], children = [], plans = [];
const version = process.argv[2] ?? 'v1';
let rootThreadId, questionReceived = false, answered = false, completed = false, failure;
let sequence = 0, rootStep = 0, childStep = 0;
let seedingHistory = true;
const toolNames = tools => tools.flatMap(tool => tool.type === 'namespace' ? tool.tools.map(item => tool.name + '.' + item.name) : [tool.name]);
function respond(response, item) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const id = 'resp_' + (++sequence), output = item ? [item] : [];
  const event = (type, value) => response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...value }) + '\n\n');
  event('response.created', { response: { id, object: 'response', status: 'in_progress', output: [] } });
  if (item) {
    event('response.output_item.added', { output_index: 0, item });
    event('response.output_item.done', { output_index: 0, item });
  }
  event('response.completed', { response: { id, object: 'response', status: 'completed', output, usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } } });
  response.end();
}
function tool(name, args) {
  const segments = name.split('.');
  return { type: 'function_call', id: 'fc_' + sequence, call_id: 'call_' + sequence, name: segments.at(-1), ...(segments.length > 1 ? { namespace: segments.slice(0, -1).join('.') } : {}), arguments: JSON.stringify(args) };
}
const server = createServer(async (request, response) => {
  try {
    let raw = ''; for await (const chunk of request) raw += chunk;
    if (request.method !== 'POST') { response.writeHead(404).end(); return; }
    assert.equal(request.url, '/responses'); assert.equal(request.headers.authorization, 'Bearer smoke-key');
    const body = JSON.parse(raw); requests.push(body);
    const names = toolNames(body.tools ?? []);
    if (seedingHistory) {
      respond(response, { id: 'msg_seed', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'History recorded.' }] });
      return;
    }
    if (JSON.stringify(body.input).includes('TITLE_PROTOCOL_FIXTURE')) {
      assert.deepEqual(names, [], 'Session naming must not expose canvas, input or collaboration tools');
      assert.equal(body.text?.format?.type, 'json_schema');
      respond(response, { id: 'msg_title', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{"title":"参考图的三个方案"}' }] });
      return;
    }
    assert.equal(body.instructions, canvasAgentInstructions, 'Resumed root and native children must use current base instructions');
    assert(JSON.stringify(body.input).includes('EXISTING_CANVAS_HISTORY_FIXTURE'), 'Refreshing instructions must preserve prior conversation');
    for (const { name } of canvasAgentToolDefinitions()) assert(names.includes(name), 'Missing dynamic tool ' + name);
    const ask = names.find(name => name.endsWith('request_user_input'));
    assert(ask, 'Native request_user_input not exposed: ' + names.join(', '));
    const plan = names.find(name => name.endsWith('update_plan'));
    assert(plan, 'Native update_plan not exposed: ' + names.join(', '));
    const spawnName = names.find(name => name.endsWith('spawn_agent'));
    const child = request.headers['thread-id'] !== rootThreadId;
    if (version === 'v2') assert(JSON.stringify(body.input).includes(canvasAgentDelegationInstructions), 'Native prompt lost the autonomous delegation policy');
    if (!child) assert(spawnName, 'Native subagents unavailable: ' + names.join(', '));
    if (child) {
      assert(JSON.stringify(body.input).includes('CHILD_PROTOCOL_FIXTURE'), 'Native child request lost its assigned task');
      if (version === 'v1') assert(body.input.some(item => item.role === 'user' && JSON.stringify(item.content).includes('CHILD_PROTOCOL_FIXTURE')), 'Compatible child task must be a plain user message');
      if (childStep === 0) { childStep++; respond(response, tool(plan, { plan: [{ step: '写入内容', status: 'in_progress' }] })); }
      else if (childStep++ === 1) respond(response, tool('canvas_apply', { baseRevision: 0, operations: [{ type: 'node.create', ref: 'child-text', nodeType: 'input.text', content: [{ type: 'text', text: '子智能体写入' }] }] }));
      else respond(response, { id: 'msg_child', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '子智能体完成。' }] });
      return;
    }
    if (rootStep === 0) { rootStep++; respond(response, tool(plan, { plan: [{ step: '调研歌曲', status: 'in_progress' }] })); }
    else if (rootStep === 1) { rootStep++; respond(response, tool('canvas_inspect', {})); }
    else if (rootStep === 2) { rootStep++; respond(response, tool(ask, { questions: [{ id: 'direction', header: '方案颗粒度', question: '三个方案指什么？', options: [{ label: '三个风格', description: '保持主体，变化风格。' }, { label: '三个构图', description: '保持风格，变化构图。' }] }] })); }
    else if (rootStep === 3) { assert(answered, 'Model continued without a real answer'); rootStep++; respond(response, tool('canvas_capabilities', { nodeTypes: ['generate.video'], guide: 'minimax-h3' })); }
    else if (rootStep === 4) { rootStep++; respond(response, tool('music_search', { title: '测试歌曲', artist: '测试歌手' })); }
    else if (rootStep === 5) { rootStep++; respond(response, tool('music_lyrics', { recordId: 42 })); }
    else if (rootStep === 6) { rootStep++; respond(response, tool('music_add_to_canvas', { recordId: 42 })); }
    else if (rootStep === 7) { rootStep++; respond(response, tool('canvas_inspect_asset', { assetId: 'fixture-image' })); }
    else if (rootStep === 8) { rootStep++; respond(response, tool(spawnName, { message: 'CHILD_PROTOCOL_FIXTURE: 用画布工具创建一个文本节点，然后结束。', ...(version === 'v2' ? { task_name: 'protocol_child', fork_turns: 'all' } : { fork_context: true }) })); }
    else if (!childStep || !calls.some(call => call.tool === 'canvas_apply' && call.threadId !== rootThreadId)) {
      await sleep(100);
      respond(response, tool('canvas_inspect', {}));
    } else if (rootStep === 9) { rootStep++; respond(response, tool(plan, { plan: [{ step: '调研歌曲', status: 'completed' }] })); }
    else respond(response, { id: 'msg_root', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '协议验收完成。' }] });
  } catch (error) { failure = error; response.writeHead(500, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: { message: error.message } })); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const profile = { type: 'responses', id: 'fixture', name: 'DeepSeek fixture', baseUrl: 'http://127.0.0.1:' + server.address().port, apiKey: 'smoke-key', models: [{ id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro', efforts: ['low', 'high', 'max'], contextWindow: 1_048_576 }] };
const launch = createCodexAppServerLaunch('protocol-user', dataDirectory, process.env, profile);
if (version === 'v2') {
  launch.modelCatalog.models.forEach(model => { model.multi_agent_version = 'v2'; });
}
await mkdir(launch.codexHome, { recursive: true }); await mkdir(launch.workspace, { recursive: true });
await writeFile(path.join(launch.codexHome, 'models.json'), JSON.stringify(launch.modelCatalog));
const child = spawn(launch.command, launch.args, { cwd: launch.workspace, env: launch.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
const client = new CodexAppServerClient({ input: child.stdin, output: child.stdout, close: () => child.kill() });
try {
  await client.initialize();
  client.onNotification((method, params) => {
    if (method === 'turn/plan/updated') plans.push(params);
    if (method === 'thread/started' && params.thread.parentThreadId && !children.some(thread => thread.id === params.thread.id)) children.push(params.thread);
    if (method === 'turn/completed' && params.threadId === rootThreadId) {
      if (params.turn.error) failure = new Error(params.turn.error.message);
      else completed = true;
    }
  });
  client.setRequestHandler(async (method, params) => {
    if (method === 'item/tool/requestUserInput') {
      questionReceived = true;
      assert.equal(params.questions[0].id, 'direction');
      const count = requests.length;
      await sleep(100);
      assert.equal(requests.length, count, 'Request advanced while question was pending');
      answered = true;
      return { answers: { direction: { answers: ['三个风格'] } } };
    }
    assert.equal(method, 'item/tool/call');
    if (params.threadId !== rootThreadId && !children.some(thread => thread.id === params.threadId)) {
      const resumed = await client.request('thread/resume', { threadId: params.threadId, excludeTurns: true });
      if (!children.some(thread => thread.id === resumed.thread.id)) children.push(resumed.thread);
    }
    calls.push(params);
    return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ revision: params.tool === 'canvas_apply' ? 1 : 0, nodes: [], applied: params.tool === 'canvas_apply' }) }] };
  });
  const config = { 'agents.default_subagent_model': 'deepseek-v4-pro', 'agents.default_subagent_reasoning_effort': 'high', 'features.multi_agent_v2.multi_agent_mode_hint_text': canvasAgentDelegationInstructions };
  const started = await client.request('thread/start', {
    model: 'deepseek-v4-pro', modelProvider: 'uvb_text', approvalPolicy: 'never', sandbox: 'read-only',
    config,
    baseInstructions: 'LEGACY_CANVAS_BASE: use four full-body directions for a character sheet.',
    developerInstructions: 'LEGACY_CANVAS_DEVELOPER: use four full-body directions for a character sheet.',
    ephemeral: false, historyMode: 'paginated', environments: [], runtimeWorkspaceRoots: [],
    dynamicTools: canvasAgentToolDefinitions(),
  });
  rootThreadId = started.thread.id;
  await client.request('turn/start', { threadId: rootThreadId, input: [{ type: 'text', text: 'EXISTING_CANVAS_HISTORY_FIXTURE', text_elements: [] }], effort: 'high', environments: [], runtimeWorkspaceRoots: [] });
  const seedDeadline = Date.now() + 15000;
  while (!completed && !failure && Date.now() < seedDeadline) await sleep(50);
  assert(completed && !failure, 'Could not record the initial conversation');
  seedingHistory = false;
  completed = false;
  await client.request('thread/unsubscribe', { threadId: rootThreadId });
  await client.request('thread/resume', { threadId: rootThreadId, model: 'deepseek-v4-pro', modelProvider: 'uvb_text', config, baseInstructions: canvasAgentInstructions, excludeTurns: true });
  await client.request('turn/start', { threadId: rootThreadId, input: [{ type: 'text', text: 'Run the canvas protocol fixture.', text_elements: [] }], effort: 'high', environments: [], runtimeWorkspaceRoots: [] });
  const deadline = Date.now() + 45000;
  while (!completed && !failure && Date.now() < deadline) await sleep(100);
  if (failure) throw failure;
  assert(completed, 'Fixture did not finish; tools=' + JSON.stringify(calls.map(call => call.tool)) + '; nativeQuestions=' + questionReceived + '; children=' + children.length);
  assert(questionReceived && answered);
  assert(children.length > 0, 'No native child thread');
  assert(calls.some(call => call.tool === 'canvas_apply' && call.threadId !== rootThreadId));
  assert(plans.some(plan => plan.threadId === rootThreadId && plan.plan.some(step => step.step === '调研歌曲' && step.status === 'inProgress')), 'Root plan stage was not exposed');
  assert(plans.some(plan => plan.threadId !== rootThreadId && plan.plan.some(step => step.step === '写入内容' && step.status === 'inProgress')), 'Child plan stage was not exposed');
  assert(plans.some(plan => plan.threadId === rootThreadId && plan.plan.every(step => step.status === 'completed')), 'Plan completion was not exposed');
  assert(calls.some(call => call.tool === 'music_search') && calls.some(call => call.tool === 'music_lyrics'));
  assert(calls.some(call => call.tool === 'music_add_to_canvas'));
  for (const thread of children) {
    const read = await client.request('thread/read', { threadId: thread.id, includeTurns: false });
    assert.equal(read.thread.modelProvider, 'uvb_text'); assert.equal(read.thread.model, 'deepseek-v4-pro'); assert.equal(read.thread.reasoningEffort, 'high');
  }
  const title = await generateCanvasAgentTitle(client, { provider: 'deepseek', modelId: 'deepseek-v4-pro', reasoningEffort: 'high' }, 'TITLE_PROTOCOL_FIXTURE: 基于参考图设计三个方案', new AbortController().signal);
  assert.equal(title, '参考图的三个方案');
  console.log(JSON.stringify({ codex: '0.154.0', collaboration: version, dynamicTools: canvasAgentToolDefinitions().length, officialPlans: true, officialQuestions: true, answeredContinuation: true, nativeChildren: children.length, childCanvasWrite: true, childReceivedTask: true, refreshedInstructions: true, preservedHistory: true, isolatedSessionTitle: true }));
} catch (error) {
  if (stderr.trim()) process.stderr.write(stderr + '\n');
  throw error;
} finally {
  client.close();
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  if (path.dirname(dataDirectory) !== path.resolve(tmpdir()) || !path.basename(dataDirectory).startsWith('uvb-codex-protocol-')) throw new Error('Unexpected fixture directory');
  await rm(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
