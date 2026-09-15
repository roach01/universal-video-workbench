import { memo, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const plugins = [remarkGfm];
const components = {
  a: ({ href, children }: { href?: string | undefined; children?: ReactNode }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
  table: ({ children }: { children?: ReactNode }) => <div className="agent-markdown-table"><table>{children}</table></div>,
};
export default memo(function AgentMarkdown({ children }: { children: string }) {
  return <div className="agent-markdown"><Markdown remarkPlugins={plugins} components={components} skipHtml>{children}</Markdown></div>;
});
