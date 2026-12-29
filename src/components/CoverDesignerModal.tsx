import { useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookCoverConfig, CoverLayout } from '../types/novel';
import { BookCoverArt } from './BookCoverArt';

export function CoverDesignerModal() {
  const { books, coverModalBookId, setCoverModalBookId, updateBookCover } = useAppStore();
  const book = books.find((b) => b.id === coverModalBookId) ?? null;
  const fileRef = useRef<HTMLInputElement>(null);

  const [draft, setDraft] = useState<BookCoverConfig>(
    book?.coverConfig ?? {
      kind: 'paper-ink',
      palette: book?.coverTone ?? 'slate',
      layout: 'thread-label',
      badgeText: '卷一',
      bandText: book?.subtitle ?? '',
      overlayTitle: true,
    },
  );

  if (!book) return null;

  const previewBook = { ...book, coverConfig: draft };

  return (
    <div className="overlay-backdrop" onClick={() => setCoverModalBookId(null)}>
      <div
        className="modal-panel"
        style={{ width: 560 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 className="modal-title">装帧封面 · 《{book.title}》</h3>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setCoverModalBookId(null)}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack" style={{ gap: 14 }}>
          <BookCoverArt book={previewBook} height={156} rounded />

          <div className="row">
            <button
              className={`btn btn-sm ${draft.kind === 'paper-ink' ? 'btn-primary' : ''}`}
              onClick={() => setDraft({ ...draft, kind: 'paper-ink' })}
            >
              纸墨简封（推荐）
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  setDraft({ ...draft, kind: 'image', imageDataUrl: String(reader.result) });
                };
                reader.readAsDataURL(file);
              }}
            />
            <button
              className={`btn btn-sm ${draft.kind === 'image' ? 'btn-primary' : ''}`}
              onClick={() => fileRef.current?.click()}
            >
              <ImagePlus size={13} />
              上传本地图片
            </button>
          </div>

          {draft.kind === 'paper-ink' && (
            <>
              <div>
                <label className="field-label">纸墨色板</label>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  {(
                    [
                      ['slate', '靛青'],
                      ['terracotta', '朱陶'],
                      ['forest', '松墨'],
                      ['ochre', '赭石'],
                      ['ink', '玄墨'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      className={`btn btn-sm ${draft.palette === key ? 'btn-primary' : ''}`}
                      onClick={() => setDraft({ ...draft, palette: key })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="field-label">版式</label>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  {(
                    [
                      ['thread-label', '线装题签'],
                      ['belly-band', '现代腰封'],
                      ['framed-emblem', '框景纹章'],
                    ] as Array<[CoverLayout, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      className={`btn btn-sm ${draft.layout === key ? 'btn-primary' : ''}`}
                      onClick={() => setDraft({ ...draft, layout: key })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid-2">
                <div>
                  <label className="field-label">卷印（≤ 6 字）</label>
                  <input
                    className="input"
                    maxLength={6}
                    value={draft.badgeText}
                    onChange={(e) => setDraft({ ...draft, badgeText: e.target.value })}
                  />
                </div>
                <div>
                  <label className="field-label">腰封题词（≤ 12 字）</label>
                  <input
                    className="input"
                    maxLength={12}
                    value={draft.bandText}
                    onChange={(e) => setDraft({ ...draft, bandText: e.target.value })}
                  />
                </div>
              </div>
            </>
          )}

          {draft.kind === 'image' && (
            <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={draft.overlayTitle !== false}
                onChange={(e) => setDraft({ ...draft, overlayTitle: e.target.checked })}
              />
              封面底部叠加书名
            </label>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={() => setCoverModalBookId(null)}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              updateBookCover(book.id, draft);
              setCoverModalBookId(null);
            }}
          >
            保存封面
          </button>
        </div>
      </div>
    </div>
  );
}
