import * as Tooltip from '@radix-ui/react-tooltip';
import type { ReactElement, ReactNode } from 'react';

export default function AppTooltip({ children, content, side = 'top', align = 'center', disabled = false, className = '' }: {
  children: ReactElement;
  content: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  disabled?: boolean;
  className?: string;
}) {
  if (disabled || content === null || content === undefined || content === '') return children;
  return (
    <Tooltip.Provider delayDuration={320} skipDelayDuration={180}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className={`app-tooltip-content ${className}`} side={side} align={align} sideOffset={7} collisionPadding={10}>
            {content}
            <Tooltip.Arrow className="app-tooltip-arrow" width={10} height={5} />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
