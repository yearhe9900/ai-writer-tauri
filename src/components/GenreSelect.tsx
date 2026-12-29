import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, X } from 'lucide-react';

export const DEFAULT_GENRE_OPTIONS: readonly string[] = [
  '玄幻',
  '仙侠',
  '奇幻',
  '武侠',
  '科幻',
  '悬疑',
  '推理',
  '都市',
  '现实',
  '历史',
  '军事',
  '言情',
  '轻小说',
  '游戏',
  '末世',
  '克苏鲁',
  '古风',
  '职场',
  '无限流',
  '群像',
];

export function parseGenreTags(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of raw.split(/[/／,，、|]+/)) {
    const t = part.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      list.push(t);
    }
  }
  return list;
}

export function formatGenreTags(tags: string[]): string {
  return tags.join(' / ');
}

interface GenreSelectProps {
  value: string;
  onChange: (nextValue: string) => void;
  placeholder?: string;
}

export function GenreSelect({
  value,
  onChange,
  placeholder = '选择题材（可多选或自定义）…',
}: GenreSelectProps) {
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [menuPos, setMenuPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    width: number;
  }>({ left: 0, width: 320 });

  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);

  const selected = parseGenreTags(value);

  const toggleTag = (tag: string) => {
    const next = selected.includes(tag)
      ? selected.filter((t) => t !== tag)
      : [...selected, tag];
    onChange(formatGenreTags(next));
  };

  const removeTag = (tag: string) => {
    onChange(formatGenreTags(selected.filter((t) => t !== tag)));
  };

  const addCustomTags = () => {
    const incoming = parseGenreTags(customInput);
    if (!incoming.length) return;
    const merged = [...selected];
    for (const tag of incoming) {
      if (!merged.includes(tag)) merged.push(tag);
    }
    onChange(formatGenreTags(merged));
    setCustomInput('');
  };

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, 320);
    const estHeight = 250;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estHeight && rect.top > spaceBelow;
    const clampedLeft = Math.max(
      12,
      Math.min(rect.left, window.innerWidth - menuWidth - 12),
    );
    if (openUp) {
      setMenuPos({
        left: clampedLeft,
        bottom: window.innerHeight - rect.top + 6,
        width: menuWidth,
      });
    } else {
      setMenuPos({
        left: clampedLeft,
        top: rect.bottom + 6,
        width: menuWidth,
      });
    }
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, selected.length]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onRelayout = () => updatePosition();

    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    };
  }, [open]);

  // 自定义已选项（不在默认列表中）
  const customSelected = selected.filter((t) => !DEFAULT_GENRE_OPTIONS.includes(t));

  return (
    <>
      <div
        ref={triggerRef}
        role="button"
        tabIndex={0}
        className={`genre-select-trigger ${open ? 'open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        <div className="genre-select-tags">
          {selected.length > 0 ? (
            selected.map((tag) => (
              <span key={tag} className="genre-tag-pill">
                <span>{tag}</span>
                <button
                  type="button"
                  className="genre-tag-remove"
                  aria-label={`移除题材 ${tag}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeTag(tag);
                  }}
                >
                  <X size={11} />
                </button>
              </span>
            ))
          ) : (
            <span className="genre-select-placeholder">{placeholder}</span>
          )}
        </div>
        <ChevronDown
          size={14}
          className={`cselect-chevron ${open ? 'rotated' : ''}`}
        />
      </div>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="genre-select-menu"
            role="listbox"
            aria-multiselectable="true"
            style={{
              position: 'fixed',
              left: menuPos.left,
              top: menuPos.top,
              bottom: menuPos.bottom,
              width: menuPos.width,
            }}
          >
            <div className="genre-menu-header">
              <span>常用题材（可多选）</span>
              {selected.length > 0 && (
                <button
                  type="button"
                  className="genre-clear-btn"
                  onClick={() => onChange('')}
                >
                  清空 ({selected.length})
                </button>
              )}
            </div>

            <div className="genre-option-grid">
              {DEFAULT_GENRE_OPTIONS.map((tag) => {
                const isSelected = selected.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`genre-option-chip ${isSelected ? 'selected' : ''}`}
                    onClick={() => toggleTag(tag)}
                  >
                    <span>{tag}</span>
                    {isSelected && <Check size={11} />}
                  </button>
                );
              })}
              {customSelected.map((tag) => (
                <button
                  key={`custom-${tag}`}
                  type="button"
                  role="option"
                  aria-selected={true}
                  className="genre-option-chip selected"
                  onClick={() => toggleTag(tag)}
                >
                  <span>{tag}</span>
                  <Check size={11} />
                </button>
              ))}
            </div>

            <div className="genre-custom-bar">
              <input
                ref={customInputRef}
                className="input genre-custom-input"
                placeholder="自定义题材（如：赛博朋克、蒸汽朋克）…"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addCustomTags();
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!customInput.trim()}
                onClick={addCustomTags}
              >
                <Plus size={12} />
                添加
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
