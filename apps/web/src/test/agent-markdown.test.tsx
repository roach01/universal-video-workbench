import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import AgentMarkdown from '../components/AgentMarkdown';

afterEach(cleanup);
describe('Agent Markdown viewer', () => {
  it('renders headings, emphasis, lists, tables, links and code as readable semantic content', () => {
    const { container } = render(<AgentMarkdown>{'## 分镜方案\n\n已完成 **三个镜头**。\n\n- 人物出场\n- 情绪变化\n\n| 镜头 | 时长 |\n| --- | --- |\n| 远景 | 5 秒 |\n\n[来源](https://lrclib.net/docs)\n\n```json\n{"resolution":"768p"}\n```'}</AgentMarkdown>);
    expect(screen.getByRole('heading', { name: '分镜方案' })).toHaveProperty('tagName', 'H2');
    expect(container.querySelector('strong')).toHaveTextContent('三个镜头');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('table').parentElement).toHaveClass('agent-markdown-table');
    expect(screen.getByRole('link', { name: '来源' })).toHaveAttribute('href', 'https://lrclib.net/docs');
    expect(container.querySelector('pre code')).toHaveTextContent('768p');
    expect(container).not.toHaveTextContent('**');
  });
  it('does not execute raw HTML or javascript URLs from model output', () => {
    const { container } = render(<AgentMarkdown>{'<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n[链接](javascript:alert%281%29)'}</AgentMarkdown>);
    expect(container.querySelector('script, img')).toBeNull();
    expect(container.querySelector('a')?.getAttribute('href')).not.toMatch(/^javascript:/);
  });
});
