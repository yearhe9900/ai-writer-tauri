import { useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject } from '../types/novel';

interface Props {
  book: BookProject;
}

export function BatchDraftModal({ book }: Props) {
  const { batchModalOpen, setBatchModalOpen, startBatchDraft } = useAppStore();
  const nextPlanned =
    book.chapters.find((c) => c.status === 'planned')?.chapterNumber ??
    Math.max(0, ...book.chapters.map((c) => c.chapterNumber)) + 1;

  const [startCh, setStartCh] = useState(nextPlanned);
  const [count, setCount] = useState(3);

  if (!batchModalOpen) return null;

  return (
    <div className="overlay-backdrop" onClick={() => setBatchModalOpen(false)}>
      <div
        className="modal-panel"
        style={{ width: 460 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 className="modal-title">批量创作（单批最多 10 章）</h3>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setBatchModalOpen(false)}
          >
            <X size={16} />
          </button>
        </div>
        <div className="modal-body stack">
          <div className="grid-2">
            <div>
              <label className="field-label">起始章节</label>
              <input
                className="input"
                type="number"
                min={1}
                value={startCh}
                onChange={(e) => setStartCh(Math.max(1, Number(e.target.value) || 1))}
              />
            </div>
            <div>
              <label className="field-label">连续章数 (1–10)</label>
              <input
                className="input"
                type="number"
                min={1}
                max={10}
                value={count}
                onChange={(e) => setCount(Math.min(10, Math.max(1, Number(e.target.value) || 1)))}
              />
            </div>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.65 }}>
            将连续起草第 <strong>{startCh}</strong> 至第 <strong>{startCh + count - 1}</strong> 章为草稿，随时可在运行侧页取消（已完成章会保留），并在批次退出时仅触发 1 次后续蓝图状态检查。
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={() => setBatchModalOpen(false)}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={() => startBatchDraft(book.id, startCh, count)}
          >
            <Sparkles size={14} />
            开始批量创作
          </button>
        </div>
      </div>
    </div>
  );
}
