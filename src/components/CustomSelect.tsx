import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  style?: React.CSSProperties;
  className?: string;
  ariaLabel?: string;
}

export function CustomSelect({
  value,
  onChange,
  options,
  placeholder = '请选择…',
  disabled,
  style,
  className,
  ariaLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const [hoverIndex, setHoverIndex] = useState(-1);
  const [menuPos, setMenuPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    minWidth: number;
  }>({ left: 0, minWidth: 160 });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find((o) => o.value === value);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedHeight = options.length * 34 + 12;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedHeight && rect.top > spaceBelow;

    if (openUpward) {
      setMenuPos({
        left: Math.min(rect.left, window.innerWidth - Math.max(rect.width, 160) - 8),
        bottom: window.innerHeight - rect.top + 4,
        minWidth: rect.width,
      });
    } else {
      setMenuPos({
        left: Math.min(rect.left, window.innerWidth - Math.max(rect.width, 160) - 8),
        top: rect.bottom + 4,
        minWidth: rect.width,
      });
    }
  };

  useLayoutEffect(() => {
    if (open) {
      updatePosition();
      const idx = options.findIndex((o) => o.value === value);
      setHoverIndex(idx >= 0 ? idx : 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options.length, value]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHoverIndex((i) => (i + 1) % Math.max(1, options.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHoverIndex((i) => (i - 1 + options.length) % Math.max(1, options.length));
      } else if (e.key === 'Enter' && hoverIndex >= 0 && options[hoverIndex]) {
        e.preventDefault();
        onChange(options[hoverIndex].value);
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onReposition = () => setOpen(false);

    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, hoverIndex, options, onChange]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={`cselect-trigger ${open ? 'open' : ''} ${className ?? ''}`}
        style={style}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`cselect-value ${selectedOption ? '' : 'placeholder'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          size={14}
          className={`cselect-chevron ${open ? 'rotated' : ''}`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            className="cselect-menu"
            style={{
              left: menuPos.left,
              top: menuPos.top,
              bottom: menuPos.bottom,
              minWidth: menuPos.minWidth,
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHovered = idx === hoverIndex;
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`cselect-option ${isSelected ? 'selected' : ''} ${isHovered ? 'hovered' : ''}`}
                  onMouseEnter={() => setHoverIndex(idx)}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                >
                  <span className="cselect-option-label">{opt.label}</span>
                  {isSelected && <Check size={13} className="cselect-check" />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
