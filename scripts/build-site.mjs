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

const swap = (text, from, to) => { const changed = text.replace(from, () => to); if (changed === text) throw new Error(`build-site: "${from}" not found`); return changed; };
let page = await readFile(join(root, 'public/index.html'), 'utf8');
page = swap(page, '<link rel="stylesheet" href="/ask.css">', '<link rel="stylesheet" href="ask.css">\n<link rel="stylesheet" href="tour.css">');
page = swap(page, '<script src="/ask.js" type="module"></script>', '<script src="local-api.mjs" type="module"></script>\n<script src="tour.mjs" type="module"></script>\n<script src="ask.js" type="module"></script>');
const site = 'https://tony-workbench.github.io/plan-calendar/';
const title = 'Planner: try it on a sample week';
const description = 'Try Planner in your browser: send a sentence, see the times it finds around a sample week, and tap Add. Nothing you type leaves the page.';
page = swap(page, /<title>.*<\/title>\n<meta name="description" content="[^"]*">/, `<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${site}live/">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${site}live/">
<meta property="og:image" content="${site}poster.png">
<meta name="twitter:card" content="summary_large_image">`);
page = swap(page, '<body>', `<body>
<aside class="tour-banner" aria-label="About this page"><span>Sample week. Nothing you type leaves the page. <a href="https://github.com/tony-workbench/plan-calendar#run-it" rel="noopener">Code</a></span><button class="link" type="button">Tour</button></aside>`);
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
