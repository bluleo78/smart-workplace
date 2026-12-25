// WP-3602: 「지금 실행」 이어 처리의 허락 대조 — 지우기 도구는 대상을(일정은 범위까지), 그 밖의 도구는 이름만 본다.
import { describe, expect, it } from 'vitest';
import { leftoverPermits, NO_PERMIT, permitCovers, slimPermits, takePermit, type RecurringPermit } from './recurring-permits.js';

const D1 = '2026-06-15T00:00:00Z';
const D1k = '2026-06-15T09:00:00+09:00';
const D1n = '2026-06-15T09:00:00';
const D0 = '2026-06-08T00:00:00Z';
const D2 = '2026-06-22T00:00:00Z';

// 일정 7번 지우기의 인자 — 범위와 회차.
const del = (scope: string, occurrenceDate?: string, eventId = 7) => ({
  eventId,
  scope,
  ...(occurrenceDate ? { occurrenceDate } : {}),
});
const A = del('ALL');
const T = del('THIS');
const F = del('THIS_AND_FOLLOWING');
const TD = (d: string) => del('THIS', d);
const FD = (d: string) => del('THIS_AND_FOLLOWING', d);
const permit = (args?: Record<string, unknown> | null): RecurringPermit => ({ tool: 'delete_event', args });

describe('permitCovers — delete_event', () => {
  it.each<[string, Record<string, unknown> | null | undefined, unknown, boolean]>([
    ['A ⊇ A', A, A, true],
    ['A ⊇ F+D1', A, FD(D1), true],
    ['A ⊇ T+D1', A, TD(D1), true],
    ['A ⊇ T', A, T, true],
    ['F+D1 ⊇ F+D1k', FD(D1), FD(D1k), true],
    ['F+D1 ⊇ F+D2', FD(D1), FD(D2), true],
    ['F+D1 ⊇ T+D2', FD(D1), TD(D2), true],
    ['F+D1 ⊇ T+D1n', FD(D1), TD(D1n), true],
    ['F+D1 ⊇ T', FD(D1), T, true],
    ['F+D1 ⊉ A', FD(D1), A, false],
    ['F+D1 ⊉ F+D0', FD(D1), FD(D0), false],
    ['F+D1 ⊉ T+D0', FD(D1), TD(D0), false],
    ['T+D1 ⊇ T+D1k', TD(D1), TD(D1k), true],
    ['T+D1 ⊇ T', TD(D1), T, true],
    ['T+D1 ⊉ T+D2', TD(D1), TD(D2), false],
    ['T+D1 ⊉ F+D1', TD(D1), FD(D1), false],
    ['T+D1 ⊉ A', TD(D1), A, false],
    ['T ⊇ T', T, T, true],
    ['T ⊉ T+D1', T, TD(D1), false],
    ['T ⊉ F+D1', T, FD(D1), false],
    ['T ⊉ A', T, A, false],
    ['F(회차 없음) ⊇ T', F, T, true],
    ['F(회차 없음) ⊉ F+D1', F, FD(D1), false],
    ['F(회차 없음) ⊉ A', F, A, false],
    ['A ⊉ 다른 일정 A', A, del('ALL', undefined, 8), false],
    ['A ⊉ 다른 일정 T', A, del('THIS', undefined, 8), false],
    ['인자 없음 ⊉ T', undefined, T, false],
    ['인자 null ⊉ A', null, A, false],
    ['A ⊉ 범위 없는 호출', A, { eventId: 7 }, false],
    ['F+D1 ⊉ 읽을 수 없는 회차', FD(D1), FD('읽을 수 없는 글'), false],
    ['A ⊉ 읽을 수 없는 회차', A, TD('2026-06-15'), false],
  ])('%s', (_name, args, call, expected) => {
    expect(permitCovers(permit(args), 'delete_event', call)).toBe(expected);
  });
});

describe('permitCovers — 연락처·사용자 그룹 지우기', () => {
  it.each([
    ['delete_external_contact', 'externalId'],
    ['delete_user_group', 'groupId'],
  ])('%s 는 허락한 대상만 들어간다', (tool, key) => {
    const p = { tool, args: { [key]: 5 } };
    expect(permitCovers(p, tool, { [key]: 5 })).toBe(true);
    expect(permitCovers(p, tool, { [key]: 6 })).toBe(false);
    expect(permitCovers(p, tool, {})).toBe(false);
    expect(permitCovers({ tool, args: null }, tool, { [key]: 5 })).toBe(false);
  });
});

// opencode 는 설정 글의 {env:…}·{file:…} 를 치환한다 — 대조에 쓰는 인자만 싣는다.
describe('slimPermits', () => {
  it('지우기 도구는 대조에 쓰는 인자만, 그 밖의 도구는 이름만 남긴다', () => {
    const note = '{file:/etc/passwd}';
    expect(
      slimPermits([
        { tool: 'send_mail', args: { bodyText: note } },
        { tool: 'delete_event', args: { ...TD(D1), note } },
        { tool: 'delete_external_contact', args: { externalId: 5, note } },
        { tool: 'delete_user_group', args: { groupId: 4, note } },
        { tool: 'delete_event', args: null },
      ]),
    ).toEqual([
      { tool: 'send_mail' },
      { tool: 'delete_event', args: TD(D1) },
      { tool: 'delete_external_contact', args: { externalId: 5 } },
      { tool: 'delete_user_group', args: { groupId: 4 } },
      { tool: 'delete_event' },
    ]);
  });
});

describe('permitCovers — 그 밖의 도구', () => {
  it.each<[string, RecurringPermit['args']]>([
    ['인자 다름', { subject: '주간 보고' }],
    ['인자 null', null],
    ['인자 없음', undefined],
  ])('이름만 본다(%s)', (_name, args) => {
    expect(permitCovers({ tool: 'send_mail', args }, 'send_mail', { subject: '다른 제목' })).toBe(true);
  });

  it('도구 이름이 다르면 들어가지 않는다', () => {
    expect(permitCovers({ tool: 'send_mail', args: A }, 'delete_event', A)).toBe(false);
  });
});

describe('takePermit', () => {
  it('똑같은 허락을 먼저 써 넓은 허락을 남긴다', () => {
    const permits = [permit(A), permit(TD(D1))];
    expect(takePermit(permits, 'delete_event', TD(D1k))).toEqual(permit(TD(D1)));
    expect(permits).toEqual([permit(A)]);
  });

  it('똑같은 허락이 없으면 좁은 것을 먼저 쓴다', () => {
    const permits = [permit(A), permit(FD(D1))];
    expect(takePermit(permits, 'delete_event', TD(D2))).toEqual(permit(FD(D1)));
    expect(permits).toEqual([permit(A)]);
  });

  it.each([
    ['이른 것이 앞', [FD(D1), FD(D2)]],
    ['늦은 것이 앞', [FD(D2), FD(D1)]],
  ])('이후 회차 허락이 둘이면 회차가 늦은 것을 먼저 쓴다(%s)', (_name, args) => {
    const permits = args.map(permit);
    expect(takePermit(permits, 'delete_event', TD('2026-06-29T00:00:00Z'))).toEqual(permit(FD(D2)));
    expect(permits).toEqual([permit(FD(D1))]);
  });

  it('들어가는 허락이 없으면 undefined 이고 배열은 그대로다', () => {
    const permits = [permit(TD(D1))];
    expect(takePermit(permits, 'delete_event', A)).toBeUndefined();
    expect(permits).toEqual([permit(TD(D1))]);
  });

  it('인자가 똑같은 허락을 먼저 쓴다(키 순서는 상관없다)', () => {
    const first = { tool: 'send_mail', args: { subject: 'a', to: ['x@y.z'] } };
    const second = { tool: 'send_mail', args: { subject: 'b', to: ['x@y.z'] } };
    const permits = [first, second];
    expect(takePermit(permits, 'send_mail', { to: ['x@y.z'], subject: 'b' })).toBe(second);
    expect(permits).toEqual([first]);
  });

  it('똑같은 것이 없으면 같은 도구 허락 둘은 앞에서부터 하나씩 빠진다', () => {
    const first = { tool: 'send_mail', args: { subject: 'a' } };
    const second = { tool: 'send_mail', args: { subject: 'b' } };
    const permits = [first, second];
    expect(takePermit(permits, 'send_mail', { subject: 'z' })).toBe(first);
    expect(takePermit(permits, 'send_mail', { subject: 'z' })).toBe(second);
    expect(takePermit(permits, 'send_mail', { subject: 'z' })).toBeUndefined();
  });

  it('똑같은 것이 없으면 받는 사람이 같은 메일 허락을 먼저 쓴다(순서·대소문자는 상관없다)', () => {
    const first = { tool: 'send_mail', args: { to: ['x@y.z'], subject: 'a' } };
    const second = { tool: 'send_mail', args: { to: ['p@y.z', 'q@y.z'], subject: 'b' } };
    const permits = [first, second];
    expect(takePermit(permits, 'send_mail', { to: ['Q@y.z', 'p@y.z'], subject: '바꾼 제목' })).toBe(second);
    expect(permits).toEqual([first]);
  });
});

// 다시 물을 때 넘길 허락 — 어느 허락을 쓴 것인지 가릴 수 없으면 이미 한 쓰기가 다시 허락되지 않게 그 도구의 것을 모두 뺀다.
describe('leftoverPermits', () => {
  const mail = (to: string, subject: string) => ({ tool: 'send_mail', args: { to: [to], subject } });
  const [a, b, c] = [mail('a@y.z', '가'), mail('b@y.z', '나'), mail('b@y.z', '다')];
  const event = { tool: 'create_event', args: { title: '회의' } };

  it.each<[string, RecurringPermit[], RecurringPermit[], RecurringPermit[]]>([
    ['부르지 않았으면 그대로', [a, b, event], [], [a, b, event]],
    ['제목을 바꿔 보냈으면 받는 사람이 같은 것을 뺀다', [a, b, event], [mail('b@y.z', '바꿈')], [a, event]],
    ['받는 사람이 같은 것이 둘이면 그 도구는 넘기지 않는다', [a, b, c, event], [mail('b@y.z', '바꿈')], [event]],
    ['받는 사람까지 바꿨으면 그 도구는 넘기지 않는다', [a, b, event], [mail('z@y.z', '바꿈')], [event]],
    ['받는 사람과 제목이 서로 다른 허락을 가리키면 그 도구는 넘기지 않는다', [a, b, event], [mail('b@y.z', '가')], [event]],
    ['가릴 수 없어 모두 버리면 아무것도 허락하지 않는 표지만 남긴다', [a, b], [mail('z@y.z', '바꿈')], [NO_PERMIT]],
    ['표지는 다시 넘겨도 남는다', [NO_PERMIT], [mail('z@y.z', '바꿈')], [NO_PERMIT]],
    ['똑같은 허락이 있으면 가릴 수 있다', [a, b, c, event], [c], [a, b, event]],
    ['똑같은 허락이 두 번이면 하나만 뺀다', [b, b], [mail('b@y.z', '바꿈')], [b]],
    ['인자를 잃은 허락이 섞이면 가릴 수 없다', [{ tool: 'send_mail', args: null }, b, event], [mail('b@y.z', '바꿈')], [event]],
    ['메일이 아닌 도구도 가릴 수 없으면 넘기지 않는다', [a, event, { tool: 'create_event', args: { title: '회식' } }], [{ tool: 'create_event', args: { title: '모임' } }], [a]],
    ['허락하지 않은 도구를 부른 것은 상관없다', [a, b], [event], [a, b]],
  ])('%s', (_name, permits, calls, expected) => {
    expect(leftoverPermits(permits, calls)).toEqual(expected);
  });
});
