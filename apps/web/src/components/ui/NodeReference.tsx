import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes } from 'react';
import type { ReferencePreview } from '../../types';
import ReferenceTooltip from './ReferenceTooltip';

type TooltipSide = 'top' | 'right' | 'bottom' | 'left';

const classNames = (className: string | undefined, invalid: boolean) => [
  'node-reference-token',
  invalid ? 'invalid' : '',
  className ?? '',
].filter(Boolean).join(' ');

interface NodeReferenceTokenProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  name: string;
  source?: ReferencePreview | undefined;
  side?: TooltipSide;
  invalid?: boolean;
}

export function NodeReferenceToken({ name, source, side = 'top', invalid = false, className, ...props }: NodeReferenceTokenProps) {
  return <ReferenceTooltip source={source} side={side}>
    <span {...props} className={classNames(className, invalid)}>@{name}</span>
  </ReferenceTooltip>;
}

interface NodeReferenceButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  name: string;
  source?: ReferencePreview | undefined;
  side?: TooltipSide;
  invalid?: boolean;
}

export const NodeReferenceButton = forwardRef<HTMLButtonElement, NodeReferenceButtonProps>(function NodeReferenceButton({
  name,
  source,
  side = 'top',
  invalid = false,
  className,
  type = 'button',
  ...props
}, ref) {
  return <ReferenceTooltip source={source} side={side}>
    <button {...props} ref={ref} type={type} className={classNames(className, invalid)} style={{ whiteSpace: 'nowrap', ...props.style }}>@{name}</button>
  </ReferenceTooltip>;
});
