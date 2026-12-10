// 릴리스 준비(prepare.mjs·lib/prepare.mjs) 테스트 (WP-444) — git 은 가짜 exec(실제 저장소·네트워크 없음).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bumpOf, checkNote, mergeSubjectKey, nextVersion, parseCommits, summarize } from '../lib/prepare.mjs';
import { main, plan } from '../prepare.mjs';
import { REPO, answerAbandoned, makeTmp } from './helpers.mjs';

/** `git log --format=%H%x1f%s%x1f%b%x1e` 출력 모양을 만든다. */
const logOf = (...commits) => commits.map(([sha, subject, body = '']) => `${sha}\x1f${subject}\x1f${body}\x1e\n`).join('');
const sha = (c) => c.repeat(40);

test('parseCommits: 종류·scope·이슈 키(제목·Refs: 줄)·깨지는 변경·내부 여부', () => {
  const commits = parseCommits(logOf(
    [sha('a'), 'feat(api,web): 드라이브 미리보기 (WP-431)', '선례는 WP-96, 후속 WP-434\nRefs: WP-430'],
    [sha('b'), 'fix(api)!: 응답 형식을 바꾼다 (WP-12)'],
    [sha('c'), 'refactor(web): 정리', 'BREAKING CHANGE: 설정 이름 변경'],
    [sha('d'), 'feat(infra): 릴리스 도구 (WP-440)'],
    [sha('e'), 'feat(infra,web): 버전 표시 (WP-439)'],
    [sha('f'), '임시 커밋'],
  ));
  assert.deepEqual(commits.map((c) => [c.type, c.scope, c.keys, c.breaking, c.internal]), [
    ['feat', 'api,web', ['WP-430', 'WP-431'], false, false],
    ['fix', 'api', ['WP-12'], true, false],
    ['refactor', 'web', [], true, true],
    ['feat', 'infra', ['WP-440'], false, true],
    ['feat', 'infra,web', ['WP-439'], false, false],
    [null, null, [], false, false],
  ]);
  assert.equal(commits[0].sha, sha('a'));
});

test('parseCommits: 이슈 키는 번호 순으로 정렬하고 중복을 없앤다', () => {
  const [c] = parseCommits(logOf([sha('a'), 'fix(web): x (WP-10)', 'Refs: WP-9, WP-10']));
  assert.deepEqual(c.keys, ['WP-9', 'WP-10']);
});

test('bumpOf·nextVersion: 깨지는 변경 → major, feat → minor, 그 밖 → patch, 커밋 없음 → null', () => {
  const c = (subject, body) => parseCommits(logOf([sha('a'), subject, body]))[0];
  assert.equal(bumpOf([c('fix(web): x'), c('feat(api)!: y')]), 'major');
  // 내부 변경(배포 도구 feat·리팩터의 깨지는 변경)은 자리를 올리지 않는다
  assert.equal(bumpOf([c('fix(web): x'), c('feat(infra): 도구'), c('refactor(web)!: 정리', 'BREAKING CHANGE: 내부')]), 'patch');
  assert.equal(bumpOf([c('fix(web): x'), c('feat(api): y')]), 'minor');
  assert.equal(bumpOf([c('fix(web): x'), c('docs(repo): y')]), 'patch');
  assert.equal(bumpOf([]), null);
  assert.equal(nextVersion('0.8.0', 'minor'), '0.9.0');
  assert.equal(nextVersion('0.9.3', 'patch'), '0.9.4');
  assert.equal(nextVersion('0.9.3', 'major'), '0.10.0', '0.x 에서 깨지는 변경은 minor');
  assert.equal(nextVersion('1.4.2', 'major'), '2.0.0');
  assert.throws(() => nextVersion('v0.9.0', 'minor'), /잘못된 기준 버전/);
});

test('summarize: 이슈 키별로 묶고, 내부 커밋만 있는 이슈만 internal, 키 없는 커밋은 따로', () => {
  const { issues, unkeyed } = summarize(parseCommits(logOf(
    [sha('a'), 'feat(web): 화면 (WP-2)'],
    [sha('b'), 'test(web): 테스트 (WP-2)'],
    [sha('c'), 'test(api): 테스트만 (WP-3)'],
    [sha('d'), 'fix(web): 키 없음'],
  )));
  assert.deepEqual(issues.map((i) => [i.key, i.internal, i.subjects.length]), [['WP-2', false, 2], ['WP-3', true, 1]]);
  assert.deepEqual(unkeyed, [{ sha: 'dddddddddddd', subject: 'fix(web): 키 없음', internal: false }]);
});

test('summarize: 머지 커밋으로만 잡힌 키는 머지 항목으로 더하고, 내부 여부는 머지가 정해 온 값을 쓴다', () => {
  const { issues } = summarize(
    parseCommits(logOf([sha('a'), 'fix(web): 노트 제목 입력 이름을 명확히 한다'])),
    [
      { subject: 'merge: WP-2603 노트 제목 입력 이름을 명확히 한다', keys: ['WP-2603'], internal: false },
      { subject: 'merge: WP-900 내부 정리', keys: ['WP-900'], internal: true },
      { subject: 'merge: WP-2603 다시', keys: ['WP-2603'], internal: true },
    ],
  );
  assert.deepEqual(issues.map((i) => [i.key, i.internal]), [['WP-900', true], ['WP-2603', false]]);
  // 같은 키를 여러 머지가 들고 오면 제목을 잃지 않고 합친다(먼저 온 머지만 남지 않게)
  assert.deepEqual(issues.find((i) => i.key === 'WP-2603').subjects, [
    'merge: WP-2603 노트 제목 입력 이름을 명확히 한다',
    'merge: WP-2603 다시',
  ]);
});

test('summarize: 머지가 같은 키를 여러 번 들고 오면 순서를 뒤집어도 internal 은 AND 로, 제목은 둘 다 남는다', () => {
  const dev = parseCommits(logOf([sha('a'), 'fix(web): 키 없음']));
  const merged = [
    { subject: 'merge: WP-2603 앞 머지', keys: ['WP-2603'], internal: false },
    { subject: 'merge: WP-2603 뒤 머지', keys: ['WP-2603'], internal: true },
  ];
  const forward = summarize(dev, merged).issues.find((i) => i.key === 'WP-2603');
  const reversed = summarize(dev, [...merged].reverse()).issues.find((i) => i.key === 'WP-2603');
  assert.equal(forward.internal, false);
  assert.equal(reversed.internal, false, '순서와 상관없이 internal 은 AND');
  assert.deepEqual(new Set(reversed.subjects), new Set(['merge: WP-2603 앞 머지', 'merge: WP-2603 뒤 머지']));
  assert.deepEqual(new Set(forward.subjects), new Set(reversed.subjects));
});

test('summarize: 머지로 키를 잡아 들여온 커밋은 키 없는 커밋 목록에서 빠진다', () => {
  const { issues, unkeyed } = summarize(
    parseCommits(logOf([sha('a'), 'fix(web): 키 없는 사용자 변경'], [sha('c'), 'fix(web): 그대로 남는 커밋'])),
    [{ subject: 'merge: WP-2603 x', keys: ['WP-2603'], internal: false, brought: [sha('a')] }],
  );
  assert.deepEqual(issues.map((i) => i.key), ['WP-2603']);
  assert.deepEqual(unkeyed.map((u) => u.sha), ['cccccccccccc'], '머지가 들려온 커밋만 빠진다');
});

test('summarize: 개발 커밋이 이미 잡은 키는 머지 항목이 internal 을 바꾸지 않는다', () => {
  const { issues } = summarize(
    parseCommits(logOf([sha('a'), 'test(web): 테스트 (WP-3)'])),
    [{ subject: 'merge: WP-3 x', keys: ['WP-3'], internal: false }],
  );
  assert.equal(issues.find((i) => i.key === 'WP-3').internal, true);
});

test('checkNote: 앱 E2E fixture 노트는 통과한다(앱이 읽는 형식과 같다)', () => {
  for (const v of ['0.8.0', '0.9.0', '0.9.1']) {
    const raw = readFileSync(join(REPO, `apps/workplace-web/e2e/fixtures/releases/${v}.md`), 'utf8');
    assert.deepEqual(checkNote(`${v}.md`, raw), [], v);
  }
});

test('checkNote: 파일명·frontmatter·version·date·hidden·range·본문 문제를 모두 알려 준다', () => {
  assert.deepEqual(checkNote('README.md', '# x'), ['파일명이 <x.y.z>.md 가 아니다: README.md', '맨 앞에 --- 로 감싼 frontmatter 가 없다']);
  const bad = checkNote('0.9.0.md', '---\nversion: 0.9.1\ndate: 2026/10/17\nhidden: yes\nrange: v0.8.0\n---\n\n');
  assert.equal(bad.length, 5);
  assert.match(bad.join('\n'), /version\(0\.9\.1\)이 파일명\(0\.9\.0\)/);
  assert.match(bad.join('\n'), /date 가 YYYY-MM-DD/);
  assert.match(bad.join('\n'), /hidden 은 true 나 false/);
  assert.match(bad.join('\n'), /range 는/);
  assert.match(bad.join('\n'), /본문이 비었다/);
  assert.deepEqual(checkNote('0.9.0.md', '---\nversion: "0.9.0"\ndate: 2026-10-17\nrange: v0.8.0..abc123\nhidden: false\n---\n\n## 드라이브\n- 미리보기\n'), []);
});

/** plan 에 필요한 git 질의만 답하는 가짜 exec — `merges` 는 머지 커밋 로그, `brought` 는 머지 sha → 그 머지가 들려온 개발 커밋 로그. */
function gitFake({ tags = ['v0.8.0', 'v0.9.0', 'v0.9.1'], allTags = tags, pointsAt = [], branch = 'main', log = logOf([sha('a'), 'feat(web): x (WP-1)']), merges = '', brought = {}, abandoned = null } = {}) {
  const calls = [];
  const exec = (cmd, args) => {
    const line = args.join(' ');
    calls.push(line);
    if (line === 'rev-parse --is-shallow-repository') return { stdout: 'false\n' };
    const a = answerAbandoned(line, abandoned);
    if (a) return a;
    if (line.startsWith('tag --merged')) return { stdout: tags.join('\n') };
    // 브랜치 이름 — HEAD 는 branch 옵션, 그 밖에는 받은 ref 그대로
    if (line.startsWith('rev-parse --abbrev-ref')) return { stdout: `${args[2] === 'HEAD' ? branch : args[2]}\n` };
    if (line.startsWith('tag --points-at')) return { stdout: pointsAt.join('\n') };
    if (line.startsWith('tag --list v')) return { stdout: allTags.filter((t) => t === args[2]).join('\n') };
    if (line.startsWith('rev-parse --verify')) return { stdout: `${line.includes('HEAD') || line.includes('main') ? sha('f') : sha('1')}\n` };
    // 머지마다 들려온 개발 커밋: `log --no-merges … <sha>^1..<sha>` 는 brought 맵에서 답한다
    const broughtM = /^log --no-merges --format=\S+ (\S+)\^1\.\.\1$/.exec(line);
    if (broughtM) return { stdout: brought[broughtM[1]] ?? '' };
    if (line.startsWith('log --merges')) return { stdout: merges };
    if (line.startsWith('log --no-merges')) return { stdout: log };
    throw new Error(`예상 못한 git 호출: ${line}`);
  };
  exec.calls = calls;
  return exec;
}

test('plan: 조상 태그 중 가장 높은 것을 기준으로, 제안 버전·range·이슈 요약을 낸다', () => {
  const exec = gitFake();
  const r = plan({ exec, repoRoot: REPO });
  assert.equal(r.base, 'v0.9.1');
  assert.equal(r.baseVersion, '0.9.1');
  assert.equal(r.suggestedVersion, '0.10.0');
  assert.equal(r.range, `v0.9.1..${sha('f').slice(0, 12)}`);
  assert.deepEqual(r.issues.map((i) => i.key), ['WP-1']);
  assert.ok(exec.calls.includes(`log --no-merges --format=%H%x1f%s%x1f%b%x1e ${sha('1')}..${sha('f')}`));
});

test('plan: 태그가 없으면 --base/--base-version 을 요구하고, 주면 그 커밋 기준으로 range 에 커밋 12자를 쓴다', () => {
  assert.throws(() => plan({ exec: gitFake({ tags: [] }), repoRoot: REPO }), /--base <커밋> --base-version 0\.8\.0/);
  assert.throws(() => plan({ base: '699ddce2e', exec: gitFake({ tags: [] }), repoRoot: REPO }), /함께 준다/);
  assert.throws(() => plan({ base: '699ddce2e', baseVersion: 'v0.8.0', exec: gitFake({ tags: [] }), repoRoot: REPO }), /잘못된 --base-version/);
  const r = plan({ base: '699ddce2e', baseVersion: '0.8.0', to: 'main', exec: gitFake({ tags: [] }), repoRoot: REPO });
  assert.equal(r.suggestedVersion, '0.9.0');
  assert.equal(r.range, `${sha('1').slice(0, 12)}..${sha('f').slice(0, 12)}`);
});

test('plan: 제안 버전의 태그가 이미 있으면(뒤처진 main·핫픽스 라인) 제안하지 않고 conflict 로 알린다', () => {
  const r = plan({ exec: gitFake({ tags: ['v0.9.0'], allTags: ['v0.9.0', 'v0.9.1'], log: logOf([sha('a'), 'fix(web): x (WP-1)']) }), repoRoot: REPO });
  assert.equal(r.suggestedVersion, null);
  assert.match(r.conflict, /v0\.9\.1 태그가 이미 있는데/);
});

test('plan: --to 자신에 붙은 태그는 기준에서 뺀다(이미 찍은 태그 미리보기)', () => {
  const r = plan({ to: 'v0.9.1', exec: gitFake({ pointsAt: ['v0.9.1'], allTags: [] }), repoRoot: REPO });
  assert.equal(r.base, 'v0.9.0');
});

test('plan: hotfix/* 브랜치는 기능 커밋이 있어도 patch 만 제안한다', () => {
  assert.equal(plan({ to: 'hotfix/0.9.2', exec: gitFake({ tags: ['v0.9.1'], allTags: [] }), repoRoot: REPO }).suggestedVersion, '0.9.2');
  // HEAD 가 핫픽스 브랜치여도 같다(브랜치 이름으로 판정)
  assert.equal(plan({ exec: gitFake({ tags: ['v0.9.1'], allTags: [], branch: 'hotfix/0.9.2' }), repoRoot: REPO }).suggestedVersion, '0.9.2');
});

test('plan: 커밋이 없으면 제안 버전 없음', () => {
  const r = plan({ exec: gitFake({ log: '' }), repoRoot: REPO });
  assert.equal(r.bump, null);
  assert.equal(r.suggestedVersion, null);
});

test('plan: 개발 커밋에 키가 없고 머지 커밋 제목에만 있으면 issues 에 들어간다(WP-2688)', () => {
  const exec = gitFake({
    log: logOf([sha('a'), 'fix(web): 노트 제목 입력 이름을 명확히 한다']), // 키 없음
    merges: logOf([sha('b'), 'merge: WP-2603 노트 제목 입력 이름을 명확히 한다']),
    brought: { [sha('b')]: logOf([sha('a'), 'fix(web): 노트 제목 입력 이름을 명확히 한다']) },
  });
  const r = plan({ exec, repoRoot: REPO });
  assert.deepEqual(r.issues.map((i) => [i.key, i.internal]), [['WP-2603', false]]);
  assert.equal(r.bump, 'patch'); // 머지 는 자리 계산에 없다 — 개발 커밋 기준
  assert.equal(r.suggestedVersion, '0.9.2');
  // 머지가 키를 잡아 들여온 커밋은 unkeyed 에 남지 않는다 — 같은 변경이 이슈 항목과 두 번 나오지 않는다(WP-2603 재현)
  assert.deepEqual(r.unkeyed, []);
});

test('plan: 머지 제목의 키는 `merge:` 바로 뒤 첫 토큰 하나만 쓴다 — 제목에 섞인 키는 포함 이슈가 아니다', () => {
  const exec = gitFake({
    log: logOf([sha('a'), 'fix(web): 키 없는 커밋']),
    merges: logOf([sha('b'), 'merge: WP-2700 WP-2603 회귀로 남은 키']),
    brought: { [sha('b')]: logOf([sha('a'), 'fix(web): 키 없는 커밋']) },
  });
  const r = plan({ exec, repoRoot: REPO });
  assert.deepEqual(r.issues.map((i) => i.key), ['WP-2700']);
  assert.deepEqual(r.unkeyed, [], '들려온 커밋은 첫 키 아래로 들어간다');
});

test('plan: 같은 키를 여러 머지가 들고 오면 제목을 합치고 internal 을 AND 로 계산한다', () => {
  const exec = gitFake({
    log: logOf([sha('a'), 'fix(web): 키 없는 사용자 변경']),
    merges: logOf(
      [sha('b'), 'merge: WP-2603 뒤 머지(테스트만)'],
      [sha('c'), 'merge: WP-2603 앞 머지(사용자 변경)'],
    ),
    brought: {
      [sha('b')]: logOf([sha('d'), 'test(web): 정리']),
      [sha('c')]: logOf([sha('e'), 'fix(web): 사용자에게 보이는 변경']),
    },
  });
  const r = plan({ exec, repoRoot: REPO });
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].key, 'WP-2603');
  assert.equal(r.issues[0].internal, false, '하나라도 사용자 변경이면 internal 은 false');
  assert.deepEqual(new Set(r.issues[0].subjects), new Set(['merge: WP-2603 뒤 머지(테스트만)', 'merge: WP-2603 앞 머지(사용자 변경)']));
});

test('mergeSubjectKey: 머지 제목의 첫 토큰이 키가 아니면(릴리스 노트 머지 등) 키로 보지 않는다', () => {
  assert.equal(mergeSubjectKey('merge: WP-2603 노트 제목 입력'), 'WP-2603');
  assert.equal(mergeSubjectKey('merge: WP-2700 WP-2603 회귀로 남은 키'), 'WP-2700');
  assert.equal(mergeSubjectKey('merge: v0.9.135 릴리스 노트'), null);
  assert.equal(mergeSubjectKey('merge: 통합 WP-1·WP-2'), null);
});

test('plan: 릴리스 노트 머지는 키가 아니고, 머지로만 잡힌 키의 internal 은 들려온 커밋으로 정한다', () => {
  const exec = gitFake({
    // 구간 log 는 비내부 커밋(키 없음) — internal 을 구간 전체로 잘못 잡은 구현은 false 를 내어 이 테스트가 걸린다.
    // 머지 c 의 들려온 커밋은 내부 전용이라 정답은 true — 구간 internal(비내부)과 결과가 갈리는 픽스처.
    log: logOf([sha('a'), 'fix(web): 키 없는 사용자 변경']),
    merges: logOf([sha('b'), 'merge: v0.9.135 릴리스 노트'], [sha('c'), 'merge: WP-900 테스트만 올림']),
    brought: { [sha('c')]: logOf([sha('d'), 'test(web): 테스트 (WP-900)']) },
  });
  const r = plan({ exec, repoRoot: REPO });
  assert.deepEqual(r.issues.map((i) => [i.key, i.internal]), [['WP-900', true]]);
});

test('main: plan 은 JSON 을 stdout 으로, check-note 는 문제를 모아 throw, 기준보다 낮은 버전은 거부', async () => {
  let out = '';
  await main(['plan'], { exec: gitFake(), repoRoot: REPO, stdout: (s) => { out += s; }, log: () => {} });
  assert.equal(JSON.parse(out).suggestedVersion, '0.10.0');

  const dir = makeTmp('prepare-test-');
  try {
    mkdirSync(join(dir, 'releases'));
    const file = join(dir, 'releases', '0.9.0.md');
    const outside = join(dir, '0.9.0.md');
    writeFileSync(outside, '---\nversion: 0.9.0\ndate: 2026-10-17\n---\n\n- x\n');
    await assert.rejects(main(['check-note', outside], { repoRoot: dir, log: () => {} }), /저장소 루트 releases\//);
    writeFileSync(file, '---\nversion: 0.9.0\ndate: 2026-10-17\n---\n\n## 드라이브\n- 미리보기\n');
    await main(['check-note', file, '--base-version', '0.8.0'], { repoRoot: dir, log: () => {} });
    await assert.rejects(main(['check-note', file, '--base-version', '0.9.0'], { repoRoot: dir, log: () => {} }), /0\.9\.0 은 기준 0\.9\.0 보다 높아야/);
    writeFileSync(file, '---\nversion: 0.9.0\n---\n');
    await assert.rejects(main(['check-note', file], { repoRoot: dir, log: () => {} }), /date 가 YYYY-MM-DD[\s\S]*본문이 비었다/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  await assert.rejects(main(['check-note'], { log: () => {} }), /노트 파일 하나/);
  await assert.rejects(main(['plan', 'extra'], { exec: gitFake(), log: () => {} }), /위치 인자/);
  await assert.rejects(main(['publish'], { log: () => {} }), /사용법/);
});

test('plan: 버린 릴리스(WP-454)는 기준에서 빠지고, 제안 버전도 그 번호를 건너뛴다', () => {
  const r = plan({ exec: gitFake({ abandoned: { '0.9.1': '빌드 실패' }, log: logOf([sha('a'), 'fix(web): x (WP-1)']) }), repoRoot: REPO });
  assert.equal(r.base, 'v0.9.0');
  assert.equal(r.suggestedVersion, '0.9.2');
  assert.equal(r.conflict, null);
});

test('plan: --base-version 으로 버린 릴리스를 주면 거부', () => {
  assert.throws(() => plan({ base: 'v0.9.1', baseVersion: '0.9.1', exec: gitFake({ abandoned: { '0.9.1': '빌드 실패' } }), repoRoot: REPO }), /버린 릴리스라 기준이 될 수 없다/);
});
