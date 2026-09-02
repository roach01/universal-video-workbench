# ADR-0002: ComfyUI 动态输入模板

## Status

Accepted

## Context

用户保存的是一份可直接运行的 ComfyUI API Format JSON。工作流内部会持续调整模型、LoRA、采样器和自定义节点，但画布每次实际连接的参考图片、视频和音频数量不固定，任一类型也可能缺失。系统不能要求用户为每种数量维护一份工作流，也不能修改系统设置中保存的原始 JSON。

## Decision

- 系统设置中的 API Format JSON 是只读源模板。API 返回配置、创建 Run 时，均从该 JSON 重新编译一份动态输入描述；Run 冻结 JSON 和描述，保证排队后的可复现性。
- 编译器识别正向提示词、时长、分辨率输入，以及 `ref_images.ref_image_N`、`ref_videos.ref_video_N`、`ref_video_audios.ref_video_audio_N`、`ref_audios.ref_audio_N` 对应的媒体分支。
- JSON 中已有的 6 图、1 视频、1 音频仅是分支原型，不代表固定槽位。平台上限为 10 图、1 视频、3 音频，但实际容量还要取目标节点声明上限的较小值；`MiniMaxH3ReferenceToVideo` 最多接收 9 张参考图（`ref_image_0` 至 `ref_image_8`）。
- 当前 ComfyUI 视频工作流把所有 `ref_images.ref_image_N` 视为全能参考输入，不提供独立首帧或尾帧槽位。画布中的人物、场景、风格和关键画面用途只辅助提示词编译，不会替换素材文件或改变工作流输入顺序；旧的 `first-frame` / `last-frame` 连线在写入时统一归一为不绑定时间的 `keyframe`。
- 执行时读取直接连接的视频素材，以及最终提示词中仍保留 token 的祖先素材。token 只负责选择和绑定素材，同类型输入顺序由冻结画布中的稳定工作流顺序决定，不随提示词里的 `@` 顺序变化；某类为零时移除该类动态目标，数量多于原型时克隆原型分支，少于原型时只恢复需要的分支。
- 实例化始终操作冻结 JSON 的深拷贝，并为克隆节点生成不冲突的确定性 ID；保存的配置和 Run 快照都不被修改。
- 非空节点提示词覆盖识别出的提示词输入；空提示词保留模板默认值。节点选择的 5–15 秒时长和 480p / 720p / 1080p 分辨率写入自动识别的参数插槽，未识别的插槽沿用模板默认值。
- Worker 从 R2 流式落到受控临时目录，再通过官方 `@comfyorg/sdk` 的 `assets.fromFile` 和 `Workflow.setInput` 注入。提交完成或失败后清理临时文件。
- 创建 Run 前按当前画布引用和目标节点容量执行预检；如果工作流没有某类输入原型、连接数量超限或素材不可用，直接提示且不创建队列任务。Worker 对冻结快照和实际产物数量再次执行同样的防御校验，避免历史运行或动态产物绕过限制。

## Consequences

### Positive

- 同一份大而全工作流可覆盖 0 到容量上限之间的实际输入组合。
- LoRA、采样器等内部节点调整不会改变画布输入契约；重新保存 JSON 后会重新编译节点 ID 和分支。
- 原始配置保持可审计，Run 仍可准确复现当时使用的模板。
- 不需要为槽位数量修改画布数据结构或增加多个连接 Handle。
- 画布不会再用伪造的首尾帧语义解释通用参考槽位，旧提示词中的 0 秒首帧固定句式会在 ComfyUI 提交前转换为不绑定时刻的画面/构图参考。

### Negative

- 自动识别依赖工作流使用约定的动态输入字段名，并且每种媒体至少存在一个可回溯到加载节点的分支原型。
- 克隆的是输入分支，不会推断任意自定义节点的业务语义；无法识别时必须由用户修正工作流模板。
- ComfyUI 媒体会先从 R2 下载再上传到 ComfyUI Proxy，Worker 需要足够的临时磁盘和网络带宽。

## Alternatives Considered

**把 JSON 中已有槽位数当作容量**

- Rejected: 6/1/1 是当前工作流实例，不满足 10/1/3 的产品容量，也无法处理未来不同数量的模板。

**在画布节点中保存 ComfyUI 节点 ID 映射**

- Rejected: 每次工作流内部调整都会使画布配置失效，并把 ComfyUI 实现细节泄漏到项目数据中。

**直接改写系统设置中的 JSON**

- Rejected: 会破坏源模板、审计性和并发运行的一致性。

**自行实现 ComfyUI 文件上传协议**

- Rejected: 官方 SDK 已提供惰性 Asset 上传和输入替换能力。

## References

- https://github.com/Comfy-Org/comfy-typescript-sdk
- https://github.com/Comfy-Org/ComfyUI/blob/master/comfy_extras/nodes_minimax_h3.py
- https://docs.comfy.org/development/cloud/overview
