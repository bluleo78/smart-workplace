// 내가 한 읽음 전환이 서버를 거쳐 내 세션으로 되돌아오는 resource.changed(mail) 반향의 중복 무효화 걸러내기 (WP-2615).
//
// 안 읽은 수·탭 합계·메일함 목록·홈 요약은 읽음 전환(useToggleRead)이 끝날 때 직접 다시 받는다(invalidateMailCounts).
// 서버는 같은 변경을 SSE(resource.changed, mail)로 발행자 본인 세션에도 보내고 웹의 mail 규칙이 같은 수 키를 또 무효화해
// 읽음 한 번에 같은 조회가 두 번씩 나갔다. 그 반향의 수 키 무효화만 건너뛰고, 목록·상세·연결 이슈 같은 나머지는 그대로 다시 받는다
// (상세는 읽음 전환이 직접 다시 받지 않아 반향이 맡는다). 다른 탭·기기에서 한 변경은 이 메일 id 를 등록하지 않아 그대로 반영된다.

import { mailMessageKeys } from '../hooks/queries/mailMessageKeys';
import type { InvalidationTarget, ResourceChangedPayload } from './resourceInvalidation';

// 수 키 루트 — 키 팩토리에서 끌어와 invalidateMailCounts·mail 규칙과 이름이 어긋나지 않게 한다.
const UNREAD_COUNTS_ROOT = mailMessageKeys.unreadCountsAll()[0];
const UNREAD_SUMMARY_ROOT = mailMessageKeys.unreadSummary()[0];
const SUMMARY_ROOT = mailMessageKeys.summary(0)[0];

/** 응답 뒤 반향이 늦게 와도 걸러 줄 시간(ms) — 전환이 끝난 뒤에만 센다(응답 전에는 만료 없이 대기). */
const ECHO_GRACE_MS = 3000;

/** 메일 id → 반향을 거를 만료 시각(ms). Infinity = 읽음 요청이 아직 진행 중. */
const ownReads = new Map<number, number>();

/** 읽음 전환 요청을 보내기 직전 — 이 메일 id 의 반향은 응답이 끝나고 한참 뒤까지(또는 응답 전에 와도) 걸러 준다. */
export function beginOwnMailRead(messageId: number): void {
  ownReads.set(messageId, Infinity);
}

/** 읽음 전환이 끝났을 때(성공·실패 무관) — 지금부터 ECHO_GRACE_MS 동안만 늦게 온 반향을 거른다. 그 뒤에는 잊는다. */
export function endOwnMailRead(messageId: number, now = Date.now()): void {
  ownReads.set(messageId, now + ECHO_GRACE_MS);
}

function isOwnReadEcho(messageId: number, now: number): boolean {
  const until = ownReads.get(messageId);
  if (until === undefined) return false;
  if (now > until) {
    ownReads.delete(messageId);
    return false;
  }
  return true;
}

/** 읽음 전환이 직접 다시 받는 수 키 — invalidateMailCounts 가 무효화하는 집합과 같다(안 읽은 수(+메일함)·탭 합계·홈 요약). */
function isMailCountTarget(t: InvalidationTarget): boolean {
  const root = (t.queryKey as unknown[])[0];
  return root === UNREAD_COUNTS_ROOT || root === UNREAD_SUMMARY_ROOT || (root === SUMMARY_ROOT && t.exact === true);
}

/**
 * resource.changed 무효화 대상에서 내 읽음 전환의 반향이 겹치는 수 키를 뺀다. 메일 이벤트가 아니거나 내가 읽음 전환한 메일 id 가
 * 아니면 그대로 돌려준다.
 */
export function withoutOwnReadEchoCounts(
  p: ResourceChangedPayload,
  targets: InvalidationTarget[],
  now = Date.now(),
): InvalidationTarget[] {
  // 내 읽음 전환의 반향은 늘 행위자(actorId)가 있다 — MailAnalysisService 의 분류 같은 시스템 변경(actorId 없음)은 같은 messageId 로 와도
  // 분류별 안 읽은 수·회신 필요·홈 요약을 바꾸므로 거르지 않는다(걸러 버리면 주기 재조회까지 최대 60초 낡는다).
  if (p.resource !== 'mail' || p.messageId == null || p.actorId == null || !isOwnReadEcho(p.messageId, now)) return targets;
  return targets.filter((t) => !isMailCountTarget(t));
}
