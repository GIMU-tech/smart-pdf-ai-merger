const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const ignoredDirectories = new Set(['.git', '.chatgpt2codex', 'dist', 'node_modules', 'release']);

function collect(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) {
      return ignoredDirectories.has(entry.name) ? [] : collect(path.join(directory, entry.name));
    }
    const fullPath = path.join(directory, entry.name);
    const isVerification = entry.name.endsWith('.verify.ts')
      || entry.name.endsWith('.verify.cjs')
      || /^verify-.*\.cjs$/.test(entry.name);
    if (!isVerification || entry.name === 'verify-all.cjs' || entry.name.includes('electron')) return [];
    return [fullPath];
  });
}

const verificationFiles = collect(root).sort();
if (verificationFiles.length === 0) {
  console.error('검증 파일을 찾지 못했습니다.');
  process.exit(1);
}

for (const file of verificationFiles) {
  const relative = path.relative(root, file);
  const argumentsForNode = file.endsWith('.ts')
    ? [path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), file]
    : [file];
  console.log(`\n[verify] ${relative}`);
  const result = spawnSync(process.execPath, argumentsForNode, {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log(`\n${verificationFiles.length}개 웹 검증을 모두 통과했습니다.`);
