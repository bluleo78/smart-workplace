// mod 순수 함수 테스트 — $ 없이 node --test 로 돈다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseKeyList, identityLabel, statusLabel, aiPick, isKeyPath, toolTargets, END_CLEARS, applyMaskedInput, maskOf, initializeBody, validName, validKey, findManualRegistrations, sameServer, isHeadless, isHeaderScriptCall, isAiKeyRegistration, mentionsHost, KEY_PATH_DENY, containsSecretKey, isRealAsk, isUnattendedLaunch, unattendedAskDeny, isShellSafetyAsk, isAiLaunch, UNATTENDED_SHELL_DENY, UNATTENDED_PERSON_DENY, promptKind, shouldHeartbeat, toolBeatDue, HEARTBEAT_TOOL_MAX_SEC, HEARTBEAT_TICK_SLACK_SEC, heavyTestCommand, shouldWrapTestCommand, wrapWithTestLock, parseTestLockConfig, splitCdPrefix, compileTestPatterns, EXTRA_PATTERN_MAX_LEN } from '../hooks/lib.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('parseKeyList: 탭 구분 줄을 이름·등록일로', () => {
  assert.deepEqual(parseKeyList('ai-dev\t10-14\nai-review\t10-12\n'), [
    { name: 'ai-dev', added: '10-14' },
    { name: 'ai-review', added: '10-12' },
  ]);
  assert.deepEqual(parseKeyList(''), []);
});

test('identityLabel: 세션 선택 > GENIA_WORKS_AS > 환경변수 토큰 > 내 토큰', () => {
  assert.equal(identityLabel({ selected: 'ai-rev', as: 'ai-dev', hasEnvToken: true }), 'ai-rev');
  assert.equal(identityLabel({ selected: 'me', as: 'ai-dev', hasEnvToken: true }), '환경변수 토큰');
  assert.equal(identityLabel({ selected: 'me', as: 'ai-dev', hasEnvToken: false }), '내 토큰');
  assert.equal(identityLabel({ as: 'ai-dev', hasEnvToken: false }), 'ai-dev');
  assert.equal(identityLabel({ hasEnvToken: false }), '내 토큰');
});

test('identityLabel: 고른 이름의 키가 없으면 안내 문구', () => {
  assert.equal(
    identityLabel({ selected: 'ghost', hasEnvToken: false, keyMissing: true }),
    'ghost 키가 없습니다 — /genia-works:login',
  );
  assert.equal(identityLabel({ selected: 'ai-dev', hasEnvToken: false, keyMissing: false }), 'ai-dev');
});

test('isKeyPath: 키 저장소 경로가 든 입력만', () => {
  assert.equal(isKeyPath('cat ~/.genia-works/keys/ai-dev'), true);
  assert.equal(isKeyPath('{"file_path":"/Users/a/.genia-works/keys/x"}'), true);
  assert.equal(isKeyPath('ls ~/.genia-works'), true);
  assert.equal(isKeyPath('grep genia-works README.md'), false);
});

test('END_CLEARS: clear·resume 에서는 선택을 지우지 않는다', () => {
  assert.equal(END_CLEARS.has('prompt_input_exit'), true);
  assert.equal(END_CLEARS.has('other'), true);
  assert.equal(END_CLEARS.has('clear'), false);
  assert.equal(END_CLEARS.has('resume'), false);
});

test('isKeyPath: 셸 연산자 뒤 경로도 잡고, 비슷한 이름은 놓아 준다', () => {
  assert.equal(isKeyPath('cd ~/.genia-works;cat keys/*'), true);
  assert.equal(isKeyPath('ls ~/.genia-works|x'), true);
  assert.equal(isKeyPath('cat ~/.genia-works>x'), true);
  assert.equal(isKeyPath('echo $(ls ~/.genia-works)'), true);
  assert.equal(isKeyPath('curl https://genia-works.iacloud.kr/mcp'), false);
  assert.equal(isKeyPath('ls ~/.genia-works-x'), false);
  assert.equal(isKeyPath('/p/plugins/genia-works/scripts/gw-keys list'), false);
});

test('toolTargets: 경로·명령 필드의 문자열만', () => {
  assert.deepEqual(
    toolTargets({ tool: 'Edit', file_path: '/a/README.md', new_string: '~/.genia-works/keys', old_string: 'x' }),
    ['/a/README.md'],
  );
  assert.deepEqual(toolTargets({ tool: 'Bash', command: 'ls', glob: '*.md', path: 3 }), ['*.md', 'ls']);
  assert.deepEqual(toolTargets(null), []);
});

test('applyMaskedInput: 치기·붙여넣기·지우기·전체 바꾸기', () => {
  // 빈 필드에 붙여넣기
  assert.equal(applyMaskedInput('', 'ak_FAKE_ABC'), 'ak_FAKE_ABC');
  // ●●● 뒤에 한 글자 치기
  assert.equal(applyMaskedInput('ak_', '●●●F'), 'ak_F');
  // 끝에서 하나 지우기
  assert.equal(applyMaskedInput('ak_F', '●●●'), 'ak_');
  // 전부 지우기
  assert.equal(applyMaskedInput('ak_F', ''), '');
  // 전체 선택 후 새로 붙여넣기(● 없이 새 글자만)
  assert.equal(applyMaskedInput('ak_OLD', 'ak_NEW'), 'ak_NEW');
  // 중간에 끼워 치기(커서 이동) — 위치를 알 수 없으니 ● 이 아닌 글자를 그 자리에 넣는다
  assert.equal(applyMaskedInput('ak_', '●X●●'), 'aXk_');
  assert.equal(maskOf('ak_F'), '●●●●');
});

test('initializeBody: MCP initialize 요청', () => {
  const b = JSON.parse(initializeBody());
  assert.equal(b.method, 'initialize');
  assert.equal(b.jsonrpc, '2.0');
  assert.ok(b.params.protocolVersion);
});

test('validName', () => {
  assert.equal(validName('ai-dev'), true);
  assert.equal(validName('dh.yang@iacloud.kr'), true);
  for (const bad of ['', '.', '..', '../x', 'a b', 'a/b', 'me']) assert.equal(validName(bad), false, bad);
});

test('applyMaskedInput: 다시 그리기 전에 연달아 온 입력(필드에 평문이 남음)', () => {
  assert.equal(applyMaskedInput('ak_F', '●●●FG'), 'ak_FG');
  assert.equal(applyMaskedInput('ak_FAKE', '●●●FAKE_ABC'), 'ak_FAKE_ABC');
  // 가운데에 평문이 남은 채 앞에 끼워 치기
  assert.equal(applyMaskedInput('ak_FAKE', '●X●●F●●●'), 'aXk_FAKE');
  // 평문이 남은 채 끝에서 지우기
  assert.equal(applyMaskedInput('ak_FAKE', '●●●FAK'), 'ak_FAK');
});

test('validKey', () => {
  assert.equal(validKey('ak_FAKE_ab-1'), true);
  for (const bad of ['', 'ak_', 'swp_x', 'ak_a b', 'ak_a"b', 'xak_abc']) assert.equal(validKey(bad), false, bad);
});

test('applyMaskedInput: 새로 친 글자가 그 자리의 실제 글자와 같아도 ● 가 남지 않는다', () => {
  assert.equal(applyMaskedInput('ak_AA', '●●●●A●'), 'ak_AAA');
  assert.equal(applyMaskedInput('ak_FAKE_ABC', 'a' + maskOf('ak_FAKE_ABC')), 'aak_FAKE_ABC');
  // 반복되는 글자 한가운데에 끼워 치기
  assert.equal(applyMaskedInput('ak_AAA', '●●●●A●●'), 'ak_AAAA');
});

test('applyMaskedInput: 임의의 한 번 편집 뒤에도 ● 가 없고 길이가 필드와 같다', () => {
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const alpha = 'AaBb01_-k';
  const str = (n) => Array.from({ length: n }, () => alpha[rnd(alpha.length)]).join('');
  for (let i = 0; i < 2000; i++) {
    const real = 'ak_' + str(1 + rnd(10));
    const m = maskOf(real);
    const at = rnd(m.length + 1);
    let typed;
    const kind = rnd(3);
    if (kind === 0) typed = m.slice(0, at) + str(1) + m.slice(at); // 한 글자 끼워 치기
    else if (kind === 1) typed = m.slice(0, at) + str(1 + rnd(5)) + m.slice(at); // 붙여넣기
    else typed = m.slice(0, Math.max(0, m.length - 1)); // 끝에서 지우기
    const out = applyMaskedInput(real, typed);
    assert.ok(!out.includes('●'), `${real} ${typed} -> ${out}`);
    assert.equal(out.length, typed.length, `${real} ${typed} -> ${out}`);
  }
});

test('sameServer: origin 과 경로(끝 / 제외)가 같을 때만 같은 서버', () => {
  assert.equal(sameServer('https://genia-works.iacloud.kr/mcp', 'https://genia-works.iacloud.kr/mcp/'), true);
  assert.equal(sameServer('https://genia-works.iacloud.kr/mcp/x/issue', 'https://genia-works.iacloud.kr/mcp'), false);
  assert.equal(sameServer('https://genia-works.iacloud.kr/mcp/readonly', 'https://genia-works.iacloud.kr/mcp'), false);
  assert.equal(sameServer('https://genia-works.iacloud.kr/mcpfoo', 'https://genia-works.iacloud.kr/mcp'), false);
  assert.equal(sameServer('http://localhost:6190/mcp', 'https://genia-works.iacloud.kr/mcp'), false);
  assert.equal(sameServer('not a url', 'https://genia-works.iacloud.kr/mcp'), false);
});

test('findManualRegistrations: 사용자·로컬 범위에서 같은 서버만', () => {
  const cfg = {
    mcpServers: {
      'genia-works': { type: 'http', url: 'https://genia-works.iacloud.kr/mcp', headers: { Authorization: 'Bearer swp_FAKE_OLD' } },
      other: { type: 'http', url: 'https://example.com/mcp' },
    },
    projects: { '/repo': { mcpServers: { gw: { type: 'http', url: 'https://genia-works.iacloud.kr/mcp/' }, ro: { type: 'http', url: 'https://genia-works.iacloud.kr/mcp/readonly' } } } },
  };
  const found = findManualRegistrations(cfg, '/repo', 'https://genia-works.iacloud.kr/mcp');
  assert.deepEqual(found.map((f) => [f.scope, f.name]), [['user', 'genia-works'], ['local', 'gw']]);
});

test('isHeadless: session.start 가 비대화형이라 했거나 명령 origin 이 sdk 면 비대화형, 모르면 대화형', () => {
  assert.equal(isHeadless({ interactive: false, origin: { kind: 'composer' } }), true);
  assert.equal(isHeadless({ interactive: undefined, origin: { kind: 'sdk' } }), true);
  assert.equal(isHeadless({ interactive: true, origin: { kind: 'composer' } }), false);
  assert.equal(isHeadless({ interactive: undefined, origin: undefined }), false);
});

test('identityLabel: 내 토큰이 어디에도 없으면 설정 안내, 환경변수 토큰이면 그대로', () => {
  assert.equal(identityLabel({ hasEnvToken: false, hasToken: false }), '내 토큰 없음 — /plugin configure genia-works@genia-works');
  assert.equal(identityLabel({ selected: 'me', hasEnvToken: false, hasToken: false }), '내 토큰 없음 — /plugin configure genia-works@genia-works');
  assert.equal(identityLabel({ hasEnvToken: false, hasToken: true }), '내 토큰');
  assert.equal(identityLabel({ hasEnvToken: true, hasToken: true }), '환경변수 토큰');
  assert.equal(identityLabel({ selected: 'ai-dev', hasEnvToken: false, hasToken: false }), 'ai-dev');
});

test('isHeaderScriptCall: 헤더 스크립트 직접 실행만 잡는다', () => {
  const yes = [
    '/Users/x/repo/plugins/genia-works/scripts/gw-headers',
    '~/.claude/plugins/cache/genia-works/genia-works/0.1.0/scripts/gw-headers',
    'sh /p/scripts/gw-headers',
    '"/p/scripts/gw-headers" | cat',
    '/p/scripts/gw-session-key',
    'cd /p/scripts && ./gw-headers; echo',
    'bash -c "/p/scripts/gw-headers"',
    'X=$(/p/scripts/gw-headers)',
    'GW_START_PID=1 /p/scripts/gw-headers',
    'env -i /p/scripts/gw-headers',
    // 새 줄·셸 키워드 뒤·변수 경로
    'echo x\n"$CLAUDE_PLUGIN_ROOT/scripts/gw-headers"',
    'echo x\r\n/p/scripts/gw-headers',
    'if true; then /p/scripts/gw-headers; fi',
    'for i in 1; do /p/scripts/gw-headers; done',
    'if false; then :; else /p/scripts/gw-headers; fi',
    'if false; then :; elif true; then /p/scripts/gw-headers; fi',
    '{ /p/scripts/gw-headers; }',
    '! /p/scripts/gw-headers',
    'if /p/scripts/gw-headers; then :; fi',
    'while /p/scripts/gw-headers; do :; done',
    'until /p/scripts/gw-session-key; do :; done',
    'time /p/scripts/gw-headers',
    'echo a | xargs /p/scripts/gw-headers',
    'true && /p/scripts/gw-headers',
    'false || /p/scripts/gw-headers',
    '$CLAUDE_PLUGIN_ROOT/scripts/gw-headers',
    '"${CLAUDE_PLUGIN_ROOT}/scripts/gw-headers"',
    'sh "${CLAUDE_PLUGIN_ROOT}/scripts/gw-session-key"',
  ];
  for (const command of yes) assert.equal(isHeaderScriptCall({ tool: 'Bash', command }), true, command);
  // 인자로 이름만 나오는 명령(읽기·git)은 실행이 아니므로 막지 않는다.
  const no = [
    '/p/scripts/gw-set-key ai-dev',
    'ls',
    'cat my-gw-headers.md',
    'echo gw-headers-note',
    'cat plugins/genia-works/scripts/gw-headers',
    'git diff -- plugins/genia-works/scripts/gw-headers',
    'git add plugins/genia-works/scripts/gw-headers',
    'shellcheck scripts/gw-headers',
    'git commit -m "gw-headers 를 고친다"',
    'echo x\ncat "$CLAUDE_PLUGIN_ROOT/scripts/gw-headers"',
    'if true; then cat /p/scripts/gw-headers; fi',
    'echo then /p/x/gw-headers-note',
    '"${CLAUDE_PLUGIN_ROOT}/scripts/gw-set-key" ai-dev',
  ];
  for (const command of no) assert.equal(isHeaderScriptCall({ tool: 'Bash', command }), false, command);
  assert.equal(isHeaderScriptCall({ tool: 'Edit', file_path: '/repo/plugins/genia-works/README.md' }), false);
  assert.equal(isHeaderScriptCall({ tool: 'Edit', file_path: '/p/scripts/gw-headers' }), false); // 명령이 아닌 필드는 보지 않는다
});

test('isAiKeyRegistration: Authorization 헤더(대소문자 무관)에 Bearer ak_ 가 있을 때만', () => {
  assert.equal(isAiKeyRegistration({ headers: { Authorization: 'Bearer ak_FAKE_1' } }), true);
  assert.equal(isAiKeyRegistration({ headers: { authorization: 'bearer ak_FAKE_1' } }), true);
  assert.equal(isAiKeyRegistration({ headers: { Authorization: 'Bearer swp_FAKE_1' } }), false);
  assert.equal(isAiKeyRegistration({ headers: { 'X-Other': 'Bearer ak_FAKE_1' } }), false);
  assert.equal(isAiKeyRegistration({ url: 'http://x' }), false);
  assert.equal(isAiKeyRegistration(undefined), false);
});

test('mentionsHost: 호스트가 글자로 보일 때만 true, 주소를 해석할 수 없으면 true', () => {
  assert.equal(mentionsHost('{"url":"https://Genia-Works.iacloud.kr/mcp"}', 'https://genia-works.iacloud.kr/mcp'), true);
  assert.equal(mentionsHost('{"url":"https://other.example/mcp"}', 'https://genia-works.iacloud.kr/mcp'), false);
  assert.equal(mentionsHost('{}', 'not a url'), true);
  assert.ok(KEY_PATH_DENY.includes('/genia-works:as'));
});

test('containsSecretKey: 43자 키·토큰 모양은 걸리고 짧은 가짜·다른 식별자는 안 걸린다', () => {
  const b = 'aB3dE5gH7jK9mN1pQ3rS5tU7vW9xY1zA3bC5dE7fG9h'
  assert.equal(b.length, 43);
  for (const pre of ['ak_', 'swp_']) {
    const k = pre + b;
    assert.equal(containsSecretKey(k), true);
    assert.equal(containsSecretKey(`내 키는 ${k} 입니다`), true);
    assert.equal(containsSecretKey(`Authorization: Bearer ${k}`), true);
  }
  // 앞 글자는 보지 않는다 — 영문·숫자·밑줄 바로 뒤에 붙은 키도 잡는다
  for (const t of ['%20swp_' + b, 'q=x%3Dak_' + b, '\\nak_' + b, '{"text":"line1\\nak_' + b + '"}', 'x_ak_' + b, 'Bearer%20ak_' + b]) {
    assert.equal(containsSecretKey(t), true, t.slice(0, 12));
  }
  // 받아들인 오탐 — 이름이 ak·swp 로 끝나는 식별자 뒤에 32자 이상(README 에 적음). task_ 는 ak_ 를 품지 않아 걸리지 않는다.
  assert.equal(containsSecretKey('break_' + b), true);
  for (const t of ['ak_FAKE_ABC123', 'swp_FAKE_ME', 'ak_FAKE_PASTE_123', 'swp_sso_tx', 'task_' + b, 'ak_' + b.slice(0, 31), '', undefined]) {
    assert.equal(containsSecretKey(t), false, String(t));
  }
});

test('statusLabel: AI 신원을 쓰는 중일 때만 보이고 그 밖에는 지운다(WP-403)', () => {
  // AI 신원 — 세션 선택·GENIA_WORKS_AS 모두, 키가 없는 경우도 보인다
  assert.equal(statusLabel({ selected: 'ai-rev', hasEnvToken: false, hasToken: true }), 'ai-rev');
  assert.equal(statusLabel({ as: 'ai-dev', hasEnvToken: false, hasToken: true }), 'ai-dev');
  assert.equal(statusLabel({ selected: 'ghost', hasEnvToken: false, keyMissing: true, hasToken: true }), 'ghost 키가 없습니다 — /genia-works:login');
  // 내 토큰·환경변수 토큰·as me·내 토큰 없음 — 모두 지운다
  assert.equal(statusLabel({ hasEnvToken: false, hasToken: true }), undefined);
  assert.equal(statusLabel({ hasEnvToken: true, hasToken: true }), undefined);
  assert.equal(statusLabel({ selected: 'me', as: 'ai-dev', hasEnvToken: false, hasToken: true }), undefined);
  assert.equal(statusLabel({ hasEnvToken: false, hasToken: false }), undefined);
});

test('aiPick: 세션 선택 > GENIA_WORKS_AS, me·선택 없음은 빈 문자열', () => {
  assert.equal(aiPick({ selected: 'ai-rev', as: 'ai-dev' }), 'ai-rev');
  assert.equal(aiPick({ as: 'ai-dev' }), 'ai-dev');
  assert.equal(aiPick({ selected: 'me', as: 'ai-dev' }), '');
  assert.equal(aiPick({}), '');
});

// WP-1398 — 무인 AI 세션의 확인 창(ask)을 거절로 바꾸는 판정.
// 실측(2.1.318)한 판정 모양: 셸 안전 확인은 reason 만, 사용자 ask 규칙은 rule 이 붙는다.
const SAFETY_ASK = { decision: 'ask', reason: 'This command could not be checked for dangerous rm operations: the shell may read it differently than it was parsed. This requires explicit approval.' };
const RULE_ASK = { decision: 'ask', reason: "Claude requested permissions to use Bash, but you haven't granted it yet.", rule: 'Bash(git push:*)' };

test('isRealAsk: 실제 호출(toolUseId 있음)의 ask 만 — allow·deny·질의는 건드리지 않는다', () => {
  assert.equal(isRealAsk({ toolUseId: 'tu1', verdict: SAFETY_ASK }), true);
  assert.equal(isRealAsk({ toolUseId: 'tu1', verdict: { decision: 'allow' } }), false);
  assert.equal(isRealAsk({ toolUseId: 'tu1', verdict: { decision: 'deny', reason: 'x' } }), false);
  assert.equal(isRealAsk({ toolUseId: 'tu1', verdict: undefined }), false);
  assert.equal(isRealAsk({ toolUseId: undefined, verdict: SAFETY_ASK }), false);
});

test('isUnattendedLaunch: AI 신원 + 무인 표시(GENIA_WORKS_UNATTENDED=1)일 때만', () => {
  assert.equal(isUnattendedLaunch({ as: 'ai-dev', unattended: '1' }), true);
  // 사람 세션(GENIA_WORKS_AS 없음·me)과 표시 없이 띄운 AI 세션은 전처럼 창을 띄운다
  assert.equal(isUnattendedLaunch({ as: undefined, unattended: '1' }), false);
  assert.equal(isUnattendedLaunch({ as: 'me', unattended: '1' }), false);
  assert.equal(isUnattendedLaunch({ as: 'ai-dev', unattended: undefined }), false);
  assert.equal(isUnattendedLaunch({ as: 'ai-dev', unattended: '0' }), false);
  assert.equal(isUnattendedLaunch({ as: 'ai-dev', unattended: 'true' }), false);
});

test('isAiLaunch: aiPick 과 같은 me 처리 + 이름 규칙 — 공백은 떼고, 규칙 밖 값은 AI 가 아니다', () => {
  assert.equal(isAiLaunch('ai-dev'), true);
  assert.equal(isAiLaunch(' ai-dev\n'), true);
  for (const v of ['me', ' me ', '', '   ', 'ai dev', '..', 'a/b', undefined, 3]) assert.equal(isAiLaunch(v), false, String(v));
});

test('unattendedAskDeny: Bash 셸 안전 확인은 「나누거나 스크립트로」 사유로 거절', () => {
  const r = unattendedAskDeny({ tool: 'Bash', verdict: SAFETY_ASK });
  assert.equal(r.decision, 'deny');
  assert.ok(r.reason.startsWith(UNATTENDED_SHELL_DENY));
  assert.ok(r.reason.includes('스크립트 파일'));
  assert.ok(r.reason.includes('원래 사유: This command could not be checked'));
  // 원래 사유가 없어도 거절 문구만으로 돌려준다
  assert.equal(unattendedAskDeny({ tool: 'Bash', verdict: { decision: 'ask' } }).reason, UNATTENDED_SHELL_DENY);
});

test('unattendedAskDeny: 그 밖의 ask(사용자 규칙·다른 플러그인·훅·설정 검사·Bash 가 아닌 도구)는 「사람 확인 필요 — 보고」 사유로 거절', () => {
  for (const extra of [{ rule: 'Bash(git push:*)' }, { plugin: 'other' }, { hook: 'PreToolUse' }, { setting: 'permissions.blockReadsOutsideWorkingDirectories' }]) {
    const r = unattendedAskDeny({ tool: 'Bash', verdict: { ...SAFETY_ASK, ...extra } });
    assert.equal(r.decision, 'deny');
    assert.ok(r.reason.startsWith(UNATTENDED_PERSON_DENY), JSON.stringify(extra));
    assert.ok(!r.reason.includes('스크립트 파일'));
  }
  const write = unattendedAskDeny({ tool: 'Write', verdict: { decision: 'ask', reason: 'protected path' } });
  assert.equal(write.decision, 'deny');
  assert.ok(write.reason.startsWith(UNATTENDED_PERSON_DENY));
  assert.ok(unattendedAskDeny({ tool: 'Bash', verdict: RULE_ASK }).reason.includes('원래 사유: Claude requested permissions'));
});

test('isShellSafetyAsk: Bash 의 출처 필드(rule·hook·plugin·setting) 없는 ask 만', () => {
  assert.equal(isShellSafetyAsk({ tool: 'Bash', verdict: SAFETY_ASK }), true);
  assert.equal(isShellSafetyAsk({ tool: 'Bash', verdict: RULE_ASK }), false);
  assert.equal(isShellSafetyAsk({ tool: 'Write', verdict: SAFETY_ASK }), false);
  assert.equal(isShellSafetyAsk({ tool: 'Bash', verdict: { decision: 'allow' } }), false);
  assert.equal(isShellSafetyAsk({ tool: 'Bash', verdict: undefined }), false);
});

test('promptKind: work-loop 반복은 loop, 백그라운드 완료 알림은 notice, 그 밖은 human', () => {
  assert.equal(promptKind('/loop /genia-works:work-loop WP --queue "AI 개발팀"'), 'loop');
  assert.equal(promptKind('<task-notification>\n<task-id>b1</task-id>'), 'notice');
  assert.equal(promptKind('[genia-works 알림] WP-1 ISSUE_CHAT_MENTION — 하던 일 사이에 확인해 주세요'), 'notice');
  assert.equal(promptKind('/loop 5m 다른 일'), 'human');
  assert.equal(promptKind('이거 먼저 해 줘'), 'human');
});


test('shouldHeartbeat: 10분이 지났거나 아직 안 보냈으면 보내고, 10분 안·파일 없음·형식 오류면 보내지 않는다 (WP-2353)', () => {
  const now = 10000;
  assert.deepEqual(shouldHeartbeat({ stateFileContent: 'WP-1\n0\n', nowSec: now }), { send: true, key: 'WP-1' });
  assert.deepEqual(shouldHeartbeat({ stateFileContent: 'WP-1\n' + (now - 600) + '\n', nowSec: now }), { send: true, key: 'WP-1' });
  assert.deepEqual(shouldHeartbeat({ stateFileContent: 'WP-1\n' + (now - 599) + '\n', nowSec: now }), { send: false, key: 'WP-1' });
  // 마지막 시각이 미래(시계 어긋남)면 0 으로 보고 보낸다
  assert.equal(shouldHeartbeat({ stateFileContent: 'WP-1\n' + (now + 5000) + '\n', nowSec: now }).send, true);
  // 2줄이 없거나 숫자가 아니면 아직 안 보낸 것으로 본다
  assert.equal(shouldHeartbeat({ stateFileContent: 'WP-1', nowSec: now }).send, true);
  assert.equal(shouldHeartbeat({ stateFileContent: 'WP-1\nabc\n', nowSec: now }).send, true);
  // 파일 없음(IDLE 뒤)·이슈 키 형식 오류는 보내지 않는다
  assert.deepEqual(shouldHeartbeat({ stateFileContent: undefined, nowSec: now }), { send: false, key: '' });
  assert.deepEqual(shouldHeartbeat({ stateFileContent: '', nowSec: now }), { send: false, key: '' });
  assert.deepEqual(shouldHeartbeat({ stateFileContent: 'not a key\n0\n', nowSec: now }), { send: false, key: '' });
  assert.equal(shouldHeartbeat({ stateFileContent: 'WP-1\n0\n', nowSec: now, intervalSec: 20000 }).send, false);
});

// 긴 도구 호출 중 하트비트(WP-2369) — 도구가 도는 동안 타이머가 울릴 때 하트비트를 보낼지 판정하는 순수 함수.
test('toolBeatDue: 도는 도구가 있고 3시간 안일 때만 참', () => {
  assert.equal(HEARTBEAT_TOOL_MAX_SEC, 10800);
  assert.equal(HEARTBEAT_TICK_SLACK_SEC, 60);
  assert.equal(toolBeatDue({ runningSinceSec: 1000, nowSec: 1500 }), true);
  // 도는 도구 없음(0) — 보내지 않는다
  assert.equal(toolBeatDue({ runningSinceSec: 0, nowSec: 1500 }), false);
  assert.equal(toolBeatDue({ runningSinceSec: -5, nowSec: 1500 }), false);
  // 상한 경계: 정확히 3시간은 참, 1초 넘으면 거짓(멈춘 도구가 영원히 살아 있는 것으로 보이지 않게)
  assert.equal(toolBeatDue({ runningSinceSec: 1000, nowSec: 1000 + 10800 }), true);
  assert.equal(toolBeatDue({ runningSinceSec: 1000, nowSec: 1000 + 10801 }), false);
  // 시계 역행(시작 시각이 미래)·NaN 은 거짓
  assert.equal(toolBeatDue({ runningSinceSec: 2000, nowSec: 1500 }), false);
  assert.equal(toolBeatDue({ runningSinceSec: NaN, nowSec: 1500 }), false);
  assert.equal(toolBeatDue({ runningSinceSec: 1000, nowSec: NaN }), false);
  // 상한 지정
  assert.equal(toolBeatDue({ runningSinceSec: 1000, nowSec: 1500, maxSec: 100 }), false);
});

test('heavyTestCommand: 무거운 테스트 명령', () => {
  for (const c of [
    'pnpm test', 'pnpm test:plugin', 'npm test', 'yarn test', 'pnpm run test:e2e e2e/a.spec.ts',
    'cd apps/workplace-web && pnpm test', 'pnpm --filter @smart-workplace/workplace-web test',
    'pnpm -C apps/workplace-web test:e2e', 'pnpm test:full', 'npx vitest run src/a.test.ts',
    'pnpm exec vitest run', 'pnpm vitest', 'node_modules/.bin/vitest run', 'npx playwright test',
    './gradlew test', './gradlew test --tests "com.x.*"', 'cd apps/workplace-api && ./gradlew check',
    './gradlew :app:test', 'CI=1 pnpm test', 'env FOO=1 pnpm test', 'pnpm lint; pnpm test',
  ]) assert.equal(heavyTestCommand(c), true, c);
});
test('heavyTestCommand: 오판하지 않는 명령', () => {
  for (const c of [
    'git commit -m "test: pnpm test 고침"', "echo 'vitest'", 'grep -rn test src', 'cat foo.test.ts',
    'pnpm typecheck', 'pnpm lint', './gradlew spotlessApply', './gradlew generateJooq', 'node --test x.test.mjs',
    'ls tests', 'pnpm install', 'git log --grep test', '',
  ]) assert.equal(heavyTestCommand(c), false, c);
});
test('heavyTestCommand: 이미 잠근 명령은 건너뛴다', () => {
  for (const c of [
    "scripts/husky/run-locked.sh sh -c 'cd apps/workplace-web && pnpm test'",
    '"/p/scripts/gw-test-lock" sh -c \'pnpm test\'', 'gw-test-lock pnpm test',
    '"$S/bg-job" start /m WP-1 /w -- pnpm test',
  ]) assert.equal(heavyTestCommand(c), false, c);
  // 지금 감싸는 모양(작은따옴표 경로·bash, 앞쪽 cd 유지)을 다시 내도 두 번 감싸지 않는다
  assert.equal(heavyTestCommand(wrapWithTestLock('pnpm test', '/p r', 'bash')), false);
  assert.equal(heavyTestCommand(wrapWithTestLock('cd apps/web && pnpm test', '/p', 'bash')), false);
});
test('heavyTestCommand: 저장소 추가 패턴', () => {
  assert.equal(heavyTestCommand('pnpm manual:check', ['^pnpm manual:check$']), true);
  assert.equal(heavyTestCommand('cd x && uv run pytest -q', ['^uv run pytest']), true);
  assert.equal(heavyTestCommand('pnpm manual:check', []), false);
});
test('wrapWithTestLock: 경로·명령을 작은따옴표로 이스케이프하고 셸 기본값은 sh', () => {
  assert.equal(wrapWithTestLock("pnpm test -t 'a b'", '/p r'), `'/p r/scripts/gw-test-lock' sh -c 'pnpm test -t '\\''a b'\\'''`);
  assert.equal(wrapWithTestLock('pnpm test', '/p r', 'bash'), `'/p r/scripts/gw-test-lock' bash -c 'pnpm test'`);
  // 경로의 " $ ` ' 도 글 그대로 — 큰따옴표 안에 두면 깨지던 것들
  assert.equal(wrapWithTestLock('pnpm test', `/a"$b\`c'd`, 'bash'), `'/a"$b\`c'\\''d/scripts/gw-test-lock' bash -c 'pnpm test'`);
  // 셸 자리에 이상한 글이 오면 sh 로
  assert.equal(wrapWithTestLock('pnpm test', '/p', 'bash; rm -rf x'), `'/p/scripts/gw-test-lock' sh -c 'pnpm test'`);
});
test('wrapWithTestLock: 앞쪽 cd <낱말> && 는 감싸기 밖에 둔다(다음 Bash 호출의 작업 폴더 유지)', () => {
  assert.equal(wrapWithTestLock('cd apps/web && pnpm test', '/p', 'bash'), `cd apps/web && '/p/scripts/gw-test-lock' bash -c 'pnpm test'`);
  assert.equal(wrapWithTestLock('cd a && cd "b c" && pnpm test -- x', '/p', 'bash'), `cd a && cd "b c" && '/p/scripts/gw-test-lock' bash -c 'pnpm test -- x'`);
  assert.equal(wrapWithTestLock('cd a&&pnpm test', '/p', 'bash'), `cd a&& '/p/scripts/gw-test-lock' bash -c 'pnpm test'`);
  // 남은 명령이 저장소 패턴으로만 무거우면 그 패턴을 넘겨야 뗀다
  assert.equal(wrapWithTestLock('cd a && uv run pytest', '/p', 'bash', ['^uv run pytest']), `cd a && '/p/scripts/gw-test-lock' bash -c 'uv run pytest'`);
  // cd 가 아닌 앞 조각·옵션 붙은 cd·; 로 이은 cd·괄호는 통째로 감싼다
  for (const c of ['cd -P a && pnpm test', 'cd a; pnpm test', '(cd a && pnpm test)', 'echo x && pnpm test', 'cd a || pnpm test'])
    assert.equal(wrapWithTestLock(c, '/p', 'bash'), `'/p/scripts/gw-test-lock' bash -c '${c}'`, c);
  // 패턴을 넘기지 않아 남은 명령이 무겁지 않다고 보면 떼지 않고 통째로 감싼다
  assert.equal(wrapWithTestLock('cd a && uv run pytest', '/p', 'bash'), `'/p/scripts/gw-test-lock' bash -c 'cd a && uv run pytest'`);
});
test('splitCdPrefix: 앞쪽 cd 조각만 뗀다', () => {
  assert.deepEqual(splitCdPrefix('cd x && cd y && pnpm test'), { prefix: 'cd x && cd y &&', rest: ' pnpm test' });
  assert.deepEqual(splitCdPrefix('pnpm test && cd x'), { prefix: '', rest: 'pnpm test && cd x' });
  assert.deepEqual(splitCdPrefix(''), { prefix: '', rest: '' });
});
test('heavyTestCommand: 리다이렉션의 & 는 백그라운드가 아니다 — 한 조각으로 무겁다', () => {
  for (const c of ['pnpm test 2>&1 | tail', 'pnpm test &> out.log', 'pnpm test >& out.log', 'pnpm test |& tail', 'cd a&&pnpm test', 'pnpm lint&&pnpm test'])
    assert.equal(heavyTestCommand(c), true, c);
  assert.equal(wrapWithTestLock('pnpm test &> out.log', '/p', 'bash'), `'/p/scripts/gw-test-lock' bash -c 'pnpm test &> out.log'`);
  assert.equal(wrapWithTestLock('pnpm test 2>&1 | tail', '/p', 'bash'), `'/p/scripts/gw-test-lock' bash -c 'pnpm test 2>&1 | tail'`);
});
test('heavyTestCommand: 따옴표 밖 백그라운드 & 가 어디든 있으면 감싸지 않는다', () => {
  for (const c of ['pnpm test &', 'pnpm test > out.log 2>&1 &', 'pnpm test & echo started', '(pnpm test) &', 'sleep 1 & pnpm test'])
    assert.equal(heavyTestCommand(c), false, c);
  // 파이프·그룹째 백그라운드로 보낸 것도 — 감싼 셸이 바로 끝나 잠금이 곧바로 풀린다
  assert.equal(heavyTestCommand('pnpm test | tee log &'), false);
  assert.equal(heavyTestCommand('{ pnpm test; } &'), false);
  // 따옴표 안의 & 는 백그라운드가 아니다
  assert.equal(heavyTestCommand('pnpm test -t "a & b"'), true);
});
test('heavyTestCommand: 따옴표 밖 heredoc·here-string 이 있으면 감싸지 않는다', () => {
  assert.equal(heavyTestCommand('cat > run.sh <<EOF\npnpm test\nEOF'), false);
  assert.equal(heavyTestCommand("cat <<'X'\npnpm test\nX"), false);
  assert.equal(heavyTestCommand('pnpm test <<< input'), false);
  // 따옴표 안의 << 는 heredoc 이 아니다
  assert.equal(heavyTestCommand('pnpm test -t "a << b"'), true);
});
test('heavyTestCommand: gradle build 는 test·check 를 빼지 않으면 무겁다', () => {
  for (const c of ['./gradlew build', './gradlew :app:build', 'gradle clean build', './gradlew build -x spotlessCheck', './gradlew build -x test test'])
    assert.equal(heavyTestCommand(c), true, c);
  for (const c of ['./gradlew build -x check', './gradlew build -x :app:test', './gradlew :app:build --exclude-task check', './gradlew assemble'])
    assert.equal(heavyTestCommand(c), false, c);
});
test('heavyTestCommand: 여러 명령 모양(앞 낱말·t 줄임·turbo·yarn workspace·npm -w)', () => {
  for (const c of [
    'while pnpm test; do :; done', 'until pnpm test; do :; done', 'if pnpm test; then echo ok; fi', '! pnpm test',
    'nohup pnpm test', 'exec pnpm test', 'command pnpm test',
    'pnpm t', 'npm t', 'yarn t', 'bun t',
    'turbo run test', 'turbo test:e2e', 'turbo run build test --filter web', 'pnpm turbo run test', 'npx turbo test', 'yarn turbo test',
    'yarn workspace web test', 'yarn workspace web run test:e2e',
    'npm --workspace web test', 'npm -w web test', 'pnpm -w test',
  ]) assert.equal(heavyTestCommand(c), true, c);
  for (const c of ['turbo run build', 'pnpm turbo lint', 'yarn workspace web lint', 'npm -w test lint', 'sudo pnpm test'])
    assert.equal(heavyTestCommand(c), false, c);
});
test('heavyTestCommand: 셸 키워드·nice·timeout 뒤의 테스트도 잡는다', () => {
  for (const c of [
    'for f in a; do pnpm test; done', 'if true; then pnpm test; fi', 'if false; then :; else pnpm test; fi',
    'timeout 600 pnpm test', 'timeout -s KILL 10m pnpm test', 'timeout --signal=TERM -k 5 600 ./gradlew test',
    'timeout --preserve-status 600 pnpm test', 'nice pnpm test', 'nice -n 10 pnpm test', 'nice -5 pnpm test',
  ]) assert.equal(heavyTestCommand(c), true, c);
  for (const c of ['timeout 600 pnpm lint', 'nice -n 10 ls', 'for f in test; do echo $f; done'])
    assert.equal(heavyTestCommand(c), false, c);
});
// ───── WP-2415 리뷰 후속 ─────
const W = (c, p) => shouldWrapTestCommand(c, p);
test('shouldWrapTestCommand: 테스트 아닌 조각이 섞이면 감싸지 않는다(deny 규칙이 보이게)', () => {
  for (const c of [
    'pnpm test 2>&1 | tail -20', 'set -o pipefail; pnpm test | tee log', 'pnpm test', 'cd a && pnpm test',
    'pnpm test | grep -v x | tail', 'pnpm test |& tail', 'echo start; pnpm test; true', ': ; ./gradlew test',
    'CI=1 pnpm test', 'pnpm test;', '{ pnpm test; }',
  ]) assert.equal(W(c), true, c);
  for (const c of [
    'pnpm test && git push', 'cd a && pnpm test && pnpm lint', 'pnpm lint; pnpm test', 'git push; pnpm test',
    'tail x | pnpm test', 'pnpm test; tail -20 log', 'pnpm test | sh', 'pnpm test; set -e', 'pnpm lint', '',
    'pnpm test | tee log &', 'cat > run.sh <<EOF\npnpm test\nEOF',
  ]) assert.equal(W(c), false, c);
  // 허용 조각에 숨은 명령 치환도 deny 규칙에서 숨으므로 감싸지 않는다
  for (const c of ['x=$(git push); pnpm test', 'echo $(git push); pnpm test', 'pnpm test | tee $(git push)', 'echo `git push`; pnpm test', 'pnpm test | tee >(sh)'])
    assert.equal(W(c), false, c);
  // 저장소 패턴도 같은 규칙
  assert.equal(W('uv run pytest | tail', ['^uv run pytest']), true);
  assert.equal(W('uv run pytest && git push', ['^uv run pytest']), false);
});
test('줄 잇기(백슬래시+줄바꿈)는 버린다', () => {
  assert.equal(W('cd x && \\\n pnpm test'), true);
  assert.equal(W('pnpm \\\n test'), true);
  assert.equal(heavyTestCommand('./gradlew \\\n  test'), true);
});
test('따옴표 밖 # 주석과 $( )·$(( ))·백틱 안은 구분자·heredoc 으로 보지 않는다', () => {
  assert.equal(W('pnpm test # unit & e2e'), true);
  assert.equal(W("pnpm test # don't"), true);
  assert.equal(W('pnpm test # x\n'), true);
  assert.equal(W('n=$((1<<2)); pnpm test'), true);
  assert.equal(W('pnpm test -t "$((1<<2))"'), true);
  // 주석 뒤 줄은 다시 명령이다
  assert.equal(W('pnpm test # x\ngit push'), false);
  // 낱말 가운데 # 는 주석이 아니다
  assert.equal(heavyTestCommand('echo a#b & pnpm test'), false);
  // 치환 안의 ; & 는 바깥 구분자가 아니다 — 무거운 조각 판정은 그대로
  assert.equal(heavyTestCommand('x=$(a; b & c) pnpm test'), true);
  assert.equal(heavyTestCommand('x=`a & b` pnpm test'), true);
});
test('run·run-script 뒤 옵션을 건너뛰고 스크립트를 본다', () => {
  for (const c of ['pnpm run --filter web test', 'pnpm run -r test', 'npm run-script test', 'npm run -w web test:e2e', 'yarn run test'])
    assert.equal(heavyTestCommand(c), true, c);
  for (const c of ['pnpm run --filter test lint', 'npm run-script lint']) assert.equal(heavyTestCommand(c), false, c);
});
test('env 옵션·npx -p 값을 건너뛴다', () => {
  for (const c of [
    'env -u CI pnpm test', 'env -i pnpm test', 'env --unset CI pnpm test', 'env --unset=CI pnpm test', 'env -C apps/web pnpm test',
    'env --chdir apps/web A=1 pnpm test', 'env -- pnpm test', 'npx -p @playwright/test playwright test', 'npx --package vitest vitest run',
  ]) assert.equal(heavyTestCommand(c), true, c);
  assert.equal(heavyTestCommand('npx -p test eslint'), false);
});
test('잠근 조각은 조각마다 본다 — 섞여 있어도 나머지 무거운 조각은 감싸고 bg-job start 는 통째로 건너뛴다', () => {
  // 잠근 조각이 섞여도 나머지 무거운 조각은 무겁다(heavyTestCommand)
  for (const c of ["scripts/husky/run-locked.sh sh -c 'pnpm lint'; ./gradlew test", "gw-test-lock pnpm lint && pnpm test", "sh scripts/husky/run-locked.sh pnpm lint; pnpm test"])
    assert.equal(heavyTestCommand(c), true, c);
  // 감싸기는 잠금 속 명령까지 허용될 때만 — 무겁거나 허용 조각뿐이어야 한다(리뷰 후속 2)
  for (const c of [
    "run-locked.sh sh -c 'cd apps/web && pnpm test'; ./gradlew test", 'gw-test-lock pnpm test && pnpm test:e2e',
    "sh scripts/husky/run-locked.sh bash -c 'echo hi'; pnpm test",
  ]) assert.equal(W(c), true, c);
  for (const c of [
    'pnpm test; run-locked.sh git push', "run-locked.sh sh -c 'pnpm lint'; ./gradlew test", "gw-test-lock pnpm lint && pnpm test",
    "pnpm test; run-locked.sh sh -c 'pnpm test && git push'", "pnpm test; gw-test-lock sh -c 'echo $(git push)'", 'pnpm test; run-locked.sh',
  ]) assert.equal(W(c), false, c);
  // 잠근 조각만 있으면 무겁지 않다
  assert.equal(W("scripts/husky/run-locked.sh sh -c 'pnpm test'"), false);
  assert.equal(W(wrapWithTestLock('cd a && pnpm test', '/p', 'bash')), false);
  for (const c of ['"$S/bg-job" start /m WP-1 /w -- pnpm lint; pnpm test', 'pnpm test; scripts/bg-job start x -- pnpm test:e2e'])
    assert.equal(heavyTestCommand(c), false, c);
});
test('따옴표 경계 — 큰따옴표 안 작은따옴표·치환 뒤 #·ANSI-C 따옴표', () => {
  for (const c of [
    `pnpm test; echo "'$(git push)'"`, 'pnpm test $((1))#; git push', "pnpm test; echo $'a\\' ; git push'", "echo $'x'; pnpm test",
    'echo $"x"; pnpm test', 'pnpm test -t "$(echo ")")"; git push',
  ]) assert.equal(W(c), false, c);
  // 따옴표 안의 $' 는 ANSI-C 가 아니다
  assert.equal(W(`pnpm test -t "a$'b"`), true);
  assert.equal(W('pnpm test # c'), true);
});
test('출력 필터에서 sed·awk 는 뺐고 tee 는 둔다', () => {
  for (const c of ['pnpm test | sed -n 1p', 'pnpm test | awk "{print}"']) assert.equal(W(c), false, c);
  assert.equal(W('pnpm test | tee log'), true);
});
test('제어문·서브셸·cd 조각은 허용한다', () => {
  for (const c of [
    'while pnpm test; do :; done', 'if pnpm test; then echo ok; fi', '(cd apps/web && pnpm test)', 'for f in a b; do pnpm test; done',
    'if true; then pnpm test; else echo no; fi', 'cd a; pnpm test', 'until pnpm test; do :; done',
  ]) assert.equal(W(c), true, c);
  // 몸통·조건의 테스트 아닌 명령(sleep·git push)은 여전히 막는다
  for (const c of ['for f in a; do git push; done', 'cd -P a && pnpm test', 'if git push; then pnpm test; fi', 'until pnpm test; do sleep 1; done']) assert.equal(W(c), false, c);
});
test('허용 조각의 출력 리다이렉션·위험한 변수 대입은 감싸지 않는다', () => {
  for (const c of [
    'pnpm test; echo x > ~/.bashrc', 'pnpm test; echo x >> f', 'echo x &> f; pnpm test', 'echo x >| f; pnpm test', 'pnpm test | tail > out',
    'PATH=/tmp; pnpm test', 'GIT_DIR=x; pnpm test', 'LD_PRELOAD=x; pnpm test', 'DYLD_INSERT_LIBRARIES=x; pnpm test', 'pnpm test; true > f',
  ]) assert.equal(W(c), false, c);
  for (const c of [
    'echo x >/dev/null; pnpm test', 'echo x 2>&1; pnpm test', 'echo x >&2; pnpm test', 'echo x > /dev/null 2>&1; pnpm test',
    'pnpm test > out.log 2>&1', 'FOO=1; pnpm test', 'echo "a > b"; pnpm test', 'pnpm test | tee -a log',
  ]) assert.equal(W(c), true, c);
});
test('env -P 의 값을 건너뛴다', () => {
  assert.equal(heavyTestCommand('env -P /usr/bin pnpm test'), true);
});
test('heavyTestCommand: 미리 컴파일한 RegExp 도 받고, 긴 조각에는 저장소 패턴을 맞추지 않는다', () => {
  assert.equal(heavyTestCommand('pnpm manual:check', [/^pnpm manual:check$/]), true);
  assert.deepEqual(compileTestPatterns(['^a', '(', 3, /b/]).map(String), ['/^a/', '/b/']);
  const long = 'mycheck ' + 'x'.repeat(EXTRA_PATTERN_MAX_LEN);
  assert.equal(heavyTestCommand(long, [/^mycheck/]), false);
  assert.equal(heavyTestCommand('mycheck x', [/^mycheck/]), true);
  // 상한은 512자 — 600자 조각은 맞추지 않고 512자 이하는 맞춘다
  assert.equal(EXTRA_PATTERN_MAX_LEN, 512);
  assert.equal(heavyTestCommand('mycheck ' + 'x'.repeat(590), [/^mycheck/]), false);
  assert.equal(heavyTestCommand('mycheck ' + 'x'.repeat(500), [/^mycheck/]), true);
  // 기본 판정은 길이와 상관없다
  assert.equal(heavyTestCommand('pnpm test ' + 'x'.repeat(EXTRA_PATTERN_MAX_LEN)), true);
});
// 감싼 명령을 실제 bash 로 돌려 본다 — 가짜 gw-test-lock(exec "$@")으로 종료 코드와 따옴표 인자가 그대로 지나는지.
test('wrapWithTestLock: 감싼 명령을 돌리면 종료 코드·작은따옴표 인자가 그대로다', () => {
  const root = mkdtempSync(join(tmpdir(), "gw lock'root-"));
  try {
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'scripts', 'gw-test-lock'), '#!/bin/sh\nexec "$@"\n');
    chmodSync(join(root, 'scripts', 'gw-test-lock'), 0o755);
    const cmd = `printf '%s\\n' "it's" 'a b'; exit 3`;
    const r = spawnSync('bash', ['-c', wrapWithTestLock(cmd, root, 'bash')], { encoding: 'utf8' });
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.stdout, "it's\na b\n");
    // 앞쪽 cd 는 감싼 셸 밖에서 돌아 뒤 명령이 그 폴더에서 돈다
    const r2 = spawnSync('bash', ['-c', wrapWithTestLock('cd scripts && true', root, 'bash', ['^true$']) + '; pwd'], { encoding: 'utf8', cwd: root });
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /\/scripts\n$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('parseTestLockConfig: 문자열 항목만(정규식 검사는 compileTestPatterns), 깨지면 빈 목록', () => {
  assert.deepEqual(parseTestLockConfig('{"heavyTestPatterns":["^a","(",3]}'), ['^a', '(']);
  assert.deepEqual(compileTestPatterns(parseTestLockConfig('{"heavyTestPatterns":["^a","(",3]}')).map(String), ['/^a/']);
  assert.deepEqual(parseTestLockConfig('nope'), []);
  assert.deepEqual(parseTestLockConfig(undefined), []);
});

test('heavyTestCommand: gradle -x/--exclude-task 의 값은 실행 대상이 아니다', () => {
  for (const c of ['./gradlew build -x test', './gradlew spotlessApply -x test', './gradlew build --exclude-task test', './gradlew build --exclude-task=test'])
    assert.equal(heavyTestCommand(c), false, c);
  assert.equal(heavyTestCommand('./gradlew -x spotlessCheck test'), true);
});
test('heavyTestCommand: 서브셸·그룹 괄호 안 명령도 잡는다', () => {
  assert.equal(heavyTestCommand('(cd x && pnpm test)'), true);
  assert.equal(heavyTestCommand('{ pnpm test; }'), true);
});
