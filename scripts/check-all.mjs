import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, 'src');

function walkFiles(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function runStep(label, cmd) {
  process.stdout.write(`\n==> ${label}\n`);
  execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
}

// 1. Guard: Zero native <select> and zero window.confirm/alert/prompt in src/
const sourceFiles = walkFiles(SRC_DIR, ['.ts', '.tsx']);
const selectHits = [];
const dialogHits = [];
for (const file of sourceFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file);
  if (/<select[\s>]/.test(text)) selectHits.push(rel);
  if (/\bwindow\.(confirm|alert|prompt)\s*\(/.test(text)) dialogHits.push(rel);
}
if (selectHits.length) {
  console.error('[FAIL] Native <select> found in:', selectHits.join(', '));
  process.exit(1);
}
if (dialogHits.length) {
  console.error('[FAIL] Native window.confirm/alert/prompt found in:', dialogHits.join(', '));
  process.exit(1);
}
console.log('[OK] UI Guards passed: 0 native <select>, 0 window.confirm/alert/prompt.');

// 2. Guard: Frontend direct dependencies license whitelist (zero GPL/AGPL)
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const directDeps = [
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.devDependencies ?? {}),
];
const forbiddenRe = /\b(GPL|AGPL|LGPL)\b/i;
for (const dep of directDeps) {
  const depPkgPath = path.join(ROOT, 'node_modules', dep, 'package.json');
  if (!fs.existsSync(depPkgPath)) continue;
  const depPkg = JSON.parse(fs.readFileSync(depPkgPath, 'utf8'));
  const lic = typeof depPkg.license === 'string' ? depPkg.license : JSON.stringify(depPkg.license ?? '');
  if (forbiddenRe.test(lic)) {
    console.error(`[FAIL] Forbidden license on frontend dependency ${dep}: ${lic}`);
    process.exit(1);
  }
}
console.log(`[OK] Frontend license guard passed (${directDeps.length} direct packages verified).`);

// 3. Guard: i18n coverage
runStep('i18n error-code coverage', 'node scripts/check-i18n.mjs');

// 4. Frontend pure-function unit tests
runStep('Frontend unit tests', 'npm test');

// 5. TypeScript + Vite build
runStep('Frontend typecheck & build', 'npm run build');

// 6. Rust backend unit tests
runStep('Rust backend unit tests', 'cargo test --manifest-path src-tauri/Cargo.toml');

console.log('\n[ALL CHECKS PASSED] 砚台 · Inkwell Studio 工程守卫全部通过。');
