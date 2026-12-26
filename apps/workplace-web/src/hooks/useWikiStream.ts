// wiki.page.* SSE 이벤트 핸들러 — 통합 스트림 라우터(useEventStream)가 호출.
// AI 비서/타 세션이 노트를 생성·수정·삭제·이동해도 열린 노트 화면이 리프레시 전까지 stale 이던 갭(#724)을 메운다.
// 백엔드 WikiSseDispatcher 가 스페이스 멤버 전원에게 wiki.page.* 를 브로드캐스트하면, 해당 스페이스 트리·열린 페이지·스페이스 목록
// 캐시를 무효화해 TanStack Query 가 최신 상태를 재조회하도록 한다. self-echo 도 무해(내 캐시는 이미 낙관적 갱신됨 → 재조회만 유발).
// 주의: wiki.ai.* (인에디터 /ai 토큰 스트림)는 이 핸들러가 아니라 aiEventBus 로 라우팅된다(useEventStream 에서 분기 순서 보장).

import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import { UNLOCKED_HTML_LOCK } from '../components/wiki/html-document/wikiHtmlLock';
import { subtreeIds } from '../components/wiki/wikiMoveTargets';
import type {
  WikiHtmlLockStatus,
  WikiPageDetail,
  WikiPageSummary,
  WikiRecentItem,
  WikiRecentPage,
  WikiStarredItem,
  WikiStarredPage,
} from '../types/wiki';
import { dropInactiveWikiPage, invalidateWikiLists, wikiKeys, wikiPagesOfSpace } from './queries/wikiKeys';

interface WikiPagePayload {
  spaceId?: number;
  pageId?: number;
  /** wiki.page.updated 에 실려 오는 바뀐 뒤의 제목(없을 수 있다 — 구버전·본문만 바뀐 이벤트). */
  title?: unknown;
}

const INVALIDATING_EVENTS = new Set([
  'wiki.page.created',
  'wiki.page.updated',
  'wiki.page.deleted',
  'wiki.page.moved',
]);

/** 버전 기록 목록 재조회 최소 간격 — 누가 계속 타이핑하면 SSE 가 2~10초마다 오므로 그보다 자주 다시 받지 않는다(WP-282). */
export const REVISIONS_REFETCH_INTERVAL_MS = 5000

/** 간격 조절 상태 — 마지막으로 실행한 시각과 예약된 뒤늦은(trailing) 실행. */
type Throttle = { last: number; timer?: ReturnType<typeof setTimeout> }

/**
 * run 을 intervalMs 에 한 번만 실행한다 — 첫 번은 바로, 간격 안의 호출은 간격 끝에 한 번(이미 예약돼 있으면 그때 함께 반영).
 * 버전 기록(WP-282)·최근·즐겨찾기(WP-2687) 무효화가 같은 규칙을 쓴다.
 */
function runThrottled(state: Throttle, intervalMs: number, run: () => void) {
  if (state.timer) return
  const fire = () => runNow(state, run)
  const wait = state.last + intervalMs - Date.now()
  if (wait <= 0) fire()
  else state.timer = setTimeout(fire, wait)
}

/** 간격 조절을 건너뛰고 지금 실행한다 — 예약된 뒤늦은 실행은 지금 실행이 대신하므로 취소하고, 마지막 실행 시각을 적는다. */
function runNow(state: Throttle, run: () => void) {
  if (state.timer) clearTimeout(state.timer)
  state.timer = undefined
  state.last = Date.now()
  run()
}

/** 페이지별 버전 기록 무효화 상태. QueryClient 마다 따로 둔다. */
const revisionThrottles = new WeakMap<QueryClient, Map<number, Throttle>>()

/**
 * 버전 기록 목록(WP-282)을 페이지당 REVISIONS_REFETCH_INTERVAL_MS 에 한 번만 무효화한다(첫 이벤트는 바로, 간격 안의 이벤트는 간격 끝에 한 번).
 * 다른 사람 편집·복원·AI 적용으로 새 판이 생기거나 "현재 버전"(편집자·시각)이 바뀌어도 열린 목록이 갱신되게 한다.
 * refetchType 'active' — 목록을 보고 있을 때(패널·모바일 목록이 열림)만 다시 받고, 아니면 낡음 표시만 한다(열 때 staleTime 0 으로 받는다).
 * 최신 판 비교 대상(라이브 문서 스냅샷)은 선택 시점에 고정이라 여기서 건드리지 않는다.
 * 그 페이지 목록이 캐시에 없으면(버전 기록을 연 적 없음) 무효화할 것이 없으니 간격 상태·타이머도 만들지 않는다 — 편집 이벤트마다 쌓이지 않게.
 */
function invalidateRevisionsThrottled(qc: QueryClient, pageId: number) {
  if (!qc.getQueryCache().find({ queryKey: wikiKeys.revisions(pageId), exact: true })) return
  let byPage = revisionThrottles.get(qc)
  if (!byPage) revisionThrottles.set(qc, (byPage = new Map()))
  const state = byPage.get(pageId) ?? { last: -Infinity }
  byPage.set(pageId, state)
  runThrottled(state, REVISIONS_REFETCH_INTERVAL_MS, () => {
    void qc.invalidateQueries({ queryKey: wikiKeys.revisions(pageId), refetchType: 'active' })
  })
}

/** 「최근」·「즐겨찾기」 목록 재조회 최소 간격 — 제목이 연달아 바뀌어도 이만큼에 한 번만 다시 받는다(WP-2687). */
export const WIKI_LISTS_REFETCH_INTERVAL_MS = 5000

/** QueryClient 별 목록 무효화 상태. */
const listsThrottles = new WeakMap<QueryClient, Throttle>()

/**
 * 「최근」·「즐겨찾기」를 WIKI_LISTS_REFETCH_INTERVAL_MS 에 한 번만 무효화한다(첫 번은 바로, 간격 안은 끝에 한 번).
 * 제목이 계속 바뀌는 동안(타이핑 중 제목 편집)에도 목록 요청이 쏟아지지 않게 한다 — 본문 저장마다 다시 받지 않는 것은 호출 쪽 판정이 맡는다.
 */
function invalidateWikiListsThrottled(qc: QueryClient) {
  runThrottled(listsThrottleState(qc), WIKI_LISTS_REFETCH_INTERVAL_MS, () => invalidateWikiLists(qc))
}

/** QueryClient 의 목록 무효화 간격 조절 상태 — 없으면 만든다. 이벤트·내 저장(onOwnWikiTitleSaved)이 같은 상태를 쓴다. */
function listsThrottleState(qc: QueryClient): Throttle {
  let state = listsThrottles.get(qc)
  if (!state) listsThrottles.set(qc, (state = { last: -Infinity }))
  return state
}

/**
 * QueryClient 별로 마지막으로 안 페이지 제목 — 수정 이벤트가 실어 온 제목과 내가 저장한 제목(WP-2687 리뷰).
 * 상세·트리 캐시가 없어 옛 제목을 모르는 페이지도, 같은 제목으로 연달아 오는 본문 저장 이벤트는 두 번째부터 「안 바뀜」으로 판정하게 한다 —
 * 그렇지 않으면 다른 사람이 타이핑하는 동안 5초마다 목록을 다시 받는다. 목록 캐시가 있을 때만 적어 편집 이벤트마다 쌓이지 않게 한다.
 */
const lastEventTitles = new WeakMap<QueryClient, Map<number, string>>()

/** 「최근」·「즐겨찾기」 목록 행 — 둘 다 pageId·title·spaceId·ancestorTitles 를 싣는다. */
type WikiListRow = WikiRecentItem | WikiStarredItem

/** 「최근」·「즐겨찾기」 목록 캐시의 행을 모두 모은다 — 두 목록을 연 적 없으면 빈 배열. */
function wikiListRows(qc: QueryClient): WikiListRow[] {
  const recent = qc.getQueryData<InfiniteData<WikiRecentPage>>(wikiKeys.recent())
  const starred = qc.getQueryData<InfiniteData<WikiStarredPage>>(wikiKeys.starred())
  return [
    ...(recent?.pages ?? []).flatMap((pg) => pg.items),
    ...(starred?.pages ?? []).flatMap((pg) => pg.items),
  ]
}

/** 페이지의 마지막으로 안 제목을 적는다. 목록이 열려 있을 때만 부른다(호출 쪽이 거른다) — 판정할 목록이 없을 때 편집마다 쌓이지 않게. */
function rememberTitle(qc: QueryClient, pageId: number, title: string) {
  let seen = lastEventTitles.get(qc)
  if (!seen) lastEventTitles.set(qc, (seen = new Map()))
  seen.set(pageId, title)
}

/**
 * 페이지의 가장 최근에 안 제목 하나를 돌려준다(WP-2687 리뷰) — 마지막 이벤트·저장 제목 → 목록 행 → 상세 → 트리 순.
 * 여러 캐시의 옛 제목 중 하나라도 다르면 「바뀜」으로 보면, 제목이 한 번 바뀐 뒤 낡은 채 남은 비활성 상세·트리 캐시 때문에
 * 다른 사람이 본문을 저장할 때마다 목록을 다시 받는다. 그래서 가장 새것 하나와만 비교한다. 모르면 undefined.
 */
function latestKnownTitle(
  qc: QueryClient,
  pageId: number,
  spaceId: number | undefined,
  rows: WikiListRow[],
): string | undefined {
  const last = lastEventTitles.get(qc)?.get(pageId)
  if (last !== undefined) return last
  const row = rows.find((r) => r.pageId === pageId)
  if (row) return row.title
  const detail = qc.getQueryData<WikiPageDetail>(wikiKeys.page(pageId))
  if (detail) return detail.title
  // 스페이스를 알면 그 트리만 본다 — 편집 이벤트마다 캐시된 모든 스페이스 트리를 훑지 않게.
  const treeKey = typeof spaceId === 'number' ? wikiKeys.tree(spaceId) : wikiKeys.trees()
  for (const [, tree] of qc.getQueriesData<WikiPageSummary[]>({ queryKey: treeKey })) {
    const hit = tree?.find((x) => x.id === pageId)
    if (hit) return hit.title
  }
  return undefined
}

/**
 * 내가 제목을 저장했을 때 「최근」·「즐겨찾기」를 갱신한다(WP-2687 리뷰) — useSaveTitle 이 부른다.
 * 내가 바꾼 것은 기다리지 않고 바로 다시 받되 이벤트 쪽 간격 조절 상태에 마지막 실행으로 적어(예약된 뒤늦은 실행은 대신한다) 몰아 받지 않고,
 * 저장한 제목을 마지막으로 안 제목으로 적어 곧 돌아올 내 이벤트 메아리(같은 제목)가 목록을 한 번 더 받지 않게 한다.
 * 목록 쿼리가 캐시에 없으면(연 적 없음) 아무것도 하지 않는다.
 */
export function onOwnWikiTitleSaved(qc: QueryClient, pageId: number, title: string) {
  // 행이 아직 없어도 첫 조회가 도는 중일 수 있다 — 저장 전 상태로 만든 응답이 옛 제목을 남기지 않게, 목록 쿼리가 있으면 다시 받는다.
  const cache = qc.getQueryCache()
  if (!cache.find({ queryKey: wikiKeys.recent(), exact: true }) && !cache.find({ queryKey: wikiKeys.starred(), exact: true })) return
  // 메아리가 응답보다 먼저 와 이미 이 제목으로 다시 받았으면(이벤트는 커밋 뒤에 온다) 한 번 더 받지 않는다.
  if (lastEventTitles.get(qc)?.get(pageId) === title) return
  rememberTitle(qc, pageId, title)
  // 내 저장은 기다리지 않고 바로 다시 받되, 간격 조절의 마지막 실행 시각으로 적어 이어지는 이벤트와 몰아 받지 않게 한다.
  runNow(listsThrottleState(qc), () => invalidateWikiLists(qc))
}

/**
 * 이 수정 이벤트가 「최근」·「즐겨찾기」에 보이는 글자(자기 제목·상위 경로 제목)를 바꿨는지 판정한다(WP-2687).
 * 본문만 바뀐 저장(같은 제목)마다 목록을 다시 받지 않도록, 가장 최근에 안 옛 제목(latestKnownTitle)과 이벤트의 새 제목을 비교한다.
 * 두 목록 캐시에 행이 하나도 없으면(보지 않은 목록) 무효화할 것이 없으니 false.
 * 옛 제목을 알 수 없거나 이벤트에 제목이 없으면 보수적으로, 영향받을 수 있는 행(같은 스페이스의 상위 경로 행·그 페이지 행)이 있을 때만 true.
 */
function pageTitleChanged(qc: QueryClient, p: WikiPagePayload): boolean {
  const rows = wikiListRows(qc)
  if (rows.length === 0) return false
  const pageId = p.pageId
  let oldTitle: string | undefined
  if (typeof pageId === 'number') {
    oldTitle = latestKnownTitle(qc, pageId, p.spaceId, rows)
    // 제목 없는 이벤트(옛 서버·복원 등)는 제목을 바꿨을 수 있어, 적어 둔 제목을 버리고 다음엔 목록 행 등 새 캐시로 판정한다.
    if (typeof p.title === 'string') rememberTitle(qc, pageId, p.title)
    else lastEventTitles.get(qc)?.delete(pageId)
  }
  if (typeof p.title === 'string' && oldTitle !== undefined) return oldTitle !== p.title
  return rows.some((r) => (r.spaceId === p.spaceId && r.ancestorTitles.length > 0) || r.pageId === pageId)
}

/**
 * 옮기거나 지운 페이지의 하위 상세까지 다시 받는다 — 이벤트는 옮긴·지운 루트 하나만 알린다.
 * 이동(WP-988): 다른 스페이스로 옮기면 하위 페이지의 spaceId 도 바뀐다. 다시 받은 상세의 spaceId 가 바뀌면 페이지 화면이 새 주소로 옮긴다.
 * 삭제(WP-3636): 하위를 보던 HTML 문서는 다시 받기가 404 면 안내로 바뀐다. 블록 편집기 노트는 화면을 그대로 둔다.
 * 지운 사람의 화면은 이벤트보다 트리를 먼저 다시 받을 수 있어 useDeletePage 도 부른다.
 * 캐시된 트리(트리 무효화 전 — 아직 옛 모양)에서 루트의 서브트리를 찾으므로 트리 무효화보다 먼저 불러야 한다.
 */
export function invalidateSubtreeDetails(qc: QueryClient, pageId: number) {
  const descendants = new Set<number>();
  for (const [, pages] of qc.getQueriesData<WikiPageSummary[]>({ queryKey: ['wiki', 'tree'] })) {
    if (pages?.some((x) => x.id === pageId)) subtreeIds(pages, pageId).forEach((id) => descendants.add(id));
  }
  descendants.delete(pageId); // 루트는 아래 공통 무효화가 한다.
  if (descendants.size === 0) return;
  qc.invalidateQueries({ queryKey: ['wiki', 'page'], predicate: (q) => descendants.has(q.queryKey[2] as number) });
}

/**
 * 지워진 스페이스의 노트 상세를 다시 받는다(WP-3636) — 스페이스 삭제는 그 안의 노트를 하나씩 알리지 않아, 보던 HTML 문서와 단추가 그대로 남았다.
 * 보는 화면이 없는 상세는 버린다 — 나중에 돌아왔을 때 낡은 문서를 잠깐이라도 그리지 않게(dropInactiveWikiPage 와 같은 까닭).
 */
export function invalidateSpacePageDetails(qc: QueryClient, spaceId: number) {
  const filters = wikiPagesOfSpace(spaceId);
  qc.removeQueries({ ...filters, type: 'inactive' });
  void qc.invalidateQueries(filters);
}

/** wiki.page.lock payload(백엔드 WikiSseDispatcher.onHtmlLockChanged) — 바뀐 뒤의 잠금. 풀렸으면 locked=false·holder 없음. */
interface WikiHtmlLockPayload extends WikiPagePayload {
  locked?: boolean;
  holderId?: number | null;
  holderName?: string | null;
  acquiredAt?: string | null;
  expiresAt?: string | null;
}

/**
 * 잠금 이벤트를 그 페이지 잠금 캐시에 넣는다. 그 잠금을 본 적 없는(캐시 없음) 페이지는 건드리지 않는다 — 스페이스의 모든 잠금 이벤트로 캐시가 쌓이지 않게.
 * mine·canForceRelease 는 SSE 가 모르므로(받는 사람마다 다르다) false 로 두고, useWikiHtmlLock 의 select 가 내 id·스페이스 역할로 다시 가린다.
 */
function applyHtmlLockEvent(qc: QueryClient, p: WikiHtmlLockPayload) {
  if (typeof p?.pageId !== 'number' || !Number.isFinite(p.pageId)) return;
  const key = wikiKeys.htmlLock(p.pageId);
  if (!qc.getQueryState(key)) return;
  // 받는 중인 조회는 이 알림보다 먼저 읽힌 상태일 수 있다 — 늦게 와서 덮지 않게 멈춘다(WP-3476).
  void qc.cancelQueries({ queryKey: key });
  const next: WikiHtmlLockStatus = p.locked
    ? {
        locked: true,
        mine: false,
        holderId: p.holderId ?? null,
        holderName: p.holderName ?? null,
        acquiredAt: p.acquiredAt ?? null,
        expiresAt: p.expiresAt ?? null,
        canForceRelease: false,
      }
    : UNLOCKED_HTML_LOCK;
  qc.setQueryData(key, next);
}

export function handleWikiEvent(qc: QueryClient, eventName: string, data: unknown) {
  // 「HTML 문서」 편집 잠금 변경(WP-1308) — 실려 온 바뀐 뒤의 잠금으로 그 페이지 잠금 캐시만 바꾼다(다시 받지 않는다). 트리·본문은 그대로다.
  if (eventName === 'wiki.page.lock') {
    applyHtmlLockEvent(qc, data as WikiHtmlLockPayload);
    return;
  }
  if (!INVALIDATING_EVENTS.has(eventName)) return;
  const p = data as WikiPagePayload;
  // 제목 변경 판정은 다른 무효화·재조회가 캐시(옛 제목)를 건드리기 전에 계산한다(WP-2687).
  const titleChanged = eventName === 'wiki.page.updated' && pageTitleChanged(qc, p);
  if ((eventName === 'wiki.page.moved' || eventName === 'wiki.page.deleted') && typeof p?.pageId === 'number') {
    invalidateSubtreeDetails(qc, p.pageId);
  }
  // 「최근」·「즐겨찾기」 행은 노트의 상위 경로를 함께 싣는다 — 이동으로 그 경로가 바뀌므로 다른 접속자·AI·다른 탭의 열린 목록도 다시 받는다(WP-2685).
  // 내가 옮긴 경우는 useMovePage 가 이미 무효화하지만(self-echo 는 무해), 남이 옮긴 경우는 이 이벤트가 유일한 신호다.
  if (eventName === 'wiki.page.moved') {
    qc.invalidateQueries({ queryKey: wikiKeys.recent() });
    qc.invalidateQueries({ queryKey: wikiKeys.starred() });
  }
  // 스페이스 트리(사이드바) — 생성·삭제·이동·제목변경 모두 트리에 영향.
  if (typeof p?.spaceId === 'number' && Number.isFinite(p.spaceId)) {
    qc.invalidateQueries({ queryKey: wikiKeys.tree(p.spaceId) });
  }
  if (typeof p?.pageId === 'number' && Number.isFinite(p.pageId)) {
    // 서버의 삭제 이벤트도 지운 노트 하나만 알린다 — 하위 상세는 위 invalidateSubtreeDetails 가 다시 받게 한다(WP-3636).
    // 열린 화면(observer 있음)은 아래 무효화로 재조회한다(404). HTML 문서는 안내로 바뀌고, 블록 편집기 노트는 화면을 둔 채 동기화 세션이 삭제됨을 알린다.
    if (eventName === 'wiki.page.deleted') {
      dropInactiveWikiPage(qc, p.pageId);
      lastEventTitles.get(qc)?.delete(p.pageId);
    }
    // 열린 단건 페이지 — 제목·AI 사용 이력(aiLastUsedAt)·updatedAt 등 본문 밖 필드를 다시 불러온다.
    // 삭제면 재조회가 404 지만 열린 블록 편집기는 그대로 둔다(WP-296, wikiPageViewMode) — 삭제됨 안내는 동기화 세션의 종료 상태가 띄운다.
    // 본문은 동기화 서버(Yjs)가 에디터에 넣으며 에디터는 page.body 를 읽지 않아(WP-287) 재조회가 편집을 건드리지 않는다.
    // 제목은 에디터의 판정기(wikiTitleSync)가 입력 중 덮어쓰기·늦은 메아리를 거른다.
    qc.invalidateQueries({ queryKey: wikiKeys.page(p.pageId) });
    // 본문이 바뀌면 백링크 패널도 바뀔 수 있다(WP-170).
    qc.invalidateQueries({ queryKey: wikiKeys.backlinks(p.pageId) });
    // 멘션 칩 라벨 — 다른 접속자·AI 가 넣은 멘션은 이 탭에 라벨 기억이 없어 해소 결과로만 채워진다(WP-294).
    qc.invalidateQueries({ queryKey: wikiKeys.mentions(p.pageId) });
    // 버전 기록 목록 — 열린 목록만, 페이지당 일정 간격으로 다시 받는다(WP-282).
    invalidateRevisionsThrottled(qc, p.pageId);
  }
  // 「최근」·「즐겨찾기」(WP-2687) — 삭제는 줄이 사라지고, 제목 변경은 줄 글자가 낡는다. 본문만 바뀐 저장은 건드리지 않는다.
  if (eventName === 'wiki.page.deleted') {
    if (qc.getQueryData(wikiKeys.recent()) || qc.getQueryData(wikiKeys.starred())) invalidateWikiLists(qc);
  } else if (titleChanged) {
    invalidateWikiListsThrottled(qc);
  }
  // 스페이스 목록(페이지 수 등 파생 정보)도 갱신될 수 있어 함께 무효화.
  qc.invalidateQueries({ queryKey: wikiKeys.spaces() });
}
