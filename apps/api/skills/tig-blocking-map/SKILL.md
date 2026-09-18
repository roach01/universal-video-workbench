---
name: tig-blocking-map
version: 1.0.0
description: "使用 ONEIRIC 的 tig-diagram.skill（包内名 tig-blocking-map）制作位置图提示词、颜色与人物映射、视频连接段及移动路径，修复多人站位、朝向、裁切和示意图风格污染。用于已有画面或明确构图的空间调度。"
---

# Tig Blocking Map v2

先读取 [原始 Skill](references/original/SKILL.md)：画布 Agent 调用 `skill_read(name="tig-blocking-map", resource="references/original/SKILL.md")`；普通生文或 Skill Prompt 节点使用随请求附带的同名资源。源站附件名 `tig-diagram.skill` 对应本技能名 `tig-blocking-map`。

按原文完成当前阶段：原帧与构图 → 图解生成提示词、版本名和颜色表 → 生成后供视频使用的连接段。用户只要图解时做到该阶段；用户已要求图解及视频连接段时一起准备，不重复索取同一授权。保留线条、颜色、文字和参考顺序的职责分离，字母只在提示词中出现。

把颜色→人物→位置/姿态/朝向和当前版本记录下来，后续修改沿用；跨会话时读取这份记录。修改图解的请求用颜色定位人物，人物身份在视频连接段绑定。用户提供已生成的图解且工具可查看时检查它，不能把作者同一 Claude 对话中的做法扩大成禁止检查真实结果。

## 工作台执行

写入画布前读取 `skill_read(name="ai-drama", resource="references/workbench-integration.md")`。源帧、图解和人物/场景资产使用真实引用；`@staging_...` 是管理名称，图解未生成时不能称为已绑定的参考图片。将图解生成指令与视频连接段放在各自用途的节点，避免绘图词汇进入视频正文。

`--ar`、`--stylize` 等示例语法只在实际模型支持时使用，按工具参数配置画幅；图文中的关键几何冲突先修复输入，不能保证文字会覆盖错图。普通节点输出文字；画布 Agent 可以准备生图/视频节点，用户触发生成。需要完整视频提示词时再读取 `cinedance`。

## 节点输入

节点执行器填充以下内容；画布 Agent 以当前用户消息为任务，忽略未填充的槽位。

本次任务：
{{{input}}}

上游资料：
{{{upstream}}}
