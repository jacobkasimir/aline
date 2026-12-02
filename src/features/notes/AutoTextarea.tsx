import { forwardRef, useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react';

/** Textarea that grows with its content. Content is always plain text (never HTML). */
export const AutoTextarea = forwardRef<HTMLTextAreaElement, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> & { value: string; onChange: (v: string) => void }>(
  function AutoTextarea({ value, onChange, ...rest }, ref) {
    const inner = useRef<HTMLTextAreaElement | null>(null);
    useLayoutEffect(() => {
      const el = inner.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }, [value]);
    return (
      <textarea
        {...rest}
        rows={1}
        ref={(el) => {
          inner.current = el;
          if (typeof ref === 'function') ref(el);
          else if (ref) ref.current = el;
        }}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  },
);
