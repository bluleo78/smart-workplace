// 드라이브 변경 때 열린 메시지의 드라이브 링크만 다시 읽어 끼운다 (WP-3411).
// 메시지 캐시를 무효화하면 응답이 보내는 중 글·SSE 패치를 덮으므로, 같은 API 로 다시 읽어 driveLinks 만 id 로 맞춰 바꾼다.

import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';

import { chatApi } from '../api/chat';
import { messagingApi } from '../api/messaging';
import { isCachedQuery, setDataKeepingFreshness } from '../lib/queryCacheWrite';
import { createTrailingDebounce, type ResourceChangedPayload } from '../lib/resourceInvalidation';
import type { DriveLink } from '../types/drive';
import { chatKeys } from './queries/chatKeys';

/** 메시지 API 의 기본 쪽 크기(messagingApi·chatApi 의 `limit = 50`) — 받아 둔 메시지가 서버에서 몇 쪽인지 셈할 때 쓴다(WP-3411). */
const PAGE_SIZE = 50;

/** 영향받은 드라이브 공간 id 집합 — 공간을 모르는 이벤트는 'all'. */
export type DriveLinkScope = 'all' | ReadonlySet<number>;

/** 링크를 맞추는 데 필요한 메시지 칸만 본다(채널·스레드·이슈 챗 공통). */
interface LinkedMessage {
  id: number;
  driveLinks?: DriveLink[];
}
interface LinkedPage {
  items: LinkedMessage[];
  nextCursor: string | null;
}
type LinkedData = InfiniteData<LinkedPage>;
type FetchPage = (cursor?: string) => Promise<{ data: LinkedPage }>;

/** 읽어 온 링크 — 메시지 id 별. */
type FreshLinks = Map<number, DriveLink[]>;

/** 쿼리별 읽기 상태. 읽기는 한 번에 하나만 돌고, 그사이 온 범위는 모아 두었다가 이어서 읽는다. */
interface ReadState {
  /** 아직 읽지 않았거나 읽다 실패한 범위. */
  pending: DriveLinkScope | null;
  running: Promise<void> | null;
  /** 마지막으로 캐시에 끼운 링크 — 앞선 읽기의 늦은 재반영이 새 값을 덮지 않게 가린다. */
  applied: FreshLinks | null;
}
const reads = new WeakMap<Query, ReadState>();

/** 두 범위를 합친다. */
function mergeScope(a: DriveLinkScope | null, b: DriveLinkScope): DriveLinkScope {
  if (!a) return b;
  return a === 'all' || b === 'all' ? 'all' : new Set([...a, ...b]);
}

/** 잠긴 링크는 다시 열릴 수 있어 늘 영향받고, 열린 링크는 그 공간이 범위에 들 때만 영향받는다. */
function hasAffectedLink(m: LinkedMessage, scope: DriveLinkScope): boolean {
  return !!m.driveLinks?.some((l) => l.locked || scope === 'all' || scope.has(l.spaceId));
}

/** 캐시에서 영향받는 링크가 든 메시지 id 를 모은다. 보내는 중 글(음수 id)은 서버에 없어 뺀다. */
function affectedIds(q: Query, scope: DriveLinkScope): Set<number> {
  const data = q.state.data as LinkedData | undefined;
  const items = data?.pages?.flatMap((p) => p.items) ?? [];
  return new Set(items.filter((m) => m.id > 0 && hasAffectedLink(m, scope)).map((m) => m.id));
}

/** 쿼리 키에 맞는 쪽 읽기 함수 — 링크가 든 메시지 목록 키가 아니면 null. */
function pageFetcher(q: Query): FetchPage | null {
  const [root, kind, id] = q.queryKey;
  if (typeof id !== 'number') return null;
  if (root === 'messaging' && kind === 'messages') return (c) => messagingApi.getMessages(id, c);
  if (root === 'messaging' && kind === 'thread') return (c) => messagingApi.getReplies(id, c);
  if (root === 'chat' && kind === 'messages') return (c) => chatApi.getMessages(id, c);
  return null;
}

/**
 * 읽어 온 driveLinks 를 캐시에 끼운다. 다른 칸·행 순서·쪽 구성은 그대로이고, 값이 같은 메시지는 참조를 유지한다.
 * 가져오는 중(다음 쪽 읽기 등)이면 그 결과가 옛 캐시를 바탕으로 덮을 수 있어, 끝난 뒤(성공·실패 모두) 한 번 더 끼운다.
 */
function writeLinks(qc: QueryClient, q: Query, state: ReadState, fresh: FreshLinks) {
  if (state.applied !== fresh || !isCachedQuery(qc, q)) return;
  if (q.state.fetchStatus !== 'idle') {
    const retry = () => writeLinks(qc, q, state, fresh);
    void q.promise?.then(retry, retry);
  }
  const data = q.state.data as LinkedData | undefined;
  if (!data) return;
  const pages = data.pages.map((p) => {
    const items = p.items.map((m) => {
      const links = fresh.get(m.id);
      return !links || JSON.stringify(links) === JSON.stringify(m.driveLinks) ? m : { ...m, driveLinks: links };
    });
    return items.every((m, i) => m === p.items[i]) ? p : { ...p, items };
  });
  if (pages.every((p, i) => p === data.pages[i])) return;
  setDataKeepingFreshness<LinkedData>(qc, q, { ...data, pages });
}

/** 범위에 드는 링크를 한 번 읽어 끼운다. 읽기에 실패하거나 못 찾은 메시지가 남으면 false. */
async function readLinks(qc: QueryClient, q: Query, fetchPage: FetchPage, state: ReadState, scope: DriveLinkScope) {
  // 이미 가져오는 중이면 끝난 뒤 시작한다 — 그 응답이 이 이벤트보다 먼저 만들어졌을 수 있다.
  if (q.state.fetchStatus !== 'idle') await q.promise?.catch(() => undefined);
  const missing = affectedIds(q, scope);
  if (missing.size === 0 || !isCachedQuery(qc, q)) return true;
  // SSE 새 메시지는 쪽을 늘리지 않고 첫 쪽에 쌓여, 쪽 수만으로는 서버에서의 깊이에 모자란다(WP-3411).
  // 쪽 수와 메시지 수로 셈한 쪽 수 중 큰 쪽에, 그사이 뒤로 밀렸을 것을 대비해 한 쪽 더 읽는다.
  const { pages } = q.state.data as LinkedData;
  const count = pages.reduce((n, p) => n + p.items.length, 0);
  // 스레드는 오래된 답글부터 오는데 새 답글은 받아 둔 쪽 끝에 바로 붙어 서버에서의 깊이를 알 수 없다 — 찾을 때까지 읽는다.
  const limit = q.queryKey[1] === 'thread' ? Infinity : Math.max(pages.length, Math.ceil(count / PAGE_SIZE)) + 1;
  const fresh: FreshLinks = new Map();
  state.applied = fresh;
  let cursor: string | undefined;
  try {
    for (let n = 0; n < limit && missing.size > 0; n++) {
      const { data } = await fetchPage(cursor);
      for (const m of data.items) {
        fresh.set(m.id, m.driveLinks ?? []);
        missing.delete(m.id);
      }
      // 쪽마다 바로 끼운다 — 뒤 쪽 읽기가 늦거나 실패해도 앞에서 읽은 잠김은 남는다.
      writeLinks(qc, q, state, fresh);
      if (data.nextCursor == null) break;
      cursor = data.nextCursor;
    }
  } catch {
    // 읽기 실패 — 화면은 그대로 두고, 못 찾은 메시지가 남은 것으로 아래에서 함께 다룬다.
  }
  if (missing.size === 0 || !isCachedQuery(qc, q)) return true;
  // 못 읽은 메시지가 남았다. 낡음 표시만으로는 메시지 이벤트의 캐시 쓰기가 지우므로 범위도 남긴다.
  q.invalidate();
  return false;
}

/** 모아 둔 범위가 빌 때까지 읽는다. 실패한 범위는 남겨 다음 이벤트나 다시 열 때의 읽기가 이어받는다. */
async function drainReads(qc: QueryClient, q: Query, fetchPage: FetchPage, state: ReadState) {
  while (state.pending) {
    const scope = state.pending;
    state.pending = null;
    if (await readLinks(qc, q, fetchPage, state, scope)) continue;
    // 읽는 동안 새 이벤트가 왔으면 합쳐 한 번 더 읽고, 아니면 멈춘다(되풀이 요청을 막는다).
    const arrived = state.pending as DriveLinkScope | null;
    state.pending = mergeScope(arrived, scope);
    if (!arrived) break;
  }
  state.running = null;
}

/**
 * 메시지 쿼리 하나의 링크를 다시 읽는다. 거부를 밖으로 내지 않는다.
 * 도는 읽기를 버리지 않는다 — 버리면 이벤트가 이어지는 동안 읽기가 끝나지 못해 링크가 잠기지 않는다.
 */
async function refreshQuery(qc: QueryClient, q: Query, fetchPage: FetchPage, scope: DriveLinkScope) {
  const state = reads.get(q) ?? { pending: null, running: null, applied: null };
  reads.set(q, state);
  state.pending = mergeScope(state.pending, scope);
  if (state.running) return state.running;
  const affected = affectedIds(q, state.pending).size > 0;
  // 가져오는 중(첫 조회 포함)이면 그 응답에 옛 링크가 실려 올 수 있어, 지금은 영향이 없어도 끝난 뒤 다시 판정한다(WP-3411).
  if (!affected && q.state.fetchStatus === 'idle') {
    state.pending = null;
    return;
  }
  if (!q.isActive()) {
    // 닫힌 화면은 요청 없이 낡음 표시만 하고, 범위를 들고 있다가 다시 열릴 때 읽는다 — 표시는 메시지 이벤트의
    // 캐시 쓰기나 도는 중이던 조회의 응답이 지울 수 있다(WP-3411 리뷰 후속).
    if (affected) q.invalidate();
    return;
  }
  state.running = drainReads(qc, q, fetchPage, state);
  return state.running;
}

/** 다시 열림을 지켜보는 QueryClient — 한 번만 건다. */
const watched = new WeakSet<QueryClient>();

/** 읽지 못한 범위가 남은 쿼리가 다시 열리면 그 범위로 링크를 읽는다(WP-3411 리뷰 후속). */
function watchReopen(qc: QueryClient) {
  if (watched.has(qc)) return;
  watched.add(qc);
  qc.getQueryCache().subscribe((event) => {
    if (event.type !== 'observerAdded') return;
    const q: Query = event.query;
    const state = reads.get(q);
    const fetchPage = pageFetcher(q);
    if (!state?.pending || state.running || !fetchPage) return;
    const wasIdle = q.state.fetchStatus === 'idle';
    // 화면이 열리며 시작하는 조회는 이 알림 바로 뒤에 걸리므로, 그것까지 보고 정한다.
    queueMicrotask(() => {
      if (!state.pending || !q.isActive()) return;
      const scope = state.pending;
      const reread = () => void refreshQuery(qc, q, fetchPage, scope);
      // 전부터 돌던 조회는 옛 링크를 줄 수 있어 믿지 않는다.
      if (!wasIdle || q.state.fetchStatus === 'idle') return reread();
      // 지금 막 통째로 다시 읽기 시작했으면 그 응답이 새 링크를 준다. 실패하거나 그사이 닫혀 끊기면 범위를 되살린다.
      state.pending = null;
      q.promise?.catch(reread);
    });
  });
}

/** 영향받는 링크가 든 메시지 캐시의 driveLinks 를 다시 읽는다. */
export async function refreshMessageDriveLinks(qc: QueryClient, scope: DriveLinkScope): Promise<void> {
  watchReopen(qc);
  // 이슈 챗 첫 화면의 시드(recentMessages)는 스레드 응답이라 그 스레드 쿼리를 통째로 다시 읽는다.
  for (const q of qc.getQueryCache().findAll({ queryKey: chatKeys.threads() })) {
    const check = () => {
      const seed = (q.state.data as { recentMessages?: LinkedMessage[] } | undefined)?.recentMessages;
      if (seed?.some((m) => hasAffectedLink(m, scope))) {
        void qc.invalidateQueries({ queryKey: q.queryKey, exact: true });
      }
    };
    // 가져오는 중이면 그 응답에 옛 링크가 실려 올 수 있어 끝난 뒤 판정한다(실패하면 새로 실린 것이 없다).
    if (q.state.fetchStatus === 'idle') check();
    else void q.promise?.then(check, check);
  }
  const tasks = qc
    .getQueryCache()
    .getAll()
    .map((q) => {
      const fetchPage = pageFetcher(q);
      return fetchPage ? refreshQuery(qc, q, fetchPage, scope) : undefined;
    });
  await Promise.all(tasks);
}

/** 링크의 보임이 바뀔 수 있는 리소스 — 파일 이동, 공간·채널 구성원 변화. */
const LINK_RESOURCES = new Set(['drive', 'drive-space', 'channel']);

/** 모으는 중인 범위와 그 타이머 — QueryClient 마다 하나. */
interface Pending {
  scope: DriveLinkScope | null;
  schedule: () => void;
}
const pendings = new WeakMap<QueryClient, Pending>();

/** 이 QueryClient 의 모으기를 찾거나 만든다. */
function pendingFor(qc: QueryClient): Pending {
  const found = pendings.get(qc);
  if (found) return found;
  const created: Pending = {
    scope: null,
    schedule: createTrailingDebounce(() => {
      const { scope } = created;
      created.scope = null;
      if (scope) void refreshMessageDriveLinks(qc, scope);
    }),
  };
  pendings.set(qc, created);
  return created;
}

/** resource.changed 이벤트를 모아(100ms, 첫 이벤트 뒤 최대 500ms) 링크 갱신을 한 번 부른다. */
export function enqueueDriveLinkRefresh(qc: QueryClient, p: ResourceChangedPayload): void {
  if (!LINK_RESOURCES.has(p.resource)) return;
  // created 는 새 항목(드라이브는 새 버전도)이라 이미 걸린 링크의 잠김을 바꾸지 않는다 — 파일 올리기는 가장 잦은 이벤트라 건너뛴다(WP-3411).
  if (p.op === 'created') return;
  const pending = pendingFor(qc);
  pending.scope = mergeScope(pending.scope, p.spaceId != null ? new Set([p.spaceId]) : 'all');
  pending.schedule();
}
