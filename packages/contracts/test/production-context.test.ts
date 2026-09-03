import { describe, expect, it } from 'vitest';
import {
  canvasGraphSchema,
  compileCanvasProductionContext,
  duplicateCanvasGraph,
  productionVariablesSchema,
  projectProductionContextSchema,
  resolveNodeProductionContext,
  sceneLocationsForContext,
  sceneProductionContextSchema,
} from '../src/index.js';

const project = projectProductionContextSchema.parse({
  visualStyle: '低饱和写实电影感',
  cameraLanguage: '克制手持',
  audioBaseline: '近场同期声',
  qualityRules: '人物身份稳定',
  negativePrompt: '禁止磨皮',
  characters: [{
    id: 'character-bai',
    name: '白一',
    visualDescription: '短黑发，左眉有疤',
    behaviorProfile: '警觉，习惯先观察出口',
    voiceProfile: '低声、短句',
  }],
});

const scene = sceneProductionContextSchema.parse({
  location: '废弃地下车库',
  geo: '狭长车道，出口在画面右侧',
  lighting: '冷白顶灯间歇闪烁',
  axis: '保持人物由左向右移动',
  ambience: '远处通风机与滴水声',
  characterIds: ['character-bai'],
});

describe('production context compilation', () => {
  it('compiles an ungrouped node from project, scene and node context', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'image-1',
        type: 'generate.image',
        name: '关键帧',
        position: { x: 0, y: 0 },
        productionContext: { purpose: '建立危险感', camera: '35mm 低机位', dialogue: '无对白' },
        config: { prompt: '白一停在车道中央', productionRole: 'shot.keyframe' },
      }],
      edges: [],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    const compiled = compileCanvasProductionContext({ graph, project, scene });
    const node = compiled.nodes['image-1']!;

    expect(node.sources).toMatchObject({
      'project.visualStyle': 'project',
      'scene.location': 'scene',
      'variables.purpose': 'node',
      'variables.camera': 'node',
      'variables.characterIds': 'scene',
      'characters.character-bai': 'project',
    });
    expect(node.effective.characters).toEqual([project.characters[0]]);
    expect(node.prompt).toContain('视觉风格：低饱和写实电影感');
    expect(node.prompt).toContain('地点：废弃地下车库');
    expect(node.prompt).toContain('对白：无对白');
    expect(node.prompt).toContain('节点局部指令：\n白一停在车道中央');
  });

  it('uses node values over group values and falls characters back through group then scene', () => {
    const resolved = resolveNodeProductionContext({
      project,
      scene,
      group: productionVariablesSchema.parse({
        purpose: '共享目的',
        characterIds: ['character-bai'],
        camera: '固定机位',
        action: '沿车道奔跑',
      }),
      node: productionVariablesSchema.parse({
        action: '突然停下',
        dialogue: '无对白',
      }),
    });

    expect(resolved.effective.variables).toMatchObject({
      purpose: '共享目的',
      action: '突然停下',
      camera: '固定机位',
      dialogue: '无对白',
      characterIds: ['character-bai'],
    });
    expect(resolved.sources).toMatchObject({
      'variables.purpose': 'group',
      'variables.action': 'node',
      'variables.camera': 'group',
      'variables.dialogue': 'node',
      'variables.characterIds': 'group',
      'characters.character-bai': 'project',
    });

    const sceneFallback = resolveNodeProductionContext({ project, scene });
    expect(sceneFallback.effective.variables.characterIds).toEqual(['character-bai']);
    expect(sceneFallback.sources['variables.characterIds']).toBe('scene');
  });

  it('selects one location bundle per node while preserving the canvas default', () => {
    const multiLocationScene = sceneProductionContextSchema.parse({
      locations: [
        {
          id: 'garage',
          name: '地下车库',
          location: '地下二层车库',
          geo: '出口在画面右侧',
          lighting: '冷白顶灯',
          axis: '人物由左向右移动',
          ambience: '通风机与滴水声',
          characterIds: ['character-bai'],
        },
        {
          id: 'roof',
          name: '雨夜天台',
          location: '写字楼天台',
          geo: '楼梯间在画面左后方',
          lighting: '城市霓虹反光',
          axis: '人物面向楼梯间',
          ambience: '强风与远处车流',
          characterIds: [],
        },
      ],
      defaultLocationId: 'garage',
    });

    const groupLocation = resolveNodeProductionContext({
      project,
      scene: multiLocationScene,
      group: productionVariablesSchema.parse({ locationId: 'roof' }),
    });
    expect(groupLocation.effective.location).toMatchObject({ id: 'roof', name: '雨夜天台' });
    expect(groupLocation.effective.scene).toMatchObject({ location: '写字楼天台', ambience: '强风与远处车流' });
    expect(groupLocation.effective.variables.locationId).toBe('roof');
    expect(groupLocation.effective.variables.characterIds).toEqual([]);
    expect(groupLocation.sources['variables.locationId']).toBe('group');

    const nodeOverride = resolveNodeProductionContext({
      project,
      scene: multiLocationScene,
      group: productionVariablesSchema.parse({ locationId: 'roof' }),
      node: productionVariablesSchema.parse({ locationId: 'garage' }),
    });
    expect(nodeOverride.effective.location?.id).toBe('garage');
    expect(nodeOverride.effective.variables.characterIds).toEqual(['character-bai']);
    expect(nodeOverride.sources['variables.locationId']).toBe('node');
    expect(nodeOverride.sources['variables.characterIds']).toBe('scene');
  });

  it('exposes legacy singular scene settings as one stable location bundle', () => {
    expect(sceneLocationsForContext(scene)).toEqual([
      expect.objectContaining({
        id: 'legacy-default-location',
        name: '默认地点',
        location: '废弃地下车库',
        characterIds: ['character-bai'],
      }),
    ]);
  });

  it('keeps legacy prompts unchanged and protects neutral turnaround prompts from inherited style', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'legacy', type: 'generate.image', name: '旧节点', position: { x: 0, y: 0 }, config: { prompt: '旧提示词' } },
        {
          id: 'turnaround',
          type: 'generate.image',
          name: '人物三视图',
          position: { x: 320, y: 0 },
          config: { prompt: '白底中性人物三视图', productionRole: 'character.turnaround' },
        },
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(compileCanvasProductionContext({ graph }).nodes.legacy?.prompt).toBe('旧提示词');
    expect(compileCanvasProductionContext({ graph, project, scene }).nodes.turnaround?.prompt).toBe('白底中性人物三视图');
  });

  it('limits scene anchors to project visual rules plus scene and node instructions', () => {
    const graph = canvasGraphSchema.parse({
      groups: [{
        id: 'shared-group',
        name: '共享变量',
        position: { x: 0, y: 0 },
        width: 640,
        height: 360,
        productionContext: { action: '不应注入场景锚点', camera: '组级摄像机' },
      }],
      nodes: [{
        id: 'scene-anchor',
        type: 'generate.image',
        name: '场景锚点',
        groupId: 'shared-group',
        position: { x: 0, y: 0 },
        productionContext: { camera: '广角平视' },
        config: { prompt: '空车库全景', productionRole: 'scene.anchor' },
      }],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    const prompt = compileCanvasProductionContext({ graph, project, scene }).nodes['scene-anchor']!.prompt;
    expect(prompt).toContain('视觉风格：低饱和写实电影感');
    expect(prompt).toContain('质量规则：人物身份稳定');
    expect(prompt).toContain('地点：废弃地下车库');
    expect(prompt).toContain('机位：广角平视');
    expect(prompt).not.toContain('镜头语言：克制手持');
    expect(prompt).not.toContain('声音基线：近场同期声');
    expect(prompt).not.toContain('不应注入场景锚点');
    expect(prompt).not.toContain('组级摄像机');
  });
});

describe('scene graph duplication', () => {
  it('remaps graph IDs and node references while clearing result snapshots', () => {
    const source = canvasGraphSchema.parse({
      groups: [{
        id: 'group-1',
        name: '共享段落',
        position: { x: 0, y: 0 },
        width: 640,
        height: 360,
        productionContext: { action: '{{node:image-1}} 之后转身' },
      }],
      nodes: [
        {
          id: 'image-1',
          type: 'generate.image',
          name: '关键帧',
          position: { x: 20, y: 20 },
          groupId: 'group-1',
          resultSnapshot: { output: { assetId: 'old-output' }, artifacts: [], capturedAt: '2026-09-02T00:00:00.000Z' },
          config: { prompt: '雨夜关键帧' },
        },
        {
          id: 'video-1',
          type: 'generate.video',
          name: '视频',
          position: { x: 340, y: 20 },
          groupId: 'group-1',
          productionContext: { firstFrameBlocking: '延续 {{node:image-1}} 的站位' },
          config: {
            prompt: '{{node:image-1}} 缓慢推进',
            content: {
              html: '<p><span data-type="mention" data-id="image-1"></span> 缓慢推进</p>',
              template: '{{node:image-1}} 缓慢推进',
              mentions: ['image-1'],
            },
          },
        },
      ],
      edges: [{ id: 'edge-1', source: 'image-1', target: 'video-1', referenceRole: 'keyframe' }],
      viewport: { x: 10, y: 20, zoom: 0.8 },
    });

    const { graph, idMap } = duplicateCanvasGraph(source, (kind, sourceId) => `${kind}-copy-${sourceId}`);
    const image = graph.nodes.find((node) => node.id === idMap['image-1']);
    const video = graph.nodes.find((node) => node.id === idMap['video-1']);

    expect(image).not.toHaveProperty('resultSnapshot');
    expect(image?.groupId).toBe(idMap['group-1']);
    expect(graph.edges).toEqual([expect.objectContaining({
      id: idMap['edge-1'],
      source: idMap['image-1'],
      target: idMap['video-1'],
    })]);
    expect(graph.groups?.[0]?.productionContext?.action).toBe(`{{node:${idMap['image-1']}}} 之后转身`);
    expect(video?.productionContext?.firstFrameBlocking).toBe(`延续 {{node:${idMap['image-1']}}} 的站位`);
    expect(video?.config).toMatchObject({
      prompt: `{{node:${idMap['image-1']}}} 缓慢推进`,
      content: { template: `{{node:${idMap['image-1']}}} 缓慢推进`, mentions: [idMap['image-1']] },
    });
    expect(video?.config.content?.html).toContain(`data-id="${idMap['image-1']}"`);
  });
});
