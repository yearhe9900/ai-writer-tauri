import { useState } from 'react';
import { Check, Columns2, Sparkles, Trash2, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { backendClient, extractBackendError, isTauriRuntime } from '../services/client';
import { CustomSelect } from './CustomSelect';
import { stripThinkTags } from '../utils/thinkFilter';
import { countChineseAndWords, uid } from '../utils/format';

interface TrialVersion {
  id: string;
  pov: string;
  pace: string;
  tone: string;
  text: string;
  createdAt: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onAdoptAndCreate: (preset: {
    idea: string;
    styleNotes: string;
    genre?: string;
  }) => void;
}

const POV_OPTIONS = [
  { value: '第三人称限知', label: '第三人称限知（贴身沉浸）' },
  { value: '第一人称', label: '第一人称（主观强代入）' },
  { value: '第三人称全知', label: '第三人称全知（群像宏观）' },
];

const PACE_OPTIONS = [
  { value: '快节奏强钩子', label: '快节奏强钩子' },
  { value: '稳健均衡', label: '稳健均衡' },
  { value: '慢热重氛围', label: '慢热重氛围' },
];

export function TrialSceneModal({ open, onClose, onAdoptAndCreate }: Props) {
  const { settings, pushToast, setSettingsOpen } = useAppStore();
  const [idea, setIdea] = useState('');
  const [pov, setPov] = useState('第三人称限知');
  const [pace, setPace] = useState('稳健均衡');
  const [tone, setTone] = useState('克制冷峻、画面感强、不直说情绪');
  const [versions, setVersions] = useState<TrialVersion[]>([]);
  const [busy, setBusy] = useState(false);
  const [liveDraft, setLiveDraft] = useState('');
  const [compareMode, setCompareMode] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (!open) return null;

  const activeVersion = versions.find((v) => v.id === selectedId) ?? versions[0] ?? null;

  const handleGenerate = async () => {
    if (!idea.trim() || busy) return;
    setBusy(true);
    setLiveDraft('');

    const enabledModels = settings.models.filter((m) => m.enabled !== false);
    const model =
      enabledModels.find((m) => m.id === (settings.routing.drafting || settings.defaultModelId)) ??
      enabledModels[0];

    if (isTauriRuntime() && model) {
      let acc = '';
      try {
        await backendClient.startLlmStreamRun({
          bookId: '__trial_scene__',
          title: '立项前试写定调',
          model: {
            id: model.id,
            name: model.name,
            protocol: model.protocol,
            baseUrl: model.baseUrl,
            modelName: model.modelName,
            contextWindow: model.contextWindow,
            isLocal: model.isLocal,
          },
          proxy: settings.proxy,
          messages: [
            {
              role: 'system',
              content: [
                '你是长篇小说立项前的风格定调试写助手。',
                '请严格输出 350–550 字纯净小说试写片段，不写标题、前言或解释。',
                '禁止空泛情绪总结与段尾升华腔，通过动作、对话潜台词与具体感官建立氛围。',
              ].join('\n'),
            },
            {
              role: 'user',
              content: [
                `【故事想法】${idea.trim()}`,
                `【叙事视角】${pov}`,
                `【节奏偏好】${pace}`,
                `【语气与手感要求】${tone.trim() || '自然克制'}`,
                '请直接试写一段开场或关键冲突切片：',
              ].join('\n'),
            },
          ],
          onEvent: (ev) => {
            if (ev.kind === 'delta' && ev.delta) {
              acc += ev.delta;
              setLiveDraft(stripThinkTags(acc, true));
            } else if (ev.kind === 'completed' && ev.text) {
              acc = ev.text;
            }
          },
        });
        const clean = stripThinkTags(acc, false).trim();
        if (clean) {
          const item: TrialVersion = {
            id: uid('trial'),
            pov,
            pace,
            tone: tone.trim(),
            text: clean,
            createdAt: new Date().toISOString(),
          };
          setVersions((prev) => [item, ...prev].slice(0, 5));
          setSelectedId(item.id);
        }
      } catch (err) {
        const { code, detail } = extractBackendError(err);
        if (code === 'SECRET_NOT_FOUND') {
          pushToast('请先在设置中为默认模型配置 API 密钥', 'warn');
          setSettingsOpen(true, 'models');
        } else {
          pushToast(detail || '试写生成失败，请检查模型配置', 'warn');
        }
      } finally {
        setBusy(false);
        setLiveDraft('');
      }
      return;
    }

    // 浏览器预览回退试写
    const sample =
      pov === '第一人称'
        ? `　　我把那只停在三点零七分的铜怀表扣回掌心，柜台外的海雾已经漫过了石阶。\n\n　　门铃没响，门却自己推开了半掌宽。来人站在檐下，雨衣下摆还在往青砖上滴水，却一开口就叫出了我父亲十年前用过的旧字号。\n\n　　“听说这儿能修走反了的钟。”他没摘帽檐，只把半张浸潮的潮汐表推过玻璃台面，“明天涨潮前，我要它重新走字。”`
        : `　　海雾漫过石阶时，柜台里的台灯微微闪了一下。修表匠把停在三点零七分的铜怀表翻过来，指腹蹭过表背那道早已磨浅的刻痕。\n\n　　门轴轻响了一声，没有碰动挂在门楣上的铜铃。来人停在灯影外，雨衣下摆滴着冷水，将半张发潮的潮汐表推到玻璃台面上。\n\n　　“听说这儿能修走反了的钟。”声音压得很低，像怕惊动街尾那座早就哑了的雾钟。`;

    await new Promise((r) => setTimeout(r, 260));
    const item: TrialVersion = {
      id: uid('trial'),
      pov,
      pace,
      tone: tone.trim(),
      text: sample,
      createdAt: new Date().toISOString(),
    };
    setVersions((prev) => [item, ...prev].slice(0, 5));
    setSelectedId(item.id);
    setBusy(false);
  };

  return (
    <div className="overlay-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ width: compareMode ? 880 : 720, maxWidth: '94vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="row" style={{ gap: 8 }}>
            <Sparkles size={15} style={{ color: 'var(--accent)' }} />
            <h3 className="modal-title">立项前试写一场戏（独立隔离，不产生正式作品）</h3>
          </div>
          <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack" style={{ gap: 14 }}>
          <div>
            <label className="field-label">故事想法或想试写的一场戏</label>
            <textarea
              className="textarea"
              rows={2}
              placeholder="例如：一座大雾笼罩的港口老城里，修表匠深夜接到陌生来客送来一块倒走的铜怀表…"
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
            />
          </div>

          <div className="grid-2">
            <div>
              <label className="field-label">叙事视角</label>
              <CustomSelect value={pov} onChange={setPov} options={POV_OPTIONS} />
            </div>
            <div>
              <label className="field-label">叙事节奏</label>
              <CustomSelect value={pace} onChange={setPace} options={PACE_OPTIONS} />
            </div>
          </div>

          <div className="row" style={{ gap: 8 }}>
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="语气与笔触微调（如：冷峻克制、多用短句、留白感强）"
              value={tone}
              onChange={(e) => setTone(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={!idea.trim() || busy}
              onClick={() => void handleGenerate()}
            >
              <Sparkles size={14} />
              {busy ? '试写中…' : '试写 400 字'}
            </button>
          </div>

          {liveDraft && (
            <div className="trial-prose-box">
              <div style={{ fontSize: 11.5, color: 'var(--accent)', marginBottom: 6 }}>
                正在流式试写…
              </div>
              {liveDraft}
            </div>
          )}

          {versions.length > 0 && (
            <div className="stack" style={{ gap: 10 }}>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>
                  {versions.map((v, i) => (
                    <button
                      key={v.id}
                      type="button"
                      className={`btn btn-sm ${activeVersion?.id === v.id ? 'btn-primary' : ''}`}
                      onClick={() => setSelectedId(v.id)}
                    >
                      版本 {versions.length - i} · {v.pov}
                    </button>
                  ))}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {versions.length >= 2 && (
                    <button
                      type="button"
                      className={`btn btn-sm ${compareMode ? 'btn-primary' : ''}`}
                      onClick={() => setCompareMode((v) => !v)}
                    >
                      <Columns2 size={12} />
                      {compareMode ? '单版查看' : '双版对比'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setVersions([]);
                      setSelectedId(null);
                      setCompareMode(false);
                    }}
                  >
                    <Trash2 size={12} />
                    清空
                  </button>
                </div>
              </div>

              {compareMode && versions.length >= 2 ? (
                <div className="trial-compare-grid">
                  {versions.slice(0, 2).map((v, idx) => (
                    <div key={v.id} className="trial-prose-box">
                      <div className="row-between" style={{ marginBottom: 8 }}>
                        <span className="badge badge-accent">
                          版本 {versions.length - idx} · {v.pov} · {v.pace}
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {countChineseAndWords(v.text)} 字
                        </span>
                      </div>
                      <div>{v.text}</div>
                    </div>
                  ))}
                </div>
              ) : (
                activeVersion && (
                  <div className="trial-prose-box">
                    <div className="row-between" style={{ marginBottom: 8 }}>
                      <span className="badge badge-accent">
                        {activeVersion.pov} · {activeVersion.pace}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {countChineseAndWords(activeVersion.text)} 字
                      </span>
                    </div>
                    <div>{activeVersion.text}</div>
                  </div>
                )
              )}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
          {activeVersion && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                onAdoptAndCreate({
                  idea: idea.trim(),
                  styleNotes: `叙事视角：${activeVersion.pov}；节奏：${activeVersion.pace}${activeVersion.tone ? `；笔触定调：${activeVersion.tone}` : ''}。`,
                });
                onClose();
              }}
            >
              <Check size={14} />
              采用此手感并新建作品
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
