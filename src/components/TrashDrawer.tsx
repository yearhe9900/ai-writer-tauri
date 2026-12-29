import { RotateCcw, Trash2, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject } from '../types/novel';
import { formatShortDate } from '../utils/format';

interface Props {
  book: BookProject;
}

export function TrashDrawer({ book }: Props) {
  const {
    trashDrawerOpen,
    setTrashDrawerOpen,
    restoreTrashItem,
    deleteTrashItemForever,
    openConfirm,
  } = useAppStore();

  if (!trashDrawerOpen) return null;

  return (
    <div className="drawer-backdrop" onClick={() => setTrashDrawerOpen(false)}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3 className="modal-title">回收站（{book.trash.length}）</h3>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              被删除的章节及其版本历史暂存于此，可随时恢复
            </div>
          </div>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setTrashDrawerOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack">
          {book.trash.length ? (
            book.trash.map((item) => (
              <div key={item.id} className="card stack" style={{ padding: 14, gap: 8 }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13 }}>
                    原第 {item.chapterNumber} 章 · {item.title}
                  </strong>
                  <span className="badge badge-neutral">
                    {formatShortDate(item.deletedAt)}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {item.wordCount.toLocaleString()} 字 · {item.versionCount} 个版本快照
                </div>
                <div
                  style={{
                    fontSize: 12,
                    fontFamily: 'var(--font-serif)',
                    color: 'var(--text-secondary)',
                    background: 'var(--bg-subtle)',
                    padding: '6px 10px',
                    borderRadius: 6,
                    maxHeight: 80,
                    overflow: 'hidden',
                  }}
                >
                  {item.snapshot.content || '（空章节）'}
                </div>
                <div className="row">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => restoreTrashItem(book.id, item.id)}
                  >
                    <RotateCcw size={13} />
                    恢复为草稿
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => {
                      openConfirm({
                        title: '彻底删除章节',
                        message: `确定彻底删除「${item.title}」吗？此操作无法撤销。`,
                        confirmText: '彻底删除',
                        danger: true,
                        onConfirm: () => deleteTrashItemForever(book.id, item.id),
                      });
                    }}
                  >
                    <Trash2 size={13} />
                    彻底删除
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="empty-state">回收站是空的</div>
          )}
        </div>
      </div>
    </div>
  );
}
