interface Props {
  oldText: string;
  newText: string;
  label?: string;
}

export function FieldDiff({ oldText, newText, label }: Props) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {label && (
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
          {label}
        </div>
      )}
      {oldText.trim() && (
        <div className="diff-del" style={{ fontSize: 12, padding: '6px 9px' }}>
          {oldText}
        </div>
      )}
      <div className="diff-add" style={{ fontSize: 12, padding: '6px 9px', marginTop: 0 }}>
        {newText || '（清空）'}
      </div>
    </div>
  );
}
