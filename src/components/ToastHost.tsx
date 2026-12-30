import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { ToastMessage, useAppStore } from '../store/useAppStore';

const AUTO_DISMISS_MS: Record<ToastMessage['tone'], number> = {
  info: 2000,
  success: 2000,
  warn: 3200,
};

const TONE_TITLE: Record<ToastMessage['tone'], string> = {
  success: '已完成',
  warn: '提示',
  info: '消息',
};

export function ToastHost() {
  const { toasts, dismissToast, clearToasts } = useAppStore();
  const [hovered, setHovered] = useState(false);
  const timersRef = useRef<Map<string, number>>(new Map());
  const expanded = hovered && toasts.length > 1;

  // 鼠标悬停时暂停自动消失；移开后按剩余时长尽快收起（不重置整段倒计时）
  useEffect(() => {
    const clearAllTimers = () => {
      for (const timer of timersRef.current.values()) {
        window.clearTimeout(timer);
      }
      timersRef.current.clear();
    };

    if (hovered || toasts.length === 0) {
      clearAllTimers();
      return clearAllTimers;
    }

    const activeIds = new Set(toasts.map((t) => t.id));
    for (const [id, timer] of timersRef.current.entries()) {
      if (!activeIds.has(id)) {
        window.clearTimeout(timer);
        timersRef.current.delete(id);
      }
    }

    const now = Date.now();
    for (const item of toasts) {
      if (!timersRef.current.has(item.id)) {
        const total = AUTO_DISMISS_MS[item.tone] ?? 2000;
        const remaining = Math.max(600, total - Math.max(0, now - item.createdAt));
        const timer = window.setTimeout(() => {
          timersRef.current.delete(item.id);
          dismissToast(item.id);
        }, remaining);
        timersRef.current.set(item.id, timer);
      }
    }

    return undefined;
  }, [toasts, hovered, dismissToast]);

  useEffect(() => {
    if (toasts.length === 0 && hovered) {
      setHovered(false);
    }
  }, [toasts.length, hovered]);

  if (!toasts.length) return null;

  // 最新通知排在最上方（macOS 右上角堆叠顺序）
  const ordered = [...toasts].reverse();
  const stackCount = ordered.length;

  return (
    <div
      className={`toast-stack-host ${expanded ? 'is-expanded' : ''}`}
      role="status"
      aria-live="polite"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {stackCount > 1 && (
        <div className="toast-stack-controls">
          <span className="toast-stack-count">
            {expanded ? `共 ${stackCount} 条通知` : `+${stackCount - 1} 条堆叠通知`}
          </span>
          <button
            type="button"
            className="toast-clear-pill"
            onClick={() => {
              setHovered(false);
              clearToasts();
            }}
          >
            全部清除
          </button>
        </div>
      )}

      <div className="toast-stack-list">
        {ordered.map((t, index) => {
          const isCollapsedHidden = !expanded && index >= 3;
          const collapsedStyle: React.CSSProperties = !expanded
            ? {
                position: index === 0 ? 'relative' : 'absolute',
                top: 0,
                left: 0,
                right: 0,
                zIndex: stackCount - index,
                transform: `translateY(${Math.min(index, 2) * 10}px) scale(${1 - Math.min(index, 2) * 0.045})`,
                opacity: isCollapsedHidden ? 0 : index === 0 ? 1 : index === 1 ? 0.88 : 0.72,
                pointerEvents: index === 0 ? 'auto' : 'none',
              }
            : {
                position: 'relative',
                zIndex: stackCount - index,
                transform: 'translateY(0) scale(1)',
                opacity: 1,
                pointerEvents: 'auto',
              };

          return (
            <div
              key={t.id}
              className={`toast-card toast-tone-${t.tone}`}
              style={collapsedStyle}
            >
              <div className="toast-icon-wrap" aria-hidden="true">
                {t.tone === 'success' && <CheckCircle2 size={15} />}
                {t.tone === 'warn' && <AlertTriangle size={15} />}
                {t.tone === 'info' && <Info size={15} />}
              </div>
              <div className="toast-content">
                <div className="toast-title-row">
                  <span className="toast-title">{TONE_TITLE[t.tone]}</span>
                  <span className="toast-time">刚刚</span>
                </div>
                <div className="toast-message">{t.text}</div>
              </div>
              <button
                type="button"
                className="toast-close-btn"
                onClick={() => dismissToast(t.id)}
                aria-label="关闭通知"
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
