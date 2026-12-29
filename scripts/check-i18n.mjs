import fs from 'node:fs';
import path from 'node:path';

const i18nPath = path.resolve(process.cwd(), 'src/i18n/index.ts');
const errPath = path.resolve(process.cwd(), 'src-tauri/src/error.rs');

const i18nSrc = fs.readFileSync(i18nPath, 'utf8');
const errSrc = fs.readFileSync(errPath, 'utf8');

// Extract all Rust AppError codes from `Self::... => "CODE"`
const rustCodes = [...new Set([...errSrc.matchAll(/=>\s*"([A-Z0-9_]+)"/g)].map((m) => m[1]))];

// Verify each locale block contains every Rust error code
const locales = ['zh-CN', 'en-US', 'ja-JP'];
let missing = 0;

for (const loc of locales) {
  const blockMatch = i18nSrc.match(new RegExp(`'${loc}':\\s*\\{([\\s\\S]*?)\\n\\s*\\},`));
  if (!blockMatch) {
    console.error(`[FAIL] Missing ERROR_MESSAGES block for ${loc}`);
    process.exit(1);
  }
  const block = blockMatch[1];
  for (const code of rustCodes) {
    if (!block.includes(`${code}:`)) {
      console.error(`[FAIL] Locale ${loc} missing error code: ${code}`);
      missing += 1;
    }
  }
}

if (missing > 0) {
  process.exit(1);
}
console.log(`[OK] All ${rustCodes.length} Rust error codes covered across ${locales.join(', ')}.`);
