---
name: tig-scene-engine
version: 1.0.0
description: "使用 ONEIRIC 原版 Tig 场景引擎写作或诊断剧本、场景和序列，检查 Goal、Obstacle、Tactic、Reversal、Value Shift，指出单一最大弱点并给出最小修复。适用于戏剧结构任务；表演细节用 tig-acting-task，视频提示词用 cinedance。"
---

# Tig 场景引擎

按源站完整方法处理当前场景或序列。开始前读取 [原始 Skill](references/original/SKILL.md)：画布 Agent 调用 `skill_read(name="tig-scene-engine", resource="references/original/SKILL.md")`；普通生文或 Skill Prompt 节点使用随请求附带的同名资源。

按原文选择 AUDIT、WRITE 或 CO-WRITE。保留作者对序列与 Value Shift 的特定定义，不能用通用情绪或关系变化替换。原文的“the user's definitions”指作者的方法定义，不代表当前用户已同意修改故事目标或风格；遵循本次任务约束。已有材料足够时直接工作，完整诊断缺少上下文时注明具体缺口。

用户只要结构诊断就交付诊断；只有需要人物表演或镜头编译时，画布 Agent 再分别读取 `tig-acting-task` 或 `cinedance`，不要把整套制作流程强加给局部任务。

## 工作台执行

需要修改画布时，先读取 `skill_read(name="ai-drama", resource="references/workbench-integration.md")`，检查实际节点与能力后再编辑。源文默认在聊天中输出的约定不妨碍完成用户已要求的节点写入。普通生文和 Skill Prompt 只产出文本，不拥有画布或文件工具。用户的交付格式优先，剧本纯文本不能称为已创建 Final Draft 文件。

## 节点输入

节点执行器填充以下内容；画布 Agent 以当前用户消息为任务，忽略未填充的槽位。

本次任务：
{{{input}}}

上游资料：
{{{upstream}}}
