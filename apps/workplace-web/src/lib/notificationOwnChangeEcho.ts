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

interface Entry {
  kind: OwnNotificationChange['kind'];
  /** 아직 오지 않은 반향의 알림 id(kind 'ids'). 반향이 오면 그 id 를 지운다 — 한 변경의 반향은 한 번만 거른다. */
  ids: Set<number>;
  /** kind 'any'(보관 진행 중)일 때 이미 거른 반향의 id — 응답으로 좁힐 때 이미 받은 반향을 다시 기다리지 않게 뺀다. */
  swallowed: Set<number>;
  /** 만료 시각(ms). Infinity = 요청 진행 중. */
  until: number;
}

/** 토큰 → 등록. 같은 id 를 동시에 여러 번 건드려도 서로 덮어쓰지 않게 토큰으로 구분한다. */
const entries = new Map<number, Entry>();
let nextToken = 1;

/** 변경 요청을 보내기 직전 — 이 범위의 반향을 응답 전에 와도, 끝난 뒤 한참까지 걸러 준다. 끝낼 때 쓸 토큰을 돌려준다. */
export function beginOwnNotificationChange(change: OwnNotificationChange): number {
  const token = nextToken++;
  entries.set(token, {
    kind: change.kind,
    ids: new Set(change.kind === 'ids' ? change.ids : []),
    swallowed: new Set(),
    until: Infinity,
  });
  return token;
}

/**
 * 변경이 끝났을 때(성공·실패 무관) — 지금부터 ECHO_GRACE_MS 동안만 늦은 반향을 거른다. ids 를 주면 등록 범위를 그 id 들로 바꾼다
 * ('any' 를 응답의 실제 처리 id 로 좁힐 때. 진행 중에 이미 거른 id 는 빼고, 남는 게 없으면 등록을 지운다).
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
 * resource.changed 이벤트가 내 알림 변경의 반향인지. 행위자(actorId)가 있는 notification updated 만 대상이다
 * (시스템 변경·생성·삭제는 내가 건 게 아니므로 거르지 않는다). 판정 때 만료된 등록은 지운다.
 *
 * 한 변경의 반향은 한 번만 거른다 — 서버의 반향은 다른 탭의 같은 변경과 모양이 같아(actorId = 받는 사람 본인) 구분할 수 없으므로,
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
  const pendingAny = [...entries.values()].find((e) => e.kind === 'any');
  if (!pendingAny) return false;
  p.ids.forEach((id) => pendingAny.swallowed.add(id));
  return true;
}
