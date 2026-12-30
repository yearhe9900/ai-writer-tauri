import { useEffect, useMemo, useState } from 'react';
import { BookMarked, BookOpen, Cloud, Download, FolderArchive, Package, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { backendClient, isTauriRuntime } from '../services/client';
import { BookProject } from '../types/novel';
import { buildStoryBibleMarkdown } from '../utils/bookInsights';

interface Props {
  book: BookProject;
}

type ExportFormat =
  | 'md-merged'
  | 'txt'
  | 'epub'
  | 'split-zip'
  | 'story-bible'
  | 'portable-json';

function triggerBytesDownload(bytes: number[], mime: string, fileName: string) {
  const blob = new Blob([new Uint8Array(bytes)], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

export function ExportModal({ book }: Props) {
  const { exportModalOpen, setExportModalOpen, pushToast } = useAppStore();
  const [format, setFormat] = useState<ExportFormat>('md-merged');
  const [onlyFinalized, setOnlyFinalized] = useState(false);
  const [nativeExportText, setNativeExportText] = useState<string | null>(null);
  const [exportingBinary, setExportingBinary] = useState(false);
  const isDesktop = isTauriRuntime();

  useEffect(() => {
    if (
      !exportModalOpen ||
      !isDesktop ||
      (format !== 'md-merged' && format !== 'txt')
    ) {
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

  const filteredChapters = useMemo(
    () => book.chapters.filter((c) => !onlyFinalized || c.status === 'finalized'),
    [book.chapters, onlyFinalized],
  );

  const fallbackOutput = useMemo(() => {
    if (format === 'story-bible') {
      return buildStoryBibleMarkdown(book);
    }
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
    if (format === 'epub') {
      return [
        `标准 EPUB 3.0 电子书预览清单（共 ${filteredChapters.length} 章）`,
        '----------------------------------------',
        `书名：《${book.title}》`,
        `排版规范：EPUB 3.0 + EPUB 2 NCX 兼容目录 · 中文首行缩进样式 · 自动嵌入作品封面`,
        '',
        '包含章节：',
        ...filteredChapters.map((c) => `- 第 ${c.chapterNumber} 章 · ${c.title}`),
      ].join('\n');
    }
    if (format === 'split-zip') {
      return [
        `分章 Markdown 打包清单（共 ${filteredChapters.length} 个独立 .md 文件 + README 目录）`,
        '----------------------------------------',
        'README.md',
        ...filteredChapters.map(
          (c) => `chapters/${String(c.chapterNumber).padStart(3, '0')}-${c.title}.md`,
        ),
      ].join('\n');
    }
    if (format === 'txt') {
      return (
        `${book.title}\n${'='.repeat(book.title.length * 2)}\n\n` +
        filteredChapters.map((c) => `第${c.chapterNumber}章 ${c.title}\n\n${c.content}`).join('\n\n---\n\n')
      );
    }
    return (
      `# ${book.title}\n\n> ${book.setup.logline || book.subtitle}\n\n` +
      filteredChapters.map((c) => `## 第 ${c.chapterNumber} 章 · ${c.title}\n\n${c.content}`).join('\n\n---\n\n')
    );
  }, [book, format, filteredChapters]);

  const output =
    (format === 'md-merged' || format === 'txt') && nativeExportText !== null
      ? nativeExportText
      : fallbackOutput;

  if (!exportModalOpen) return null;

  const isBinaryPackage = format === 'epub' || format === 'split-zip';
  const showOnlyFinalizedToggle =
    format === 'md-merged' || format === 'txt' || format === 'epub' || format === 'split-zip';

  const downloadFile = async () => {
    if (format === 'epub') {
      if (!isDesktop) {
        pushToast('标准 EPUB 3.0 打包需在桌面端（Tauri）中使用', 'warn');
        return;
      }
      setExportingBinary(true);
      try {
        await backendClient.saveBook(book);
        const res = await backendClient.exportBookEpubBytes(book.id, onlyFinalized);
        if (res) {
          triggerBytesDownload(res.bytes, 'application/epub+zip', res.fileName);
          pushToast(`已导出电子书 ${res.fileName}（含目录与封面）`, 'success');
        }
      } catch {
        pushToast('导出 EPUB 失败，请重试', 'warn');
      } finally {
        setExportingBinary(false);
      }
      return;
    }

    if (format === 'split-zip') {
      if (!isDesktop) {
        pushToast('分章 ZIP 打包需在桌面端（Tauri）中使用', 'warn');
        return;
      }
      setExportingBinary(true);
      try {
        await backendClient.saveBook(book);
        const res = await backendClient.exportBookSplitZipBytes(book.id, onlyFinalized);
        if (res) {
          triggerBytesDownload(res.bytes, 'application/zip', res.fileName);
          pushToast(`已导出分章压缩包 ${res.fileName}`, 'success');
        }
      } catch {
        pushToast('导出分章 ZIP 失败，请重试', 'warn');
      } finally {
        setExportingBinary(false);
      }
      return;
    }

    if (format === 'portable-json' && isDesktop) {
      try {
        await backendClient.saveBook(book);
        const res = await backendClient.exportArchiveBytes(book.id);
        if (res) {
          triggerBytesDownload(res.bytes, 'application/zip', res.fileName);
          pushToast(`已导出便携归档 ${res.fileName}（含 SHA-256 校验和与封面资产）`, 'success');
          return;
        }
      } catch {
        // 回退 JSON 导出
      }
    }

    const fileName =
      format === 'story-bible'
        ? `${book.title}-设定圣经.md`
        : format === 'portable-json'
          ? `${book.title}.ainovel.json`
          : format === 'txt'
            ? `${book.title}.txt`
            : `${book.title}.md`;
    const blob = new Blob([output], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    pushToast(`已导出 ${fileName}`, 'success');
  };

  return (
    <div className="overlay-backdrop" onClick={() => setExportModalOpen(false)}>
      <div className="modal-panel" style={{ width: 680, maxWidth: '92vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">出版导出与备份归档</h3>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setExportModalOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack">
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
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
              className={`btn btn-sm ${format === 'epub' ? 'btn-primary' : ''}`}
              onClick={() => setFormat('epub')}
            >
              <BookOpen size={13} />
              电子书 EPUB
            </button>
            <button
              className={`btn btn-sm ${format === 'split-zip' ? 'btn-primary' : ''}`}
              onClick={() => setFormat('split-zip')}
            >
              <FolderArchive size={13} />
              分章 ZIP
            </button>
            <button
              className={`btn btn-sm ${format === 'story-bible' ? 'btn-primary' : ''}`}
              onClick={() => setFormat('story-bible')}
            >
              <BookMarked size={13} />
              设定圣经
            </button>
            <button
              className={`btn btn-sm ${format === 'portable-json' ? 'btn-primary' : ''}`}
              onClick={() => setFormat('portable-json')}
            >
              <Package size={13} />
              便携归档 (.ainovel)
            </button>
          </div>

          {showOnlyFinalizedToggle && (
            <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={onlyFinalized}
                onChange={(e) => setOnlyFinalized(e.target.checked)}
              />
              仅导出已定稿章节（当前符合：{filteredChapters.length} / {book.chapters.length} 章）
            </label>
          )}

          <textarea
            className="textarea"
            rows={12}
            readOnly
            style={{
              fontFamily:
                format === 'portable-json' || isBinaryPackage
                  ? 'var(--font-mono)'
                  : 'var(--font-serif)',
              fontSize: 12,
            }}
            value={output}
          />

          <div className="row" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            <Cloud size={14} />
            <span>
              {format === 'epub'
                ? '标准 EPUB 3.0 格式，可直接导入 Apple Books、Kindle 或微信读书通读审稿。'
                : format === 'story-bible'
                  ? '汇总全书设定、架构、分卷、角色时间线、故事秘密与伏笔线索，便于离线备份或编辑交接。'
                  : '可在「设置 → 备份与安全」中将作品便携归档上传至 WebDAV（恢复时始终另存副本）。'}
            </span>
          </div>
        </div>

        <div className="modal-footer">
          {!isBinaryPackage && (
            <button
              className="btn"
              onClick={() => {
                void navigator.clipboard?.writeText(output);
                pushToast('已复制导出内容', 'info');
              }}
            >
              复制
            </button>
          )}
          <button
            className="btn btn-primary"
            disabled={exportingBinary}
            onClick={() => void downloadFile()}
          >
            <Download size={14} />
            {exportingBinary ? '打包中…' : '下载文件'}
          </button>
        </div>
      </div>
    </div>
  );
}
