# 全能视频工作台

基于 Vite、React、TypeScript 和 React Flow 的 AI 视频生成工作流编排原型。

## 当前能力

- 可拖拽、连线、框选和右键操作的 React Flow 画布；
- 文字生成、文生图、图生图、全能视频、素材和 Skill 节点；
- 上游节点产物与富文本 `@` 引用；
- 图片缩略图、声音波形和原始文件名；
- 素材选择器与 Skill ZIP 安装交互；
- 可拖拽底部详情抽屉；
- `Ctrl/Command + 滚轮` 指针中心缩放；
- 完整运行、批量队列和运行状态原型。

## 开发

```bash
npm install
npm run dev
```

默认开发地址：`http://127.0.0.1:5173/`

## 校验与构建

```bash
npm run typecheck
npm run build
npm run preview
```

## 文档

- [产品需求文档](docs/PRD.md)
- [设计规范](docs/DESIGN.md)

## 工程结构

```text
src/
  components/    工作流、节点、素材、Skill 与详情组件
  App.tsx        应用外壳与一级页面
  data.ts        原型数据
  types.ts       工作流领域类型
  styles.css     设计 Token 与完整样式
docs/
  PRD.md         产品需求
  DESIGN.md      设计规范
```

## 当前状态

这是高保真前端产品原型。界面和核心交互已实现，真实生成 API、服务端密钥、持久化、队列执行器和 Skill 沙箱仍需后续接入。
