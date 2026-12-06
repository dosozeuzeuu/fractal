// Fails the build if dist/ would be rejected under Manifest V3: remote scripts, inline scripts,
// eval-style code, or a manifest that points at files that aren't there.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
const files = [];
const walk = (d) => readdirSync(d).forEach((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : files.push(join(d, f))));
walk(dist);
const problems = [];

for (const f of files.filter((f) => f.endsWith('.html'))) {
  const html = readFileSync(f, 'utf8');
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const src = /src="([^"]+)"/.exec(m[1])?.[1];
    if (!src && m[2].trim()) problems.push(`${f}: inline script`);
    if (src && /^(https?:)?\/\//.test(src)) problems.push(`${f}: remote script ${src}`);
  }
  if (/<link[^>]+href="https?:\/\//.test(html)) problems.push(`${f}: remote stylesheet or font`);
}
for (const f of files.filter((f) => f.endsWith('.js'))) {
  const js = readFileSync(f, 'utf8');
  if (/\beval\s*\(/.test(js)) problems.push(`${f}: eval(`);
  if (/new\s+Function\s*\(/.test(js)) problems.push(`${f}: new Function(`);
  if (/import\s*\(\s*["'`]https?:/.test(js)) problems.push(`${f}: remote import()`);
}
for (const f of files.filter((f) => f.endsWith('.css'))) {
  if (/url\(\s*["']?https?:/.test(readFileSync(f, 'utf8'))) problems.push(`${f}: remote url() in CSS`);
}
const man = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
const refs = [...Object.values(man.icons ?? {}), ...Object.values(man.action?.default_icon ?? {}), man.action?.default_popup];
for (const r of refs) if (r && !existsSync(join(dist, r))) problems.push(`manifest points at missing ${r}`);
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (man.version !== pkg.version) problems.push(`manifest version ${man.version} != package.json ${pkg.version}`);

if (problems.length) {
  console.error('MV3 check failed:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(`MV3 check passed: ${files.length} files, no remote code, no inline scripts, no eval.`);
