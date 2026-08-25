import { ReactFlowProvider } from '@xyflow/react';
import { render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import WorkbenchNode from '../components/WorkbenchNode';

const baseProps = {
  id: 'image-node',
  type: 'workbench',
  selected: false,
  isConnectable: true,
  zIndex: 0,
  dragging: false,
  draggable: true,
  selectable: true,
  deletable: true,
  positionAbsoluteX: 0,
  positionAbsoluteY: 0,
};

function renderNode(data: Record<string, unknown>) {
  const props = { ...baseProps, data } as unknown as ComponentProps<typeof WorkbenchNode>;
  return render(<ReactFlowProvider><WorkbenchNode {...props} /></ReactFlowProvider>);
}

describe('WorkbenchNode runtime result', () => {
  it('shows the resolved prompt and generated image as the node output', () => {
    renderNode({
          name: '图生图', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image',
          config: { prompt: '西装定妆照', size: '1:1', resolution: '1k', imageAssetIds: [] }, summary: 'generate.image',
          runtime: {
            status: 'SUCCEEDED',
            input: { prompt: '西装定妆照' },
            output: { kind: 'assets', assetIds: ['asset-output'] },
            errorCategory: null,
            errorMessage: null,
            diagnostic: null,
            artifacts: [{ id: 'artifact-1', kind: 'IMAGE', name: '定妆图.png', mimeType: 'image/png', assetId: 'asset-output', url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }],
          },
          onRename: vi.fn(),
    });

    expect(screen.getByText('完成')).toBeInTheDocument();
    expect(screen.getByText('西装定妆照')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '定妆图.png' })).toBeInTheDocument();
  });

  it('shows the concrete failure reason on the failed node', () => {
    renderNode({
          name: '图生图', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image',
          config: { prompt: '西装定妆照', size: '1:1', resolution: '1k', imageAssetIds: [] }, summary: 'generate.image',
          runtime: {
            status: 'FAILED', input: { prompt: '西装定妆照' }, output: null,
            errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置',
            diagnostic: { reason: 'APIMart 尚未配置', suggestion: '配置 APIMART_API_KEY 后重启 Worker，再重试本次运行。', retryable: true },
            artifacts: [],
          },
          onRename: vi.fn(),
    });

    expect(screen.getByText('失败')).toBeInTheDocument();
    expect(screen.getByText('APIMart 尚未配置')).toBeInTheDocument();
  });
});
