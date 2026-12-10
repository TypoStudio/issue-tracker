// Strip `[디버깅]/[기능]/[개선]/[마케팅]` prefixes from ITK issue titles
// and move that classification into the `tags` field as 디버깅/기능개발/마케팅.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const svc = require('../src/services/issueManagerService');

const PREFIX = 'ITK';
const ACTOR = { userId: 'admin@example.com', type: 'human' };

// Title prefix → category tag (Korean).
const RULES = [
  { re: /^\[디버깅\]\s*/, tag: '디버깅' },
  { re: /^\[기능\]\s*/,   tag: '기능개발' },
  { re: /^\[개선\]\s*/,   tag: '기능개발' },
  { re: /^\[마케팅\]\s*/, tag: '마케팅' },
];

async function main() {
  const proj = (await svc.getProjects()).find(p => p.prefix === PREFIX);
  if (!proj) { console.error(`project ${PREFIX} not found`); process.exit(2); }

  const issues = await svc.getIssuesByProject(proj.id);
  console.log(`[relabel] target project=${PREFIX} id=${proj.id} issues=${issues.length}`);

  for (const it of issues) {
    const match = RULES.find(r => r.re.test(it.title));
    if (!match) { console.log(`  - ${it.code}: no prefix, skip`); continue; }
    const newTitle = it.title.replace(match.re, '').trim();
    const currentTags = Array.isArray(it.tags) ? it.tags : [];
    const newTags = currentTags.includes(match.tag) ? currentTags : [...currentTags, match.tag];

    await svc.updateIssue(proj.id, it.id, { title: newTitle, tags: newTags }, it, '홍길동', ACTOR);
    console.log(`  ✓ ${it.code}: title="${newTitle}"  tags=[${newTags.join(', ')}]`);
  }

  console.log('\n[relabel] done.');
}

main().catch(err => {
  console.error('[relabel] FAILED:', err?.message || err);
  if (err?.stack) console.error(err.stack);
  process.exit(1);
});
