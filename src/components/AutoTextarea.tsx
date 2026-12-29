import React, { useLayoutEffect, useRef } from 'react';

interface AutoTextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  minHeight?: number;
  maxHeight?: number;
}

/**
 * 自适应高度多行文本框：
 * - 保持优雅最低高度（minHeight），空置或短文不显局促；
 * - 随内容自动伸展（含 AI 填入），不裁切半行文字；
 * - 超过 maxHeight 后自动转为内部滚动查看，不撑爆页面。
 */
export function AutoTextarea({
  minHeight = 88,
  maxHeight = 280,
  style,
  className = 'textarea',
  value,
  ...rest
}: AutoTextareaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(maxHeight, Math.max(minHeight, el.scrollHeight + 2));
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight + 2 > maxHeight ? 'auto' : 'hidden';
  }, [value, minHeight, maxHeight]);

  return (
    <textarea
      ref={ref}
      className={className}
      value={value}
      style={{
        minHeight,
        maxHeight,
        ...style,
      }}
      {...rest}
    />
  );
}
