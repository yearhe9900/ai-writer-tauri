import { Sparkles } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

interface Props {
  fieldLabel: string;
  currentText: string;
  onApply: (nextText: string) => void;
}

/**
 * 单栏 AI 协助入口：点击直接唤醒右侧「AI 助手」对话栏，绑定目标字段与当前正文，
 * 支持多轮对话打磨与一键写回目标栏位（不再使用狭小的内联模拟输入框）。
 */
export function SingleFieldPatchPopover({ fieldLabel, currentText, onApply }: Props) {
  const openAssistantForField = useAppStore((s) => s.openAssistantForField);

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      style={{
        fontSize: 12,
        height: 24,
        padding: '0 8px',
        color: 'var(--accent)',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
      title={`打开右侧 AI 助手协助撰写或微调「${fieldLabel}」`}
      onClick={() =>
        openAssistantForField({
          fieldLabel,
          currentText,
          onApply,
        })
      }
    >
      <Sparkles size={12} />
      {currentText.trim() ? 'AI 微调' : 'AI 补全'}
    </button>
  );
}
