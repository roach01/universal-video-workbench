import Mention from '@tiptap/extension-mention';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from '@tiptap/react';
import type { SuggestionKeyDownProps, SuggestionOptions, SuggestionProps } from '@tiptap/suggestion';
import StarterKit from '@tiptap/starter-kit';
import type { RichTextContent } from '@uvb/contracts';
import { AtSign, Bold, Code2, Italic, List, ListOrdered, Redo2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ReferencePreview, WorkflowNode } from '../types';
import ReferenceTooltip, { referencePreviewForNode } from './ui/ReferenceTooltip';

interface MentionItem {
  id: string;
  label: string;
  kind: string;
  file: string;
  source: ReferencePreview;
}

interface RichNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: RichNode[];
}

const blockNodes = new Set(['paragraph', 'heading', 'blockquote', 'codeBlock', 'listItem']);

export function serializeRichTextDocument(document: RichNode): Pick<RichTextContent, 'template' | 'mentions'> {
  const mentions: string[] = [];
  const visit = (node: RichNode): string => {
    if (node.type === 'text') return node.text ?? '';
    if (node.type === 'mention') {
      const id = typeof node.attrs?.id === 'string' ? node.attrs.id : '';
      if (!id) return '';
      mentions.push(id);
      return `{{node:${id}}}`;
    }
    if (node.type === 'hardBreak') return '\n';
    const children = (node.content ?? []).map(visit).join('');
    return blockNodes.has(node.type ?? '') ? `${children}\n` : children;
  };
  return {
    template: visit(document).replace(/\n{3,}/g, '\n\n').trim(),
    mentions: [...new Set(mentions)],
  };
}

function suggestionRenderer(onHighlight: (id: string) => void): NonNullable<SuggestionOptions<MentionItem, MentionItem>['render']> {
  return () => {
    let menu: HTMLDivElement | null = null;
    let unmount: (() => void) | null = null;
    let current: SuggestionProps<MentionItem, MentionItem> | null = null;
    let selectedIndex = 0;

    const choose = (item: MentionItem) => {
      current?.command(item);
      onHighlight(item.id);
    };
    const draw = () => {
      if (!menu || !current) return;
      menu.replaceChildren();
      if (!current.items.length) {
        const empty = document.createElement('span');
        empty.className = 'mention-suggestion-empty';
        empty.textContent = '没有匹配的上游节点';
        menu.append(empty);
        return;
      }
      selectedIndex = Math.min(selectedIndex, current.items.length - 1);
      current.items.forEach((item, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = index === selectedIndex ? 'active' : '';
        const label = document.createElement('strong');
        const detail = document.createElement('small');
        label.textContent = item.label;
        detail.textContent = `${item.kind} / ${item.file}`;
        button.append(label, detail);
        button.addEventListener('pointerdown', (event) => { event.preventDefault(); choose(item); });
        menu?.append(button);
      });
    };
    const onKeyDown = ({ event }: SuggestionKeyDownProps) => {
      if (!current?.items.length) return false;
      if (event.key === 'ArrowDown') { selectedIndex = (selectedIndex + 1) % current.items.length; draw(); return true; }
      if (event.key === 'ArrowUp') { selectedIndex = (selectedIndex + current.items.length - 1) % current.items.length; draw(); return true; }
      if (event.key === 'Enter') { choose(current.items[selectedIndex]!); return true; }
      return false;
    };

    return {
      onStart: (props) => {
        current = props;
        selectedIndex = 0;
        menu = document.createElement('div');
        menu.className = 'mention-suggestions';
        draw();
        unmount = props.mount(menu);
      },
      onUpdate: (props) => { current = props; selectedIndex = 0; draw(); },
      onKeyDown,
      onExit: () => { unmount?.(); unmount = null; menu = null; current = null; },
    };
  };
}

export default function RichTextEditor({ value, fallback, upstream, onChange, onHighlight }: {
  value?: RichTextContent;
  fallback: string;
  upstream: WorkflowNode[];
  onChange: (value: RichTextContent) => void;
  onHighlight: (nodeId: string) => void;
}) {
  const onChangeRef = useRef(onChange);
  const onHighlightRef = useRef(onHighlight);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { onHighlightRef.current = onHighlight; }, [onHighlight]);

  const mentionItems = useMemo<MentionItem[]>(() => upstream.flatMap((node) => node.data.output ? [{
    id: node.id,
    label: node.data.name,
    kind: node.data.output.kind,
    file: node.data.output.file,
    source: referencePreviewForNode(node),
  }] : []), [upstream]);
  const mentionItemsRef = useRef(mentionItems);
  const mentionUpdatesRef = useRef({ version: 0, listeners: new Set<() => void>() });
  useEffect(() => {
    mentionItemsRef.current = mentionItems;
    mentionUpdatesRef.current.version += 1;
    mentionUpdatesRef.current.listeners.forEach((listener) => listener());
  }, [mentionItems]);
  const extensions = useMemo(() => {
    function MentionNodeView({ node }: NodeViewProps) {
      const updates = mentionUpdatesRef.current;
      useSyncExternalStore(
        (listener) => { updates.listeners.add(listener); return () => { updates.listeners.delete(listener); }; },
        () => updates.version,
        () => updates.version,
      );
      const id = String(node.attrs.id ?? '');
      const item = mentionItemsRef.current.find((candidate) => candidate.id === id);
      const label = String(node.attrs.label ?? item?.label ?? id);
      return (
        <ReferenceTooltip source={item?.source} side="top">
          <NodeViewWrapper as="span" className="rich-mention" data-node-id={id} style={{ whiteSpace: 'nowrap' }}>@{label}</NodeViewWrapper>
        </ReferenceTooltip>
      );
    }

    return [
      StarterKit.configure({ blockquote: false, codeBlock: false, heading: false, horizontalRule: false }),
      Placeholder.configure({ placeholder: '输入内容，键入 @ 引用上游' }),
      Mention.configure({
        HTMLAttributes: { class: 'rich-mention' },
        deleteTriggerWithBackspace: true,
        renderText: ({ node }) => `@${String(node.attrs.label ?? node.attrs.id)}`,
        suggestion: {
          char: '@',
          items: ({ query }) => mentionItemsRef.current.filter((item) => `${item.label}${item.kind}${item.file}`.toLowerCase().includes(query.toLowerCase())).slice(0, 8),
          render: suggestionRenderer((id) => onHighlightRef.current(id)),
        },
      }).extend({ addNodeView: () => ReactNodeViewRenderer(MentionNodeView) }),
    ];
  }, []);
  const initialContent = value?.html || {
    type: 'doc',
    content: [{ type: 'paragraph', ...(fallback ? { content: [{ type: 'text', text: fallback }] } : {}) }],
  };
  const editor = useEditor({
    extensions,
    content: initialContent,
    editorProps: { attributes: { class: 'rich-editor-content', 'aria-label': '节点内容' } },
    onUpdate: ({ editor: currentEditor }) => {
      const serialized = serializeRichTextDocument(currentEditor.getJSON() as RichNode);
      onChangeRef.current({ html: currentEditor.getHTML(), ...serialized });
    },
  }, [extensions]);

  useEffect(() => {
    if (!editor) return;
    const labels = new Map(mentionItems.map((item) => [item.id, item.label]));
    let transaction = editor.state.tr;
    editor.state.doc.descendants((node, position) => {
      if (node.type.name !== 'mention') return;
      const id = typeof node.attrs.id === 'string' ? node.attrs.id : '';
      const label = labels.get(id);
      if (label && label !== node.attrs.label) {
        transaction = transaction.setNodeMarkup(position, undefined, { ...node.attrs, label });
      }
    });
    if (transaction.docChanged) editor.view.dispatch(transaction);
  }, [editor, mentionItems]);

  if (!editor) return null;
  return (
    <div className="rich-editor">
      <div className="rich-editor-toolbar" aria-label="文本格式">
        <button type="button" className={editor.isActive('bold') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBold().run()} aria-label="粗体"><Bold size={13} /></button>
        <button type="button" className={editor.isActive('italic') ? 'active' : ''} onClick={() => editor.chain().focus().toggleItalic().run()} aria-label="斜体"><Italic size={13} /></button>
        <button type="button" className={editor.isActive('code') ? 'active' : ''} onClick={() => editor.chain().focus().toggleCode().run()} aria-label="行内代码"><Code2 size={13} /></button>
        <span />
        <button type="button" className={editor.isActive('bulletList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBulletList().run()} aria-label="无序列表"><List size={13} /></button>
        <button type="button" className={editor.isActive('orderedList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleOrderedList().run()} aria-label="有序列表"><ListOrdered size={13} /></button>
        <span />
        <button type="button" onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().chain().focus().undo().run()} aria-label="撤销"><Undo2 size={13} /></button>
        <button type="button" onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().chain().focus().redo().run()} aria-label="重做"><Redo2 size={13} /></button>
        <small><AtSign size={12} />上游</small>
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
