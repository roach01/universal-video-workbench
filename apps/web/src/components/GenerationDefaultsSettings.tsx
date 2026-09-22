import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AUTO_DL_DEFAULT_MODEL,
  AUTO_DL_MODEL_CAPABILITIES,
  autoDlConfigSchema,
  generationDefaultsSchema,
  updateGenerationDefaultsInputSchema,
  type ComfyUiConfigDto,
  type GenerationDefaults,
  type ImageProviderConfigDto,
  type TextProviderConfigDto,
} from '@uvb/contracts';
import { CircleAlert, Image, MessageSquareText, Save, Video } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiJson } from '../lib/api';
import AppSelect from './ui/AppSelect';

const none = 'unconfigured';
const emptyDefaults: GenerationDefaults = { text: null, image: null, video: null };

interface DefaultSelections {
  textProviderConfigId: string;
  textModelId: string;
  imageProviderConfigId: string;
  imageModelId: string;
  imageVersion?: 'flare' | 'sunburst' | undefined;
  videoProvider: string;
  videoTargetId: string;
}

const emptySelections: DefaultSelections = {
  textProviderConfigId: none,
  textModelId: none,
  imageProviderConfigId: none,
  imageModelId: none,
  videoProvider: none,
  videoTargetId: none,
};

function selectionsFrom(defaults: GenerationDefaults): DefaultSelections {
  return {
    textProviderConfigId: defaults.text?.textProviderConfigId ?? none,
    textModelId: defaults.text?.textModelId ?? none,
    imageProviderConfigId: defaults.image?.imageProviderConfigId ?? none,
    imageModelId: defaults.image?.imageModelId ?? none,
    ...(defaults.image?.imageVersion ? { imageVersion: defaults.image.imageVersion } : {}),
    videoProvider: defaults.video?.provider ?? none,
    videoTargetId: defaults.video?.provider === 'comfyui'
      ? defaults.video.comfyUiConfigId
      : defaults.video?.provider === 'autodl' ? defaults.video.autoDlModel
      : defaults.video?.provider === 'libtv' ? defaults.video.libtvModel : defaults.video?.provider === 'wan' ? 'wan3.0' : defaults.video?.provider === 'scail' ? 'scail' : none,
  };
}

function inputFrom(selections: DefaultSelections): GenerationDefaults {
  return updateGenerationDefaultsInputSchema.parse({
    text: selections.textProviderConfigId !== none && selections.textModelId !== none
      ? { textProviderConfigId: selections.textProviderConfigId, textModelId: selections.textModelId }
      : null,
    image: selections.imageProviderConfigId !== none && selections.imageModelId !== none
      ? { imageProviderConfigId: selections.imageProviderConfigId, imageModelId: selections.imageModelId, ...(selections.imageVersion ? { imageVersion: selections.imageVersion } : {}) }
      : null,
    video: selections.videoProvider === 'comfyui' && selections.videoTargetId !== none
      ? { provider: 'comfyui', comfyUiConfigId: selections.videoTargetId }
      : selections.videoProvider === 'autodl' && selections.videoTargetId !== none
        ? { provider: 'autodl', autoDlModel: selections.videoTargetId }
      : selections.videoProvider === 'libtv' && selections.videoTargetId !== none
        ? { provider: 'libtv', libtvModel: selections.videoTargetId }
        : ['wan', 'scail'].includes(selections.videoProvider) ? { provider: selections.videoProvider } : null,
  });
}

export default function GenerationDefaultsSettings({ notify }: { notify: (message: string) => void }) {
  const queryClient = useQueryClient();
  const libtvModels = useQuery({ queryKey: ['video-models', 'libtv'], queryFn: () => apiJson<Array<{id: string; name: string}>>('video-integrations/libtv/models'), staleTime: 60000, retry: false });
  const defaults = useQuery({ queryKey: ['generation-defaults'], queryFn: () => apiJson<GenerationDefaults>('generation-defaults') });
  const textProviders = useQuery({ queryKey: ['text-provider-configs'], queryFn: () => apiJson<TextProviderConfigDto[]>('text-provider-configs') });
  const imageProviders = useQuery({ queryKey: ['image-provider-configs'], queryFn: () => apiJson<ImageProviderConfigDto[]>('image-provider-configs') });
  const comfyUiConfigs = useQuery({ queryKey: ['comfyui-configs'], queryFn: () => apiJson<ComfyUiConfigDto[]>('comfyui-configs') });
  const autoDlConfig = useQuery({ queryKey: ['autodl-config'], queryFn: async () => {
    const value = await apiJson<unknown>('autodl-config');
    const parsed = autoDlConfigSchema.nullable().safeParse(value);
    return parsed.success ? parsed.data : null;
  } });
  const [selections, setSelections] = useState<DefaultSelections>(emptySelections);
  const savedDefaults = generationDefaultsSchema.safeParse(defaults.data);
  const saved = savedDefaults.success ? savedDefaults.data : emptyDefaults;
  const textConfigs = Array.isArray(textProviders.data) ? textProviders.data : [];
  const imageConfigs = Array.isArray(imageProviders.data) ? imageProviders.data.filter((config) => config.enabled) : [];
  const videoConfigs = Array.isArray(comfyUiConfigs.data) ? comfyUiConfigs.data : [];
  const selectedTextProvider = textConfigs.find((config) => config.id === selections.textProviderConfigId);
  const selectedImageProvider = imageConfigs.find((config) => config.id === selections.imageProviderConfigId);

  useEffect(() => {
    if (savedDefaults.success) setSelections(selectionsFrom(savedDefaults.data));
  }, [defaults.data]);

  const candidate = useMemo(() => inputFrom(selections), [selections]);
  const incomplete = (selections.textProviderConfigId !== none && selections.textModelId === none)
    || (selections.imageProviderConfigId !== none && selections.imageModelId === none)
    || (selections.videoProvider !== none && selections.videoTargetId === none);
  const changed = JSON.stringify(candidate) !== JSON.stringify(saved);
  const save = useMutation({
    mutationFn: () => apiJson<GenerationDefaults>('generation-defaults', { method: 'put', json: candidate }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['generation-defaults'] });
      notify('默认生成配置已保存');
    },
  });

  return <section className="generation-defaults-panel">
    <header>
      <div><span className="eyebrow">DEFAULTS</span><h2>默认生成配置</h2><p>新建节点时自动带入；不会覆盖画布里已经选择的服务或模型。</p></div>
      <button className="button primary" disabled={defaults.isLoading || incomplete || !changed || save.isPending} onClick={() => save.mutate()}><Save size={15} />{save.isPending ? '保存中…' : '保存默认项'}</button>
    </header>
    <div className="generation-defaults-list">
      <div className="generation-default-row">
        <span className="generation-default-icon"><MessageSquareText size={18} /></span>
        <div className="generation-default-copy"><strong>生文</strong><small>文字生成与 Skill 节点</small></div>
        <div className="generation-default-fields">
          <AppSelect ariaLabel="默认生文服务" value={selections.textProviderConfigId} onValueChange={(value) => {
            const config = textConfigs.find((item) => item.id === value);
            setSelections((current) => ({ ...current, textProviderConfigId: value, textModelId: config?.models[0]?.id ?? none }));
          }} options={[{ value: none, label: '不设默认服务' }, ...textConfigs.map((config) => ({ value: config.id, label: config.name, disabled: !config.models.length }))]} />
          <AppSelect ariaLabel="默认生文模型" value={selections.textModelId} disabled={!selectedTextProvider} onValueChange={(value) => setSelections((current) => ({ ...current, textModelId: value }))} options={[{ value: none, label: '请选择模型' }, ...(selectedTextProvider?.models.map((model) => ({ value: model.id, label: model.id })) ?? [])]} />
        </div>
      </div>
      <div className="generation-default-row">
        <span className="generation-default-icon"><Image size={18} /></span>
        <div className="generation-default-copy"><strong>生图</strong><small>默认服务和模型</small></div>
        <div className="generation-default-fields">
          <AppSelect ariaLabel="默认生图服务" value={selections.imageProviderConfigId} onValueChange={(value) => {
            const config = imageConfigs.find((item) => item.id === value);
            setSelections((current) => ({ ...current, imageProviderConfigId: value, imageModelId: config?.models[0] ?? none, imageVersion: config?.protocol === 'apimart-async' ? 'flare' : undefined }));
          }} options={[{ value: none, label: '不设默认服务' }, ...imageConfigs.map((config) => ({ value: config.id, label: config.name }))]} />
          <AppSelect ariaLabel="默认生图模型" value={selections.imageModelId} disabled={!selectedImageProvider} onValueChange={(value) => setSelections((current) => ({ ...current, imageModelId: value }))} options={[{ value: none, label: '请选择模型' }, ...(selectedImageProvider?.models.map((model) => ({ value: model, label: model })) ?? [])]} />
          {selectedImageProvider?.protocol === 'apimart-async' && <AppSelect ariaLabel="默认图片版本" value={selections.imageVersion ?? 'flare'} onValueChange={value => setSelections(current => ({ ...current, imageVersion: value as 'flare' | 'sunburst' }))} options={[{ value: 'flare', label: 'Flare' }, { value: 'sunburst', label: 'Sunburst' }]} />}
        </div>
      </div>
      <div className="generation-default-row">
        <span className="generation-default-icon"><Video size={18} /></span>
        <div className="generation-default-copy"><strong>生视频</strong><small>默认 Provider 与工作流 / 模型</small></div>
        <div className="generation-default-fields">
          <AppSelect ariaLabel="默认视频 Provider" value={selections.videoProvider} onValueChange={(value) => setSelections((current) => ({ ...current, videoProvider: value, videoTargetId: value === 'comfyui' ? videoConfigs[0]?.id ?? none : value === 'autodl' ? AUTO_DL_DEFAULT_MODEL : value === 'libtv' ? 'star-video2.5' : value === 'wan' ? 'wan3.0' : value === 'scail' ? 'scail' : none }))} options={[{ value: none, label: '不设默认 Provider' }, { value: 'comfyui', label: 'ComfyUI', disabled: !videoConfigs.length }, { value: 'autodl', label: 'AutoDL', disabled: !autoDlConfig.data?.enabled, ...(!autoDlConfig.data?.enabled ? { description: '请先配置并启用 Token' } : {}) }, { value: 'libtv', label: 'LibTV CLI' }, { value: 'wan', label: 'Wan CLI' }, { value: 'scail', label: 'Scail Web' }]} />
          <AppSelect ariaLabel={selections.videoProvider === 'comfyui' ? '默认 ComfyUI 配置' : '默认视频模型'} value={selections.videoTargetId} disabled={selections.videoProvider === none} onValueChange={(value) => setSelections((current) => ({ ...current, videoTargetId: value }))} options={selections.videoProvider === 'comfyui'
            ? [{ value: none, label: '请选择工作流' }, ...videoConfigs.map((config) => ({ value: config.id, label: config.name, description: config.serverUrl }))]
            : selections.videoProvider === 'autodl'
              ? Object.entries(AUTO_DL_MODEL_CAPABILITIES).map(([value, capability]) => ({ value, label: capability.label, description: `${capability.maxImages ? `${capability.maxImages} 图` : '纯文生'} · ${capability.minDurationSeconds}–${capability.maxDurationSeconds} 秒` }))
            : selections.videoProvider === 'libtv'
              ? (libtvModels.data?.map(m => ({ value: m.id, label: m.name })) || [{ value: 'star-video2.5', label: 'Seedance 2.5' }])
              : selections.videoProvider === 'wan' ? [{ value: 'wan3.0', label: 'Wan 3.0' }] : selections.videoProvider === 'scail' ? [{ value: 'scail', label: 'Scail' }]
              : [{ value: none, label: '请先选择 Provider' }]} />
        </div>
      </div>
    </div>
    {(defaults.error || textProviders.error || imageProviders.error || comfyUiConfigs.error || autoDlConfig.error || save.error) && <div className="form-error"><CircleAlert size={14} />{(defaults.error || textProviders.error || imageProviders.error || comfyUiConfigs.error || autoDlConfig.error || save.error)?.message}</div>}
  </section>;
}
