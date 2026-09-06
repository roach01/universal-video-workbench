import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  productionVariablesSchema,
  projectProductionContextSchema,
  sceneProductionContextSchema,
  type CanvasSummaryDto,
  type SceneProductionContext,
} from '@uvb/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GroupInspector from '../components/GroupInspector';
import ProductionSettingsModal from '../components/ProductionSettingsModal';
import SceneSelector from '../components/SceneSelector';
import type { WorkflowGroupNode } from '../types';

afterEach(cleanup);

const projectContext = projectProductionContextSchema.parse({
  visualStyle: '写实胶片',
  characters: [{ id: 'bai', name: '白一', visualDescription: '短黑发', behaviorProfile: '', voiceProfile: '' }],
});
const sceneContext = sceneProductionContextSchema.parse({ location: '旧车库', characterIds: ['bai'] });

describe('production settings', () => {
  it('defaults MV to user review and persists an explicit policy without changing the budget', async () => {
    const onSaveProject = vi.fn(async () => undefined);
    render(<ProductionSettingsModal open projectContext={{ ...projectContext, mvExecution: { enabled: true, maxVideoSeconds: 700, maxImageCount: 65 } }} sceneContext={sceneContext} onClose={vi.fn()} onSaveProject={onSaveProject} onSaveScene={vi.fn()} />);
    fireEvent.click(screen.getByText('MV 制作与生成'));
    expect(screen.getByRole('combobox', { name: '质量把关' })).toHaveValue('manual');
    fireEvent.change(screen.getByRole('combobox', { name: '质量把关' }), { target: { value: 'agent' } });
    fireEvent.click(screen.getByRole('button', { name: '保存项目设置' }));
    await waitFor(() => expect(onSaveProject).toHaveBeenCalledWith(expect.objectContaining({ mvReviewMode: 'agent', mvExecution: { enabled: true, maxVideoSeconds: 700, maxImageCount: 65 } })));
  });

  it('switches between project and canvas tabs and saves only the visible scope', async () => {
    const onSaveProject = vi.fn(async () => undefined);
    const onSaveScene = vi.fn(async (_context: SceneProductionContext) => undefined);
    const onClose = vi.fn();
    render(<ProductionSettingsModal
      open
      projectContext={projectContext}
      sceneContext={sceneContext}
      onClose={onClose}
      onSaveProject={onSaveProject}
      onSaveScene={onSaveScene}
    />);

    expect(screen.getByRole('dialog', { name: '制作设置' })).toBeInTheDocument();
    expect(screen.getByText('人物固定档案')).toBeInTheDocument();
    expect(screen.queryByLabelText('项目名称')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '画布设置' }));
    expect(screen.getByRole('tree', { name: '地点条目' })).toBeInTheDocument();
    const location = screen.getByLabelText('地点描述');
    fireEvent.change(location, { target: { value: '雨夜地下车库' } });
    expect(screen.getByRole('checkbox', { name: '白一' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存画布设置' }));

    await waitFor(() => expect(onSaveScene).toHaveBeenCalledWith(expect.objectContaining({
      location: '雨夜地下车库',
      characterIds: ['bai'],
      defaultLocationId: 'legacy-default-location',
      locations: [expect.objectContaining({ location: '雨夜地下车库', characterIds: ['bai'] })],
    })));
    expect(onSaveProject).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps both scopes readable but not editable while an Agent is active', () => {
    const onOpenMvExecution = vi.fn();
    render(<ProductionSettingsModal
      open
      projectContext={projectContext}
      sceneContext={sceneContext}
      readOnly
      onClose={vi.fn()}
      onSaveProject={vi.fn()}
      onSaveScene={vi.fn()}
      onOpenMvExecution={onOpenMvExecution}
    />);

    expect(screen.getByText('Agent 正在修改制作设置，当前为只读模式。')).toBeInTheDocument();
    expect(screen.getByLabelText('视觉风格')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: '保存项目设置' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('MV 制作与生成'));
    expect(screen.getByRole('combobox', { name: '质量把关' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '调整生成额度' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '调整生成额度' }));
    expect(onOpenMvExecution).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: '画布设置' }));
    expect(screen.getByLabelText('地点描述')).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: '添加地点' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '保存画布设置' })).not.toBeInTheDocument();
  });

  it('manages multiple location bundles from a tree without mixing their fields', async () => {
    const onSaveScene = vi.fn(async (_context: SceneProductionContext) => undefined);
    render(<ProductionSettingsModal
      open
      projectContext={projectContext}
      sceneContext={sceneContext}
      onClose={vi.fn()}
      onSaveProject={vi.fn()}
      onSaveScene={onSaveScene}
    />);

    fireEvent.click(screen.getByRole('button', { name: '画布设置' }));
    fireEvent.click(screen.getByRole('button', { name: '添加地点' }));
    expect(screen.getByText('地点 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '地点 2' }));
    const rename = screen.getByRole('textbox', { name: '修改地点名称' });
    fireEvent.change(rename, { target: { value: '雨夜天台' } });
    fireEvent.keyDown(rename, { key: 'Enter' });
    fireEvent.change(screen.getByLabelText('地点描述'), { target: { value: '写字楼 天台 ' } });
    expect(screen.getByLabelText('地点描述')).toHaveValue('写字楼 天台 ');
    fireEvent.change(screen.getByLabelText('GEO'), { target: { value: '楼梯间位于左后方' } });
    fireEvent.click(screen.getByRole('button', { name: '设为默认地点' }));
    fireEvent.click(screen.getByRole('button', { name: '保存画布设置' }));

    await waitFor(() => expect(onSaveScene).toHaveBeenCalledWith(expect.objectContaining({
      location: '写字楼 天台',
      geo: '楼梯间位于左后方',
      locations: expect.arrayContaining([
        expect.objectContaining({ id: 'legacy-default-location', location: '旧车库' }),
        expect.objectContaining({ name: '雨夜天台', location: '写字楼 天台', geo: '楼梯间位于左后方' }),
      ]),
    })));
    const saved = onSaveScene.mock.calls[0]?.[0];
    expect(saved?.defaultLocationId).toBe(saved?.locations.find((location) => location.name === '雨夜天台')?.id);
  });

  it('edits shared variables in the selected group inspector', () => {
    const onChange = vi.fn();
    const group = {
      id: 'group-1',
      type: 'group',
      position: { x: 0, y: 0 },
      data: {
        name: '追逐段落',
        childCount: 3,
        productionContext: productionVariablesSchema.parse({ camera: '固定机位' }),
      },
    } as WorkflowGroupNode;
    render(<GroupInspector
      group={group}
      projectContext={projectContext}
      sceneContext={sceneContext}
      onChange={onChange}
      onUngroup={vi.fn()}
    />);

    expect(screen.getByText('3 个节点 · 共享变量')).toBeInTheDocument();
    expect(screen.getByText('当前继承：白一')).toBeInTheDocument();
    const actionField = screen.getByText('动作').closest('label')?.querySelector('textarea');
    expect(actionField).toBeTruthy();
    fireEvent.change(actionField!, { target: { value: '沿车道奔跑' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ action: '沿车道奔跑', camera: '固定机位' }));
  });
});

describe('scene selector', () => {
  const scenes: CanvasSummaryDto[] = [
    { id: 'scene-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: sceneProductionContextSchema.parse({}), deletedAt: null, updatedAt: '2026-09-02T00:00:00.000Z' },
    { id: 'scene-2', projectId: 'project-1', name: '天台', sortOrder: 1, revision: 2, productionContext: sceneProductionContextSchema.parse({}), deletedAt: null, updatedAt: '2026-09-02T00:00:00.000Z' },
  ];

  it('uses inline rename and exposes create, switch, duplicate and delete actions', async () => {
    const onRename = vi.fn(async () => undefined);
    const onSelect = vi.fn(async () => undefined);
    const onDuplicate = vi.fn(async () => undefined);
    render(<SceneSelector
      scenes={scenes}
      current={scenes[0]!}
      onRename={onRename}
      onSelect={onSelect}
      onCreate={vi.fn()}
      onDuplicate={onDuplicate}
      onDelete={vi.fn()}
    />);

    fireEvent.click(screen.getByRole('button', { name: '默认场景' }));
    const rename = screen.getByRole('textbox', { name: '修改场景名称' });
    fireEvent.change(rename, { target: { value: '车库追逐' } });
    fireEvent.keyDown(rename, { key: 'Enter' });
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('车库追逐'));

    fireEvent.click(screen.getByRole('button', { name: '选择场景' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '天台' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('scene-2'));

    fireEvent.click(screen.getByRole('button', { name: '选择场景' }));
    fireEvent.click(screen.getByRole('button', { name: '复制当前场景' }));
    await waitFor(() => expect(onDuplicate).toHaveBeenCalledOnce());
  });

  it('locks scene mutation while an Agent is active', () => {
    render(<SceneSelector
      scenes={scenes}
      current={scenes[0]!}
      disabled
      onRename={vi.fn()}
      onSelect={vi.fn()}
      onCreate={vi.fn()}
      onDuplicate={vi.fn()}
      onDelete={vi.fn()}
    />);

    expect(screen.getByRole('button', { name: '选择场景' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '默认场景' })).not.toBeInTheDocument();
    expect(screen.getByText('默认场景')).toBeInTheDocument();
  });
});
