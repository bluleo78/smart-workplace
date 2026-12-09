// 내가 한 알림 읽음·보관 변경이 서버를 거쳐 내 세션으로 되돌아오는 resource.changed(notification) 반향의 중복 무효화 걸러내기 (WP-2619).
//
// 알림 변경 훅(읽음·보관 등)은 끝날 때 알림 캐시를 직접 다시 받는다. 서버는 같은 변경을 SSE 로 발행자 본인 세션에도 보내고
// notification 규칙이 알림 키를 또 무효화해 같은 조회가 두 번씩 나갔다. 내가 건 변경과 겹치는 반향만 통째로 버린다
// (notification 이벤트의 대상은 notificationKeys.all 하나뿐). 다른 탭·기기의 변경은 등록되지 않아 그대로 반영된다.

import type { ResourceChangedPayload } from './resourceInvalidation';

/** 내 변경의 범위 — ids: 특정 알림 id 들, all: 전체(ids 없는 반향), any: 아직 모름(응답으로 좁힌다). */
export type OwnNotificationChange = { kind: 'ids'; ids: number[] } | { kind: 'all' } | { kind: 'any' };

/** 응답 뒤 반향이 늦게 와도 걸러 줄 시간(ms) — 변경이 끝난 뒤에만 센다(응답 전에는 만료 없이 대기). */
const ECHO_GRACE_MS = 3000;

/**
 * 'any'(보관 진행 중) 등록이 반향을 통째로 삼키는 최대 시간(ms) — 시작부터 센다(WP-2619 리뷰 후속).
 * 처리 id 를 모르는 동안은 모든 notification 반향을 삼키므로, 요청이 오래 걸리면 그동안 다른 탭·기기의 변경을 계속 놓친다.
 * 이 시간이 지나면 'any' 는 더 삼키지 않는다(끝날 때 응답의 id 로 좁히는 것은 그대로). 삼킨 것은 보관 훅이 끝날 때 다시 받아 맞춘다.
 */
const ANY_PENDING_MAX_MS = 10000;

interface Entry {
  kind: OwnNotificationChange['kind'];
  /** 아직 오지 않은 반향의 알림 id(kind 'ids'). 반향이 오면 그 id 를 지운다 — 한 변경의 반향은 한 번만 거른다. */
  ids: Set<number>;
  /** kind 'any'(보관 진행 중)일 때 이미 거른 반향의 id — 응답으로 좁힐 때 이미 받은 반향을 다시 기다리지 않게 뺀다. */
  swallowed: Set<number>;
  /** 만료 시각(ms). Infinity = 요청 진행 중. */
  until: number;
  /** 등록 시각(ms) — 'any' 가 반향을 삼키는 상한(ANY_PENDING_MAX_MS)을 잰다. */
  startedAt: number;
}

/** 토큰 → 등록. 같은 id 를 동시에 여러 번 건드려도 서로 덮어쓰지 않게 토큰으로 구분한다. */
const entries = new Map<number, Entry>();
let nextToken = 1;

/** 변경 요청을 보내기 직전 — 이 범위의 반향을 응답 전에 와도, 끝난 뒤 한참까지 걸러 준다. 끝낼 때 쓸 토큰을 돌려준다. */
export function beginOwnNotificationChange(change: OwnNotificationChange, now = Date.now()): number {
  const token = nextToken++;
  entries.set(token, {
    kind: change.kind,
    ids: new Set(change.kind === 'ids' ? change.ids : []),
    swallowed: new Set(),
    until: Infinity,
    startedAt: now,
  });
  return token;
}

/**
 * 변경이 끝났을 때(성공·실패 무관) — 지금부터 ECHO_GRACE_MS 동안만 늦은 반향을 거른다. ids 를 주면 등록 범위를 그 id 들로 바꾼다
 * ('any' 를 응답의 실제 처리 id 로 좁힐 때. 진행 중에 이미 거른 id 는 빼고, 남는 게 없으면 등록을 지운다).
 * 서버가 바뀐 것이 없다고 답했으면(읽음 0건·되돌린 것 없음) 빈 배열을 넘긴다 — 서버는 그때 반향을 보내지 않으므로 바로 지워,
 * 유예 동안 다른 탭의 같은 모양 변경을 삼키지 않게 한다(WP-2619 리뷰 후속).
 */
export function endOwnNotificationChange(token: number, ids?: number[], now = Date.now()): void {
  const e = entries.get(token);
  if (!e) return;
  if (ids) {
    e.kind = 'ids';
    e.ids = new Set(ids.filter((id) => !e.swallowed.has(id)));
    e.swallowed.clear();
  }
  e.until = now + ECHO_GRACE_MS;
  dropIfDone(token, e);
}

/** 서버가 돌려준 바뀐 수로 끝낼 id 를 정한다 — 0 이면 반향이 없으니 [](바로 지움), 모르면(옛 서버) undefined(등록 범위 그대로). */
export function echoIdsForChanged(changed: number | undefined): number[] | undefined {
  return changed === 0 ? [] : undefined;
}

/**
 * 내 변경이 실패했을 때 반향이 올 수 있는 id 를 함께 싣는 오류 — 끝낼 때 그 id 로 좁혀, 보내지도 않았거나 서버가 바꾸지 않은 id 의
 * 반향(곧 다른 탭의 변경)을 유예 동안 삼키지 않게 한다(WP-2619 리뷰 후속). echoingIds 가 undefined 면 모른다.
 */
export class EchoingIdsError extends Error {
  readonly echoingIds: number[] | undefined;

  constructor(echoingIds: number[] | undefined, cause?: unknown) {
    super('notification change failed', { cause });
    this.echoingIds = echoingIds;
  }
}

/** 테스트용 — 등록 전부 비운다. */
export function resetOwnNotificationChanges(): void {
  entries.clear();
}

/** 반향을 다 받았고 요청도 끝난 'ids' 등록은 더 기다릴 것이 없다 — 유예 동안 다른 탭의 같은 id 변경을 삼키지 않게 지운다. */
function dropIfDone(token: number, e: Entry): boolean {
  if (e.kind !== 'ids' || e.ids.size > 0 || e.until === Infinity) return false;
  entries.delete(token);
  return true;
}

/**
 * resource.changed 이벤트가 내 알림 변경의 반향인지. notification updated 만 대상이다(생성·삭제는 내가 건 게 아니므로 거르지 않는다).
 * actorId 가 없는 이벤트는 거르지 않지만, 서버(NotificationChangeNotifier)는 읽음·보관 변경을 늘 actorId = 받는 사람 본인으로 보내므로
 * actorId 로는 내 변경과 다른 탭·기기·AI 대리 처리 같은 변경을 가를 수 없다 — 가르는 것은 아래 등록(내가 건 범위)뿐이다.
 * 판정 때 만료된 등록은 지운다.
 *
 * 한 변경의 반향은 한 번만 거른다 — 서버의 반향은 다른 탭의 같은 변경과 모양이 같아 구분할 수 없으므로,
 * 맞은 등록(또는 그 id)을 바로 지워 유예 중 다른 탭이 같은 알림·「모두 읽음」을 다시 바꾸면 반영되게 한다.
 */
export function isOwnNotificationEcho(p: ResourceChangedPayload, now = Date.now()): boolean {
  if (p.resource !== 'notification' || p.op !== 'updated' || p.actorId == null) return false;
  for (const [token, e] of entries) if (now > e.until) entries.delete(token);
  // ids 없는 반향은 「모두 읽음」뿐이다 — 'all' 등록 하나를 쓰고 지운다. 보관('any')은 처리한 id 를 늘 싣는다.
  if (!p.ids || p.ids.length === 0) {
    for (const [token, e] of entries) {
      if (e.kind !== 'all') continue;
      entries.delete(token);
      return true;
    }
    return false;
  }
  // 모든 id 가 기다리는 반향에 들면 내 반향 — 그 id 들을 지우고 비워진 등록은 없앤다(되돌리기는 여러 묶음으로 나눠 반향이 온다).
  const hits = p.ids.map((id) => [...entries].find(([, e]) => e.kind === 'ids' && e.ids.has(id)));
  if (hits.every((h) => h !== undefined)) {
    hits.forEach(([, e], i) => e.ids.delete(p.ids![i]));
    for (const [token, e] of hits) dropIfDone(token, e);
    return true;
  }
  // 보관이 진행 중이면 처리 id 를 아직 모른다 — 걸러 두고 그 id 를 적어 응답으로 좁힐 때 뺀다.
  // 상한(ANY_PENDING_MAX_MS)이 지난 'any' 는 더 삼키지 않는다 — 오래 걸린 요청이 다른 탭·기기 변경을 끝없이 막지 않게.
  // 상한이 지나 삼키지 않은 반향도 그 id 는 적어 둔다 — 응답으로 좁힐 때 이미 받은(그리고 처리된) 반향을 다시 기다리지 않게.
  let pendingAny: Entry | undefined;
  for (const e of entries.values()) if (e.kind === 'any') { pendingAny = e; break; }
  if (!pendingAny) return false;
  p.ids.forEach((id) => pendingAny.swallowed.add(id));
  if (now - pendingAny.startedAt > ANY_PENDING_MAX_MS) return false;
  // 이 반향으로 함께 온 다른 등록('ids')의 id 도 받은 것으로 친다 — 남겨 두면 그 id 의 다음 반향(다른 탭 변경)을 또 삼킨다.
  // 이 반향이 보관의 것이고 그 id 의 읽음 요청이 아직 진행 중이면 읽음의 반향을 한 번 더 받을 수 있다(중복 조회 한 번) —
  // 한 반향이 어느 변경의 것인지 가를 수 없어, 놓치는 쪽(다른 탭 변경을 삼킴)보다 한 번 더 받는 쪽을 고른다.
  hits.forEach((h, i) => {
    if (!h) return;
    const [token, e] = h;
    e.ids.delete(p.ids![i]);
    dropIfDone(token, e);
  });
  return true;
}
