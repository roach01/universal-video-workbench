import { describe, expect, it } from 'vitest';
import { resolveRunDiagnostic } from '../src/index.js';

describe('run diagnostics', () => {
  it('requires reference acceptance and a new snapshot instead of retrying rejected MV inputs', () => {
    expect(resolveRunDiagnostic('MV_REFERENCE_REVIEW_REQUIRED', '参考图未通过')).toMatchObject({ retryable: false, suggestion: expect.stringContaining('实际审片') });
  });
  it('returns a concrete configuration action for a missing APIMart key', () => {
    expect(resolveRunDiagnostic('APIMART_NOT_CONFIGURED', 'APIMart 尚未配置')).toEqual({
      reason: 'APIMart 尚未配置',
      suggestion: '在系统设置中添加并启用 APIMart 生图服务，然后在节点中选择服务和模型。',
      retryable: true,
    });
  });

  it('prevents an automatic retry when a paid submission is uncertain', () => {
    expect(resolveRunDiagnostic('AMBIGUOUS_SUBMISSION', 'Provider 提交结果不确定')).toMatchObject({
      retryable: false,
    });
  });

  it('describes explicit, potentially billable continuation only after a recorded not-created confirmation', () => {
    expect(resolveRunDiagnostic('PROVIDER_SUBMISSION_NOT_CREATED', '人工核实完成')).toMatchObject({
      retryable: true, suggestion: expect.stringContaining('可能产生费用'),
    });
    expect(resolveRunDiagnostic('AMBIGUOUS_SUBMISSION', '仍未核实')).toMatchObject({ retryable: false });
  });

  it('explains how to fix a ComfyUI dynamic input overflow', () => {
    expect(resolveRunDiagnostic('COMFYUI_INPUT_LIMIT_EXCEEDED', '图片输入最多支持 9 个')).toEqual({
      reason: '图片输入最多支持 9 个',
      suggestion: '减少直接连接到视频节点的素材数量；具体上限以当前 ComfyUI 工作流节点为准。',
      retryable: true,
    });
  });

  it('allows retrying when the ComfyUI server was never reachable', () => {
    expect(resolveRunDiagnostic('COMFYUI_UNREACHABLE', '无法连接 ComfyUI 服务')).toEqual({
      reason: '无法连接 ComfyUI 服务',
      suggestion: '确认 ComfyUI 服务器已启动，并检查系统设置地址、端口及后端网络；服务恢复后可直接重试。',
      retryable: true,
    });
  });

  it('requires a new run after fixing an invalid H3 reference binding', () => {
    expect(resolveRunDiagnostic('MINIMAX_H3_REFERENCE_BINDING_INVALID', '参考绑定与媒体槽位不一致')).toEqual({
      reason: '参考绑定与媒体槽位不一致',
      suggestion: '修正视频节点提示词中的 <Picture N> 标记或直接上游参考图连接，然后从该节点发起一次新运行；原运行快照不会吸收画布修改。',
      retryable: false,
    });
  });
});
