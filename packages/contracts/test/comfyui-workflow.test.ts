import { describe, expect, it } from 'vitest';
import { applyComfyUiWorkflowSeeds, comfyUiWorkflowSchema, compileComfyUiWorkflowTemplate, instantiateComfyUiWorkflow, randomizeComfyUiWorkflowSeeds, videoDimensions } from '../src/index.js';
import fixture from './fixtures/video_minimax_h3_r2v_mix.json' with { type: 'json' };

describe('ComfyUI workflow analysis', () => {
  function loadFixture(): Record<string, unknown> {
    return comfyUiWorkflowSchema.parse(structuredClone(fixture));
  }

  it('reports the concrete dimensions produced by the official Resolution Selector math', () => {
    expect(videoDimensions('16:9', '480p')).toEqual({ width: 864, height: 480 });
    expect(videoDimensions('9:16', '720p')).toEqual({ width: 736, height: 1280 });
    expect(videoDimensions('1:1', '1080p')).toEqual({ width: 1472, height: 1472 });
  });

  it('discovers the prompt, six ordered images, one video and one audio from the production workflow', async () => {
    const template = compileComfyUiWorkflowTemplate(loadFixture());

    expect(template.prompt).toMatchObject({ nodeId: '138', inputName: 'value' });
    expect(template.video).toEqual({
      duration: expect.objectContaining({ nodeId: '132', inputName: 'value' }),
      aspectRatio: expect.objectContaining({ nodeId: '115', inputName: 'aspect_ratio' }),
      resolution: expect.objectContaining({ nodeId: '115', inputName: 'megapixels' }),
    });
    expect(template.media.flatMap((group) => group.slots.map((slot) => ({ kind: group.kind, index: slot.index, nodeId: slot.loaderNodeId, inputName: slot.loaderInputName })))).toEqual([
      { kind: 'image', index: 0, nodeId: '137', inputName: 'image' },
      { kind: 'image', index: 1, nodeId: '141', inputName: 'image' },
      { kind: 'image', index: 2, nodeId: '145', inputName: 'image' },
      { kind: 'image', index: 3, nodeId: '147', inputName: 'image' },
      { kind: 'image', index: 4, nodeId: '152', inputName: 'image' },
      { kind: 'image', index: 5, nodeId: '154', inputName: 'image' },
      { kind: 'video', index: 0, nodeId: '149', inputName: 'video' },
      { kind: 'audio', index: 0, nodeId: '150', inputName: 'audio' },
    ]);
  });

  it('writes the selected duration and resolution into the workflow invocation', () => {
    const workflow = loadFixture();
    const template = compileComfyUiWorkflowTemplate(workflow);
    const instantiated = instantiateComfyUiWorkflow(workflow, template, {}, { durationSeconds: 12, aspectRatio: '9:16', resolution: '720p' });

    expect((instantiated.workflow['132'] as { inputs: Record<string, unknown> }).inputs.value).toBe(12);
    expect((instantiated.workflow['115'] as { inputs: Record<string, unknown> }).inputs.aspect_ratio).toBe('9:16 (Portrait Widescreen)');
    expect((instantiated.workflow['115'] as { inputs: Record<string, unknown> }).inputs.megapixels).toBe(0.9);
    expect((workflow['132'] as { inputs: Record<string, unknown> }).inputs.value).toBe(5);
    expect((workflow['115'] as { inputs: Record<string, unknown> }).inputs.aspect_ratio).toBe('16:9 (Widescreen)');
    expect((workflow['115'] as { inputs: Record<string, unknown> }).inputs.megapixels).toBe(0.4);
  });

  it('randomizes direct ComfyUI seed inputs for each invocation without mutating the frozen workflow', () => {
    const workflow = loadFixture();
    const values = [101, 202];

    const first = randomizeComfyUiWorkflowSeeds(workflow, () => values.shift()!);
    const second = randomizeComfyUiWorkflowSeeds(workflow, () => values.shift()!);
    const collision = randomizeComfyUiWorkflowSeeds(workflow, () => 101, [101]);

    expect((first.workflow['129'] as { inputs: Record<string, unknown> }).inputs.noise_seed).toBe(101);
    expect((second.workflow['129'] as { inputs: Record<string, unknown> }).inputs.noise_seed).toBe(202);
    expect(first.seeds).toEqual([{ nodeId: '129', inputName: 'noise_seed', value: 101 }]);
    expect(collision.seeds).toEqual([{ nodeId: '129', inputName: 'noise_seed', value: 102 }]);
    expect((workflow['129'] as { inputs: Record<string, unknown> }).inputs.noise_seed).toBe(157368968253448);
  });

  it('reapplies the exact seed recorded by a selected draw without mutating the frozen workflow', () => {
    const workflow = loadFixture();
    const replay = applyComfyUiWorkflowSeeds(workflow, [{ nodeId: '129', inputName: 'noise_seed', value: 987654321 }]);

    expect((replay.workflow['129'] as { inputs: Record<string, unknown> }).inputs.noise_seed).toBe(987654321);
    expect(replay.seeds).toEqual([{ nodeId: '129', inputName: 'noise_seed', value: 987654321 }]);
    expect((workflow['129'] as { inputs: Record<string, unknown> }).inputs.noise_seed).toBe(157368968253448);
    expect(() => applyComfyUiWorkflowSeeds(workflow, [{ nodeId: 'missing', inputName: 'noise_seed', value: 1 }])).toThrow('找不到随机种节点 missing');
  });

  it('keeps the public input contract stable when internal LoRA nodes change', async () => {
    const workflow = loadFixture();
    workflow['900'] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: ['127', 0], lora_name: 'future-style.safetensors', strength_model: 0.8 },
      _meta: { title: '内部 LoRA' },
    };
    const sampler = workflow['124'] as { inputs: Record<string, unknown> };
    sampler.inputs.model = ['900', 0];

    const template = compileComfyUiWorkflowTemplate(workflow);
    expect(template.prompt).toMatchObject({ nodeId: '138', inputName: 'value' });
    expect(template.media.map((group) => [group.kind, group.slots.length])).toEqual([['image', 6], ['video', 1], ['audio', 1]]);
  });

  it('adds a new stable slot when the workflow gains another referenced image loader', async () => {
    const workflow = loadFixture();
    workflow['160'] = { class_type: 'LoadImage', inputs: { image: 'new.png' }, _meta: { title: '加载图像' } };
    const referenceNode = workflow['136'] as { inputs: Record<string, unknown> };
    referenceNode.inputs['ref_images.ref_image_6'] = ['160', 0];

    expect(compileComfyUiWorkflowTemplate(workflow).media.find((group) => group.kind === 'image')?.slots.at(-1)).toMatchObject({
      index: 6, loaderNodeId: '160', loaderInputName: 'image',
    });
  });

  it('compiles reusable media branches and expands them to the invocation counts', async () => {
    const workflow = loadFixture();
    const template = compileComfyUiWorkflowTemplate(workflow);

    expect(template.prompt).toMatchObject({ nodeId: '138', inputName: 'value' });
    expect(template.media.map((group) => ({ kind: group.kind, capacity: group.capacity, examples: group.slots.length }))).toEqual([
      { kind: 'image', capacity: 9, examples: 6 },
      { kind: 'video', capacity: 1, examples: 1 },
      { kind: 'audio', capacity: 3, examples: 1 },
    ]);

    const instantiated = instantiateComfyUiWorkflow(workflow, template, { image: 8, video: 0, audio: 3 });
    const referenceInputs = (instantiated.workflow['136'] as { inputs: Record<string, unknown> }).inputs;
    expect(referenceInputs['ref_images.ref_image_6']).toEqual(['uvb_image_6_142', 0]);
    expect(referenceInputs['ref_images.ref_image_7']).toEqual(['uvb_image_7_142', 0]);
    expect(referenceInputs['ref_audios.ref_audio_1']).toEqual(['uvb_audio_1_150', 0]);
    expect(referenceInputs['ref_audios.ref_audio_2']).toEqual(['uvb_audio_2_150', 0]);
    expect(referenceInputs).not.toHaveProperty('ref_videos.ref_video_0');
    expect(referenceInputs).not.toHaveProperty('ref_video_audios.ref_video_audio_0');
    expect(instantiated.mediaBindings.filter((binding) => binding.kind === 'image')).toHaveLength(8);
    expect(instantiated.mediaBindings.filter((binding) => binding.kind === 'audio')).toHaveLength(3);
  });

  it('removes every dynamic media reference when an invocation has no connected media', async () => {
    const workflow = loadFixture();
    const instantiated = instantiateComfyUiWorkflow(workflow, compileComfyUiWorkflowTemplate(workflow), {});
    const referenceInputs = (instantiated.workflow['136'] as { inputs: Record<string, unknown> }).inputs;

    expect(Object.keys(referenceInputs).filter((name) => /^ref_(?:images|videos|video_audios|audios)\./.test(name))).toEqual([]);
    expect(instantiated.mediaBindings).toEqual([]);
  });

  it('rejects invocation media counts above the workflow node limit', async () => {
    const workflow = loadFixture();
    const template = compileComfyUiWorkflowTemplate(workflow);

    expect(() => instantiateComfyUiWorkflow(workflow, template, { image: 10 })).toThrow('image 输入数量超过模板支持范围 0-9');
    expect(() => instantiateComfyUiWorkflow(workflow, template, { video: 2 })).toThrow('video 输入数量超过模板支持范围 0-1');
    expect(() => instantiateComfyUiWorkflow(workflow, template, { audio: 4 })).toThrow('audio 输入数量超过模板支持范围 0-3');
  });

  it('protects a frozen legacy template from emitting MiniMax H3 ref_image_9', () => {
    const workflow = loadFixture();
    const staleTemplate = structuredClone(compileComfyUiWorkflowTemplate(workflow));
    staleTemplate.media.find((group) => group.kind === 'image')!.capacity = 10;

    expect(() => instantiateComfyUiWorkflow(workflow, staleTemplate, { image: 10 })).toThrow('image 输入数量超过模板支持范围 0-9');
    const instantiated = instantiateComfyUiWorkflow(workflow, staleTemplate, { image: 9 });
    const inputs = (instantiated.workflow['136'] as { inputs: Record<string, unknown> }).inputs;
    expect(inputs['ref_images.ref_image_8']).toEqual(['uvb_image_8_142', 0]);
    expect(inputs).not.toHaveProperty('ref_images.ref_image_9');
  });

  it('removes unsupported surplus targets and avoids generated node id collisions', () => {
    const workflow = loadFixture();
    const template = compileComfyUiWorkflowTemplate(workflow);
    const referenceNode = workflow['136'] as { inputs: Record<string, unknown> };
    referenceNode.inputs['ref_images.ref_image_10'] = ['137', 0];
    workflow['uvb_image_6_137'] = { class_type: 'ExistingNode', inputs: {} };
    const instantiated = instantiateComfyUiWorkflow(workflow, template, { image: 7 });
    const inputs = (instantiated.workflow['136'] as { inputs: Record<string, unknown> }).inputs;

    expect(inputs).not.toHaveProperty('ref_images.ref_image_10');
    expect(instantiated.mediaBindings.at(-1)).toMatchObject({ nodeId: 'uvb_image_6_137_2', kind: 'image' });
    expect(instantiated.workflow['uvb_image_6_137']).toEqual({ class_type: 'ExistingNode', inputs: {} });
  });
});
