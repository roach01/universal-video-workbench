import Mention from '@tiptap/extension-mention';
import Placeholder from '@tiptap/extension-placeholder';
import { PluginKey } from '@tiptap/pm/state';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from '@tiptap/react';
import type { SuggestionKeyDownProps, SuggestionOptions, SuggestionProps } from '@tiptap/suggestion';
import StarterKit from '@tiptap/starter-kit';
import type { RichTextContent } from '@uvb/contracts';
import { AtSign, Bold, Code2, Italic, List, ListOrdered, Redo2, Sparkles, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ReferencePreview, SkillOption, WorkflowNode } from '../types';
import { NodeReferenceButton } from './ui/NodeReference';
import { referencePreviewForNode } from './ui/ReferenceTooltip';

interface SuggestionItem {
  id: string;
  label: string;
  kind: string;
  detail: string;
  source?: ReferencePreview;
}

interface SkillMentionItem extends SuggestionItem {
  enabled: boolean;
  latest: boolean;
}

interface RichNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: RichNode[];
}

const blockNodes = new Set(['paragraph', 'heading', 'blockquote', 'codeBlock', 'listItem']);
const skillSuggestionPluginKey = new PluginKey('skill-suggestion');

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]!));

export function richTextContentFromTemplate(template: string, nodes: WorkflowNode[]): RichTextContent {
  const names = new Map(nodes.map((node) => [node.id, node.data.name]));
  const mentions: string[] = [];
  const renderLine = (line: string) => {
    let cursor = 0;
    let html = '';
    for (const match of line.matchAll(/\{\{node:([^{}]+)\}\}/g)) {
      html += escapeHtml(line.slice(cursor, match.index));
      const id = match[1]!;
      const label = names.get(id);
      if (label) {
        mentions.push(id);
        html += `<span data-type="mention" data-id="${escapeHtml(id)}" data-label="${escapeHtml(label)}"></span>`;
      } else {
        html += escapeHtml(match[0]);
      }
      cursor = (match.index ?? 0) + match[0].length;
    }
    return html + escapeHtml(line.slice(cursor));
  };
  const html = template.split('\n').map((line) => `<p>${renderLine(line)}</p>`).join('');
  return { html, template, mentions: [...new Set(mentions)] };
}

export function serializeRichTextDocument(document: RichNode): Pick<RichTextContent, 'template' | 'mentions' | 'skillVersionIds'> {
  const mentions: string[] = [];
  const skillVersionIds: string[] = [];
  const visit = (node: RichNode): string => {
    if (node.type === 'text') return node.text ?? '';
    if (node.type === 'mention') {
      const id = typeof node.attrs?.id === 'string' ? node.attrs.id : '';
      if (!id) return '';
      mentions.push(id);
      return `{{node:${id}}}`;
    }
    if (node.type === 'skillMention') {
      const id = typeof node.attrs?.id === 'string' ? node.attrs.id : '';
      if (id) skillVersionIds.push(id);
      return '';
    }
    if (node.type === 'hardBreak') return '\n';
    const children = (node.content ?? []).map(visit).join('');
    return blockNodes.has(node.type ?? '') ? `${children}\n` : children;
  };
  return {
    template: visit(document).replace(/\n{3,}/g, '\n\n').trim(),
    mentions: [...new Set(mentions)],
    skillVersionIds: [...new Set(skillVersionIds)],
  };
}

function suggestionRenderer(
  emptyText: string,
  onChoose: (item: SuggestionItem) => void,
): NonNullable<SuggestionOptions<SuggestionItem, SuggestionItem>['render']> {
  return () => {
    let menu: HTMLDivElement | null = null;
    let unmount: (() => void) | null = null;
    let current: SuggestionProps<SuggestionItem, SuggestionItem> | null = null;
    let selectedIndex = 0;

    const choose = (item: SuggestionItem) => {
      current?.command(item);
      onChoose(item);
    };
    const draw = () => {
      if (!menu || !current) return;
      menu.replaceChildren();
      if (!current.items.length) {
        const empty = document.createElement('span');
        empty.className = 'mention-suggestion-empty';
        empty.textContent = emptyText;
        menu.append(empty);
        return;
      }
      selectedIndex = Math.min(selectedIndex, current.items.length - 1);
      current.items.forEach((item, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = index === selectedIndex ? 'active' : '';
        button.title = `${item.label}\n${item.kind} / ${item.detail}`;
        const label = document.createElement('strong');
        const detail = document.createElement('small');
        label.textContent = item.label;
        detail.textContent = `${item.kind} / ${item.detail}`;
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

export default function RichTextEditor({ value, fallback, upstream, mentionCandidates, replacementCandidates = [], skills = [], enableSkills = false, ariaLabel = '节点内容', placeholder, externalRevision, showToolbar = true, readOnly = false, onChange, onHighlight, onReplaceReference }: {
  value?: RichTextContent;
  fallback: string;
  upstream: WorkflowNode[];
  mentionCandidates?: WorkflowNode[];
  replacementCandidates?: WorkflowNode[];
  skills?: SkillOption[];
  enableSkills?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  showToolbar?: boolean;
  readOnly?: boolean;
  externalRevision?: number;
  onChange: (value: RichTextContent) => void;
  onHighlight: (nodeId: string) => void;
  onReplaceReference?: (previousNodeId: string, nextNodeId: string) => void;
}) {
  const onChangeRef = useRef(onChange);
  const onHighlightRef = useRef(onHighlight);
  const onReplaceReferenceRef = useRef(onReplaceReference);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { onHighlightRef.current = onHighlight; }, [onHighlight]);
  useEffect(() => { onReplaceReferenceRef.current = onReplaceReference; }, [onReplaceReference]);

  const mentionItems = useMemo<SuggestionItem[]>(() => (mentionCandidates ?? upstream).map((node) => ({
    id: node.id,
    label: node.data.name,
    kind: node.data.output?.kind ?? node.data.nodeType,
    detail: node.data.output?.file ?? node.data.summary ?? '画布节点',
    ...(node.data.output ? { source: referencePreviewForNode(node) } : {}),
  })), [mentionCandidates, upstream]);
  const replacementItems = useMemo<SuggestionItem[]>(() => replacementCandidates.flatMap((node) => node.data.output ? [{
    id: node.id,
    label: node.data.name,
    kind: node.data.output.kind,
    detail: node.data.output.file,
    source: referencePreviewForNode(node),
  }] : []), [replacementCandidates]);
  const skillItems = useMemo<SkillMentionItem[]>(() => skills.flatMap((skill) => skill.versions.map((version, index) => ({
    id: version.id,
    label: skill.name,
    kind: `Skill ${version.version}`,
    detail: skill.description || '声明式提示词能力',
    enabled: skill.enabled,
    latest: index === 0,
  }))), [skills]);
  const mentionItemsRef = useRef(mentionItems);
  const replacementItemsRef = useRef(replacementItems);
  const skillItemsRef = useRef(skillItems);
  const mentionUpdatesRef = useRef({ version: 0, listeners: new Set<() => void>() });
  useEffect(() => {
    mentionItemsRef.current = mentionItems;
    replacementItemsRef.current = replacementItems;
    skillItemsRef.current = skillItems;
    mentionUpdatesRef.current.version += 1;
    mentionUpdatesRef.current.listeners.forEach((listener) => listener());
  }, [mentionItems, replacementItems, skillItems]);
  const extensions = useMemo(() => {
    const subscribeToItems = (listener: () => void) => {
      mentionUpdatesRef.current.listeners.add(listener);
      return () => { mentionUpdatesRef.current.listeners.delete(listener); };
    };

    function MentionNodeView({ node, updateAttributes }: NodeViewProps) {
      const [replacementPosition, setReplacementPosition] = useState<{ left: number; top: number } | null>(null);
      const triggerRef = useRef<HTMLButtonElement>(null);
      const menuRef = useRef<HTMLDivElement>(null);
      const updates = mentionUpdatesRef.current;
      useSyncExternalStore(
        subscribeToItems,
        () => updates.version,
        () => updates.version,
      );
      const id = String(node.attrs.id ?? '');
      const item = mentionItemsRef.current.find((candidate) => candidate.id === id);
      const knownItem = item ?? replacementItemsRef.current.find((candidate) => candidate.id === id);
      const label = String(knownItem?.label ?? node.attrs.label ?? '已删除节点');
      const invalid = !item;
      useEffect(() => {
        if (!replacementPosition) return undefined;
        const close = (event: PointerEvent) => {
          const target = event.target as globalThis.Node | null;
          if (target && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) return;
          setReplacementPosition(null);
        };
        document.addEventListener('pointerdown', close);
        return () => document.removeEventListener('pointerdown', close);
      }, [replacementPosition]);
      const chooseReplacement = (next: SuggestionItem) => {
        updateAttributes({ id: next.id, label: next.label });
        onReplaceReferenceRef.current?.(id, next.id);
        onHighlightRef.current(next.id);
        setReplacementPosition(null);
      };
      const toggleReplacement = () => {
        if (replacementPosition) { setReplacementPosition(null); return; }
        const rect = triggerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const top = rect.bottom + 236 < window.innerHeight ? rect.bottom + 6 : Math.max(8, rect.top - 236);
        setReplacementPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 268)), top });
      };
      return (
        <NodeViewWrapper
          as="span"
          className={`rich-mention-shell ${invalid ? 'invalid' : ''}`}
          data-node-id={id}
          contentEditable={false}
        >
          <NodeReferenceButton
            ref={triggerRef}
            name={label}
            source={knownItem?.source}
            invalid={invalid}
            className="rich-mention"
            aria-haspopup={invalid ? 'menu' : undefined}
            aria-expanded={invalid ? Boolean(replacementPosition) : undefined}
            title={invalid ? '引用已失效，点击更换节点' : `查看 ${label} 的输出`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => invalid ? toggleReplacement() : onHighlightRef.current(id)}
          />
          {invalid && replacementPosition && createPortal(<div ref={menuRef} className="reference-replacement-menu" style={replacementPosition} role="menu" aria-label="更换引用节点">
            <strong>更换引用节点</strong>
            {replacementItemsRef.current.length ? replacementItemsRef.current.map((candidate) => <button
              type="button"
              role="menuitem"
              key={candidate.id}
              onPointerDown={(event) => { event.preventDefault(); chooseReplacement(candidate); }}
            ><span>@{candidate.label}</span><small>{candidate.kind} / {candidate.detail}</small></button>) : <small>暂无可连接的节点</small>}
          </div>, document.body)}
        </NodeViewWrapper>
      );
    }

    function SkillMentionNodeView({ node }: NodeViewProps) {
      const updates = mentionUpdatesRef.current;
      useSyncExternalStore(subscribeToItems, () => updates.version, () => updates.version);
      const id = String(node.attrs.id ?? '');
      const item = skillItemsRef.current.find((candidate) => candidate.id === id);
      const label = String(item?.label ?? node.attrs.label ?? '未知 Skill');
      return <NodeViewWrapper as="span" className={`rich-skill-mention ${item?.enabled === false || !item ? 'unavailable' : ''}`} data-skill-version-id={id} contentEditable={false} title={item?.detail ?? 'Skill 版本不可用'}>/{label}</NodeViewWrapper>;
    }

    const baseExtensions = [
      StarterKit.configure({ blockquote: false, codeBlock: false, heading: false, horizontalRule: false }),
      Placeholder.configure({ placeholder: placeholder ?? (enableSkills ? '输入内容，键入 @ 添加引用，键入 / 调用 Skill' : '输入内容，键入 @ 添加引用') }),
      Mention.configure({
        HTMLAttributes: { class: 'rich-mention' },
        deleteTriggerWithBackspace: true,
        renderText: ({ node }) => `@${String(node.attrs.label ?? node.attrs.id)}`,
        suggestion: {
          char: '@',
          allowedPrefixes: null,
          items: ({ query }) => mentionItemsRef.current.filter((item) => `${item.label}${item.kind}${item.detail}`.toLowerCase().includes(query.toLowerCase())).slice(0, 8),
          render: suggestionRenderer('没有匹配的引用节点', (item) => onHighlightRef.current(item.id)),
        },
      }).extend({ addNodeView: () => ReactNodeViewRenderer(MentionNodeView) }),
    ];
    if (!enableSkills) return baseExtensions;
    return [...baseExtensions, Mention.extend({ name: 'skillMention' }).configure({
      HTMLAttributes: { class: 'rich-skill-mention' },
      deleteTriggerWithBackspace: true,
      renderText: ({ node }) => `/${String(node.attrs.label ?? node.attrs.id)}`,
      suggestion: {
        char: '/',
        pluginKey: skillSuggestionPluginKey,
        allowedPrefixes: null,
        items: ({ query }) => skillItemsRef.current
          .filter((item) => item.enabled && item.latest && `${item.label}${item.kind}${item.detail}`.toLowerCase().includes(query.toLowerCase()))
          .slice(0, 8),
        render: suggestionRenderer('没有可用的 Skill', () => undefined),
      },
    }).extend({ addNodeView: () => ReactNodeViewRenderer(SkillMentionNodeView) })];
  }, [enableSkills, placeholder]);
  const initialContent = value?.html || {
    type: 'doc',
    content: [{ type: 'paragraph', ...(fallback ? { content: [{ type: 'text', text: fallback }] } : {}) }],
  };
  const editor = useEditor({
    extensions,
    content: initialContent,
    editable: !readOnly,
    editorProps: { attributes: { class: 'rich-editor-content', 'aria-label': ariaLabel } },
    onUpdate: ({ editor: currentEditor }) => {
      const serialized = serializeRichTextDocument(currentEditor.getJSON() as RichNode);
      onChangeRef.current({ html: currentEditor.getHTML(), ...serialized });
    },
  }, [ariaLabel, extensions]);
  useEffect(() => { editor?.setEditable(!readOnly, false); }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || externalRevision === undefined) return;
    editor.commands.setContent(value?.html || {
      type: 'doc',
      content: [{ type: 'paragraph', ...(fallback ? { content: [{ type: 'text', text: fallback }] } : {}) }],
    }, { emitUpdate: false });
  }, [editor, externalRevision]);

  useEffect(() => {
    if (!editor) return;
    const mentionLabels = new Map([...replacementItems, ...mentionItems].map((item) => [item.id, item.label]));
    const skillLabels = new Map(skillItems.map((item) => [item.id, item.label]));
    let transaction = editor.state.tr;
    editor.state.doc.descendants((node, position) => {
      if (node.type.name !== 'mention' && node.type.name !== 'skillMention') return;
      const id = typeof node.attrs.id === 'string' ? node.attrs.id : '';
      const label = node.type.name === 'mention' ? mentionLabels.get(id) : skillLabels.get(id);
      if (label && label !== node.attrs.label) {
        transaction = transaction.setNodeMarkup(position, undefined, { ...node.attrs, label });
      }
    });
    if (transaction.docChanged) editor.view.dispatch(transaction);
  }, [editor, mentionItems, replacementItems, skillItems]);

  if (!editor) return null;
  return (
    <div className="rich-editor">
      {showToolbar && <div className="rich-editor-toolbar" aria-label="文本格式">
        <button type="button" className={editor.isActive('bold') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBold().run()} aria-label="粗体"><Bold size={13} /></button>
        <button type="button" className={editor.isActive('italic') ? 'active' : ''} onClick={() => editor.chain().focus().toggleItalic().run()} aria-label="斜体"><Italic size={13} /></button>
        <button type="button" className={editor.isActive('code') ? 'active' : ''} onClick={() => editor.chain().focus().toggleCode().run()} aria-label="行内代码"><Code2 size={13} /></button>
        <span />
        <button type="button" className={editor.isActive('bulletList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBulletList().run()} aria-label="无序列表"><List size={13} /></button>
        <button type="button" className={editor.isActive('orderedList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleOrderedList().run()} aria-label="有序列表"><ListOrdered size={13} /></button>
        <span />
        <button type="button" onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().chain().focus().undo().run()} aria-label="撤销"><Undo2 size={13} /></button>
        <button type="button" onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().chain().focus().redo().run()} aria-label="重做"><Redo2 size={13} /></button>
        <div className="rich-editor-shortcuts">
          <small><AtSign size={12} />引用</small>
          {enableSkills && <small><Sparkles size={12} />Skill</small>}
        </div>
      </div>}
      <EditorContent editor={editor} />
    </div>
  );
}
