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
  // WP-2708: .work-loop/project.md 는 지운다 — 대상에서 뺐다.
  const targets = [
    ...mdFiles(join(repoRoot, 'plugins/genia-works')),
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

// ---- WP-2708: 옛 처리 파일·project.md 를 지웠다 — 남은 문서가 그 이름을 가리키지 않는지 본다 ----
// (WP-2334·2335 의 「옮긴 절 안내 줄」 검사는 옛 파일과 함께 없앴다.)
const DELETED = ['process-issue.md', 'classify.md', 'plan-issue.md', 'train.md', 'plan-extra.md'];
// plugins/genia-works/skills 아래 모든 .md — { file, text } 목록.
const skillDocs = () => mdFiles(join(repoRoot, 'plugins/genia-works/skills')).map((f) => ({ file: f.slice(repoRoot.length), text: readFileSync(f, 'utf8') }));

test('옛 처리 파일(process-issue·classify·plan-issue·train·plan-extra)이 없고 어떤 스킬 문서도 그 이름을 가리키지 않는다 (WP-2708)', () => {
  const docs = skillDocs();
  assert.ok(docs.length > 10, '스킬 문서를 찾지 못했다 — 경로가 깨졌는지 본다');
  const present = readdirSync(dir);
  for (const name of DELETED) {
    assert.ok(!present.includes(name), `${name} 가 아직 있다`);
    for (const { file, text } of docs) assert.ok(!text.includes(name), `${file} 가 ${name} 를 가리킨다`);
  }
});

test('어떤 스킬 문서에도 project.md 가 없다 — 이력 설명은 WP-2708 이 붙은 줄만 (WP-2708)', () => {
  const found = [];
  for (const { file, text } of skillDocs()) {
    text.split('\n').forEach((l, i) => {
      if (l.includes('project.md') && !l.includes('WP-2708')) found.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

test('「할 일 없음」 2: 풀테스트는 lead 역할일 때만 fulltest-green.md 를 읽고, 옛 처리 파일을 읽게 하지 않는다 (WP-2708)', () => {
  const line = read('ref-select.md').split('\n').find((l) => l.startsWith('2. **내가 검토자면 풀테스트**'));
  assert.ok(line, '「할 일 없음」 풀테스트 줄이 없다');
  assert.ok(line.includes('워크플로우 roles 의 lead 역할일 때만'));
  assert.ok(line.includes('`fulltest-green.md` 를 읽는다'));
  for (const f of ['background.md', 'review-pr.md']) assert.ok(line.includes(f), `동반 파일 ${f} 누락`);
  assert.ok(!line.includes('process-issue.md'), '옛 처리 파일을 읽게 한다');
  // 「저장소 점검」(project.md 「할 일 없을 때」)은 없앴다.
  assert.ok(!read('ref-select.md').includes('**저장소 점검**'));
});

// WP-3029 돌아온 방문 — 줄 머리로 한 줄을 찾는다.
const lineOf = (file, head) => plain(read(file)).split('\n').find((l) => l.startsWith(head)) ?? '';

test('돌아온 방문: ref-select.md 한 곳에 정의 — 내가 actor·시작 전 행·다음 하위만 HOLD (WP-3029)', () => {
  const def = lineOf('ref-select.md', '- 돌아온 방문');
  for (const w of ['list_my_workflow_turns', '내가 actor', '같은 노드 키', '들어온 결과', '내가 분류한 이슈의 리뷰 노드를 처음 받음', '처음 받은 노드', '시작 전(SUBMITTED)인 것', 'UNRESPONSIVE', '검토자도 같다', '다음 하위(들어온 길이 next)는', 'HOLD']) assert.ok(def.includes(w), `정의에 ${w} 누락`);
  assert.ok(lineOf('ref-select.md', '- 시작 전 후보').includes('돌아온 방문'), '「시작 전 후보」가 돌아온 방문을 가리키지 않는다');
  assert.ok(lineOf('ref-workflow.md', '- 후보 고르기').includes('돌아온 방문(ref-select.md 「돌아온 방문」)이 아니면서'), '후보 고르기 HOLD 문장에 돌아온 방문 예외 누락');
});

test('쥔 동안 끼어들 일: interrupt.md 가 돌아온 방문을 맨 앞과 상관없이 끼어들 일로 보고 양보 규칙은 하나다 (WP-3029)', () => {
  const what = lineOf('interrupt.md', '- 무엇');
  for (const w of ['ref-select.md 「돌아온 방문」', 'list_my_workflow_turns', 'SUBMITTED', '반응 없음', '맨 앞 후보와 상관없이', '③ 이하는 끼어들지 않는다', '출력이 HOLD 면 들어온 길이 next 인 돌아온 방문']) assert.ok(what.includes(w), `「무엇」에 ${w} 누락`);
  assert.ok(lineOf('interrupt.md', '- 양보하는 때').includes('돌아온 방문도 이 한 규칙'), '「양보하는 때」에 돌아온 방문 누락');
});
