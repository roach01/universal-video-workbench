---
name: tig-acting-task
version: 1.0.0
description: "使用 ONEIRIC 原版 Tig 表演方法，把整场对白转为共同事件、个人动机、目标、障碍、策略与逐句反馈，生成 ACTING TASK 表演段。适用于眼神空洞、倾听无反应、情绪过演和人物关系设计；剧本结构用 tig-scene-engine。"
---

# Tig 表演任务

先读取 [原始 Skill](references/original/SKILL.md)：画布 Agent 调用 `skill_read(name="tig-acting-task", resource="references/original/SKILL.md")`；普通生文或 Skill Prompt 节点使用随请求附带的同名资源。

按原文先读完整对话与结尾，再区分共同事件、共享方向、个人动机和目标，通过各自的物理行为表达。已有上下文直接复用；只提供局部对白时注明推断范围，不编造结尾。把策略写成对伙伴做什么、观察什么反馈、怎样调整，并保留与具体台词对应的节拍。

用户需要的 ACTING TASK 可交给 `cinedance` 编入当前镜头；只要表演诊断时直接交付该结果。作者示例中的人物关系和创伤不是新故事的事实。保留用户明确的创作意图，闭眼或昏睡者通过合理身体通道参与事件，不强迫所有人物主动对视。

## 工作台执行

需要编辑节点时，先读取 `skill_read(name="ai-drama", resource="references/workbench-integration.md")`。将人物任务、对白和当前状态连接到真实节点与参考；普通生文和 Skill Prompt 只输出文字。没有实际观看或听取结果时，交付表演要求与待检查项，不能声称表演或声音已经通过验收。

## 节点输入

节点执行器填充以下内容；画布 Agent 以当前用户消息为任务，忽略未填充的槽位。

本次任务：
{{{input}}}

上游资料：
{{{upstream}}}
