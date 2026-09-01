import { NodeResizeControl, ResizeControlVariant, type ControlPosition } from '@xyflow/react';

interface NodeResizeHandlesProps {
  visible: boolean;
  nodeId: string;
  className: string;
  mode?: 'all' | 'corners' | 'vertical';
  minWidth: number;
  minHeight: number;
  maxWidth?: number;
  maxHeight?: number;
}

const controls: ReadonlyArray<{
  position: ControlPosition;
  direction?: 'horizontal' | 'vertical';
}> = [
  { position: 'top-left' },
  { position: 'top', direction: 'vertical' },
  { position: 'top-right' },
  { position: 'right', direction: 'horizontal' },
  { position: 'bottom-right' },
  { position: 'bottom', direction: 'vertical' },
  { position: 'bottom-left' },
  { position: 'left', direction: 'horizontal' },
];

const cornerControls = controls.filter(({ direction }) => !direction);
const verticalControls = controls.filter(({ direction }) => direction !== 'horizontal');

export default function NodeResizeHandles({
  visible,
  nodeId,
  className,
  mode = 'all',
  minWidth,
  minHeight,
  maxWidth,
  maxHeight,
}: NodeResizeHandlesProps) {
  if (!visible) return null;
  const visibleControls = mode === 'corners' ? cornerControls : mode === 'vertical' ? verticalControls : controls;
  return visibleControls.map(({ position, direction }) => (
    <NodeResizeControl
      key={position}
      nodeId={nodeId}
      position={position}
      variant={direction ? ResizeControlVariant.Line : ResizeControlVariant.Handle}
      className={className}
      minWidth={minWidth}
      minHeight={minHeight}
      {...(maxWidth === undefined ? {} : { maxWidth })}
      {...(maxHeight === undefined ? {} : { maxHeight })}
      {...(direction ? { resizeDirection: direction } : {})}
    />
  ));
}
