// Builds the GitHub Pages site into _site/: the demo video page and the live demo (the real page,
// with its /api/* calls answered in the browser by site/local-api.mjs).
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '_site');
await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'live'), { recursive: true });

// Every module the routes need, found by following their relative imports.
const seen = new Set();
async function copyModule(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const text = await readFile(file, 'utf8');
  await mkdir(dirname(join(out, relative(root, file))), { recursive: true });
  await writeFile(join(out, relative(root, file)), text);
  for (const [, spec] of text.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'(\.{1,2}\/[^']+)'/gm)) await copyModule(join(dirname(file), spec));
}
await copyModule(join(root, 'src/ask/routes.mjs'));

const swap = (text, from, to) => { if (!text.includes(from)) throw new Error(`build-site: "${from}" not found`); return text.replace(from, to); };
let page = await readFile(join(root, 'public/index.html'), 'utf8');
page = swap(page, '<link rel="stylesheet" href="/ask.css">', '<link rel="stylesheet" href="ask.css">\n<link rel="stylesheet" href="tour.css">');
page = swap(page, '<script src="/ask.js" type="module"></script>', '<script src="local-api.mjs" type="module"></script>\n<script src="tour.mjs" type="module"></script>\n<script src="ask.js" type="module"></script>');
await writeFile(join(out, 'live/index.html'), page);
for (const f of ['ask.js', 'calendar.mjs', 'drafts.mjs']) await cp(join(root, 'public', f), join(out, 'live', f));
await cp(join(root, 'public/ask.css'), join(out, 'live/ask.css'));
for (const f of ['local-api.mjs', 'tour.mjs', 'tour-steps.mjs', 'tour.css']) await cp(join(root, 'site', f), join(out, 'live', f));
await cp(join(root, 'site/voice'), join(out, 'live/voice'), { recursive: true });
await cp(join(root, 'tests/fixtures/model-replies.json'), join(out, 'live/model-replies.json'));
await cp(join(root, 'site/index.html'), join(out, 'index.html'));
for (const f of ['demo.mp4', 'poster.png']) await cp(join(root, 'docs', f), join(out, f)).catch(() => console.warn(`build-site: docs/${f} missing`));
await writeFile(join(out, '.nojekyll'), '');
console.log(`built ${relative(root, out)}/ with ${seen.size} modules`);
