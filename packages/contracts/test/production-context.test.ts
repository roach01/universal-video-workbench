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
  type CanvasNode,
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

  it('uses a unique upstream location for H3 video and embeds constraints inside its six sections', () => {
    const multiLocationScene = sceneProductionContextSchema.parse({
      locations: [
        { id: 'overpass', name: '雨夜高架', location: '湿润高架桥下', geo: '道路向右延伸', lighting: '冷青路灯', axis: '车辆向右', ambience: '雨声', characterIds: [] },
        { id: 'garage', name: '地下车库', location: '地下车库深处通道', geo: '服务门在右侧', lighting: '冷白顶灯', axis: '驾驶位在左', ambience: '地库回响', characterIds: [] },
      ],
      defaultLocationId: 'overpass',
    });
    const authored = [
      'subject_definitions:',
      '{{node:keyframe}} <Picture 1> is the composition reference.',
      '',
      'summary:',
      'The pair gets into the car.',
      '',
      'retention_analysis:',
      'Keep identity and vehicle geometry stable.',
      '',
      'detailed_description:',
      '[Shot 1] The driver opens the door and looks back.',
      '[Shot 2] At 00:04.000, cut closer as the passenger reaches the car.',
      '',
      'overall_soundscape:',
      'Footsteps and two car-door sounds.',
      '',
      'non_diegetic_music:',
      'None.',
    ].join('\n');
    const graph = canvasGraphSchema.parse({
      nodes: [
        {
          id: 'costume', type: 'generate.image', name: '人物穿搭', position: { x: 0, y: 180 },
          productionContext: { locationId: 'overpass' },
          config: { prompt: '人物穿搭三视图', productionRole: 'character-costume.turnaround', continuityKey: 'costume:lead' },
        },
        {
          id: 'keyframe', type: 'generate.image', name: '地库关键帧', position: { x: 0, y: 0 },
          productionContext: { locationId: 'garage' },
          config: { prompt: '两人在地库车旁', productionRole: 'shot.keyframe' },
        },
        {
          id: 'video', type: 'generate.video', name: '地库脱身', position: { x: 320, y: 0 },
          config: { provider: 'autodl', prompt: authored, promptOptimization: { targetModel: 'minimax-h3' }, durationSeconds: 7, resolution: '768p' },
        },
      ],
      edges: [
        { id: 'costume-video', source: 'costume', target: 'video', referenceRole: 'subject' },
        { id: 'keyframe-video', source: 'keyframe', target: 'video', referenceRole: 'keyframe' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    const compiled = compileCanvasProductionContext({ graph, project, scene: multiLocationScene }).nodes.video!;
    expect(compiled.effective.location?.id).toBe('garage');
    expect(compiled.prompt.startsWith('subject_definitions:')).toBe(true);
    expect(compiled.prompt).toContain('Selected location: 地下车库 — 地下车库深处通道');
    expect(compiled.prompt).toContain('Start directly in the selected location and initial action state');
    expect(compiled.prompt).toContain('[Shot 2] At 00:04.000');
    expect(compiled.prompt).not.toContain('Use one continuous shot');
    expect(compiled.prompt).not.toContain('地点条目：雨夜高架');
    expect(compiled.prompt).not.toMatch(/^视觉风格：/);
  });

  it('moves an unbound master song to post-production for an AutoDL model without audio input', () => {
    const musicProject = projectProductionContextSchema.parse({
      ...project,
      audioBaseline: '用户后续导入《哥只是个传说》发行版原曲作为唯一背景音乐，不生成替代歌曲。',
    });
    const authored = [
      'subject_definitions:',
      '',
      'summary:',
      'The protagonist inserts the evidence card.',
      '',
      'retention_analysis:',
      'Keep the card and hand stable.',
      '',
      'detailed_description:',
      'One continuous insert action, then hold the final state.',
      '',
      'overall_soundscape:',
      'Low wind and a soft click.',
      '',
      'non_diegetic_music:',
      'Continue the exact user-specified original track throughout this clip.',
    ].join('\n');
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'video', type: 'generate.video', name: '天台插卡', position: { x: 0, y: 0 },
        productionContext: {
          firstFrameBlocking: '人物静止站在控制箱前，卡片尚未插入。',
          timing: '0.0–5.5 秒插卡；5.5–6.0 秒保持终态。',
          action: '把卡片插入控制箱。',
          camera: '固定中景。',
        },
        config: {
          provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5', prompt: authored,
          promptOptimization: { targetModel: 'minimax-h3' }, durationSeconds: 6, resolution: '768p',
        },
      }],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    const prompt = compileCanvasProductionContext({ graph, project: musicProject, scene }).nodes.video!.prompt;
    expect(prompt).not.toContain('哥只是个传说');
    expect(prompt).not.toContain('Continue the exact user-specified original track');
    expect(prompt).toContain('master music will be added in post-production');
    expect(prompt).toContain('do not generate music or singing');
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

  it('injects tail-frame continuity prompt when video node references upstream video as first-frame', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        {
          id: 'video-1',
          type: 'generate.video',
          name: '镜头一',
          position: { x: 0, y: 0 },
          config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '主角站在雨中' },
        },
        {
          id: 'video-2',
          type: 'generate.video',
          name: '镜头二',
          position: { x: 300, y: 0 },
          config: {
            provider: 'autodl',
            autoDlModel: 'minimax_h3_lightx2v_v5_15s',
            prompt: '{{node:video-1}} 主角转身走向车库',
            content: {
              template: '{{node:video-1}} 主角转身走向车库',
              mentions: ['video-1'],
              html: '<p><span data-type="mention" data-id="video-1"></span> 主角转身走向车库</p>',
            },
          },
        },
      ],
      edges: [
        { id: 'v1-v2', source: 'video-1', target: 'video-2', referenceRole: 'first-frame' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    const compiled = compileCanvasProductionContext({ graph, project, scene });
    const video2 = compiled.graph.nodes.find((node): node is Extract<CanvasNode, { type: 'generate.video' }> => node.id === 'video-2');
    expect(video2?.config.prompt).toContain('首帧引用：本视频 0.00 秒首帧对齐并继承上游视频“镜头一”的尾帧');
    expect(video2?.config.prompt).toContain('首帧调度：继承上游视频“镜头一”的尾帧终态作为首帧。');

    const structuredH3Authored = [
      'subject_definitions:',
      '{{node:video-1}} <Subject 1> is the protagonist.',
      '',
      'summary:',
      'The protagonist continues moving.',
      '',
      'retention_analysis:',
      '<Subject 1> keeps outfit.',
      '',
      'detailed_description:',
      '[Shot 1] The protagonist turns around and walks into the garage.',
      '',
      'overall_soundscape:',
      'Rain and footsteps.',
      '',
      'non_diegetic_music:',
      'None.',
    ].join('\n');

    const h3Graph = canvasGraphSchema.parse({
      nodes: [
        {
          id: 'video-1',
          type: 'generate.video',
          name: '镜头一',
          position: { x: 0, y: 0 },
          config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '主角站在雨中' },
        },
        {
          id: 'video-2',
          type: 'generate.video',
          name: '镜头二',
          position: { x: 300, y: 0 },
          config: {
            provider: 'autodl',
            prompt: structuredH3Authored,
            promptOptimization: { targetModel: 'minimax-h3' },
            durationSeconds: 7,
          },
        },
      ],
      edges: [
        { id: 'v1-v2', source: 'video-1', target: 'video-2', referenceRole: 'first-frame' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    const h3Compiled = compileCanvasProductionContext({ graph: h3Graph, project, scene });
    const h3Video2 = h3Compiled.graph.nodes.find((node): node is Extract<CanvasNode, { type: 'generate.video' }> => node.id === 'video-2');
    expect(h3Video2?.config.prompt).toContain('Tail-to-first-frame continuity: Maintain visual, posture, and spatial continuity from the tail frame of 镜头一 into the opening frame.');
    expect(h3Video2?.config.prompt).toContain('First frame reference: The 0.00-second opening frame strictly references and continues the final tail frame of 镜头一');
    expect(h3Video2?.config.prompt?.match(/\{\{node:video-1\}\}/gu)).toHaveLength(1);
  });

  it.each(['motion', 'reference'] as const)('does not inject first-frame continuity for an explicit %s video reference', (referenceRole) => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'source', type: 'generate.video', name: '动作参考', position: { x: 0, y: 0 }, config: { provider: 'autodl', prompt: '动作' } },
        { id: 'target', type: 'generate.video', name: '目标', position: { x: 1, y: 0 }, config: { provider: 'autodl', prompt: '{{node:source}} 生成' } },
      ],
      edges: [{ id: 'edge', source: 'source', target: 'target', referenceRole }],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    const target = compileCanvasProductionContext({ graph, project, scene }).graph.nodes.find((node): node is Extract<CanvasNode, { type: 'generate.video' }> => node.id === 'target' && node.type === 'generate.video');
    expect(target?.config.prompt).not.toMatch(/首帧引用|尾帧终态作为首帧|Tail-to-first-frame/iu);
  });
});
