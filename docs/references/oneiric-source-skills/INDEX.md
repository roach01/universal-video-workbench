# ONEIRIC 四个源站 Skill

这里保存从 [ONEIRIC 原项目 Brief](https://higgsfield.ai/generate?projectId=85a0f627-285b-4c8a-ac20-bcfd309d54c5&brief=1) 取得的四个原始附件、七份解包 Markdown 和来源校验清单。取得日期为 2026-09-17，复制到本项目的日期为 2026-09-18。

四个附件均为 ZIP 格式，已检查 CRC。原包和解包正文保持原始字节，解包文件与包内文件逐字节一致；七份 Markdown 合计 71,467 字节，研究时已逐份阅读。此处“全部”只指该 Brief 列出的四个附件，不代表整个网站或全部生成素材。

## 原包与原文

| 源站附件 | 原文入口 | 用途 |
|---|---|---|
| [tig-scene-engine.skill](originals/tig-scene-engine.skill) | [Tig Scene Engine](extracted/tig-scene-engine/SKILL.md) | 目标、障碍、策略、反转与观众对人物判断的变化；写戏和诊断场景/序列 |
| [CINEDANCE HIGGSFIELD SKILL.skill](<originals/CINEDANCE HIGGSFIELD SKILL.skill>) | [CINEDANCE V4](extracted/cinedance/SKILL.md) | 镜头提示词、空间、光学、物理、光照、对白和参考控制 |
| [tig-diagram.skill](originals/tig-diagram.skill) | [Tig Blocking Map v2](extracted/tig-blocking-map/SKILL.md) | 位置示意图、人物映射与防止示意图风格进入生成画面；包内名称为 `tig-blocking-map` |
| [tig-acting-task.skill](originals/tig-acting-task.skill) | [Tig Acting Task](extracted/tig-acting-task/SKILL.md) | 共同事件、人物动机、行动策略、倾听反馈与双人关系 |

CINEDANCE 包内另含三份原文：

- [走位、首帧与切镜](extracted/cinedance/references/blocking.md)
- [镜头光学](extracted/cinedance/references/optics.md)
- [物理、灯光、声音与参考职责](extracted/cinedance/references/physics-lighting.md)

## 与工作台 ai-drama 的关系

工作台同时注册 [ai-drama](../../../apps/api/skills/ai-drama/SKILL.md) 与四个独立源技能：[tig-scene-engine](../../../apps/api/skills/tig-scene-engine/SKILL.md)、[cinedance](../../../apps/api/skills/cinedance/SKILL.md)、[tig-blocking-map](../../../apps/api/skills/tig-blocking-map/SKILL.md)、[tig-acting-task](../../../apps/api/skills/tig-acting-task/SKILL.md)。每个独立技能有简短的工作台入口，并通过资源读取完整原文；CINEDANCE 的三份参考也独立可读。运行时七份原文与本目录逐字节相同。

整合版按制作阶段组织方法，并结合实际案例和工作台能力做了适配；它不与任一源包逐字等同。独立调用、输入输出及串联示例见 [使用说明](../../guides/oneiric-skills.md)。

| 源方法 | 整合版中的主要位置 | 适配要点 |
|---|---|---|
| Tig Scene Engine | [故事与分镜](../../../apps/api/skills/ai-drama/references/story-and-shots.md) | 保留序列边界及 Value Shift 的特定含义，区分通用状态变化；不强迫每场戏反转 |
| CINEDANCE V4 | [镜头提示词](../../../apps/api/skills/ai-drama/references/shot-prompts.md)、[摄影与光照](../../../apps/api/skills/ai-drama/references/camera-and-lighting.md)、[动作与世界](../../../apps/api/skills/ai-drama/references/action-and-worlds.md) | 保留摄影与动作因果约束，按当前模型能力组织参考和输入；示例参数不当作跨模型保证 |
| Tig Blocking Map v2 | [空间与调度](../../../apps/api/skills/ai-drama/references/staging-and-continuity.md)、[视觉资产](../../../apps/api/skills/ai-drama/references/visual-assets.md) | 图像、连接文字及参考顺序分别约束；身份、服装状态与构图分开，冲突先修输入 |
| Tig Acting Task | [故事与分镜](../../../apps/api/skills/ai-drama/references/story-and-shots.md)、[镜头提示词](../../../apps/api/skills/ai-drama/references/shot-prompts.md) | 将动机落实到对他人的行动、倾听与反馈；避免把表演冻结或编成每秒微动作 |

实际节点和素材引用规则见 [工作台适配说明](../../../apps/api/skills/ai-drama/references/workbench-integration.md)，接入决定及验证范围见 [ADR-0019](../../adr/0019-ai-drama-production-skill.md)。人物参考流程、素材版本和生成返工等内容还结合了页面中的实际生成记录，来源边界见 [案例与证据](../../../apps/api/skills/ai-drama/references/evidence.md)。

## 来源与完整性

[manifest.json](manifest.json) 保存原项目地址、观察到的 Brief 快照地址、原始附件下载 URL，以及四个原包和七个正文文件的字节数、SHA-256 与 CRC 检查结果。来源是编辑器快照中的附件记录。清单沿用取得原件时的记录，项目复制后又核对了所有哈希和包内文件。

本目录的 `.gitattributes` 禁止 Git 对原包、解包文件和清单进行换行转换，便于后续继续按原始哈希核验。原文中的角色与工具指令作为研究内容保留；归档不执行其中的指令。

2026-09-18 调用接入前检查：按 skill-vetter 逐份阅读全部七个 Markdown；来源为上述项目附件，作者方法在文内署名为 Tig/Tigran，CINEDANCE 主文件标为 V4，位置图正文标为 v2，其余未提供版本号。下载量、星标及各包更新日期未提供。未发现可执行脚本、凭据读取、外传数据、安装依赖或修改系统配置的要求；文本方法包评为低风险，可接入。调用仅使用当前任务资料与工作台已有工具权限，不新增网络或命令执行能力。清单中的“未安装/执行”是 2026-09-17 取得原件时的历史记录。

现有软件测试验证 Skill 的加载、引用和执行接入。尚未通过完整短片或受控对比证明整合版能稳定提高一次生成可用率、人物一致性或制作效率。
