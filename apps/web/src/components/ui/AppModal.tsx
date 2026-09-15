import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useState, type FormEventHandler, type ReactNode } from 'react';

interface AppModalProps {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
  onClose: () => void;
  onSubmit?: FormEventHandler<HTMLFormElement>;
  className?: string;
  closeDisabled?: boolean;
}

export default function AppModal({ title, description, children, footer, onClose, onSubmit, className = '', closeDisabled = false }: AppModalProps) {
  const [opener] = useState(() => document.activeElement);
  const content = <>
    <header>
      <div><DialogPrimitive.Title>{title}</DialogPrimitive.Title>{description && <DialogPrimitive.Description>{description}</DialogPrimitive.Description>}</div>
      <DialogPrimitive.Close asChild><button type="button" className="icon-button" aria-label="关闭" disabled={closeDisabled}><X size={16} /></button></DialogPrimitive.Close>
    </header>
    <div className="modal-body">{children}</div>
    <footer>{footer}</footer>
  </>;

  return <DialogPrimitive.Root open onOpenChange={open => { if (!open && !closeDisabled) onClose(); }}>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="modal-backdrop">
        <DialogPrimitive.Content
          asChild
          className={`modal ${className}`.trim()}
          aria-modal="true"
          onPointerDownOutside={event => event.preventDefault()}
          onCloseAutoFocus={event => {
            event.preventDefault();
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
          }}
          onKeyDown={event => event.stopPropagation()}
          onPaste={event => event.stopPropagation()}
        >
          {onSubmit ? <form onSubmit={onSubmit}>{content}</form> : <div>{content}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Overlay>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>;
}
