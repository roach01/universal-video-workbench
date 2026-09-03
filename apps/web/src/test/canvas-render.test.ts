import type { RunDetailDto } from '@uvb/contracts';
import type { CanvasFlowNode, WorkflowNode } from '../types';
import { describe, expect, it, vi } from 'vitest';
import { decorateCanvasNodes, runtimeByNodeFromRuns } from '../lib/canvas-render';

const makeNode = (id: string, x: number): WorkflowNode => ({
  id,
  type: 'workbench',
  position: { x, y: 0 },
  data: {
    name: id,
    kind: 'INPUT',
    glyph: 'TXT',
    summary: 'input.text',
    nodeType: 'input.text',
    config: { text: id },
  },
});

const makeRun = (id: string, nodeId: string, status: RunDetailDto['nodeRuns'][number]['status'], createdAt: string): RunDetailDto => ({
  id,
  projectId: 'project-1',
  canvasId: 'canvas-1',
  mode: 'NODE',
  targetNodeId: nodeId,
  status: status === 'RUNNING' ? 'RUNNING' : 'SUCCEEDED',
  progress: status === 'RUNNING' ? 50 : 100,
  attempt: 1,
  errorCategory: null,
  errorMessage: null,
  diagnostic: null,
  createdAt,
  updatedAt: createdAt,
  nodeRuns: [{
    id: `${id}:${nodeId}`,
    nodeId,
    nodeType: 'generate.image',
    status,
    attempt: 1,
    provider: 'test',
    input: null,
    output: status === 'SUCCEEDED' ? { assetIds: [] } : null,
    errorCategory: null,
    errorMessage: null,
    diagnostic: null,
    startedAt: createdAt,
    finishedAt: status === 'SUCCEEDED' ? createdAt : null,
    updatedAt: createdAt,
  }],
  artifacts: [],
});

describe('canvas render decoration', () => {
  it('keeps runtime state for different nodes from concurrent runs', () => {
    const runtimeByNode = runtimeByNodeFromRuns([
      makeRun('run-new', 'node-b', 'RUNNING', '2026-08-27T02:00:00.000Z'),
      makeRun('run-old', 'node-a', 'RUNNING', '2026-08-27T01:00:00.000Z'),
    ]);

    expect(runtimeByNode.get('node-a')).toMatchObject({ id: 'run-old:node-a', status: 'RUNNING' });
    expect(runtimeByNode.get('node-b')).toMatchObject({ id: 'run-new:node-b', status: 'RUNNING' });
  });

  it('does not let a cached terminal result hide an in-flight run for the same node', () => {
    const runtimeByNode = runtimeByNodeFromRuns([
      makeRun('run-new', 'node-a', 'SUCCEEDED', '2026-08-27T02:00:00.000Z'),
      makeRun('run-old', 'node-a', 'RUNNING', '2026-08-27T01:00:00.000Z'),
    ]);

    expect(runtimeByNode.get('node-a')).toMatchObject({ id: 'run-old:node-a', status: 'RUNNING' });
  });

  it('preserves untouched node objects while one node moves', () => {
    const firstSource: CanvasFlowNode[] = [makeNode('moving', 0), makeNode('still', 240)];
    const options = {
      runtimeByNode: new Map(),
      mentionNames: { moving: 'moving', still: 'still' },
      mentionSources: {},
      onRename: vi.fn(),
      onRun: vi.fn(),
    };
    const first = decorateCanvasNodes(firstSource, new Map(), options);
    const secondSource: CanvasFlowNode[] = [
      { ...firstSource[0]!, position: { x: 80, y: 20 } },
      firstSource[1]!,
    ];

    const second = decorateCanvasNodes(secondSource, first.cache, options);

    expect(second.nodes[0]).not.toBe(first.nodes[0]);
    expect(second.nodes[0]!.data).toBe(first.nodes[0]!.data);
    expect(second.nodes[1]).toBe(first.nodes[1]);
    expect(second.nodes[1]!.data).toBe(first.nodes[1]!.data);
  });

  it('hydrates a copied result snapshot as a successful cached runtime', () => {
    const source: WorkflowNode = {
      ...makeNode('copied-image', 0),
      data: {
        ...makeNode('copied-image', 0).data,
        nodeType: 'generate.image',
        resultSnapshot: {
          output: { kind: 'assets', assetIds: ['asset-1'] },
          artifacts: [{
            assetId: 'asset-1', kind: 'IMAGE', name: '篮球少年.png', mimeType: 'image/png',
            textContent: null, jsonContent: null, createdAt: '2026-08-27T01:00:00.000Z',
          }],
          capturedAt: '2026-08-27T01:00:00.000Z',
        },
      },
    };

    const rendered = decorateCanvasNodes([source], new Map(), {
      runtimeByNode: new Map(),
      assetUrls: new Map([['asset-1', 'https://signed.example/basketball.png']]),
      mentionNames: {},
      mentionSources: {},
      onRename: vi.fn(),
      onRun: vi.fn(),
    }).nodes[0] as WorkflowNode;

    expect(rendered.data.runtime).toMatchObject({ status: 'SUCCEEDED', provider: 'cache', output: { kind: 'assets', assetIds: ['asset-1'] } });
    expect(rendered.data.runtime?.artifacts[0]).toMatchObject({ assetId: 'asset-1', url: 'https://signed.example/basketball.png' });
    expect(rendered.data.output).toEqual({ port: 'output', kind: 'image', file: '篮球少年.png' });
  });
});
