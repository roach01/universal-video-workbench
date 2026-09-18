---
name: cinedance
version: 1.0.0
description: "使用 ONEIRIC 原版 CINEDANCE V4 编写或修复电影镜头的视频提示词，组织当前镜头的参考、站位、视线、摄影、物理、光照与对白。面向 Seedance/Higgsfield；用于其他模型时适配其真实输入格式，不替代剧本结构诊断。"
---

# CINEDANCE V4 镜头提示词

先读取 [原始 Skill](references/original/SKILL.md)：画布 Agent 调用 `skill_read(name="cinedance", resource="references/original/SKILL.md")`；普通生文或 Skill Prompt 节点使用随请求附带的同名资源。保留原文的当前镜头拆解、风险诊断、提示词组织与交付流程。

按原文规定的镜头条件读取参考，工具参数使用下面的完整路径。原文中的 `references/...` 相对路径在本工作台对应 `references/original/references/...`：

- [光学与镜头](references/original/references/optics.md)：`skill_read(name="cinedance", resource="references/original/references/optics.md")`，用于镜头选择、景深、广角/长焦、观察和多镜头光学一致性。
- [走位与连续性](references/original/references/blocking.md)：`skill_read(name="cinedance", resource="references/original/references/blocking.md")`，用于多人、对白、多镜头及位置/视线错误。
- [物理、光照与声音](references/original/references/physics-lighting.md)：`skill_read(name="cinedance", resource="references/original/references/physics-lighting.md")`，用于动作、手持、材料、灯光、对白和参考分工。

人物与摄影意图并存时按原文至少读取光学和走位；只处理简单单主体时不无条件加载全部资源。需要细化表演或制作位置图时，画布 Agent 分别读取 `tig-acting-task` 或 `tig-blocking-map`。将已确定的表演任务和位置映射编入本镜正文，过程诊断留在制作记录中。

## 工作台执行

写入画布前读取 `skill_read(name="ai-drama", resource="references/workbench-integration.md")`，用实际节点和 `content.reference` 绑定素材。原文的 `@tag` 是 Higgsfield 的素材约定，不能代替工作台引用；其他模型的媒体编号与字段依真实输入确定，使用 MiniMax H3 时读取 `h3-prompt-writing` 完成格式适配。

用户指定的语言、风格、切镜与输入模式优先；保留对白原句。原文的示例视场角和“100% matches”属于提示要求，不是模型效果保证。普通节点只输出文本；画布 Agent 可准备视频节点，实际生成由用户运行。未看过的参考、未听过的声音和未生成的镜头不能写成已验收。

## 节点输入

节点执行器填充以下内容；画布 Agent 以当前用户消息为任务，忽略未填充的槽位。

本次任务：
{{{input}}}

上游资料：
{{{upstream}}}
