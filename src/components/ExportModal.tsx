import { useEffect, useMemo, useState } from 'react';
import { Cloud, Download, Package, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { backendClient, isTauriRuntime } from '../services/client';
import { BookProject } from '../types/novel';

interface Props {
  book: BookProject;
}

export function ExportModal({ book }: Props) {
  const { exportModalOpen, setExportModalOpen, pushToast } = useAppStore();
  const [format, setFormat] = useState<'md-merged' | 'txt' | 'portable-json'>('md-merged');
  const [onlyFinalized, setOnlyFinalized] = useState(false);
  const [nativeExportText, setNativeExportText] = useState<string | null>(null);
  const isDesktop = isTauriRuntime();

  useEffect(() => {
    if (!exportModalOpen || !isDesktop || format === 'portable-json') {
      setNativeExportText(null);
      return;
    }
    let cancelled = false;
    void backendClient
      .saveBook(book)
      .then(() =>
        backendClient.exportBookFormatted(
          book.id,
          format === 'txt' ? 'txt' : 'md',
          onlyFinalized,
        ),
      )
      .then((text) => {
        if (!cancelled && text !== null) setNativeExportText(text);
      })
      .catch(() => {
        if (!cancelled) setNativeExportText(null);
      });
    return () => {
      cancelled = true;
    };
  }, [exportModalOpen, isDesktop, book, format, onlyFinalized]);

  const fallbackOutput = useMemo(() => {
    const chs = book.chapters.filter((c) => !onlyFinalized || c.status === 'finalized');
    if (format === 'portable-json') {
      return JSON.stringify(
        {
          format: 'inkwell-portable-v1',
          exportedAt: new Date().toISOString(),
          book,
        },
        null,
        2,
      );
    }
    if (format === 'txt') {
      return `${book.title}\n${'='.repeat(book.title.length * 2)}\n\n` +
        chs.map((c) => `第${c.chapterNumber}章 ${c.title}\n\n${c.content}`).join('\n\n---\n\n');
    }
    return `# ${book.title}\n\n> ${book.setup.logline || book.subtitle}\n\n` +
      chs.map((c) => `## 第 ${c.chapterNumber} 章 · ${c.title}\n\n${c.content}`).join('\n\n---\n\n');
  }, [book, format, onlyFinalized]);

  const output = format !== 'portable-json' && nativeExportText !== null ? nativeExportText : fallbackOutput;

  if (!exportModalOpen) return null;

  const downloadFile = async () => {
    if (format === 'portable-json' && isDesktop) {
      try {
        await backendClient.saveBook(book);
        const res = await backendClient.exportArchiveBytes(book.id);
        if (res) {
          const blob = new Blob([new Uint8Array(res.bytes)], { type: 'application/zip' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = res.fileName;
          a.click();
          URL.revokeObjectURL(url);
          pushToast(`已导出便携归档 ${res.fileName}（含 SHA-256 校验和与封面资产）`, 'success');
          return;
        }
      } catch {
        // 回退 JSON 导出
      }
    }
    const ext = format === 'portable-json' ? 'ainovel.json' : format === 'txt' ? 'txt' : 'md';
    const blob = new Blob([output], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${book.title}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast(`已导出 ${book.title}.${ext}`, 'success');
  };

  return (
    <div className="overlay-backdrop" onClick={() => setExportModalOpen(false)}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">导出与备份归档</h3>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setExportModalOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack">
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button
              className={`btn btn-sm ${format === 'md-merged' ? 'btn-primary' : ''}`}
              onClick={() => setFormat('md-merged')}
            >
              合并 Markdown
            </button>
            <button
              className={`btn btn-sm ${format === 'txt' ? 'btn-primary' : ''}`}
              onClick={() => setFormat('txt')}
            >
              纯文本 TXT
            </button>
            <button
              className={`btn btn-sm ${format === 'portable-json' ? 'btn-primary' : ''}`}
              onClick={() => setFormat('portable-json')}
            >
              <Package size={13} />
              便携归档（.ainovel）
            </button>
          </div>

          {format !== 'portable-json' && (
            <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={onlyFinalized}
                onChange={(e) => setOnlyFinalized(e.target.checked)}
              />
              仅导出已定稿章节
            </label>
          )}

          <textarea
            className="textarea"
            rows={12}
            readOnly
            style={{ fontFamily: format === 'portable-json' ? 'var(--font-mono)' : 'var(--font-serif)', fontSize: 12 }}
            value={output}
          />

          <div className="row" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            <Cloud size={14} />
            <span>
              {isTauriRuntime()
                ? '可在「设置 → 备份与安全」中将当前作品便携归档上传至 WebDAV（恢复时另存副本）。'
                : '桌面端可在「设置 → 备份与安全」中将作品归档上传至 WebDAV（恢复时另存副本）。'}
            </span>
          </div>
        </div>

        <div className="modal-footer">
          <button
            className="btn"
            onClick={() => {
              navigator.clipboard?.writeText(output);
              pushToast('已复制导出内容', 'info');
            }}
          >
            复制
          </button>
          <button className="btn btn-primary" onClick={downloadFile}>
            <Download size={14} />
            下载文件
          </button>
        </div>
      </div>
    </div>
  );
}
