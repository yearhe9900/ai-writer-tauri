import { BookCoverConfig, BookProject } from '../types/novel';

const PALETTES: Record<BookCoverConfig['palette'], string> = {
  slate: 'linear-gradient(155deg, #2d4659 0%, #1d2f3c 100%)',
  terracotta: 'linear-gradient(155deg, #8c4b39 0%, #5e2f23 100%)',
  forest: 'linear-gradient(155deg, #305b49 0%, #1f3d31 100%)',
  ochre: 'linear-gradient(155deg, #8a642e 0%, #5c411c 100%)',
  ink: 'linear-gradient(155deg, #2a2825 0%, #161513 100%)',
};

interface Props {
  book: BookProject;
  height?: number;
  rounded?: boolean;
}

export function BookCoverArt({ book, height = 132, rounded }: Props) {
  const cfg = book.coverConfig ?? {
    kind: 'paper-ink' as const,
    palette: book.coverTone,
    layout: 'thread-label' as const,
    badgeText: book.setup.genre.slice(0, 4),
    bandText: book.subtitle,
    overlayTitle: true,
  };

  if (cfg.kind === 'image' && cfg.imageDataUrl) {
    return (
      <div
        className="book-cover"
        style={{
          height,
          borderRadius: rounded ? 10 : undefined,
          backgroundImage: `linear-gradient(to top, rgba(16,14,12,0.75), rgba(16,14,12,0.1)), url(${cfg.imageDataUrl})`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
        }}
      >
        <span className="book-cover-genre">{book.setup.genre}</span>
        {cfg.overlayTitle !== false && (
          <span className="book-cover-title">{book.title}</span>
        )}
      </div>
    );
  }

  return (
    <div
      className="book-cover"
      style={{
        height,
        background: PALETTES[cfg.palette],
        borderRadius: rounded ? 10 : undefined,
        position: 'relative',
      }}
    >
      {cfg.layout === 'framed-emblem' && (
        <div
          style={{
            position: 'absolute',
            inset: 10,
            border: '1px solid rgba(255,255,255,0.28)',
            borderRadius: 4,
            pointerEvents: 'none',
          }}
        />
      )}
      <div className="row-between" style={{ paddingLeft: 8, zIndex: 1 }}>
        <span style={{ fontSize: 11, opacity: 0.86 }}>{book.setup.genre}</span>
        {cfg.badgeText && (
          <span
            style={{
              fontSize: 10,
              padding: '1px 6px',
              borderRadius: 3,
              background: 'rgba(255,255,255,0.16)',
              letterSpacing: '0.06em',
            }}
          >
            {cfg.badgeText}
          </span>
        )}
      </div>

      <div style={{ paddingLeft: 8, zIndex: 1 }}>
        <div className="book-cover-title" style={{ paddingLeft: 0 }}>
          {book.title}
        </div>
        {cfg.layout === 'belly-band' && cfg.bandText && (
          <div
            style={{
              marginTop: 6,
              padding: '3px 8px',
              fontSize: 11,
              background: 'rgba(247, 243, 234, 0.92)',
              color: '#222',
              borderRadius: 3,
              display: 'inline-block',
            }}
          >
            {cfg.bandText}
          </div>
        )}
      </div>
    </div>
  );
}
