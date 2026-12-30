import { useEffect, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  BookOpen,
  Check,
  ChevronLeft,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileCode2,
  GitFork,
  Globe,
  Info,
  Lock,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import {
  DetectedLocalCli,
  LlmProtocol,
  ModelConfig,
  ModelRouting,
  SkillStage,
  UiLocale,
} from '../types/novel';
import { mockFetchModelList, mockTestModelConnection } from '../services/mockApi';
import { backendClient, extractBackendError, isTauriRuntime } from '../services/client';
import { scanSkillSafety } from '../utils/styleSample';
import {
  formatContextWindowBadge,
  formatContextWindowTooltip,
} from '../utils/contextWindow';
import { formatShortDate, uid } from '../utils/format';
import { CustomSelect } from './CustomSelect';
import { PromptTemplatesPanel } from './PromptTemplatesPanel';
import { useT } from '../i18n';

const STAGE_LABELS: Record<SkillStage, string> = {
  planning: '规划/蓝图',
  drafting: '正文起草',
  review: 'AI 审稿',
  revision: '修稿润色',
};

const PROTOCOL_LABELS: Record<LlmProtocol, string> = {
  'openai-compatible': 'OpenAI 兼容',
  'openai-responses': 'OpenAI Responses',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  ollama: 'Ollama',
  'local-cli': '本地 CLI',
};

const PRESET_MAP: Record<
  ModelConfig['providerPreset'],
  { label: string; protocol: LlmProtocol; baseUrl: string; defaultModel: string; window: number; local: boolean }
> = {
  deepseek: { label: 'DeepSeek', protocol: 'openai-compatible', baseUrl: 'https://api.deepseek.com', defaultModel: 'deepseek-chat', window: 64000, local: false },
  mimo: { label: '小米 MiMo', protocol: 'openai-compatible', baseUrl: 'https://api.xiaomimimo.com/v1', defaultModel: 'mimo-v2.6-flash', window: 256000, local: false },
  siliconflow: { label: 'SiliconFlow', protocol: 'openai-compatible', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'Qwen/Qwen3-32B', window: 64000, local: false },
  bigmodel: { label: '智谱 BigModel', protocol: 'openai-compatible', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4.5', window: 128000, local: false },
  openai: { label: 'OpenAI', protocol: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4.1-mini', window: 128000, local: false },
  xai: { label: 'xAI (Grok)', protocol: 'openai-compatible', baseUrl: 'https://api.x.ai/v1', defaultModel: 'grok-3-mini', window: 131072, local: false },
  gemini: { label: 'Google Gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', defaultModel: 'gemini-2.5-flash', window: 1000000, local: false },
  'opencode-go': { label: 'OpenCode Go (API)', protocol: 'openai-compatible', baseUrl: 'https://opencode.ai/inference/go/openai/v1', defaultModel: 'deepseek-v3', window: 64000, local: false },
  'antigravity-cli': { label: 'Antigravity CLI (agy)', protocol: 'local-cli', baseUrl: 'agy', defaultModel: 'gemini-4-neon-medium', window: 1000000, local: true },
  'opencode-cli': { label: 'OpenCode CLI（本机）', protocol: 'local-cli', baseUrl: 'opencode', defaultModel: 'opencode-go/deepseek-v4.1-flash', window: 128000, local: true },
  'mimocode-cli': { label: 'MiMoCode CLI（本机）', protocol: 'local-cli', baseUrl: 'mimo', defaultModel: 'xiaomi/mimo-v2.6-flash', window: 256000, local: true },
  'claude-cli': { label: 'Claude Code CLI（本机）', protocol: 'local-cli', baseUrl: 'claude', defaultModel: 'sonnet', window: 200000, local: true },
  'codex-cli': { label: 'Codex CLI（本机）', protocol: 'local-cli', baseUrl: 'codex', defaultModel: 'gpt-5-codex', window: 128000, local: true },
  'gemini-cli': { label: 'Gemini CLI（本机）', protocol: 'local-cli', baseUrl: 'gemini', defaultModel: 'gemini-2.5-flash', window: 1000000, local: true },
  'custom-cli': { label: '自定义本地 CLI', protocol: 'local-cli', baseUrl: '', defaultModel: '', window: 64000, local: true },
  ollama: { label: 'Ollama (本地)', protocol: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen3:14b', window: 16384, local: true },
  lmstudio: { label: 'LM Studio (本地)', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', defaultModel: 'local-model', window: 16384, local: true },
  custom: { label: '自定义 (HTTP API)', protocol: 'openai-compatible', baseUrl: 'https://example.com/v1', defaultModel: 'custom-model', window: 32768, local: false },
};

const ROUTING_LABELS: Array<{ key: keyof ModelRouting; label: string; desc: string }> = [
  { key: 'planning', label: '规划 / 蓝图检查', desc: '架构、蓝图、视角越界检查' },
  { key: 'drafting', label: '正文起草', desc: '单章流式起草与批量创作' },
  { key: 'review', label: 'AI 审稿', desc: '审稿意见与自动复查' },
  { key: 'revision', label: '修稿润色', desc: '段落补丁与批注统一修改' },
  { key: 'postFinalize', label: '定稿后处理', desc: '摘要与人物状态派生' },
  { key: 'embedding', label: '向量检索（可选）', desc: '未配时走本地全文检索' },
  { key: 'rerank', label: '重排模型（可选）', desc: '多路召回后精排' },
];

export function SettingsModal() {
  const {
    books,
    activeBookId,
    settings,
    nativeAppInfo,
    settingsOpen,
    settingsTab,
    setSettingsOpen,
    updateSettings,
    updateAppLock,
    lockApp,
    updateWebDav,
    testWebDavConnection,
    backupToWebDav,
    buildLocalArchiveJson,
    importLocalArchiveJson,
    restorePortableArchiveZip,
    upsertModel,
    deleteModel,
    setDefaultModel,
    upsertSkill,
    deleteSkill,
    resetDemoData,
    openConfirm,
    pushToast,
  } = useAppStore();
  const { t, tErr } = useT();
  const isDesktop = isTauriRuntime();

  const tab = settingsTab;
  const setTab = (next: typeof settingsTab) => setSettingsOpen(true, next);
  const activeBook = books.find((b) => b.id === activeBookId) ?? null;
  const [testingId, setTestingId] = useState<string | null>(null);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [testingDav, setTestingDav] = useState(false);
  const [backingUpDav, setBackingUpDav] = useState(false);
  const [newPasscode, setNewPasscode] = useState('');
  const [newPassHint, setNewPassHint] = useState(settings.appLock.hint);
  const [webdavPasswordInput, setWebdavPasswordInput] = useState('');
  const [hasWebDavPwd, setHasWebDavPwd] = useState(false);
  const [hasModelKeys, setHasModelKeys] = useState<Record<string, boolean>>({});
  const [editingKeyModelId, setEditingKeyModelId] = useState<string | null>(null);
  const [editingKeyValue, setEditingKeyValue] = useState('');
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [editingModelCode, setEditingModelCode] = useState('');
  const [editingFetchedModels, setEditingFetchedModels] = useState<string[]>([]);
  const [fetchingEditModels, setFetchingEditModels] = useState(false);
  const [detectedClis, setDetectedClis] = useState<DetectedLocalCli[]>([]);
  const [scanningClis, setScanningClis] = useState(false);
  const archiveInputRef = useRef<HTMLInputElement>(null);

  const [preset, setPreset] = useState<ModelConfig['providerPreset']>('siliconflow');
  const [newModelName, setNewModelName] = useState('');
  const [newBaseUrl, setNewBaseUrl] = useState(PRESET_MAP.siliconflow.baseUrl);
  const [newModelCode, setNewModelCode] = useState(PRESET_MAP.siliconflow.defaultModel);
  const [newApiKey, setNewApiKey] = useState('');
  const [newWindow, setNewWindow] = useState(PRESET_MAP.siliconflow.window);

  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillDesc, setNewSkillDesc] = useState('');
  const [newSkillContent, setNewSkillContent] = useState('');
  const [skillPreviewBlocked, setSkillPreviewBlocked] = useState<string[] | null>(null);

  const openExternal = async (url: string) => {
    try {
      if (isDesktop) {
        await openUrl(url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushToast(`已复制${label}`, 'success');
    } catch {
      pushToast('复制失败，请手动选中复制', 'warn');
    }
  };

  useEffect(() => {
    setNewPassHint(settings.appLock.hint);
  }, [settings.appLock.hint, settingsOpen]);

  useEffect(() => {
    if (!settingsOpen || !isDesktop) return;
    void backendClient.hasSecret('webdav:password').then(setHasWebDavPwd).catch(() => {});
    const entries = settings.models.filter((m) => !m.isLocal);
    void Promise.all(
      entries.map(async (m) => [m.id, await backendClient.hasSecret(`llm:${m.id}`).catch(() => false)] as const),
    ).then((pairs) => {
      const next: Record<string, boolean> = {};
      for (const [id, ok] of pairs) next[id] = ok;
      setHasModelKeys(next);
    });
  }, [settingsOpen, isDesktop, settings.models]);

  const scanLocalClis = async () => {
    if (!isDesktop) return;
    setScanningClis(true);
    try {
      const list = await backendClient.discoverLocalClis();
      setDetectedClis(
        list.map((c) => ({
          ...c,
          preset: (c.preset in PRESET_MAP ? c.preset : 'custom-cli') as ModelConfig['providerPreset'],
        })),
      );
    } catch {
      setDetectedClis([]);
    } finally {
      setScanningClis(false);
    }
  };

  useEffect(() => {
    if (settingsOpen && tab === 'models' && isDesktop) {
      void scanLocalClis();
    }
  }, [settingsOpen, tab, isDesktop]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const el = document.activeElement as HTMLElement | null;
      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.isContentEditable)
      ) {
        return;
      }
      if (useAppStore.getState().commandOpen || useAppStore.getState().confirmDialog) return;
      setSettingsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen, setSettingsOpen]);

  if (!settingsOpen) return null;

  const SECTION_META: Record<
    typeof settingsTab,
    { title: string; desc: string }
  > = {
    models: {
      title: t('tabModels'),
      desc: '管理云端与本地 AI 模型连接，API 密钥仅加密保存在本机。',
    },
    routing: {
      title: t('tabRouting'),
      desc: '为构思、起草、审稿与润色分别指派最合适的模型。',
    },
    prompts: {
      title: t('tabPrompts'),
      desc: '按需定制各环节提示词，让 AI 更贴合你的文风与叙事节奏。',
    },
    skills: {
      title: t('tabSkills'),
      desc: '启用纯文本写作规范与风格手册，在指定阶段自动生效。',
    },
    proxy: {
      title: t('tabProxy'),
      desc: '按需配置网络代理；本机与局域网模型会自动直连。',
    },
    backup: {
      title: t('tabBackup'),
      desc: '管理本地应用锁、WebDAV 云备份以及作品归档的导入导出。',
    },
    appearance: {
      title: t('tabAppearance'),
      desc: '自定义界面语言、宣纸 / 松墨主题、正文字号与创作偏好。',
    },
    about: {
      title: t('tabAbout'),
      desc: '了解砚台的设计理念、版本信息与开源社区。',
    },
  };

  return (
    <div className="settings-page">
      <aside className="settings-nav" aria-label={t('settings')}>
        <div className="settings-nav-header">
          <button
            type="button"
            className="btn btn-ghost btn-sm settings-back-btn"
            onClick={() => setSettingsOpen(false)}
          >
            <ChevronLeft size={15} />
            <span className="settings-back-label">
              {activeBook ? `返回《${activeBook.title}》` : '返回书房'}
            </span>
          </button>
          <div className="settings-nav-heading">
            <h2 className="settings-nav-title">{t('settings')}</h2>
            <span className="settings-nav-shortcut">⌘,</span>
          </div>
        </div>

        <div className="settings-nav-scroll">
          <div className="rail-section-label">AI 与模型</div>
          <button
            type="button"
            className={`rail-item ${tab === 'models' ? 'active' : ''}`}
            onClick={() => setTab('models')}
          >
            <span className="rail-item-left">
              <Cpu size={15} />
              <span>{t('tabModels')}</span>
            </span>
            <span className="rail-count">{settings.models.length}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'routing' ? 'active' : ''}`}
            onClick={() => setTab('routing')}
          >
            <span className="rail-item-left">
              <GitFork size={15} />
              <span>{t('tabRouting')}</span>
            </span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'prompts' ? 'active' : ''}`}
            onClick={() => setTab('prompts')}
          >
            <span className="rail-item-left">
              <FileCode2 size={15} />
              <span>{t('tabPrompts')}</span>
            </span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'skills' ? 'active' : ''}`}
            onClick={() => setTab('skills')}
          >
            <span className="rail-item-left">
              <Sparkles size={15} />
              <span>{t('tabSkills')}</span>
            </span>
            <span className="rail-count">{settings.skills.length}</span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'proxy' ? 'active' : ''}`}
            onClick={() => setTab('proxy')}
          >
            <span className="rail-item-left">
              <Globe size={15} />
              <span>{t('tabProxy')}</span>
            </span>
          </button>

          <div className="rail-section-label" style={{ marginTop: 12 }}>
            安全与数据
          </div>
          <button
            type="button"
            className={`rail-item ${tab === 'backup' ? 'active' : ''}`}
            onClick={() => setTab('backup')}
          >
            <span className="rail-item-left">
              <ShieldCheck size={15} />
              <span>{t('tabBackup')}</span>
            </span>
          </button>

          <div className="rail-section-label" style={{ marginTop: 12 }}>
            外观与偏好
          </div>
          <button
            type="button"
            className={`rail-item ${tab === 'appearance' ? 'active' : ''}`}
            onClick={() => setTab('appearance')}
          >
            <span className="rail-item-left">
              <Palette size={15} />
              <span>{t('tabAppearance')}</span>
            </span>
          </button>
          <button
            type="button"
            className={`rail-item ${tab === 'about' ? 'active' : ''}`}
            onClick={() => setTab('about')}
          >
            <span className="rail-item-left">
              <Info size={15} />
              <span>{t('tabAbout')}</span>
            </span>
          </button>
        </div>

        {isDesktop && nativeAppInfo && (
          <div className="settings-nav-footer">
            <span>
              {t('brandName')} v{nativeAppInfo.version}
            </span>
            <span>
              {nativeAppInfo.platform} / {nativeAppInfo.arch}
            </span>
          </div>
        )}
      </aside>

      <main className="settings-content">
        <div className={`settings-content-inner ${tab === 'prompts' ? 'wide' : ''}`}>
          <div className="settings-page-header">
            <div>
              <h2 className="page-title">{SECTION_META[tab].title}</h2>
              <p className="page-sub">{SECTION_META[tab].desc}</p>
            </div>
          </div>

          <div className="stack" style={{ gap: 16 }}>
          {tab === 'backup' && (
            <>
              <div className="card stack" style={{ padding: 14, gap: 10 }}>
                <div className="row-between">
                  <div className="row" style={{ gap: 8 }}>
                    <Lock size={15} style={{ color: 'var(--accent)' }} />
                    <strong style={{ fontSize: 13 }}>本地应用锁（无账号安全门）</strong>
                  </div>
                  <div className="row">
                    <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={settings.appLock.enabled}
                        onChange={async (e) => {
                          const nextEnabled = e.target.checked;
                          if (isDesktop) {
                            try {
                              const status = await backendClient.updateLock({
                                enabled: nextEnabled,
                                newPasscode: newPasscode || undefined,
                                hint: newPassHint.trim(),
                              });
                              if (status) {
                                updateAppLock({ enabled: status.enabled, hint: status.hint, passcode: '' });
                                setNewPasscode('');
                              }
                            } catch (err) {
                              const { code } = extractBackendError(err);
                              pushToast(tErr(code), 'warn');
                            }
                            return;
                          }
                          updateAppLock({ enabled: nextEnabled });
                        }}
                      />
                      启动时锁定
                    </label>
                    {settings.appLock.enabled && (
                      <button type="button" className="btn btn-sm" onClick={lockApp}>
                        立即锁定
                      </button>
                    )}
                  </div>
                </div>
                <div className="grid-2">
                  <div>
                    <label className="field-label">新锁定密码（留空保持当前）</label>
                    <input
                      className="input"
                      type="password"
                      placeholder="输入新密码…"
                      value={newPasscode}
                      onChange={(e) => setNewPasscode(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">密码提示（可选）</label>
                    <input
                      className="input"
                      value={newPassHint}
                      onChange={(e) => setNewPassHint(e.target.value)}
                    />
                  </div>
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={async () => {
                      if (isDesktop) {
                        try {
                          const status = await backendClient.updateLock({
                            enabled: settings.appLock.enabled || Boolean(newPasscode),
                            newPasscode: newPasscode || undefined,
                            hint: newPassHint.trim(),
                          });
                          if (status) {
                            updateAppLock({ enabled: status.enabled, hint: status.hint, passcode: '' });
                          }
                          setNewPasscode('');
                          pushToast('锁定密码已加密保存', 'success');
                        } catch (err) {
                          const { code } = extractBackendError(err);
                          pushToast(tErr(code), 'warn');
                        }
                        return;
                      }
                      updateAppLock({
                        ...(newPasscode ? { passcode: newPasscode } : {}),
                        hint: newPassHint.trim(),
                      });
                      setNewPasscode('');
                      pushToast('已更新锁定密码设置（Mock）', 'success');
                    }}
                  >
                    保存密码设置
                  </button>
                </div>
              </div>

              <div className="card stack" style={{ padding: 14, gap: 10 }}>
                <strong style={{ fontSize: 13 }}>本地数据导出与恢复（便携归档 .ainovel / .ainovel.json）</strong>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  单一本地源存储全部作品；恢复时强制校验 SHA-256 并总是另存为新副本，不会覆盖现有书稿。
                </div>
                {isDesktop && nativeAppInfo && (
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--text-muted)',
                      fontFamily: 'var(--font-mono)',
                      wordBreak: 'break-all',
                    }}
                  >
                    数据目录：{nativeAppInfo.dataDir}
                  </div>
                )}
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const raw = buildLocalArchiveJson();
                      const blob = new Blob([raw], { type: 'application/json;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `inkwell-library-backup.ainovel.json`;
                      a.click();
                      URL.revokeObjectURL(url);
                      pushToast(`已导出全书房 ${books.length} 部作品归档`, 'success');
                    }}
                  >
                    <Download size={13} />
                    导出全书房 JSON（{books.length} 部）
                  </button>
                  <input
                    ref={archiveInputRef}
                    type="file"
                    accept=".ainovel,.json"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.name.toLowerCase().endsWith('.ainovel')) {
                        const buf = new Uint8Array(await file.arrayBuffer());
                        await restorePortableArchiveZip(Array.from(buf));
                      } else {
                        const text = await file.text();
                        const res = importLocalArchiveJson(text);
                        if (!res.ok) pushToast(res.message, 'warn');
                      }
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => archiveInputRef.current?.click()}
                  >
                    <Upload size={13} />
                    导入 .ainovel / JSON 归档
                  </button>
                </div>
              </div>

              <div className="card stack" style={{ padding: 14, gap: 10, background: 'var(--bg-elevated)' }}>
                <div className="row-between">
                  <div className="row" style={{ gap: 8 }}>
                    <Cloud size={15} style={{ color: 'var(--accent)' }} />
                    <strong style={{ fontSize: 13 }}>WebDAV 文件级备份（可选）</strong>
                  </div>
                  <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={settings.webdav.enabled}
                      onChange={(e) => updateWebDav({ enabled: e.target.checked })}
                    />
                    启用
                  </label>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  仅通过 PUT / GET / PROPFIND 上传下载打包归档，不维护远端业务数据库。
                </div>
                <div className="grid-2">
                  <div>
                    <label className="field-label">WebDAV 地址</label>
                    <input
                      className="input"
                      placeholder="https://dav.example.com/dav"
                      value={settings.webdav.url}
                      onChange={(e) => updateWebDav({ url: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="field-label">备份目录</label>
                    <input
                      className="input"
                      placeholder="/inkwell-backups"
                      value={settings.webdav.remoteDir}
                      onChange={(e) => updateWebDav({ remoteDir: e.target.value })}
                    />
                  </div>
                </div>
                <div className="grid-2">
                  <div>
                    <label className="field-label">账号</label>
                    <input
                      className="input"
                      value={settings.webdav.username}
                      onChange={(e) => updateWebDav({ username: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="field-label">
                      密码 / 应用专用密码
                      {isDesktop && (
                        <span style={{ marginLeft: 6, color: hasWebDavPwd ? 'var(--sage)' : 'var(--text-muted)' }}>
                          ({hasWebDavPwd ? '已加密保存' : '未配置'})
                        </span>
                      )}
                    </label>
                    {isDesktop ? (
                      <div className="row">
                        <input
                          className="input"
                          type="password"
                          placeholder={hasWebDavPwd ? '已本地加密保存，输入可覆盖' : '输入密码后点击保存'}
                          value={webdavPasswordInput}
                          onChange={(e) => setWebdavPasswordInput(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!webdavPasswordInput}
                          onClick={async () => {
                            try {
                              await backendClient.setSecret('webdav:password', webdavPasswordInput);
                              setHasWebDavPwd(true);
                              setWebdavPasswordInput('');
                              pushToast('WebDAV 密码已本地加密保存', 'success');
                            } catch (err) {
                              const { code } = extractBackendError(err);
                              pushToast(tErr(code), 'warn');
                            }
                          }}
                        >
                          保存
                        </button>
                      </div>
                    ) : (
                      <input
                        className="input"
                        type="password"
                        value={settings.webdav.passwordMasked}
                        onChange={(e) => updateWebDav({ passwordMasked: e.target.value })}
                      />
                    )}
                  </div>
                </div>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={testingDav}
                    onClick={async () => {
                      setTestingDav(true);
                      const res = await testWebDavConnection();
                      setTestingDav(false);
                      pushToast(res.message, res.ok ? 'success' : 'warn');
                    }}
                  >
                    <RefreshCw size={12} />
                    {testingDav ? '检测中…' : '测试连接'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={backingUpDav}
                    onClick={async () => {
                      setBackingUpDav(true);
                      const res = await backupToWebDav();
                      setBackingUpDav(false);
                      if (!res.ok) pushToast(res.message, 'warn');
                    }}
                  >
                    <Cloud size={12} />
                    {backingUpDav ? '备份中…' : '立即备份归档到 WebDAV'}
                  </button>
                </div>
                {settings.webdav.lastMessage && (
                  <div
                    style={{
                      fontSize: 11,
                      color: settings.webdav.lastStatus === 'ok' ? 'var(--sage)' : 'var(--vermilion)',
                    }}
                  >
                    {settings.webdav.lastMessage}
                    {settings.webdav.lastBackupAt && `（${formatShortDate(settings.webdav.lastBackupAt)}）`}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'models' && (
            <>
              {!isDesktop && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  当前为浏览器预览模式，配置仅作演示；桌面端将自动启用本地加密存储与真实请求。
                </div>
              )}

              {settings.models.length === 0 && (
                <div className="empty-state card" style={{ padding: 14, fontSize: 12 }}>
                  暂未配置模型，请在下方选择服务商预设并添加。
                </div>
              )}

              {settings.models.map((m) => {
                const isEnabled = m.enabled !== false;
                return (
                <div
                  key={m.id}
                  className={`card stack ${isEnabled ? '' : 'model-card-disabled'}`}
                  style={{ padding: 12, gap: 6 }}
                >
                  <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 13 }}>{m.name}</strong>
                      <span className="badge badge-neutral">
                        {PROTOCOL_LABELS[m.protocol] ?? m.protocol}
                      </span>
                      <span
                        className="badge badge-neutral"
                        title={formatContextWindowTooltip(m)}
                      >
                        {formatContextWindowBadge(m)}
                      </span>
                      {m.isLocal ? (
                        <span className="badge badge-sage">本地</span>
                      ) : (
                        isDesktop && (
                          <span className={`badge ${hasModelKeys[m.id] ? 'badge-sage' : 'badge-neutral'}`}>
                            {hasModelKeys[m.id] ? '已加密保存' : '未配 Key'}
                          </span>
                        )
                      )}
                      {!isEnabled && <span className="badge badge-neutral">已禁用</span>}
                      {isEnabled && settings.defaultModelId === m.id && (
                        <span className="badge badge-accent">默认</span>
                      )}
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isEnabled}
                        aria-label={isEnabled ? `禁用 ${m.name}` : `启用 ${m.name}`}
                        title={isEnabled ? '点击禁用此模型（不会出现在 AI 助手与路由选项中）' : '点击启用此模型'}
                        className={`ink-switch ${isEnabled ? 'is-on' : ''}`}
                        onClick={() => {
                          const nextEnabled = !isEnabled;
                          upsertModel({ ...m, enabled: nextEnabled });
                          pushToast(
                            nextEnabled ? `已启用「${m.name}」` : `已禁用「${m.name}」`,
                            'info',
                          );
                        }}
                      >
                        <span className="ink-switch-thumb" />
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          if (editingModelId === m.id) {
                            setEditingModelId(null);
                            setEditingFetchedModels([]);
                          } else {
                            setEditingModelId(m.id);
                            setEditingModelCode(m.modelName);
                            setEditingFetchedModels([]);
                          }
                        }}
                      >
                        改模型
                      </button>
                      {isDesktop && !m.isLocal && (
                        <button
                          className="btn btn-sm"
                          onClick={() => {
                            setEditingKeyModelId(editingKeyModelId === m.id ? null : m.id);
                            setEditingKeyValue('');
                          }}
                        >
                          {hasModelKeys[m.id] ? '更新 Key' : '配置 Key'}
                        </button>
                      )}
                      <button
                        className="btn btn-sm"
                        disabled={testingId === m.id}
                        onClick={async () => {
                          setTestingId(m.id);
                          if (isDesktop) {
                            try {
                              const res = await backendClient.testLlmConnection(
                                {
                                  id: m.id,
                                  name: m.name,
                                  protocol: m.protocol,
                                  baseUrl: m.baseUrl,
                                  modelName: m.modelName,
                                  contextWindow: m.contextWindow,
                                  isLocal: m.isLocal,
                                },
                                settings.proxy,
                              );
                              // 测速同时静默探测本机/服务商实际运行窗口（不覆盖作者手填值）
                              const probed =
                                m.contextWindowSource !== 'manual'
                                  ? await backendClient
                                      .probeContextWindow(
                                        {
                                          id: m.id,
                                          name: m.name,
                                          protocol: m.protocol,
                                          baseUrl: m.baseUrl,
                                          modelName: m.modelName,
                                          contextWindow: m.contextWindow,
                                          isLocal: m.isLocal,
                                        },
                                        settings.proxy,
                                      )
                                      .catch(() => null)
                                  : null;
                              const message = res
                                ? /\bms\b/i.test(res.message)
                                  ? res.message
                                  : `${res.message} · ${res.latencyMs}ms`
                                : '测速无响应';
                              upsertModel({
                                ...m,
                                ...(probed
                                  ? {
                                      contextWindow: probed.contextWindow,
                                      contextWindowSource: probed.source,
                                    }
                                  : {}),
                                lastCheckStatus: res?.ok ? 'ok' : 'error',
                                lastCheckMessage: message,
                              });
                              pushToast(message, res?.ok ? 'success' : 'warn');
                            } catch (err) {
                              const { code, detail } = extractBackendError(err);
                              const message = detail ? `${tErr(code)}：${detail}` : tErr(code);
                              upsertModel({ ...m, lastCheckStatus: 'error', lastCheckMessage: message });
                              pushToast(message, 'warn');
                            } finally {
                              setTestingId(null);
                            }
                            return;
                          }
                          const res = await mockTestModelConnection(m);
                          upsertModel({ ...m, lastCheckStatus: res.ok ? 'ok' : 'error', lastCheckMessage: res.message });
                          setTestingId(null);
                          pushToast(res.message, res.ok ? 'success' : 'warn');
                        }}
                      >
                        {testingId === m.id ? '检测中…' : '测速'}
                      </button>
                      {isEnabled && settings.defaultModelId !== m.id && (
                        <button className="btn btn-sm" onClick={() => setDefaultModel(m.id)}>设为默认</button>
                      )}
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => {
                          if (isDesktop && !m.isLocal) {
                            void backendClient.deleteSecret(`llm:${m.id}`).catch(() => {});
                          }
                          deleteModel(m.id);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  {editingModelId === m.id && (
                    <div className="stack" style={{ gap: 6, marginTop: 4 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <input
                          className="input"
                          style={{ flex: 1, minWidth: 0 }}
                          placeholder="输入模型标识（如 opencode-go/mimo-v2.6-flash）"
                          value={editingModelCode}
                          onChange={(e) => setEditingModelCode(e.target.value)}
                        />
                        {isDesktop && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={fetchingEditModels}
                            onClick={async () => {
                              setFetchingEditModels(true);
                              try {
                                const list = await backendClient.fetchLlmModels(
                                  {
                                    id: m.id,
                                    name: m.name,
                                    protocol: m.protocol,
                                    baseUrl: m.baseUrl,
                                    modelName: editingModelCode.trim() || m.modelName,
                                    contextWindow: m.contextWindow,
                                    isLocal: m.isLocal,
                                  },
                                  settings.proxy,
                                );
                                if (list && list.length > 0) {
                                  setEditingFetchedModels(list);
                                  pushToast(`已拉取 ${list.length} 个可用模型`, 'success');
                                } else {
                                  pushToast('未返回可选模型列表，请手动输入模型名', 'info');
                                }
                              } catch (err) {
                                const { code, detail } = extractBackendError(err);
                                pushToast(detail ? `${tErr(code)}：${detail}` : tErr(code), 'warn');
                              } finally {
                                setFetchingEditModels(false);
                              }
                            }}
                          >
                            <RefreshCw size={12} />
                            {fetchingEditModels ? '拉取中…' : '拉取'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={!editingModelCode.trim()}
                          onClick={() => {
                            upsertModel({
                              ...m,
                              modelName: editingModelCode.trim(),
                              lastCheckStatus: undefined,
                              lastCheckMessage: undefined,
                            });
                            setEditingModelId(null);
                            setEditingFetchedModels([]);
                            pushToast(`已更新「${m.name}」的模型标识`, 'success');
                          }}
                        >
                          保存
                        </button>
                      </div>
                      {editingFetchedModels.length > 0 && (
                        <CustomSelect
                          value={editingFetchedModels.includes(editingModelCode) ? editingModelCode : ''}
                          placeholder="从拉取结果快速点选…"
                          onChange={(val) => setEditingModelCode(val)}
                          options={editingFetchedModels.map((id) => ({ value: id, label: id }))}
                          ariaLabel="选择拉取到的模型"
                        />
                      )}
                    </div>
                  )}
                  {isDesktop && editingKeyModelId === m.id && (
                    <div className="row" style={{ marginTop: 4 }}>
                      <input
                        className="input"
                        type="password"
                        placeholder="输入 API Key（本地加密保存）"
                        value={editingKeyValue}
                        onChange={(e) => setEditingKeyValue(e.target.value)}
                      />
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={!editingKeyValue.trim()}
                        onClick={async () => {
                          try {
                            await backendClient.setSecret(`llm:${m.id}`, editingKeyValue.trim());
                            setHasModelKeys((prev) => ({ ...prev, [m.id]: true }));
                            setEditingKeyModelId(null);
                            setEditingKeyValue('');
                            pushToast('API Key 已本地加密保存', 'success');
                          } catch (err) {
                            const { code } = extractBackendError(err);
                            pushToast(tErr(code), 'warn');
                          }
                        }}
                      >
                        保存 Key
                      </button>
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {m.modelName} · {m.baseUrl}
                  </div>
                  {m.lastCheckMessage && (
                    <div style={{ fontSize: 11, color: m.lastCheckStatus === 'ok' ? 'var(--sage)' : 'var(--vermilion)' }}>
                      <Check size={11} style={{ verticalAlign: -1, marginRight: 3 }} />
                      {m.lastCheckMessage}
                    </div>
                  )}
                </div>
                );
              })}

              <div className="card stack" style={{ padding: 14, background: 'var(--bg-elevated)' }}>
                <strong style={{ fontSize: 13 }}>添加模型预设</strong>
                <div className="grid-2">
                  <CustomSelect
                    value={preset}
                    onChange={(v) => {
                      const k = v as ModelConfig['providerPreset'];
                      setPreset(k);
                      const matchedCli = detectedClis.find((c) => c.preset === k);
                      setNewBaseUrl(matchedCli ? matchedCli.binaryPath : PRESET_MAP[k].baseUrl);
                      setNewModelCode(PRESET_MAP[k].defaultModel);
                      setNewWindow(PRESET_MAP[k].window);
                      setFetchedModels([]);
                    }}
                    options={Object.entries(PRESET_MAP).map(([k, v]) => ({
                      value: k,
                      label: v.label,
                    }))}
                  />
                  <input className="input" placeholder="显示名称" value={newModelName} onChange={(e) => setNewModelName(e.target.value)} />
                </div>
                <div className="grid-2">
                  <input
                    className="input"
                    placeholder={
                      PRESET_MAP[preset].protocol === 'local-cli'
                        ? 'CLI 命令或可执行路径（如 opencode / mimo）'
                        : 'Base URL'
                    }
                    value={newBaseUrl}
                    onChange={(e) => setNewBaseUrl(e.target.value)}
                  />
                  <div className="row">
                    <input
                      className="input"
                      placeholder={
                        PRESET_MAP[preset].protocol === 'local-cli'
                          ? '模型标识（点拉取或留空跟随默认）'
                          : '模型 ID'
                      }
                      value={newModelCode}
                      onChange={(e) => setNewModelCode(e.target.value)}
                    />
                    <button
                      className="btn btn-sm"
                      onClick={async () => {
                        if (isDesktop) {
                          const info = PRESET_MAP[preset];
                          try {
                            const tempId = '__draft_fetch__';
                            if (!info.local && newApiKey.trim()) {
                              await backendClient.setSecret(`llm:${tempId}`, newApiKey.trim());
                            }
                            const list = await backendClient.fetchLlmModels(
                              {
                                id: tempId,
                                name: newModelName || info.label,
                                protocol: info.protocol,
                                baseUrl: newBaseUrl.trim(),
                                modelName: newModelCode.trim(),
                                contextWindow: newWindow,
                                isLocal: info.local,
                              },
                              settings.proxy,
                            );
                            if (list && list.length) {
                              setFetchedModels(list);
                              setNewModelCode(list[0]);
                              pushToast(`已拉取 ${list.length} 个模型`, 'success');
                              const probed = await backendClient
                                .probeContextWindow(
                                  {
                                    id: tempId,
                                    name: newModelName || info.label,
                                    protocol: info.protocol,
                                    baseUrl: newBaseUrl.trim(),
                                    modelName: list[0],
                                    contextWindow: newWindow,
                                    isLocal: info.local,
                                  },
                                  settings.proxy,
                                )
                                .catch(() => null);
                              if (probed?.contextWindow) {
                                setNewWindow(probed.contextWindow);
                              }
                            }
                          } catch (err) {
                            const { code, detail } = extractBackendError(err);
                            pushToast(detail ? `${tErr(code)}：${detail}` : tErr(code), 'warn');
                          }
                          return;
                        }
                        const list = await mockFetchModelList(preset);
                        setFetchedModels(list);
                        if (list[0]) setNewModelCode(list[0]);
                      }}
                    >
                      <RefreshCw size={12} />
                      拉取
                    </button>
                  </div>
                </div>
                {fetchedModels.length > 0 && (
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    {fetchedModels.map((code) => (
                      <button
                        key={code}
                        className={`btn btn-sm ${newModelCode === code ? 'btn-primary' : ''}`}
                        onClick={() => setNewModelCode(code)}
                      >
                        {code}
                      </button>
                    ))}
                  </div>
                )}
                {PRESET_MAP[preset].protocol === 'local-cli' ? (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    本地 CLI 直接复用本机命令行已登录凭据，无需填写 API Key；调用时会在独立空目录执行，不触碰你的项目文件。
                  </div>
                ) : (
                  !PRESET_MAP[preset].local &&
                  isDesktop && (
                    <input
                      className="input"
                      type="password"
                      placeholder="API Key（可选，添加时直接本地加密保存）"
                      value={newApiKey}
                      onChange={(e) => setNewApiKey(e.target.value)}
                    />
                  )
                )}
                <div className="row">
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>上下文窗口：</span>
                  <input
                    className="input"
                    type="number"
                    style={{ width: 120 }}
                    value={newWindow}
                    onChange={(e) => setNewWindow(Number(e.target.value) || 32768)}
                  />
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ marginLeft: 'auto' }}
                    onClick={async () => {
                      const info = PRESET_MAP[preset];
                      const modelId = uid('model');
                      if (isDesktop && !info.local && newApiKey.trim()) {
                        try {
                          await backendClient.setSecret(`llm:${modelId}`, newApiKey.trim());
                          setHasModelKeys((prev) => ({ ...prev, [modelId]: true }));
                        } catch (err) {
                          const { code } = extractBackendError(err);
                          pushToast(tErr(code), 'warn');
                        }
                      }
                      upsertModel({
                        id: modelId,
                        name:
                          newModelName.trim() ||
                          (newModelCode.trim()
                            ? `${info.label} · ${newModelCode.trim()}`
                            : info.label),
                        providerPreset: preset,
                        protocol: info.protocol,
                        baseUrl: newBaseUrl.trim(),
                        modelName: newModelCode.trim(),
                        apiKeyMasked: info.local
                          ? '无需密钥'
                          : isDesktop && newApiKey.trim()
                            ? '已加密保存'
                            : '未配置',
                        contextWindow: newWindow,
                        contextWindowSource: 'manual',
                        isDefault: false,
                        isLocal: info.local,
                      });
                      setNewModelName('');
                      setNewApiKey('');
                      pushToast(
                        isDesktop ? '已添加模型预设' : '已添加模型预设（Mock）',
                        'success',
                      );
                    }}
                  >
                    <Plus size={13} />
                    添加模型
                  </button>
                </div>
              </div>

              {isDesktop && (
                <div className="card stack" style={{ padding: 14, gap: 10 }}>
                  <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div className="row" style={{ gap: 7 }}>
                      <Terminal size={14} style={{ color: 'var(--accent)' }} />
                      <strong style={{ fontSize: 13 }}>本机 AI CLI 工具（免配 API Key）</strong>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={scanningClis}
                      onClick={() => void scanLocalClis()}
                    >
                      <RefreshCw size={12} />
                      {scanningClis ? '扫描中…' : '重新扫描'}
                    </button>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    自动检测本机已安装的 Antigravity CLI（agy）、OpenCode CLI、MiMoCode CLI、Claude Code、Codex 与 Gemini CLI，直接复用本机命令行已登录额度。
                  </div>
                  {detectedClis.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {scanningClis
                        ? '正在扫描本机常用命令行目录…'
                        : '暂未检测到常用 AI CLI；也可在上方预设中选择「自定义本地 CLI」手动填写路径。'}
                    </div>
                  ) : (
                    <div className="stack" style={{ gap: 8 }}>
                      {detectedClis.map((cli) => (
                        <div
                          key={cli.id}
                          className="row-between"
                          style={{
                            padding: '10px 12px',
                            borderRadius: 8,
                            background: 'var(--bg-elevated)',
                            gap: 10,
                            flexWrap: 'wrap',
                          }}
                        >
                          <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: 13 }}>{cli.name}</strong>
                              {cli.version && (
                                <span className="badge badge-sage">{cli.version}</span>
                              )}
                            </div>
                            <span
                              style={{
                                fontSize: 11.5,
                                color: 'var(--text-muted)',
                                fontFamily: 'var(--font-mono)',
                                wordBreak: 'break-all',
                              }}
                            >
                              {cli.binaryPath}
                            </span>
                          </div>
                          <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={async () => {
                                setPreset(cli.preset);
                                setNewModelName(cli.name);
                                setNewBaseUrl(cli.binaryPath);
                                setNewModelCode(cli.defaultModel);
                                setNewWindow(PRESET_MAP[cli.preset].window);
                                setFetchedModels([]);
                                try {
                                  const list = await backendClient.fetchLlmModels(
                                    {
                                      id: '__cli_fetch__',
                                      name: cli.name,
                                      protocol: 'local-cli',
                                      baseUrl: cli.binaryPath,
                                      modelName: cli.defaultModel,
                                      contextWindow: PRESET_MAP[cli.preset].window,
                                      isLocal: true,
                                    },
                                    settings.proxy,
                                  );
                                  if (list && list.length > 0) {
                                    setFetchedModels(list);
                                    setNewModelCode(list[0]);
                                    pushToast(`已从 ${cli.name} 读取 ${list.length} 个可用模型，请在上方点选添加`, 'success');
                                  } else {
                                    pushToast(`已填入 ${cli.name}，请在上方确认并点击「添加模型」`, 'info');
                                  }
                                } catch (err) {
                                  const { code, detail } = extractBackendError(err);
                                  pushToast(detail ? `${tErr(code)}：${detail}` : tErr(code), 'warn');
                                }
                              }}
                            >
                              读取模型列表
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                upsertModel({
                                  id: uid('model'),
                                  name: cli.name,
                                  providerPreset: cli.preset,
                                  protocol: 'local-cli',
                                  baseUrl: cli.binaryPath,
                                  modelName: cli.defaultModel,
                                  apiKeyMasked: '无需密钥',
                                  contextWindow: PRESET_MAP[cli.preset].window,
                                  contextWindowSource: 'builtin',
                                  isDefault: settings.models.length === 0,
                                  isLocal: true,
                                });
                                pushToast(`已一键接入 ${cli.name}`, 'success');
                              }}
                            >
                              <Plus size={12} />
                              一键添加
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {tab === 'routing' && (
            <div className="stack" style={{ gap: 10 }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                按创作阶段指定不同模型；未指定的阶段自动回退到默认模型。向量/重排均为空时使用本地全文检索。
              </div>
              {ROUTING_LABELS.map((item) => (
                <div key={item.key} className="card row-between" style={{ padding: '10px 14px' }}>
                  <div>
                    <strong style={{ fontSize: 13 }}>{item.label}</strong>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{item.desc}</div>
                  </div>
                  <CustomSelect
                    style={{ width: 230 }}
                    value={settings.routing[item.key] ?? ''}
                    onChange={(v) =>
                      updateSettings({
                        routing: {
                          ...settings.routing,
                          [item.key]: v || undefined,
                        },
                      })
                    }
                    options={[
                      {
                        value: '',
                        label:
                          item.key === 'embedding' || item.key === 'rerank'
                            ? '不使用（纯本地全文）'
                            : '跟随默认模型',
                      },
                      ...settings.models
                        .filter((m) => m.enabled !== false)
                        .map((m) => ({
                          value: m.id,
                          label: `${m.name}（${m.modelName}）`,
                        })),
                    ]}
                  />
                </div>
              ))}
            </div>
          )}

          {tab === 'prompts' && <PromptTemplatesPanel />}

          {tab === 'skills' && (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                仅支持纯文本提示词规则（SKILL.md）；导入前自动扫描并拦截脚本、hook 与工具调用声明。
              </div>

              {settings.skills.map((sk) => (
                <div key={sk.id} className="card stack" style={{ padding: 14, gap: 8 }}>
                  <div className="row-between">
                    <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
                      <input type="checkbox" checked={sk.enabled} onChange={() => upsertSkill({ ...sk, enabled: !sk.enabled })} />
                      <strong style={{ fontSize: 13 }}>{sk.name}</strong>
                    </label>
                    <button className="btn btn-ghost btn-icon btn-sm" onClick={() => deleteSkill(sk.id)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{sk.description}</div>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    {(['planning', 'drafting', 'review', 'revision'] as SkillStage[]).map((st) => {
                      const active = sk.stages.includes(st);
                      return (
                        <button
                          key={st}
                          className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                          onClick={() => {
                            const nextStages = active ? sk.stages.filter((x) => x !== st) : [...sk.stages, st];
                            upsertSkill({ ...sk, stages: nextStages });
                          }}
                        >
                          {STAGE_LABELS[st]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              <div className="card stack" style={{ padding: 14, background: 'var(--bg-elevated)' }}>
                <strong style={{ fontSize: 13 }}>导入 / 新建纯文本 Skill（先预览安全审查）</strong>
                <input className="input" placeholder="规则名称" value={newSkillName} onChange={(e) => setNewSkillName(e.target.value)} />
                <input className="input" placeholder="简短说明" value={newSkillDesc} onChange={(e) => setNewSkillDesc(e.target.value)} />
                <textarea
                  className="textarea"
                  rows={3}
                  placeholder="粘贴 SKILL.md 提示词内容（可尝试填入 bash 或 hooks: 测试安全拦截）…"
                  value={newSkillContent}
                  onChange={(e) => {
                    setNewSkillContent(e.target.value);
                    setSkillPreviewBlocked(null);
                  }}
                />
                {skillPreviewBlocked && skillPreviewBlocked.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--vermilion)', background: 'var(--vermilion-soft)', padding: '8px 10px', borderRadius: 6 }}>
                    <ShieldAlert size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                    已拦截风险声明：{skillPreviewBlocked.join('、')}。仅纯文本提示词允许安装。
                  </div>
                )}
                <div className="row">
                  <button
                    className="btn btn-sm"
                    disabled={!newSkillContent.trim()}
                    onClick={async () => {
                      if (isDesktop) {
                        try {
                          await backendClient.scanSkillMarkdown(newSkillContent);
                          setSkillPreviewBlocked([]);
                          pushToast('安全审查通过：纯提示词内容', 'success');
                        } catch (err) {
                          const { code, detail } = extractBackendError(err);
                          const reasons = detail ? detail.split(',').map((s) => s.trim()).filter(Boolean) : [tErr(code)];
                          setSkillPreviewBlocked(reasons);
                          pushToast(tErr(code), 'warn');
                        }
                        return;
                      }
                      const blocked = scanSkillSafety(newSkillContent);
                      setSkillPreviewBlocked(blocked);
                      pushToast(blocked.length ? '检测到风险内容，已拦截安装' : '安全审查通过：纯提示词内容', blocked.length ? 'warn' : 'success');
                    }}
                  >
                    安全预览审查
                  </button>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={!newSkillName.trim() || !newSkillContent.trim() || (skillPreviewBlocked?.length ?? 0) > 0}
                    onClick={async () => {
                      if (isDesktop) {
                        try {
                          await backendClient.scanSkillMarkdown(newSkillContent);
                        } catch (err) {
                          const { code, detail } = extractBackendError(err);
                          const reasons = detail ? detail.split(',').map((s) => s.trim()).filter(Boolean) : [tErr(code)];
                          setSkillPreviewBlocked(reasons);
                          pushToast(tErr(code), 'warn');
                          return;
                        }
                      } else {
                        const blocked = scanSkillSafety(newSkillContent);
                        if (blocked.length) {
                          setSkillPreviewBlocked(blocked);
                          return;
                        }
                      }
                      upsertSkill({
                        id: uid('skill'),
                        name: newSkillName.trim(),
                        description: newSkillDesc.trim() || '自定义纯文本写作规则',
                        content: newSkillContent.trim(),
                        stages: ['drafting'],
                        enabled: true,
                        source: '安全审查通过',
                      });
                      setNewSkillName('');
                      setNewSkillDesc('');
                      setNewSkillContent('');
                      setSkillPreviewBlocked(null);
                      pushToast('已安装写作规则', 'success');
                    }}
                  >
                    确认安装
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'proxy' && (
            <div className="card stack" style={{ padding: 16 }}>
              <label className="row" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={settings.proxy.enabled}
                  onChange={(e) =>
                    updateSettings({ proxy: { ...settings.proxy, enabled: e.target.checked } })
                  }
                />
                <strong style={{ fontSize: 13 }}>启用自定义代理（局域网 / 本机模型自动直连）</strong>
              </label>
              <div className="grid-2">
                <div>
                  <label className="field-label">代理类型</label>
                  <CustomSelect
                    value={settings.proxy.type}
                    onChange={(v) =>
                      updateSettings({ proxy: { ...settings.proxy, type: v as 'http' | 'socks5' } })
                    }
                    options={[
                      { value: 'http', label: 'HTTP' },
                      { value: 'socks5', label: 'SOCKS5' },
                    ]}
                  />
                </div>
                <div>
                  <label className="field-label">主机地址</label>
                  <input
                    className="input"
                    value={settings.proxy.host}
                    onChange={(e) => updateSettings({ proxy: { ...settings.proxy, host: e.target.value } })}
                  />
                </div>
              </div>
              <div style={{ maxWidth: 160 }}>
                <label className="field-label">端口</label>
                <input
                  className="input"
                  type="number"
                  value={settings.proxy.port}
                  onChange={(e) => updateSettings({ proxy: { ...settings.proxy, port: Number(e.target.value) || 7890 } })}
                />
              </div>
            </div>
          )}

          {tab === 'appearance' && (
            <div className="stack" style={{ gap: 14 }}>
              <div className="grid-2">
                <div className="card stack" style={{ padding: 14 }}>
                  <strong style={{ fontSize: 13 }}>主题</strong>
                  <div className="row">
                    <button className={`btn btn-sm ${settings.theme === 'light' ? 'btn-primary' : ''}`} onClick={() => updateSettings({ theme: 'light' })}>
                      浅色 · 宣纸
                    </button>
                    <button className={`btn btn-sm ${settings.theme === 'dark' ? 'btn-primary' : ''}`} onClick={() => updateSettings({ theme: 'dark' })}>
                      深色 · 松墨
                    </button>
                  </div>
                </div>
                <div className="card stack" style={{ padding: 14 }}>
                  <strong style={{ fontSize: 13 }}>界面语言（独立于写作语言）</strong>
                  <CustomSelect
                    value={settings.locale}
                    onChange={(v) => updateSettings({ locale: v as UiLocale })}
                    options={[
                      { value: 'zh-CN', label: '简体中文' },
                      { value: 'en-US', label: 'English (Preview)' },
                      { value: 'ja-JP', label: '日本語 (Preview)' },
                    ]}
                  />
                </div>
              </div>

              <div className="grid-2">
                <div className="card stack" style={{ padding: 14 }}>
                  <strong style={{ fontSize: 13 }}>创作策略（与推理强度解耦）</strong>
                  <CustomSelect
                    value={settings.creativeStrategy}
                    onChange={(v) => updateSettings({ creativeStrategy: v as typeof settings.creativeStrategy })}
                    options={[
                      { value: 'balanced', label: '均衡克制' },
                      { value: 'literary', label: '文学质感优先' },
                      { value: 'suspense-tight', label: '悬疑紧凑' },
                      { value: 'fast-paced', label: '快节奏网文' },
                    ]}
                  />
                </div>
                <div className="card stack" style={{ padding: 14 }}>
                  <strong style={{ fontSize: 13 }}>供应商推理强度</strong>
                  <CustomSelect
                    value={settings.reasoningEffort}
                    onChange={(v) => updateSettings({ reasoningEffort: v as typeof settings.reasoningEffort })}
                    options={[
                      { value: 'auto', label: '自动' },
                      { value: 'low', label: '低' },
                      { value: 'medium', label: '中' },
                      { value: 'high', label: '高' },
                    ]}
                  />
                </div>
              </div>

              <div className="card stack" style={{ padding: 14, gap: 10 }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13 }}>正文字号</strong>
                  <span className="badge badge-neutral">{settings.fontSize} px</span>
                </div>
                <input type="range" min={14} max={21} value={settings.fontSize} onChange={(e) => updateSettings({ fontSize: Number(e.target.value) })} />
                <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.blueprintStateCheckAfterFinalize}
                    onChange={(e) => updateSettings({ blueprintStateCheckAfterFinalize: e.target.checked })}
                  />
                  定稿后自动触发后续蓝图状态检查（state-check）
                </label>
                <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.notifyWhenBackground}
                    onChange={(e) => updateSettings({ notifyWhenBackground: e.target.checked })}
                  />
                  应用在后台时，任务完成发送系统通知
                </label>
              </div>

              <div className="card row-between" style={{ padding: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  清空全部本地作品、模型配置与运行记录。
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => {
                    openConfirm({
                      title: '清空全部本地数据',
                      message: '确定清空所有本地作品、模型配置与运行记录吗？此操作不可撤销。',
                      confirmText: '确认清空',
                      danger: true,
                      onConfirm: async () => {
                        await resetDemoData();
                        setSettingsOpen(false);
                      },
                    });
                  }}
                >
                  <RotateCcw size={13} />
                  清空本地数据
                </button>
              </div>

              {isDesktop && nativeAppInfo && (
                <div
                  className="row-between"
                  style={{
                    padding: '4px 2px 0',
                    fontSize: 11,
                    color: 'var(--text-muted)',
                  }}
                >
                  <span>
                    {t('brandName')} v{nativeAppInfo.version}
                  </span>
                  <span>
                    {nativeAppInfo.platform} / {nativeAppInfo.arch}
                  </span>
                </div>
              )}
            </div>
          )}

          {tab === 'about' && (
            <div className="stack" style={{ gap: 16 }}>
              <div className="card about-hero-card">
                <div className="about-hero-left">
                  <div className="about-seal">砚</div>
                  <div className="stack" style={{ gap: 4 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <strong className="about-brand-name">砚台 · Inkwell Studio</strong>
                      <span className="badge badge-accent">
                        v{nativeAppInfo?.version ?? '0.4.1'}
                      </span>
                      <span className="badge badge-sage">GPL-3.0</span>
                    </div>
                    <p className="about-tagline">
                      长篇有章法，落笔归作者。献给长篇创作者的本地优先桌面写作室。
                    </p>
                    {isDesktop && nativeAppInfo && (
                      <div className="about-env-meta">
                        {nativeAppInfo.platform === 'macos'
                          ? 'macOS'
                          : nativeAppInfo.platform === 'windows'
                            ? 'Windows'
                            : nativeAppInfo.platform}
                        {' · '}
                        {nativeAppInfo.arch === 'aarch64' ? 'Apple Silicon' : nativeAppInfo.arch}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="card stack" style={{ padding: 18, gap: 12 }}>
                <div className="row" style={{ gap: 8 }}>
                  <BookOpen size={15} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 14 }}>关于砚台</strong>
                </div>
                <p className="about-prose">
                  <strong>砚台（Inkwell Studio）</strong>是一款专为长篇小说持续创作与精修打造的本地桌面写作软件。无需注册账号，也不替你黑盒代写——从世界观、人物弧光、伏笔脉络到逐段修稿，所有创作决定权始终握在作者手中。
                </p>
                <div className="about-pillars">
                  <div className="about-pillar-item">
                    <strong>本机存储，私密安心</strong>
                    <span>
                      作品、设定与密钥全部加密保存在你的电脑本地，无需登录账号，支持应用锁与 WebDAV 自主备份。
                    </span>
                  </div>
                  <div className="about-pillar-item">
                    <strong>严守视角，拒绝剧透</strong>
                    <span>
                      清晰区分角色与读者各自的已知边界，写稿与资料检索自动避开未到章节与参考书内容，避免提前剧透或设定串味。
                    </span>
                  </div>
                  <div className="about-pillar-item">
                    <strong>逐段精修，作者拍板</strong>
                    <span>
                      AI 审稿、批注与修稿均以清晰的段落对比呈现，完整保留原稿排版与缩进，每一处改动由你亲手确认。
                    </span>
                  </div>
                  <div className="about-pillar-item">
                    <strong>自由择模，出版导出</strong>
                    <span>
                      支持云端主流模型及 Ollama / LM Studio 本地模型按阶段分工，支持 EPUB 电子书、Markdown、TXT、设定圣经与便携归档导出。
                    </span>
                  </div>
                </div>
              </div>

              <div className="card stack" style={{ padding: 18, gap: 12 }}>
                <div className="row" style={{ gap: 8 }}>
                  <Globe size={15} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 14 }}>开源地址与社区</strong>
                </div>
                <div className="about-link-list">
                  {[
                    {
                      label: 'GitHub 源码仓库',
                      url: 'https://github.com/yearhe9900/ai-writer-tauri',
                      desc: '查看完整源码、架构文档与提交记录',
                    },
                    {
                      label: '发行版下载（Releases）',
                      url: 'https://github.com/yearhe9900/ai-writer-tauri/releases',
                      desc: '获取 macOS / Windows 最新安装包',
                    },
                    {
                      label: '问题反馈与功能建议（Issues）',
                      url: 'https://github.com/yearhe9900/ai-writer-tauri/issues',
                      desc: '提交 Bug 报告、交互建议或协作讨论',
                    },
                    {
                      label: '版本更新日志（CHANGELOG）',
                      url: 'https://github.com/yearhe9900/ai-writer-tauri/blob/main/CHANGELOG.md',
                      desc: '查看各版本功能演进与修复清单',
                    },
                  ].map((item) => (
                    <div key={item.url} className="about-link-row">
                      <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                        <strong style={{ fontSize: 13 }}>{item.label}</strong>
                        <span className="about-link-url">{item.url}</span>
                        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {item.desc}
                        </span>
                      </div>
                      <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void copyText(item.url, item.label)}
                        >
                          <Copy size={13} />
                          复制
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void openExternal(item.url)}
                        >
                          <ExternalLink size={13} />
                          打开
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card stack" style={{ padding: 18, gap: 12 }}>
                <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
                  <div className="row" style={{ gap: 8 }}>
                    <Scale size={15} style={{ color: 'var(--accent)' }} />
                    <strong style={{ fontSize: 14 }}>开源证书</strong>
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    <span className="badge badge-sage">GNU General Public License v3.0</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void openExternal(
                          'https://github.com/yearhe9900/ai-writer-tauri/blob/main/LICENSE',
                        )
                      }
                    >
                      <ExternalLink size={13} />
                      查看完整 LICENSE
                    </button>
                  </div>
                </div>

                <p className="about-prose">
                  本项目遵循 <strong>GNU 通用公共许可证第三版（GPL-3.0）</strong>开源发布。您可以自由使用、研究、修改并重新分发本软件；若您公开发布基于本项目的修改版本或衍生作品，请同样以 GPL-3.0 协议开放源代码并保留原作者版权声明。本软件按「现状」提供，不附带任何明示或默示担保。
                </p>

                <div className="about-license-box">
                  <div>
                    <strong>Copyright © 2026 yearhe9900 · Inkwell Studio (砚台)</strong>
                  </div>
                  <div>
                    SPDX-License-Identifier: <code>GPL-3.0-only</code>
                  </div>
                  <div style={{ marginTop: 4 }}>
                    核心开源依赖致谢：Tauri 2（MIT / Apache-2.0）、Rust 生态（rusqlite / reqwest / tokio / argon2 / chacha20poly1305 / zip，MIT / Apache-2.0）、React 19 &amp; Zustand（MIT）、Lucide Icons（ISC）、SQLite（Public Domain）。
                  </div>
                </div>
              </div>
            </div>
          )}
          </div>
        </div>
      </main>
    </div>
  );
}
