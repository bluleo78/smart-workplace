// WP-3602: 「지금 실행」 이어 처리의 허락(사람이 확인한 되돌릴 수 없는 쓰기)과 실제 호출을 대조한다. 도구 래퍼(tools.ts)와
// 다시 물을 때 남은 허락 계산(run-recurring)이 같은 규칙을 쓰도록 한 곳에 둔다.
// 지우기 도구(CHECKED_ARGS)만 대상을 본다 — 허락한 것과 다른 일정·연락처·그룹을 지우면 되돌릴 수 없다. 일정 지우기는 범위까지 본다
// (「일정 하나만」을 허락받고 시리즈 전체를 지우지 않게). 그 밖의 도구는 이름만 본다(답으로 메일 내용 등을 바꿀 수 있어야 한다).
//
// delete_event 호출이 허락 하나에 들어가는가(eventId 가 같을 때):
//   허락 ALL                          → 모든 범위
//   허락 THIS_AND_FOLLOWING + 회차 D  → THIS_AND_FOLLOWING·THIS 이고 회차 ≥ D
//   허락 THIS + 회차 D                → THIS 이고 회차 = D
//   무엇이든                          → THIS 이고 회차 없음 — 서버가 반복 일정이면 409 로 거절하고, 아니면 그 일정 하나만 지운다
//   인자 없음(서버가 길어서 버림)     → 없음(다시 묻는다)
// 회차 없는 THIS_AND_FOLLOWING 호출은 어떤 허락에도 들어가지 않는다 — 어느 회차부터 지우는지 알 수 없다. 읽을 수 없는 회차도 마찬가지다.
import { isDeepStrictEqual } from 'node:util';
import { normalizeTimezone } from '@smart-workplace/mcp-tools-shared';
import { z } from 'zod';

/** 허락 하나 — API 가 보관했다가 돌려주는, 멈췄던 쓰기의 도구 이름과 인자(목록이 길면 API 가 긴 인자를 뺀다). */
export const recurringPermitSchema = z.object({ tool: z.string().min(1), args: z.record(z.string(), z.unknown()).nullish() });
export type RecurringPermit = z.infer<typeof recurringPermitSchema>;

// 대상을 대조하는 지우기 도구와 대조에 쓰는 인자 — 첫 번째가 대상 번호다.
const CHECKED_ARGS: Readonly<Record<string, readonly [string, ...string[]]>> = {
  delete_event: ['eventId', 'scope', 'occurrenceDate'],
  delete_external_contact: ['externalId'],
  delete_user_group: ['groupId'],
};

/**
 * 아무 쓰기도 허락하지 않는 표지 — 남은 허락을 모두 버릴 때 목록이 비지 않게 넣는다. 목록이 비면, 직접 실행으로 바뀐 일정의 이어 처리가 막힘 없이
 * 돈다(isGatedRecurringRun). 도구 이름만 남기면 이름만 보는 도구(메일 등)는 그대로 허락이 되어 버린다.
 */
export const NO_PERMIT: Readonly<RecurringPermit> = { tool: 'no_permit' };

/** 허락과 호출의 대상을 대조하는 도구인가 — 아니면 이름만 본다. */
export function checksTarget(tool: string): boolean {
  return Object.hasOwn(CHECKED_ARGS, tool);
}

// 범위가 넓을수록 큰 수 — 여러 허락에 들어갈 때 좁은 것부터 쓰기 위한 순서.
const SCOPE_WIDTH: Readonly<Record<string, number>> = { THIS: 0, THIS_AND_FOLLOWING: 1, ALL: 2 };

/** 회차를 적었는가 — 빠졌거나 빈 글이면 없는 것이다. */
export function hasOccurrence(value: unknown): boolean {
  return value != null && !(typeof value === 'string' && value.trim() === '');
}

// 서버가 받는 ISO-8601 날짜·시각 꼴(시간대는 없어도 된다). Date.parse 는 아무 글도 읽어 내는 일이 있어 꼴부터 본다.
const OCCURRENCE_FORMAT = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:\d{2})?$/;

// 달력에 있는 날짜인가 — Date.parse 는 2월 30일을 3월 2일로 넘겨 읽어, 질문에 다른 날짜가 보이고 서버는 받지 않는다.
function isCalendarDate(date: string): boolean {
  const t = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(date);
}

// 회차 시각(ms) — 표기(Z·+09:00)가 달라도 같은 시각이면 같다. 시간대가 없으면 실제로 지울 때처럼 +09:00. 읽을 수 없으면 NaN(어떤 비교도 거짓).
function occurrenceTime(value: unknown): number {
  return typeof value === 'string' && OCCURRENCE_FORMAT.test(value) && isCalendarDate(value.slice(0, 10)) ? Date.parse(normalizeTimezone(value)) : Number.NaN;
}

/** 시각으로 읽을 수 있는 회차인가. */
export function isReadableOccurrence(value: unknown): boolean {
  return !Number.isNaN(occurrenceTime(value));
}

/** 허락을 다른 프로세스에 넘길 때 — 대조에 쓰는 인자(CHECKED_ARGS)만 싣고 나머지는 이름만 남긴다. */
export function slimPermits(permits: readonly RecurringPermit[]): RecurringPermit[] {
  return permits.map(({ tool, args }) => {
    if (!checksTarget(tool) || !args) return { tool };
    return { tool, args: Object.fromEntries(CHECKED_ARGS[tool].filter((k) => args[k] !== undefined).map((k) => [k, args[k]])) };
  });
}

/** 이 호출이 허락 하나에 들어가는가 — 지우기 도구는 대상을(delete_event 는 범위까지) 보고, 그 밖의 도구는 이름만 본다. */
export function permitCovers(permit: RecurringPermit, tool: string, args: unknown): boolean {
  if (permit.tool !== tool) return false;
  if (!checksTarget(tool)) return true;
  const allowed = permit.args;
  if (!allowed || !args || typeof args !== 'object') return false;
  const call = args as Record<string, unknown>;
  const [idKey] = CHECKED_ARGS[tool];
  if (call[idKey] == null || Number(call[idKey]) !== Number(allowed[idKey])) return false;
  if (tool !== 'delete_event') return true;
  if (!Object.hasOwn(SCOPE_WIDTH, String(call.scope))) return false;
  if (!hasOccurrence(call.occurrenceDate)) {
    // 회차 없는 THIS 는 일정 하나를 넘지 못한다. 회차 없는 THIS_AND_FOLLOWING 은 막고, ALL 은 ALL 허락만.
    return call.scope === 'THIS' || (call.scope === 'ALL' && allowed.scope === 'ALL');
  }
  if (!isReadableOccurrence(call.occurrenceDate)) return false;
  if (allowed.scope === 'ALL') return true;
  const from = occurrenceTime(allowed.occurrenceDate);
  const at = occurrenceTime(call.occurrenceDate);
  if (allowed.scope === 'THIS_AND_FOLLOWING') return call.scope !== 'ALL' && at >= from;
  return allowed.scope === 'THIS' && call.scope === 'THIS' && at === from;
}

// 메일의 받는 사람(to) — 순서와 대소문자는 보지 않는다. 읽을 수 없으면 undefined.
function mailRecipients(args: unknown): string[] | undefined {
  const to = (args as { to?: unknown } | null | undefined)?.to;
  return Array.isArray(to) ? to.map((a) => String(a).trim().toLowerCase()).sort() : undefined;
}

// 고르지 않은 허락(other)이 호출의 제목·본문과 같고 고른 것(picked)은 다른가 — A 를 B 의 받는 사람에게 돌려 보낸 메일이면 받는 사람만으로 가릴 수 없다.
function contentPointsTo(other: RecurringPermit, picked: RecurringPermit, args: unknown): boolean {
  const call = args as Record<string, unknown>;
  return ['subject', 'bodyText', 'bodyHtml'].some((k) => !!call[k] && other.args?.[k] === call[k] && picked.args?.[k] !== call[k]);
}

/**
 * 호출이 들어가는 허락 하나를 고른다(빼지는 않는다). 여럿이면 인자가 똑같은 것 먼저 — 메일 A·B 를 허락받고 B 만 보냈을 때 A 를
 * 쓴 것으로 세면 다음 허락에 B 가 남아 두 번 나간다. 그다음은 받는 사람이 같은 메일(제목을 바꿔 보낸 것), 그다음은 가장 좁은 것 — 넓은 허락을
 * 좁은 삭제에 써 버리지 않게. 범위가 같으면 회차 없는 것, 그다음 회차가 늦은(이후 회차가 더 적은) 것부터. 다 같으면 앞에서부터.
 * unclear 는 어느 허락을 쓴 것인지 가릴 수 없다는 뜻이다 — 이름만 보는 도구에서 고를 것이 여럿인데 서로 다르거나, 인자를 잃은
 * 허락이 섞였거나, 받는 사람과 내용이 서로 다른 허락을 가리킬 때.
 */
function pickPermit(permits: readonly RecurringPermit[], tool: string, args: unknown): { permit?: RecurringPermit; unclear: boolean } {
  const width = (p: RecurringPermit) => SCOPE_WIDTH[String(p.args?.scope)] ?? 0;
  // 읽을 수 없는 회차는 0 으로 — NaN 은 정렬을 흩뜨린다.
  const from = (p: RecurringPermit) =>
    hasOccurrence(p.args?.occurrenceDate) ? occurrenceTime(p.args?.occurrenceDate) || 0 : Number.MAX_SAFE_INTEGER;
  const covering = permits.filter((p) => permitCovers(p, tool, args));
  const exact = covering.find((p) => isDeepStrictEqual(p.args, args));
  if (exact) return { permit: exact, unclear: false };
  // 받는 사람이 호출과 같은 메일 허락 — 제목·본문을 바꿔 보낸 메일이 어느 허락의 것인지 가린다.
  const to = tool === 'send_mail' ? mailRecipients(args) : undefined;
  const same = to ? covering.filter((p) => isDeepStrictEqual(mailRecipients(p.args), to)) : [];
  const candidates = same.length ? same : covering;
  const [permit] = candidates.sort((a, b) => width(a) - width(b) || from(b) - from(a));
  const unclear =
    !checksTarget(tool) &&
    covering.length > 1 &&
    (covering.some((p) => !p.args || contentPointsTo(p, permit, args)) ||
      candidates.some((p) => !isDeepStrictEqual(p.args, permit.args)));
  return { permit, unclear };
}

// 고른 허락(pickPermit)을 permits 에서 뺀다.
function takeOne(permits: RecurringPermit[], tool: string, args: unknown): { permit?: RecurringPermit; unclear: boolean } {
  const picked = pickPermit(permits, tool, args);
  if (picked.permit) permits.splice(permits.indexOf(picked.permit), 1);
  return picked;
}

/** 들어가는 허락 하나를 permits 에서 빼서 돌려준다(고르는 순서는 pickPermit). 없으면 undefined. */
export function takePermit(permits: RecurringPermit[], tool: string, args: unknown): RecurringPermit | undefined {
  return takeOne(permits, tool, args).permit;
}

/**
 * 이번 실행의 호출(calls)이 쓰고 남은 허락. 호출마다 들어가는 허락을 하나 쓴 것으로 센다. 어느 허락을 쓴 것인지 가릴 수 없는 호출이 있으면 그 도구의
 * 남은 허락을 모두 뺀다 — 잘못 세면 이미 보낸 메일이 다음 「진행」에 한 번 더 나간다. 여전히 필요한 쓰기면 다시 묻게 된다. 그래서 비면 NO_PERMIT 을 넣는다.
 */
export function leftoverPermits(permitted: readonly RecurringPermit[], calls: readonly { tool: string; args?: unknown }[]): RecurringPermit[] {
  const rest = [...permitted];
  const unclearTools = new Set<string>();
  for (const { tool, args } of calls) {
    if (takeOne(rest, tool, args).unclear) unclearTools.add(tool);
  }
  const left = rest.filter((p) => !unclearTools.has(p.tool));
  return left.length || !unclearTools.size ? left : [NO_PERMIT];
}
