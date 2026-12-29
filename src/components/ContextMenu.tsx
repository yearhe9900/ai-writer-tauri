import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ClipboardPaste,
  Copy,
  MessageSquare,
  Moon,
  Scissors,
  Search,
  Settings,
  Sun,
  TextSelect,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export type ContextMenuItem =
  | { type: 'separator' }
  | { type: 'label'; label: string }
  | {
      type?: 'item';
      id: string;
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      danger?: boolean;
      accent?: boolean;
      disabled?: boolean;
      onSelect: () => void | Promise<void>;
    };

export interface ContextMenuPayload {
  x: number;
  y: number;
  title?: string;
  items: ContextMenuItem[];
}

type Listener = (payload: ContextMenuPayload | null) => void;
const listeners = new Set<Listener>();

export function openContextMenu(payload: ContextMenuPayload) {
  listeners.forEach((fn) => fn(payload));
}

export function closeContextMenu() {
  listeners.forEach((fn) => fn(null));
}

const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
export const MOD_KEY = isMac ? '⌘' : 'Ctrl+';

function isEditableInput(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const t = (el.type || 'text').toLowerCase();
    return ['text', 'search', 'url', 'email', 'password', 'tel', 'number'].includes(t);
  }
  return false;
}

function setNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export async function copyToClipboard(text: string, toastLabel?: string) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    if (toastLabel) {
      useAppStore.getState().pushToast(`已复制${toastLabel}`, 'success');
    }
    return true;
  } catch {
    useAppStore.getState().pushToast('复制失败，请使用快捷键复制', 'warn');
    return false;
  }
}

export async function readFromClipboard(): Promise<string | null> {
  try {
    const txt = await navigator.clipboard.readText();
    return txt;
  } catch {
    useAppStore.getState().pushToast(`当前环境限制读取剪贴板，请直接按 ${MOD_KEY}V 粘贴`, 'info');
    return null;
  }
}

export function ContextMenuHost() {
  const [menu, setMenu] = useState<ContextMenuPayload | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [activeIndex, setActiveIndex] = useState(-1);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onChange: Listener = (payload) => {
      setMenu(payload);
      setActiveIndex(-1);
      if (payload) {
        setPos({ left: payload.x, top: payload.y });
      }
    };
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  // 全局兜底虚拟右键：接管所有未被具体视图消费的右键，屏蔽系统 WebView 默认菜单
  useEffect(() => {
    const onGlobalContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      e.preventDefault();

      const target = e.target;
      const store = useAppStore.getState();

      // 1) 普通可编辑输入框/文本域
      if (isEditableInput(target)) {
        const readOnly = target.readOnly || target.disabled;
        const start = target.selectionStart ?? 0;
        const end = target.selectionEnd ?? 0;
        const hasSel = end > start;
        const selected = hasSel ? target.value.slice(start, end) : '';
        const items: ContextMenuItem[] = [];

        if (!readOnly) {
          items.push({
            id: 'cut',
            label: '剪切',
            icon: <Scissors size={14} />,
            shortcut: `${MOD_KEY}X`,
            disabled: !hasSel,
            onSelect: async () => {
              if (!hasSel) return;
              await copyToClipboard(selected);
              const next = target.value.slice(0, start) + target.value.slice(end);
              setNativeInputValue(target, next);
              target.focus();
              target.setSelectionRange(start, start);
            },
          });
        }
        items.push({
          id: 'copy',
          label: '复制',
          icon: <Copy size={14} />,
          shortcut: `${MOD_KEY}C`,
          disabled: !hasSel,
          onSelect: async () => {
            if (!hasSel) return;
            await copyToClipboard(selected);
          },
        });
        if (!readOnly) {
          items.push({
            id: 'paste',
            label: '粘贴',
            icon: <ClipboardPaste size={14} />,
            shortcut: `${MOD_KEY}V`,
            onSelect: async () => {
              const clip = await readFromClipboard();
              if (clip === null) return;
              const next = target.value.slice(0, start) + clip + target.value.slice(end);
              setNativeInputValue(target, next);
              target.focus();
              const caret = start + clip.length;
              target.setSelectionRange(caret, caret);
            },
          });
        }
        items.push({ type: 'separator' });
        items.push({
          id: 'select-all',
          label: '全选',
          icon: <TextSelect size={14} />,
          shortcut: `${MOD_KEY}A`,
          disabled: !target.value.length,
          onSelect: () => {
            target.focus();
            target.select();
          },
        });

        openContextMenu({
          x: e.clientX,
          y: e.clientY,
          title: hasSel ? `已选 ${selected.length} 字` : undefined,
          items,
        });
        return;
      }

      // 2) 页面只读选区（如 AI 回复、知识库正文、审稿意见等）
      const pageSelection = window.getSelection()?.toString().trim() ?? '';
      if (pageSelection) {
        openContextMenu({
          x: e.clientX,
          y: e.clientY,
          title: `已选 ${pageSelection.length} 字`,
          items: [
            {
              id: 'copy-selection',
              label: '复制所选文字',
              icon: <Copy size={14} />,
              shortcut: `${MOD_KEY}C`,
              onSelect: async () => {
                await copyToClipboard(pageSelection, '所选文字');
              },
            },
            {
              id: 'ask-assistant',
              label: '向 AI 助手提问此段',
              icon: <MessageSquare size={14} />,
              accent: true,
              onSelect: () => {
                store.clearAssistantFieldTarget();
                store.setAssistantOpen(true);
                void store.sendAssistantMessage(
                  `请结合当前作品上下文，分析或解读以下片段：\n\n> ${pageSelection.slice(0, 1200)}`,
                );
              },
            },
          ],
        });
        return;
      }

      // 3) 空白应用区域：提供轻量工作台快捷操作
      openContextMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            id: 'quick-jump',
            label: '快捷跳转',
            icon: <Search size={14} />,
            shortcut: `${MOD_KEY}K`,
            onSelect: () => store.setCommandOpen(true),
          },
          {
            id: 'toggle-assistant',
            label: store.assistantOpen ? '收起 AI 助手' : '打开 AI 助手',
            icon: <MessageSquare size={14} />,
            shortcut: `${MOD_KEY}⇧L`,
            onSelect: () => store.toggleAssistant(),
          },
          { type: 'separator' },
          {
            id: 'toggle-theme',
            label: store.settings.theme === 'light' ? '切换到松墨深色模式' : '切换到宣纸浅色模式',
            icon: store.settings.theme === 'light' ? <Moon size={14} /> : <Sun size={14} />,
            onSelect: () => store.toggleTheme(),
          },
          {
            id: 'open-settings',
            label: store.settingsOpen ? '退出设置' : '打开设置',
            icon: <Settings size={14} />,
            shortcut: `${MOD_KEY},`,
            onSelect: () => store.setSettingsOpen(!store.settingsOpen),
          },
        ],
      });
    };

    window.addEventListener('contextmenu', onGlobalContextMenu);
    return () => window.removeEventListener('contextmenu', onGlobalContextMenu);
  }, []);

  // 视口边界防溢出定位
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = menu.x;
    let top = menu.y;
    if (left + rect.width + pad > vw) {
      left = Math.max(pad, menu.x - rect.width);
    }
    if (top + rect.height + pad > vh) {
      top = Math.max(pad, menu.y - rect.height);
    }
    left = Math.max(pad, Math.min(left, vw - rect.width - pad));
    top = Math.max(pad, Math.min(top, vh - rect.height - pad));
    setPos({ left, top });
  }, [menu]);

  // 键盘导航 & 外部点击/滚动/失焦关闭
  useEffect(() => {
    if (!menu) return;
    const actionIndices: number[] = [];
    menu.items.forEach((item, idx) => {
      if (item.type !== 'separator' && item.type !== 'label' && !item.disabled) {
        actionIndices.push(idx);
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeContextMenu();
        return;
      }
      if (!actionIndices.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((cur) => {
          const posIdx = actionIndices.indexOf(cur);
          return actionIndices[(posIdx + 1) % actionIndices.length];
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((cur) => {
          const posIdx = actionIndices.indexOf(cur);
          return actionIndices[(posIdx - 1 + actionIndices.length) % actionIndices.length];
        });
      } else if (e.key === 'Enter' && activeIndex >= 0) {
        e.preventDefault();
        const chosen = menu.items[activeIndex];
        if (chosen && chosen.type !== 'separator' && chosen.type !== 'label' && !chosen.disabled) {
          closeContextMenu();
          void chosen.onSelect();
        }
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeContextMenu();
      }
    };
    const onDismiss = () => closeContextMenu();

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [menu, activeIndex]);

  if (!menu) return null;

  return (
    <div
      ref={menuRef}
      className="vctx-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.title && <div className="vctx-header">{menu.title}</div>}
      {menu.items.map((item, idx) => {
        if (item.type === 'separator') {
          return <div key={`sep-${idx}`} className="vctx-sep" role="separator" />;
        }
        if (item.type === 'label') {
          return (
            <div key={`lbl-${idx}`} className="vctx-label">
              {item.label}
            </div>
          );
        }
        const isActive = idx === activeIndex;
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={`vctx-item ${item.danger ? 'danger' : ''} ${item.accent ? 'accent' : ''} ${isActive ? 'active' : ''}`}
            onMouseEnter={() => {
              if (!item.disabled) setActiveIndex(idx);
            }}
            onMouseDown={(e) => {
              // 保留编辑器或输入框的文字选区不被右键菜单点击打断
              e.preventDefault();
            }}
            onClick={() => {
              if (item.disabled) return;
              closeContextMenu();
              void item.onSelect();
            }}
          >
            <span className="vctx-item-left">
              {item.icon && <span className="vctx-item-icon">{item.icon}</span>}
              <span className="vctx-item-label">{item.label}</span>
            </span>
            {item.shortcut && <span className="vctx-item-shortcut">{item.shortcut}</span>}
          </button>
        );
      })}
    </div>
  );
}
