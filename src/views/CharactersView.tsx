import { useMemo, useState } from 'react';
import { Clock, Link2, Lock, MessageSquare, Plus, Sparkles, UserPlus } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject, CharacterProfile } from '../types/novel';
import { SingleFieldPatchPopover } from '../components/SingleFieldPatchPopover';
import { AutoTextarea } from '../components/AutoTextarea';
import { CustomSelect } from '../components/CustomSelect';

interface Props {
  book: BookProject;
}

export function CharactersView({ book }: Props) {
  const {
    addCharacter,
    updateCharacter,
    addTimelineEntry,
    addRelation,
    resolveCharacterProposal,
    openAssistantForCharacterChat,
  } = useAppStore();
  const [selectedId, setSelectedId] = useState<string>(book.characters[0]?.id ?? '');
  const [asOfChapter, setAsOfChapter] = useState<number>(3);
  const [addingChar, setAddingChar] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<CharacterProfile['role']>('核心配角');

  const [tlOpen, setTlOpen] = useState(false);
  const [tlChapter, setTlChapter] = useState(4);
  const [tlLocation, setTlLocation] = useState('');
  const [tlPhysical, setTlPhysical] = useState('');
  const [tlMental, setTlMental] = useState('');
  const [tlSummary, setTlSummary] = useState('');

  const [relOpen, setRelOpen] = useState(false);
  const [relTargetId, setRelTargetId] = useState('');
  const [relLabel, setRelLabel] = useState('');
  const [relChapter, setRelChapter] = useState(1);

  const selected =
    book.characters.find((c) => c.id === selectedId) ?? book.characters[0] ?? null;

  const maxChapter = Math.max(
    6,
    book.setup.targetChapters > 0 ? book.setup.targetChapters : 6,
    ...book.chapters.map((c) => c.chapterNumber),
    ...book.blueprints.map((b) => b.chapterNumber),
    ...book.characters.flatMap((c) => [
      ...c.timeline.map((t) => t.effectiveChapter),
      ...c.relations.map((r) => r.effectiveChapter),
    ]),
  );

  const clampedAsOfChapter = Math.min(Math.max(1, asOfChapter), maxChapter);

  const stateAsOf = useMemo(() => {
    if (!selected) return null;
    const eligible = selected.timeline
      .filter((t) => t.effectiveChapter <= clampedAsOfChapter)
      .sort((a, b) => a.effectiveChapter - b.effectiveChapter);
    return eligible[eligible.length - 1] ?? null;
  }, [selected, clampedAsOfChapter]);

  const relationsAsOf = useMemo(() => {
    if (!selected) return [];
    return selected.relations.filter((r) => r.effectiveChapter <= clampedAsOfChapter);
  }, [selected, clampedAsOfChapter]);

  const pendingProposals = book.characterProposals.filter((p) => p.status === 'pending');

  const charSecrets = useMemo(() => {
    if (!selected) return { knows: [], blind: [] };
    const knows = book.storySecrets.filter(
      (s) =>
        s.visibility === 'public' ||
        (s.publiclyKnownFromChapter !== undefined &&
          s.publiclyKnownFromChapter <= clampedAsOfChapter) ||
        (s.knownBy[selected.id] !== undefined && s.knownBy[selected.id] <= clampedAsOfChapter),
    );
    const blind = book.storySecrets.filter((s) => !knows.some((k) => k.id === s.id));
    return { knows, blind };
  }, [selected, book.storySecrets, clampedAsOfChapter]);

  return (
    <div className="split-list-detail">
      <div className="list-pane">
        <div className="list-pane-header">
          <strong style={{ fontSize: 13 }}>角色名单 ({book.characters.length})</strong>
          <button className="btn btn-sm btn-primary" onClick={() => setAddingChar((v) => !v)}>
            <UserPlus size={13} />
            新增
          </button>
        </div>

        {addingChar && (
          <div
            style={{
              padding: 10,
              borderBottom: '1px solid var(--border-subtle)',
              background: 'var(--bg-surface)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <input
              className="input"
              placeholder="角色姓名"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <CustomSelect
              value={newRole}
              onChange={(v) => setNewRole(v as CharacterProfile['role'])}
              options={[
                { value: '主角', label: '主角' },
                { value: '核心配角', label: '核心配角' },
                { value: '反派', label: '反派' },
                { value: '功能角色', label: '功能角色' },
              ]}
            />
            <div className="row">
              <button
                className="btn btn-primary btn-sm"
                disabled={!newName.trim()}
                onClick={() => {
                  const id = addCharacter(book.id, newName, newRole);
                  setSelectedId(id);
                  setNewName('');
                  setAddingChar(false);
                }}
              >
                添加角色
              </button>
              <button className="btn btn-sm" onClick={() => setAddingChar(false)}>
                取消
              </button>
            </div>
          </div>
        )}

        <div className="list-pane-scroll">
          {book.characters.map((ch) => (
            <button
              key={ch.id}
              className={`list-row ${selected?.id === ch.id ? 'active' : ''}`}
              onClick={() => setSelectedId(ch.id)}
            >
              <div className="list-row-title">
                <span>
                  {ch.name}
                  {!ch.alive && (
                    <span className="badge badge-vermilion" style={{ marginLeft: 5 }}>
                      已故
                    </span>
                  )}
                </span>
                <span className="badge badge-neutral">{ch.role}</span>
              </div>
              <div className="list-row-meta">
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    minWidth: 0,
                  }}
                >
                  {ch.summary.trim() || ch.aliases.join(' · ') || '暂无简介'}
                </span>
                {ch.timeline.length > 0 && (
                  <span style={{ flexShrink: 0 }}>{ch.timeline.length} 节点</span>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>

      <div className="page-scroll">
        {selected ? (
          <div className="page-inner stack" style={{ gap: 18 }}>
            {pendingProposals.length > 0 && (
              <div
                className="card stack"
                style={{
                  padding: 14,
                  borderColor: 'rgba(168, 107, 36, 0.35)',
                  background: 'var(--bg-elevated)',
                  gap: 8,
                }}
              >
                <div className="row">
                  <Sparkles size={14} style={{ color: 'var(--ochre)' }} />
                  <strong style={{ fontSize: 13 }}>
                    待处理状态建议（{pendingProposals.length} 条）
                  </strong>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    派生值与作者设定冲突时不自动覆写，含已死角色保护
                  </span>
                </div>
                {pendingProposals.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      padding: 10,
                      borderRadius: 6,
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-surface)',
                    }}
                  >
                    <div className="row-between">
                      <span style={{ fontSize: 12 }}>
                        <strong>{p.characterName}</strong> · 第 {p.sourceChapter} 章派生建议：
                        <span className="badge badge-ochre" style={{ marginLeft: 6 }}>
                          {p.proposedValue}
                        </span>
                      </span>
                      <div className="row">
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => resolveCharacterProposal(book.id, p.id, 'accepted')}
                        >
                          采用
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={() => resolveCharacterProposal(book.id, p.id, 'kept')}
                        >
                          保留原设定
                        </button>
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => resolveCharacterProposal(book.id, p.id, 'deferred')}
                        >
                          以后再说
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                      依据：{p.reason}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="row-between" style={{ flexWrap: 'wrap' }}>
              <div>
                <div className="row">
                  <h1 className="page-title">{selected.name}</h1>
                  <span className="badge badge-accent">{selected.role}</span>
                  {selected.aliases.length > 0 && (
                    <span className="badge badge-neutral">
                      别名：{selected.aliases.join(' / ')}
                    </span>
                  )}
                </div>
                <p className="page-desc">
                  记录人物档案、关系演变与各章状态，AI 写稿时将严格遵守角色当下的已知边界。
                </p>
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    openAssistantForCharacterChat(book.id, selected.id, clampedAsOfChapter)
                  }
                  title={`以「${selected.name}」第 ${clampedAsOfChapter} 章的口吻与知情边界对话`}
                >
                  <MessageSquare size={13} />
                  和 {selected.name} 聊聊
                </button>
                <div className="row card" style={{ padding: '6px 12px', background: 'var(--bg-elevated)', gap: 8 }}>
                  <Clock size={14} style={{ color: 'var(--accent)' }} />
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>查看截至第</span>
                <input
                  type="range"
                  min={1}
                  max={maxChapter}
                  value={clampedAsOfChapter}
                  onChange={(e) => setAsOfChapter(Number(e.target.value))}
                  style={{ width: 96 }}
                />
                <input
                  type="number"
                  className="input"
                  min={1}
                  max={maxChapter}
                  value={clampedAsOfChapter}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) {
                      setAsOfChapter(Math.min(maxChapter, Math.max(1, Math.floor(n))));
                    }
                  }}
                  aria-label="截至章号"
                  style={{
                    width: 58,
                    padding: '3px 6px',
                    fontSize: 12.5,
                    fontWeight: 600,
                    textAlign: 'center',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                  / {maxChapter} 章
                </span>
              </div>
              </div>
            </div>

            {book.storySecrets.length > 0 && (
              <div className="card stack" style={{ padding: 14, gap: 8 }}>
                <div className="row">
                  <Lock size={14} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 13 }}>
                    第 {clampedAsOfChapter} 章知情边界（只读视图）
                  </strong>
                </div>
                <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  {charSecrets.knows.map((sec) => (
                    <span key={sec.id} className="badge badge-sage">
                      已知：{sec.title}
                    </span>
                  ))}
                  {charSecrets.blind.map((sec) => (
                    <span key={sec.id} className="badge badge-neutral">
                      未知（隔离）：{sec.title}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="card stack" style={{ padding: 18, background: 'var(--bg-elevated)' }}>
              <div className="row-between">
                <strong style={{ fontSize: 13 }}>
                  第 {clampedAsOfChapter} 章视角下的当前状态（防剧透快照）
                </strong>
                <button className="btn btn-sm" onClick={() => setTlOpen((v) => !v)}>
                  <Plus size={13} />
                  新增状态节点
                </button>
              </div>

              {stateAsOf ? (
                <div className="grid-2" style={{ gap: 10 }}>
                  <div className="stat-tile">
                    <div className="stat-label">位置（生效第 {stateAsOf.effectiveChapter} 章）</div>
                    <div style={{ fontSize: 13, fontWeight: 500, marginTop: 2 }}>
                      {stateAsOf.location || '未记录'}
                    </div>
                  </div>
                  <div className="stat-tile">
                    <div className="stat-label">身体状态</div>
                    <div style={{ fontSize: 13, fontWeight: 500, marginTop: 2 }}>
                      {stateAsOf.physicalState || '平稳'}
                    </div>
                  </div>
                  <div className="stat-tile" style={{ gridColumn: '1 / -1' }}>
                    <div className="stat-label">心理 / 已知信息边界</div>
                    <div style={{ fontSize: 13, marginTop: 2 }}>{stateAsOf.mentalState}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                      {stateAsOf.summary}
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  第 {asOfChapter} 章及之前暂无状态记录，默认采用基础档案设定。
                </div>
              )}

              {tlOpen && (
                <div className="stack" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12, gap: 8 }}>
                  <div className="grid-2">
                    <input className="input" type="number" min={1} value={tlChapter} onChange={(e) => setTlChapter(Number(e.target.value) || 1)} placeholder="生效章" />
                    <input className="input" value={tlLocation} onChange={(e) => setTlLocation(e.target.value)} placeholder="所处位置" />
                  </div>
                  <div className="grid-2">
                    <input className="input" value={tlPhysical} onChange={(e) => setTlPhysical(e.target.value)} placeholder="身体状态" />
                    <input className="input" value={tlMental} onChange={(e) => setTlMental(e.target.value)} placeholder="心理与立场" />
                  </div>
                  <input className="input" placeholder="节点说明" value={tlSummary} onChange={(e) => setTlSummary(e.target.value)} />
                  <div className="row">
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={!tlSummary.trim()}
                      onClick={() => {
                        addTimelineEntry(book.id, selected.id, {
                          effectiveChapter: tlChapter,
                          location: tlLocation,
                          physicalState: tlPhysical,
                          mentalState: tlMental,
                          summary: tlSummary,
                          source: 'author',
                        });
                        setTlLocation('');
                        setTlPhysical('');
                        setTlMental('');
                        setTlSummary('');
                        setTlOpen(false);
                      }}
                    >
                      写入时间线
                    </button>
                    <button className="btn btn-sm" onClick={() => setTlOpen(false)}>
                      取消
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="card stack" style={{ padding: 18 }}>
              <div className="row-between">
                <strong style={{ fontSize: 13 }}>基础档案与死因保护</strong>
                <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={!selected.alive}
                    onChange={(e) =>
                      updateCharacter(book.id, selected.id, {
                        alive: !e.target.checked,
                        deathChapter: e.target.checked ? asOfChapter : undefined,
                      })
                    }
                  />
                  标记已死（启用防自动复活保护）
                </label>
              </div>
              <div className="grid-2">
                <div>
                  <label className="field-label">姓名</label>
                  <input
                    className="input"
                    value={selected.name}
                    onChange={(e) => updateCharacter(book.id, selected.id, { name: e.target.value })}
                  />
                </div>
                <div>
                  <label className="field-label">次要别名（逗号分隔，重命名不丢失）</label>
                  <input
                    className="input"
                    value={selected.aliases.join('，')}
                    onChange={(e) =>
                      updateCharacter(book.id, selected.id, {
                        aliases: e.target.value
                          .split(/[,，]+/)
                          .map((x) => x.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </div>
              </div>
              <div>
                <div className="row-between">
                  <label className="field-label" style={{ marginBottom: 0 }}>简介</label>
                  <SingleFieldPatchPopover
                    fieldLabel={`${selected.name} · 简介`}
                    currentText={selected.summary}
                    onApply={(next) => updateCharacter(book.id, selected.id, { summary: next })}
                  />
                </div>
                <AutoTextarea
                  minHeight={96}
                  maxHeight={260}
                  value={selected.summary}
                  onChange={(e) => updateCharacter(book.id, selected.id, { summary: e.target.value })}
                />
              </div>
              <div className="grid-2">
                <div>
                  <div className="row-between">
                    <label className="field-label" style={{ marginBottom: 0 }}>性格特征</label>
                    <SingleFieldPatchPopover
                      fieldLabel={`${selected.name} · 性格`}
                      currentText={selected.traits}
                      onApply={(next) => updateCharacter(book.id, selected.id, { traits: next })}
                    />
                  </div>
                  <AutoTextarea
                    minHeight={90}
                    maxHeight={240}
                    value={selected.traits}
                    onChange={(e) => updateCharacter(book.id, selected.id, { traits: e.target.value })}
                  />
                </div>
                <div>
                  <div className="row-between">
                    <label className="field-label" style={{ marginBottom: 0 }}>背景来历</label>
                    <SingleFieldPatchPopover
                      fieldLabel={`${selected.name} · 背景`}
                      currentText={selected.background}
                      onApply={(next) => updateCharacter(book.id, selected.id, { background: next })}
                    />
                  </div>
                  <AutoTextarea
                    minHeight={90}
                    maxHeight={240}
                    value={selected.background}
                    onChange={(e) => updateCharacter(book.id, selected.id, { background: e.target.value })}
                  />
                </div>
              </div>
            </div>

            <div className="grid-2" style={{ alignItems: 'start' }}>
              <div className="card stack" style={{ padding: 16 }}>
                <strong style={{ fontSize: 13 }}>全部时间线记录（{selected.timeline.length}）</strong>
                {selected.timeline.map((t) => (
                  <div
                    key={t.id}
                    style={{
                      borderLeft: `2px solid ${t.effectiveChapter <= asOfChapter ? 'var(--accent)' : 'var(--border-strong)'}`,
                      paddingLeft: 10,
                      opacity: t.effectiveChapter <= asOfChapter ? 1 : 0.52,
                    }}
                  >
                    <div className="row-between">
                      <span style={{ fontSize: 12, fontWeight: 600 }}>第 {t.effectiveChapter} 章</span>
                      <span className={`badge ${t.source === 'author' ? 'badge-accent' : 'badge-sage'}`}>
                        {t.source === 'author' ? '作者输入' : '定稿派生'}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, marginTop: 2 }}>{t.summary}</div>
                  </div>
                ))}
              </div>

              <div className="card stack" style={{ padding: 16 }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13 }}>
                    <Link2 size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                    人物关系（≤ 第 {asOfChapter} 章）
                  </strong>
                  <button className="btn btn-sm" onClick={() => setRelOpen((v) => !v)}>
                    添加关系
                  </button>
                </div>
                {relOpen && (
                  <div className="stack" style={{ gap: 8 }}>
                    <CustomSelect
                      value={relTargetId}
                      onChange={setRelTargetId}
                      placeholder="选择关联角色…"
                      options={book.characters
                        .filter((c) => c.id !== selected.id)
                        .map((c) => ({ value: c.id, label: c.name }))}
                    />
                    <input className="input" placeholder="关系描述" value={relLabel} onChange={(e) => setRelLabel(e.target.value)} />
                    <input className="input" type="number" min={1} value={relChapter} onChange={(e) => setRelChapter(Number(e.target.value) || 1)} />
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={!relTargetId || !relLabel.trim()}
                      onClick={() => {
                        const target = book.characters.find((c) => c.id === relTargetId);
                        if (!target) return;
                        addRelation(book.id, selected.id, {
                          targetId: target.id,
                          targetName: target.name,
                          label: relLabel,
                          effectiveChapter: relChapter,
                          source: 'author',
                        });
                        setRelLabel('');
                        setRelOpen(false);
                      }}
                    >
                      保存关系
                    </button>
                  </div>
                )}
                {relationsAsOf.map((r) => (
                  <div key={r.id} style={{ border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '8px 10px' }}>
                    <div className="row-between">
                      <strong style={{ fontSize: 13 }}>{r.targetName}</strong>
                      <span className="badge badge-neutral">第 {r.effectiveChapter} 章起</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{r.label}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="empty-state">请选择或新增一名角色</div>
        )}
      </div>
    </div>
  );
}
