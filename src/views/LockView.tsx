import { useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, Moon, Sun } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { isTauriRuntime } from '../services/client';
import { useT } from '../i18n';

export function LockView() {
  const { settings, toggleTheme, unlockApp } = useAppStore();
  const { t } = useT();
  const [passcode, setPasscode] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const isDesktop = isTauriRuntime();

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcode || verifying) return;
    setError(null);
    setVerifying(true);
    try {
      const res = await unlockApp(passcode);
      if (!res.ok) {
        setError(res.error ?? '密码不正确');
        setPasscode('');
      }
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="login-page">
      <button
        className="btn btn-ghost btn-icon login-theme-btn"
        onClick={toggleTheme}
        title={settings.theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
      >
        {settings.theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
      </button>

      <aside className="login-hero">
        <div className="login-hero-inner">
          <div className="row" style={{ gap: 10 }}>
            <span className="brand-seal login-seal">砚</span>
            <div>
              <div style={{ fontSize: 18, fontWeight: 600, letterSpacing: '0.06em' }}>
                {t('brandName')}
              </div>
              <div style={{ fontSize: 11, opacity: 0.72, letterSpacing: '0.1em' }}>
                INKWELL STUDIO
              </div>
            </div>
          </div>

          <h1 className="login-headline">
            {t('lockHeadline1')}
            <br />
            {t('lockHeadline2')}
          </h1>
        </div>
      </aside>

      <main className="login-main">
        <div className="login-card card">
          <div className="row-between" style={{ marginBottom: 20 }}>
            <div className="row" style={{ gap: 8 }}>
              <Lock size={18} style={{ color: 'var(--accent)' }} />
              <h2 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 21 }}>
                {t('lockedTitle')}
              </h2>
            </div>
            {!isDesktop && <span className="mock-pill">{t('mockPill')}</span>}
          </div>

          <form className="stack" style={{ gap: 14 }} onSubmit={handleUnlock}>
            <div>
              <label className="field-label">{t('passcodeLabel')}</label>
              <div style={{ position: 'relative' }}>
                <input
                  className="input"
                  style={{ paddingRight: 36 }}
                  type={showPwd ? 'text' : 'password'}
                  placeholder={t('passcodePlaceholder')}
                  value={passcode}
                  onChange={(e) => {
                    setPasscode(e.target.value);
                    if (error) setError(null);
                  }}
                  autoFocus
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  style={{
                    position: 'absolute',
                    right: 4,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    width: 26,
                    height: 26,
                  }}
                  onClick={() => setShowPwd((v) => !v)}
                  aria-label={showPwd ? '隐藏密码' : '显示密码'}
                >
                  {showPwd ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              {settings.appLock.hint && (
                <div className="field-hint">{settings.appLock.hint}</div>
              )}
            </div>

            {error && (
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--vermilion)',
                  background: 'var(--vermilion-soft)',
                  padding: '8px 10px',
                  borderRadius: 6,
                }}
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              style={{ height: 38, fontSize: 14, width: '100%' }}
              disabled={!passcode || verifying}
            >
              {verifying ? '校验中…' : t('unlockBtn')}
              <ArrowRight size={15} />
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
