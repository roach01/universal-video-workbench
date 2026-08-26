import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';

export interface AppSelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

interface AppSelectProps {
  value: string;
  options: AppSelectOption[];
  onValueChange: (value: string) => void | Promise<void>;
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export default function AppSelect({
  value,
  options,
  onValueChange,
  ariaLabel,
  placeholder = '请选择',
  disabled = false,
  className = '',
}: AppSelectProps) {
  return (
    <SelectPrimitive.Root
      value={value}
      disabled={disabled}
      onValueChange={(next) => { void onValueChange(next); }}
    >
      <SelectPrimitive.Trigger className={`app-select-trigger ${className}`.trim()} aria-label={ariaLabel}>
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon className="app-select-chevron"><ChevronDown size={14} strokeWidth={1.8} /></SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content className="app-select-content" position="popper" sideOffset={6} collisionPadding={10}>
          <SelectPrimitive.Viewport className="app-select-viewport">
            {options.map((option) => (
              <SelectPrimitive.Item
                className="app-select-item"
                key={option.value}
                value={option.value}
                {...(option.disabled === undefined ? {} : { disabled: option.disabled })}
              >
                <SelectPrimitive.ItemText><span className="app-select-label"><span>{option.label}</span>{option.description && <small>{option.description}</small>}</span></SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="app-select-indicator"><Check size={13} strokeWidth={2} /></SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
