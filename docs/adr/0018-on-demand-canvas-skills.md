# ADR-0018：画布 Agent 按需读取 Skill

- 日期：2026-09-17
- 状态：已采纳

## 问题与决定

歌曲素材、MV 分段、人物四视图和道具三视图原先直接写入 `canvasAgentInstructions`，普通编辑也会携带这些内容。现有 `canvas_capabilities(guide="minimax-h3")` 已支持显式读取 H3，但没有通用的 Skill 正文及单资源读取能力。

将 MV 流程提取到 `apps/api/skills/mv-production/SKILL.md`。人物/道具/场景细则放在 `references/visual-anchors.md`，H3 仍复用原有 `h3-prompt-writing`。基础指令只携带内置 Skill 的名称、用途及读取约定；普通任务不主动注入正文。由模型根据本轮需求选择，用户也可直接点名 Skill，不做歌名/MV 关键词命中的强制注入。

## 读取流程

1. 内置 Skill 的简短目录随基础指令提供，额外已启用 Skill 的名称、描述与版本通过 `canvas_capabilities.skills` 查询。
2. `skill_read({name})` 只返回该 Skill 的正文、版本和资源路径。
3. `skill_read({name, resource})` 只返回指定资源，不附带其他正文或资源。
4. 主、子智能体使用同一只读工具，读取过程进入现有工具事件与界面时间线；读取不会创建节点、调用生成或发布画布变更。

这是应用自己的 Skill 目录和动态工具，不启用 Codex 对宿主机 Skill 的扫描或文件访问。Codex 与 DeepSeek 共用同一工具定义和处理服务。内置文件随仓库及 Docker 镜像发布；安装的 Skill 从当前用户已启用的版本快照读取，资源按快照中的完整键名匹配。

## 兼容边界

保留 `canvas_capabilities(guide="minimax-h3")` 供已有会话使用。Codex 0.154.0 的 `thread/resume` 不支持替换动态工具列表，`skill_read` 因此需新建对话取得；旧会话恢复时仍会换成精简后的基础指令，但已进入历史的 MV 内容不会自动抹除。不要把恢复历史会话宣称为清空上下文。

本次不恢复旧 Agent 的角色流水线、制作变量或自动运行能力。歌曲导入与画布操作继续使用已有工具；只移动制作知识的加载位置。

## 验证

覆盖基础指令与能力目录不携带 Skill 正文、分步读取正文和单资源、Codex/DeepSeek 主子线程读取、工具事件无画布变更、用户隔离、禁用 Skill 和未知资源拒绝。保留旧 H3 guide 的回归测试。模型是否选择合适的 Skill 仍受任务描述与模型决策影响，目录和正文分离保证未读取的内容不被程序自动注入。
