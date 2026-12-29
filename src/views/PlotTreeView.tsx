import { ArrowUpRight, GitBranch } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject } from '../types/novel';

interface Props {
  book: BookProject;
}

export function PlotTreeView({ book }: Props) {
  const { setStage, setActiveChapterNumber } = useAppStore();

  return (
    <div className="page-scroll">
      <div className="page-inner stack" style={{ gap: 18 }}>
        <div className="page-header" style={{ marginBottom: 4 }}>
          <div>
            <h1 className="page-title">只读剧情树（派生视图）</h1>
            <p className="page-desc">
              从大纲、蓝图、定稿摘要与伏笔线索实时归纳，仅用于展示进度与溯源，不回写作者事实、也不进入正文提示词。
            </p>
          </div>
          <span className="badge badge-neutral">只读快照</span>
        </div>

        <div className="card stack" style={{ padding: 18 }}>
          <strong style={{ fontSize: 13 }}>主线骨架</strong>
          <div style={{ fontSize: 13, fontFamily: 'var(--font-serif)', whiteSpace: 'pre-line', lineHeight: 1.85, color: 'var(--text-secondary)' }}>
            {book.architecture.outline || '暂未填写主线大纲'}
          </div>
        </div>

        <div className="stack" style={{ gap: 10 }}>
          <strong style={{ fontSize: 13 }}>章节节点（{book.blueprints.length}）</strong>
          {book.blueprints.map((bp) => {
            const ch = book.chapters.find((c) => c.chapterNumber === bp.chapterNumber);
            const threadsHere = book.threads.filter(
              (t) => t.seededChapter === bp.chapterNumber || t.dueChapter === bp.chapterNumber,
            );
            return (
              <div key={bp.chapterNumber} className="card" style={{ padding: 14, borderLeft: `3px solid ${ch?.status === 'finalized' ? 'var(--sage)' : ch?.status === 'draft' ? 'var(--accent)' : 'var(--border-strong)'}` }}>
                <div className="row-between">
                  <div className="row">
                    <strong style={{ fontSize: 13 }}>第 {bp.chapterNumber} 章 · {bp.title}</strong>
                    <span className={`badge ${ch?.status === 'finalized' ? 'badge-sage' : ch?.status === 'draft' ? 'badge-accent' : 'badge-neutral'}`}>
                      {ch?.status === 'finalized' ? '已定稿' : ch?.status === 'draft' ? '草稿中' : '规划中'}
                    </span>
                  </div>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      if (ch) {
                        setActiveChapterNumber(ch.chapterNumber);
                        setStage('chapters');
                      } else {
                        setStage('blueprints');
                      }
                    }}
                  >
                    打开来源
                    <ArrowUpRight size={13} />
                  </button>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                  {ch?.summary || bp.goal || '待补充目标'}
                </div>
                {threadsHere.length > 0 && (
                  <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                    {threadsHere.map((t) => (
                      <span key={t.id} className="badge badge-ochre">
                        <GitBranch size={11} />
                        {t.seededChapter === bp.chapterNumber ? '埋设' : '到期'}：{t.title}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
