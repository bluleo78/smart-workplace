// WP-2333 work-loop 참조 파일 검사 — SKILL.md 의 「읽는 때 표」·`→ 읽기:` 줄이 가리키는 ref-*.md 와 절 이름이 실제로 맞는지,
// SKILL.md 가 커지지 않았는지, 다른 문서가 SKILL.md 「절 이름」으로 가리키는 곳이 아직 닿는지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dir = new URL('../skills/work-loop/', import.meta.url).pathname;
const repoRoot = new URL('../../../', import.meta.url).pathname;
const read = (name) => readFileSync(join(dir, name), 'utf8');
// 절 이름은 본문에서 `·** 로 꾸며 적힌 수 있어(예: `@username`) 꾸밈을 뺀 글에서 찾는다.
const plain = (text) => text.replace(/[`*]/g, '');
const skill = read('SKILL.md');
const refNames = readdirSync(dir).filter((n) => /^ref-.*\.md$/.test(n)).sort();
// 「…」 로 적은 절 이름을 모두 뽑는다.
const names = (text) => [...text.matchAll(/「([^」]+)」/g)].map((m) => m[1]);

// 표 구역(마커 사이)의 데이터 행 — { file, sections } 목록.
function tableRows() {
  const m = /<!-- 읽는 때 표 -->\n([\s\S]*?)\n<!-- \/읽는 때 표 -->/.exec(skill);
  assert.ok(m, 'SKILL.md 에 읽는 때 표 마커가 없다');
  return m[1].split('\n').filter((l) => /^\| .* \| `ref-/.test(l)).map((l) => {
    const cells = l.split('|').map((c) => c.trim());
    return { file: cells[2].replace(/`/g, ''), sections: cells[3].split(',').map((s) => s.trim()).filter(Boolean) };
  });
}

// `→ 읽기:` 줄 — { file, sections } 목록.
function routingLines() {
  return skill.split('\n').filter((l) => l.startsWith('→ 읽기:')).map((l) => {
    const file = /`(ref-[\w-]+\.md)`/.exec(l)?.[1];
    assert.ok(file, `라우팅 줄에 파일이 없다: ${l.slice(0, 60)}`);
    return { file, sections: names(l.slice(l.indexOf(file))) };
  });
}

test('읽는 때 표: 각 행의 파일이 있고 그 행의 절 이름이 모두 그 파일 본문에 있다', () => {
  const rows = tableRows();
  assert.ok(rows.length > 0);
  for (const { file, sections } of rows) {
    const text = plain(read(file)); // 파일이 없으면 여기서 던진다
    for (const s of sections) assert.ok(text.includes(plain(s)), `${file} 에 「${s}」 가 없다`);
  }
});

test('읽는 때 표: 표에 없는 ref-*.md 가 폴더에 없다', () => {
  const inTable = new Set(tableRows().map((r) => r.file));
  for (const n of refNames) assert.ok(inTable.has(n), `${n} 가 표에 없다`);
  for (const f of inTable) assert.ok(refNames.includes(f), `표의 ${f} 가 폴더에 없다`);
});

// 표 칸은 파일별 대표 절 이름만 적는다(SKILL.md 크기 때문) — 라우팅 줄 합집합의 부분집합이면 된다.
test('읽는 때 표: 파일마다 절 칸이 라우팅 줄들의 절 이름 합집합의 부분집합이다', () => {
  const union = {};
  for (const { file, sections } of routingLines()) {
    union[file] ??= new Set();
    for (const s of sections) union[file].add(s);
  }
  for (const { file, sections } of tableRows()) {
    assert.ok(sections.length > 0, `${file} 표 칸이 비었다`);
    for (const s of sections) assert.ok(union[file]?.has(s), `${file} 표의 「${s}」 가 라우팅 줄에 없다`);
  }
});

test('SKILL.md 는 45,000 바이트를 넘지 않는다', () => {
  assert.ok(statSync(join(dir, 'SKILL.md')).size <= 45000);
});

test('→ 읽기: 줄마다 적힌 파일이 있고 그 줄의 절 이름이 그 파일에 있다', () => {
  const lines = routingLines();
  assert.ok(lines.length > 0);
  for (const { file, sections } of lines) {
    const text = plain(read(file));
    assert.ok(sections.length > 0, `${file} 라우팅 줄에 절 이름이 없다`);
    for (const s of sections) assert.ok(text.includes(plain(s)), `${file} 에 「${s}」 가 없다`);
  }
});

// plugins/genia-works 아래 모든 .md(tests·node_modules 제외)를 모은다.
function mdFiles(root) {
  const out = [];
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (e.name === 'tests' || e.name === 'node_modules') continue;
    const p = join(root, e.name);
    if (e.isDirectory()) out.push(...mdFiles(p));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// 다른 문서가 `SKILL.md 「절 이름」` 으로 가리키는 곳 — SKILL.md 본문에 그 이름이 있어야 닿는다.
// 접두 이름(예: 「이슈 만들기·담당 바꾸기」)은 더 긴 절 이름의 앞부분이라 부분 문자열로 본다.
test('SKILL.md 「절 이름」 참조는 SKILL.md 본문(라우팅 줄 포함)에서 찾아진다', () => {
  // SKILL.md 만 읽는 사람이 닿아야 하므로 ref 파일이 아니라 SKILL.md 본문(라우팅 줄 포함)에서만 찾는다.
  const all = plain(skill);
  const targets = [
    ...mdFiles(join(repoRoot, 'plugins/genia-works')),
    join(repoRoot, '.work-loop/project.md'),
    join(repoRoot, 'CLAUDE.md'),
  ];
  let count = 0;
  for (const f of targets) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/SKILL\.md[`)]*\s*(?:\d+번\s*)?「([^」]+)」/g)) {
      count++;
      assert.ok(all.includes(plain(m[1])), `${f} 가 가리키는 「${m[1]}」 이 SKILL.md 에 없다`);
    }
  }
  assert.ok(count > 0, '참조를 하나도 찾지 못했다 — 정규식이 깨졌는지 본다');
});

// ---- WP-2334: process-issue.md·plan-issue.md 에서 옮긴 절의 안내 줄·참조 검사 ----
const NOTICE = /^이 절은 (\S+\.md) 「(.+)」 로 옮겼다 — 그 파일을 읽는다$/;
const OLD_FILES = ['process-issue.md', 'plan-issue.md'];
// 파일의 `### ` 제목 줄(### 뒤 글)을 모은다.
const headings = (text) => text.split('\n').filter((l) => l.startsWith('### ')).map((l) => l.slice(4).trim());
// 옛 파일의 안내 줄 — { old, file, title, prev } (prev = 바로 앞 줄).
function notices() {
  const out = [];
  for (const old of OLD_FILES) {
    const lines = read(old).split('\n');
    lines.forEach((l, i) => {
      if (!l.startsWith('이 절은 ')) return;
      const m = NOTICE.exec(l);
      assert.ok(m, `${old} 안내 줄 형식이 다르다: ${l.slice(0, 60)}`);
      out.push({ old, file: m[1], title: m[2], prev: lines[i - 1] });
    });
  }
  return out;
}

test('옮긴 절 안내 줄: 제목 줄 바로 아래에 있고 가리키는 파일에 그 제목 절이 있다', () => {
  const list = notices();
  assert.ok(list.length >= 12, '옮긴 절이 12개 미만이다');
  for (const { old, file, title, prev } of list) {
    assert.equal(prev, '### ' + title, `${old} 안내 줄 위가 그 절 제목이 아니다: ${title}`);
    assert.ok(headings(read(file)).includes(title), `${file} 에 「${title}」 제목 줄이 없다`);
  }
});

// 옛 이름 참조(「…」) — 플러그인·project.md·CLAUDE.md 에서 `process-issue.md`·`plan-issue.md` 뒤 절 이름이 그 파일의 제목이거나 안내 줄이 있는 옛 자리여야 한다.
test('process-issue.md·plan-issue.md 「절 이름」 참조는 그 파일의 제목 줄(안내 줄이 있는 옛 자리 포함)로 닿는다', () => {
  const targets = [
    ...mdFiles(join(repoRoot, 'plugins/genia-works')),
    join(repoRoot, '.work-loop/project.md'),
    join(repoRoot, 'CLAUDE.md'),
  ];
  const title = Object.fromEntries(OLD_FILES.map((f) => [f, headings(read(f)).map(plain)]));
  let count = 0;
  for (const f of targets) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/(process-issue|plan-issue)\.md[`)]*\s*「([^」]+)」/g)) {
      const name = plain(m[2]);
      count++;
      // 접두 이름(예: 「분류」)은 제목 앞부분이라 부분 문자열로 본다.
      assert.ok(title[m[1] + '.md'].some((h) => h.includes(name)), `${f} 가 가리키는 ${m[1]}.md 「${m[2]}」 이 없다`);
    }
  }
  assert.ok(count > 0, '참조를 하나도 찾지 못했다 — 정규식이 깨졌는지 본다');
});

// WP-2335: 안내 줄만 남은 절을 SKILL.md·ref-*.md 가 `process-issue.md`·`plan-issue.md` 「절 이름」 으로 가리키면 안 된다 — 새 파일 이름을 써야 한다.
// 옛 파일 이름에서 안내 줄이 있는 제목의 부분 문자열(접두 포함)로 닿는 참조를 stale 로 본다.
function staleRefs(entries) {
  const stubs = notices();
  const out = [];
  for (const { file: f, text } of entries) {
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/(process-issue|plan-issue)\.md[`)]*\s*(?:\d+번\s*)?「([^」]+)」/g)) {
        const name = plain(m[2]);
        const hit = stubs.find((s) => s.old === m[1] + '.md' && plain(s.title).includes(name));
        if (hit) out.push(`${f}:${i + 1} ${m[1]}.md 「${m[2]}」 → ${hit.file}`);
      }
    });
  }
  return out;
}
// WP-2335: work-loop/ 의 모든 .md 를 본다(SKILL.md·ref-*.md 만이 아니라 역할 파일도). 안내 줄(「이 절은 … 로 옮겼다」)은 옛 이름을 일부러 적은 줄이라 빈 줄로 바꿔 뺀다(줄 번호는 그대로).
const guardedEntries = () => readdirSync(dir).filter((n) => n.endsWith('.md')).sort().map((f) => ({ file: f, text: read(f).split('\n').map((l) => (/이 절은 .*로 옮겼다/.test(l) || /^# .*에서 그대로 옮긴/.test(l) ? '' : l)).join('\n') }));

test('옮긴 절 참조: SKILL.md·ref-*.md 에 옛 파일 이름으로 옮긴 절을 가리키는 참조가 없다', () => {
  assert.deepEqual(staleRefs(guardedEntries()), []);
});

test('옮긴 절 참조 검사: 꾸며 낸 옛 참조(번호 낀 모양 포함)를 잡아내고 남은 절 참조는 잡지 않는다', () => {
  const bad = staleRefs([{ file: 'fake.md', text: [
    '자세한 것은 `process-issue.md` 「풀테스트·green (검토자)」 를 본다',
    '`process-issue.md` 2번 「기차 (저장소가 켰을 때)」 대로 한다',
    '`plan-issue.md` 「9. 사람 확정 (큰 기획·신규 기능만)」',
  ].join('\n') }]);
  assert.equal(bad.length, 3, bad.join('\n'));
  assert.deepEqual(staleRefs([{ file: 'fake.md', text: '`process-issue.md` 1번 「시작」 · `process-issue.md` 8번 「반영 근거」 · `process-issue.md` 「5. 설계·구현」' }]), []);
});

test('「할 일 없음」 3: 풀테스트는 fulltest-green.md 만 가리키고 process-issue.md 의 그 절을 읽게 하지 않는다', () => {
  const line = read('ref-select.md').split('\n').find((l) => l.startsWith('3. **내가 검토자면 풀테스트**'));
  assert.ok(line, '「할 일 없음」 3 줄이 없다');
  assert.ok(line.includes('`fulltest-green.md` 를 읽는다') && line.includes('통째로 읽지 않고'));
  for (const f of ['background.md', 'review-pr.md', 'process-issue.md']) assert.ok(line.includes(f), `동반 파일 ${f} 누락`);
  assert.ok(!/process-issue\.md`\s*「풀테스트·green/.test(line), '옛 파일의 절을 읽게 한다');
});
