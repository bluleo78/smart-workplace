// 내가 한 읽음 전환이 서버를 거쳐 내 세션으로 되돌아오는 resource.changed(mail) 반향의 중복 무효화 걸러내기 (WP-2615).
//
// 안 읽은 수·탭 합계·메일함 목록·홈 요약은 읽음 전환(useToggleRead)이 끝날 때 직접 다시 받는다(invalidateMailCounts).
// 서버는 같은 변경을 SSE(resource.changed, mail)로 발행자 본인 세션에도 보내고 웹의 mail 규칙이 같은 수 키를 또 무효화해
// 읽음 한 번에 같은 조회가 두 번씩 나갔다. 일괄·모두 읽음(WP-2617)도 같다 — 일괄은 메일 id 마다, 모두 읽음은 messageId 없는 계정 단위 반향 하나로 되돌아온다. 그 반향의 수 키 무효화만 건너뛰고, 목록·상세·연결 이슈 같은 나머지는 그대로 다시 받는다
// (상세는 읽음 전환이 직접 다시 받지 않아 반향이 맡는다). 다른 탭·기기에서 한 변경은 이 메일 id 를 등록하지 않아 그대로 반영된다.

import { mailMessageKeys } from '../hooks/queries/mailMessageKeys';
import type { InvalidationTarget, ResourceChangedPayload } from './resourceInvalidation';

// 수 키 루트 — 키 팩토리에서 끌어와 invalidateMailCounts·mail 규칙과 이름이 어긋나지 않게 한다.
const UNREAD_COUNTS_ROOT = mailMessageKeys.unreadCountsAll()[0];
const UNREAD_SUMMARY_ROOT = mailMessageKeys.unreadSummary()[0];
const SUMMARY_ROOT = mailMessageKeys.summary(0)[0];
// 메일 목록 키 루트 — 모두 읽음 반향에서만 뺀다(모두 읽음이 끝나며 직접 다시 받으므로).
const LIST_ROOT = mailMessageKeys.list(0, 'INBOX', '')[0];

/**
 * 서버가 「모두 읽음」 반향에 싣는 change 값(MailChangeNotifier.CHANGE_READ_ALL) — 이동·휴지통 비우기 같은 다른 계정 단위 변경도 messageId 없이
 * 같은 모양으로 나가므로 이 글자로만 자기 모두 읽음의 반향을 알아본다(WP-2617 후속).
 */
const CHANGE_READ_ALL = 'read-all';

/** 응답 뒤 반향이 늦게 와도 걸러 줄 시간(ms) — 마지막 진행 중 전환이 끝난 뒤에만 센다(응답 전에는 만료 없이 대기). */
const ECHO_GRACE_MS = 3000;

/**
 * 반향 거르기 슬롯 — pending 은 아직 끝나지 않은 읽음 전환 수(참조 계수), until 은 pending 이 0 이 된 뒤 늦은 반향을 거를 만료 시각(ms).
 * 같은 메일·계정을 겹쳐 전환할 수 있어(일괄 읽음 뒤 곧바로 개별 전환 등) 먼저 끝난 쪽이 뒤 전환의 표지를 지우지 않게 센다.
 */
interface Slot {
  pending: number;
  until: number;
}

/** 키(`msg:<메일 id>`·`acct:<계정 id>`) → 슬롯. 메일 id 키와 계정 키는 서로 섞이지 않는다. */
const ownReads = new Map<string, Slot>();

/** 슬롯이 이만큼 넘게 쌓이면 begin 에서 만료된 슬롯을 쓸어낸다 — 반향이 안 오는 메일(실패·SSE 끊김)의 슬롯이 오래 열린 탭에 끝없이 쌓이지 않게 한다. */
const MAX_SLOTS_BEFORE_SWEEP = 200;

const msgKey = (messageId: number) => `msg:${messageId}`;
const acctKey = (accountId: number) => `acct:${accountId}`;

/** 진행 중이 아니고 유예도 지난 슬롯을 지운다. */
function sweepExpired(now: number): void {
  for (const [key, slot] of ownReads) {
    if (slot.pending === 0 && now > slot.until) ownReads.delete(key);
  }
}

/** 전환을 시작한다 — 진행 수를 하나 올린다. 진행 중에는 반향이 응답보다 먼저 와도 걸러진다. */
function begin(key: string): void {
  if (ownReads.size > MAX_SLOTS_BEFORE_SWEEP) sweepExpired(Date.now());
  const slot = ownReads.get(key);
  if (slot) slot.pending += 1;
  else ownReads.set(key, { pending: 1, until: 0 });
}

/**
 * 전환이 끝났다(성공·실패 무관) — 진행 수를 하나 내리고(0 아래로는 안 내림), 0 이 되면 지금부터 ECHO_GRACE_MS 동안만 늦은 반향을 거른다.
 * 시작 없이 끝만 불려도 기존처럼 유예를 건다(진행 수는 0 그대로).
 */
function end(key: string, now: number): void {
  const slot = ownReads.get(key) ?? { pending: 0, until: 0 };
  slot.pending = Math.max(0, slot.pending - 1);
  if (slot.pending === 0) slot.until = now + ECHO_GRACE_MS;
  ownReads.set(key, slot);
}

/** 진행 중이거나 유예 안이면 내 반향이다. 유예가 지나면 슬롯을 지워 잊는다. */
function isOwnEcho(key: string, now: number): boolean {
  const slot = ownReads.get(key);
  if (slot === undefined) return false;
  if (slot.pending > 0 || now <= slot.until) return true;
  ownReads.delete(key);
  return false;
}

/** 읽음 전환 요청을 보내기 직전 — 이 메일 id 의 반향은 응답이 끝나고 한참 뒤까지(또는 응답 전에 와도) 걸러 준다. */
export function beginOwnMailRead(messageId: number): void {
  begin(msgKey(messageId));
}

/** 읽음 전환이 끝났을 때(성공·실패 무관) — 겹친 전환이 모두 끝나면 지금부터 ECHO_GRACE_MS 동안만 늦게 온 반향을 거른다. 그 뒤에는 잊는다. */
export function endOwnMailRead(messageId: number, now = Date.now()): void {
  end(msgKey(messageId), now);
}

/** 모두 읽음 요청을 보내기 직전 — 서버는 messageId 없는 계정 단위 반향 하나만 보내므로 계정 id 로 표지한다. */
export function beginOwnMailMarkAll(accountId: number): void {
  begin(acctKey(accountId));
}

/** 모두 읽음이 끝났을 때(성공·실패 무관) — 겹친 요청이 모두 끝나면 ECHO_GRACE_MS 동안만 늦은 계정 단위 반향을 거른다. */
export function endOwnMailMarkAll(accountId: number, now = Date.now()): void {
  end(acctKey(accountId), now);
}

/** 읽음 전환이 직접 다시 받는 수 키 — invalidateMailCounts 가 무효화하는 집합과 같다(안 읽은 수(+메일함)·탭 합계·홈 요약). */
function isMailCountTarget(t: InvalidationTarget): boolean {
  const root = (t.queryKey as unknown[])[0];
  return root === UNREAD_COUNTS_ROOT || root === UNREAD_SUMMARY_ROOT || (root === SUMMARY_ROOT && t.exact === true);
}

/** 메일 목록 키 — 모두 읽음은 끝날 때(onSettled) 목록도 직접 다시 받아 반향이 또 받을 필요가 없다. */
function isMailListTarget(t: InvalidationTarget): boolean {
  return (t.queryKey as unknown[])[0] === LIST_ROOT;
}

/**
 * resource.changed 무효화 대상에서 내 읽음 전환의 반향이 겹치는 수 키를 뺀다. 메일 이벤트가 아니거나 내가 읽음 전환한 메일 id·
 * 모두 읽음한 계정이 아니면 그대로 돌려준다. 메일 id 가 있는 반향은 메일 키로 판정하고 수 키만 뺀다. messageId 없이 accountId 만 있는 반향은
 * 서버가 change="read-all" 을 실은 것(모두 읽음)만 계정 키로 판정해 수 키와 목록 키를 뺀다 — 이동·휴지통 같은 다른 계정 단위 변경은 거르지 않는다.
 */
export function withoutOwnReadEchoCounts(
  p: ResourceChangedPayload,
  targets: InvalidationTarget[],
  now = Date.now(),
): InvalidationTarget[] {
  // 내 읽음 전환의 반향은 늘 행위자(actorId)가 있다 — MailAnalysisService 의 분류 같은 시스템 변경(actorId 없음)은 같은 messageId 로 와도
  // 분류별 안 읽은 수·회신 필요·홈 요약을 바꾸므로 거르지 않는다(걸러 버리면 주기 재조회까지 최대 60초 낡는다).
  if (p.resource !== 'mail' || p.actorId == null) return targets;
  // 메일 id 가 있으면 메일 키, 없으면 모두 읽음 종류(change)의 계정 키만 — 그 밖의 계정 단위 변경(이동·휴지통 등)은 키가 없어 거르지 않는다.
  const key =
    p.messageId != null ? msgKey(p.messageId) : p.accountId != null && p.change === CHANGE_READ_ALL ? acctKey(p.accountId) : null;
  if (key === null || !isOwnEcho(key, now)) return targets;
  // 목록 키는 모두 읽음 반향에서만 뺀다 — 모두 읽음은 끝날 때(onSettled) 목록을 직접 다시 받는다. 일괄·한 건 읽음 경로의 목록은 반향이 다시 받는
  // 것으로 둔다(범위 밖: 그 경로의 목록 중복 재조회).
  const dropList = p.messageId == null;
  return targets.filter((t) => !isMailCountTarget(t) && !(dropList && isMailListTarget(t)));
}
