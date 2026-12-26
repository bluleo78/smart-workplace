// 받은편지함/보낸편지함 목록·상세 조회 + 동기화·발송 mutation.

import { hashKey, type InfiniteData, infiniteQueryOptions, onlineManager, type QueryClient, queryOptions, useInfiniteQuery, useMutation, useMutationState, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { cancelMailSend, coachDraft, fetchMailAttachmentDataUri, fetchOlderMail, generateIssueDraft, generateMailSummary, generateReplyDraft, getLinkedIssue, getMailSummary, getMessage, getSyncStatus, getUnreadCounts, getUnreadSummary, listMailFolders, listMessages, type MailViewScope, markAllRead, markMessageRead, markMessageUnread, promoteMailToIssue, respondToInvite, sendMail, setMessageFlagged, syncMailbox, syncMailFolder } from '../../api/mailMessages';
import { handleApiError, isConflictError, isNotFoundError } from '../../lib/api-error';
import { replaceCidRefs, resolveCidTargets } from '../../lib/mailInlineImages';
import { MAIL_PAGE_SIZE, type MailListCache, mapMailListCache, nextMailCursor, trimMailPages } from '../../lib/mailListPages';
import {
  beginOwnMailMarkAll,
  beginOwnMailRead,
  beginOwnMailReads,
  endOwnMailMarkAll,
  endOwnMailRead,
  endOwnMailReads,
} from '../../lib/mailOwnReadEcho';
import { formatScheduleLabel } from '../../lib/mailSchedule';
import type { MailDraftDetail } from '../../types/mailDraft';
import type { CalendarInvite, DraftCoachingRequest, EmailAttachmentMeta, EmailMessageDetail, EmailMessageSummary, InviteResponseRequest, MailFolder, MailListCursor, MailOlderResult, MailSendRequest, PromoteToIssuePayload } from '../../types/mailMessage';
import { calendarKeys } from './calendarKeys';
import { dropScheduledRow, invalidateMailDrafts, mailDraftKeys } from './mailDraftKeys';
import { isFlaggedListKey, mailMessageKeys } from './mailMessageKeys';

export { mailMessageKeys };

/**
 * 읽음 상태가 바뀌어 "안 읽은 수"가 달라졌을 때의 공통 무효화 — 사이드바 안 읽은 수(계정 무관 prefix)·탭 배지 합계·홈 메일 요약.
 * 홈 요약은 exact: true — 메시지별 AI 요약 ['mail-summary', id] 의 불필요한 재생성을 막는다(useSyncMailbox 와 동일).
 */
export function invalidateMailCounts(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: mailMessageKeys.unreadCountsAll() });
  qc.invalidateQueries({ queryKey: mailMessageKeys.unreadSummary() });
  qc.invalidateQueries({ queryKey: ['mail-summary'], exact: true });
}

/**
 * 계정의 메시지 목록 쿼리 정의(무한 스크롤) — 화면 훅(useMailMessages)과 첫 진입 미리 받기가 같은 키·조회 함수·주기 재조회를 쓰도록 한 곳에 둔다.
 * 키는 mailMessageKeys.list 가 만들고, select(페이지 이어 붙이기)만 훅에 남긴다.
 * options.folderId(WP-961) — 서버 메일함(보관·내 메일함) 보기. 있으면 서버가 folder·분류·회신필요를 무시한다.
 * options.flagged(WP-1742) — 별표 모아 보기. true 면 서버가 folder·folderId·분류·회신필요를 무시한다.
 * options.view(WP-2982) — 'conversation' 이면 대화로 묶은 목록(대표 행 + conversation 정보). 없으면 「한 통씩」이라 요청·캐시 키가 지금과 같다.
 */
export function mailMessagesInfiniteQuery(
  accountId: number,
  folder: MailFolder,
  query: string,
  unread = false,
  category = '',
  needsReply = false,
  options?: { folderId?: number | null; flagged?: boolean; view?: 'conversation' },
) {
  const folderId = options?.folderId ?? null;
  // WP-1742 별표 모아 보기 — 모든 메일함의 별표 메일(서버가 folder·folderId·분류·회신필요를 무시한다).
  const flagged = options?.flagged ?? false;
  const view = options?.view;
  return infiniteQueryOptions({
    queryKey: mailMessageKeys.list(accountId, folder, query, unread, category, needsReply, folderId, flagged, view),
    queryFn: (ctx) => {
      // 깊은 목록만 signal 을 읽는다 — 다시 받는 도중 떠나면 진행 중인 요청을 끊고 남은 페이지도 요청하지 않는다(WP-3280).
      // 읽기만 해도 TanStack 이 떠날 때 조회를 취소하고 캐시를 조회 전으로 되돌린다. 짧은 목록까지 그러면 폴더를 빨리 오갈 때
      // 다 받아 가던 응답과 그 사이의 읽음 표시를 버리므로, 짧은 목록은 지금처럼 끝까지 받아 캐시에 둔다.
      const signal = isDeepList(ctx.client.getQueryData(ctx.queryKey)) ? ctx.signal : undefined;
      return listMessages(accountId, folder, query || undefined, unread,
                          category || undefined, needsReply, MAIL_PAGE_SIZE, folderId, ctx.pageParam, signal, flagged, view);
    },
    initialPageParam: null as MailListCursor | null,
    getNextPageParam: (lastPage) => nextMailCursor(lastPage),
    // 백그라운드 자동 동기화로 들어온 새 메일을 주기 반영. 재조회는 받은 페이지를 모두 차례로 다시 받으므로 깊이 내린 목록은 주기 재조회를 멈춘다 —
    // 새 메일은 SSE(mail 변경 알림)·포커스 재조회가 목록을 다시 받게 한다.
    refetchInterval: (q) => (isDeepList(q.state.data) ? false : 60_000),
    refetchOnWindowFocus: true,
  });
}

/**
 * 계정의 메시지 목록(폴더·검색어·unread·category·needsReply 필터). accountId 가 없으면 비활성.
 * options(folderId·flagged·view)의 뜻은 정의 함수 mailMessagesInfiniteQuery 의 주석에 있다.
 * WP-965: {@link MAIL_PAGE_SIZE}통씩 페이지로 받는다 — 끝까지 내리면 fetchNextPage 로 다음 페이지를 잇는다(커서 = 앞 페이지 마지막 행).
 * data 는 페이지를 이어 붙인 배열이라 쓰는 쪽은 예전처럼 한 목록으로 본다. 주기 재조회는 받은 페이지를 모두 차례로 다시 받으며 커서를 새로 잡는다.
 * WP-3280: 목록 키를 바꾸거나 화면을 벗어나면 떠난 목록의 캐시를 앞 {@link POLL_MAX_PAGES}페이지로 자른다(trimLeftMailList).
 */
export function useMailMessages(
  accountId: number | undefined,
  folder: MailFolder,
  query: string,
  unread = false,
  category = '',
  needsReply = false,
  options?: { enabled?: boolean; folderId?: number | null; flagged?: boolean; view?: 'conversation' },
) {
  const listOptions = mailMessagesInfiniteQuery(accountId ?? 0, folder, query, unread, category, needsReply, {
    folderId: options?.folderId,
    flagged: options?.flagged,
    view: options?.view,
  });
  const qc = useQueryClient();
  // 키 배열은 렌더마다 새로 만들어지므로 해시를 effect 의존값으로 쓰고, 실제 키는 캐시에서 다시 찾는다.
  const keyHash = hashKey(listOptions.queryKey);
  useEffect(
    () => () => {
      // 키가 바뀌는 커밋에서는 관찰자가 아직 옛 쿼리에 붙어 있어 한 박자 미룬다(StrictMode 의 이중 마운트도 이 사이에 다시 붙는다).
      queueMicrotask(() => {
        const left = qc.getQueryCache().get(keyHash);
        if (left) void trimLeftMailList(qc, left.queryKey);
      });
    },
    [qc, keyHash],
  );
  return useInfiniteQuery({
    ...listOptions,
    select: selectFlatPages,
    enabled: (options?.enabled ?? true) && !!accountId,
  });
}

/** 페이지를 이어 붙인 목록 — 모듈 수준이라 참조가 고정돼 데이터가 같으면 TanStack 이 select 를 다시 돌리지 않는다(selectSeen 과 같은 까닭). */
function selectFlatPages(data: InfiniteData<EmailMessageSummary[], MailListCursor | null>): EmailMessageSummary[] {
  return data.pages.flat();
}

/** 60초 주기 재조회를 하는 최대 페이지 수 — 넘게 내린 목록은 주기 재조회를 멈춘다(재조회 한 번에 페이지 수만큼 요청이 나간다). */
const POLL_MAX_PAGES = 3;

/** 깊이 내린 목록인가 — 주기 재조회를 멈추고, 떠나면 재조회를 끊고 캐시를 자르는 기준. */
function isDeepList(data: { pages: readonly unknown[] } | undefined): boolean {
  return (data?.pages.length ?? 0) > POLL_MAX_PAGES;
}

/**
 * WP-3280 아무도 보지 않게 된 깊은 목록을 앞 {@link POLL_MAX_PAGES}페이지로 자른다 — 무한 쿼리는 다시 받을 때 캐시의 모든 페이지를
 * 차례로 받아, 1,000통 내린 목록으로 돌아오면 요청 20번이 나간다. 받은 시각·무효화 표시는 그대로 둔다(자른다고 새 목록이 되지 않는다).
 */
export async function trimLeftMailList(qc: QueryClient, queryKey: readonly unknown[]): Promise<void> {
  const query = qc.getQueryCache().find<InfiniteData<EmailMessageSummary[], MailListCursor | null>>({ queryKey, exact: true });
  const isLeftDeep = () => !!query && query.getObserversCount() === 0 && isDeepList(query.state.data);
  if (!query || !isLeftDeep()) return;
  const { isInvalidated } = query.state;
  // 진행 중이던 조회의 응답이 자른 목록을 다시 깊게 덮지 않게 먼저 멈춘다.
  await qc.cancelQueries({ queryKey, exact: true });
  // 멈추는 사이 누가 다시 보기 시작했으면 손대지 않는다.
  const { data, dataUpdatedAt } = query.state;
  if (!data || !isLeftDeep()) return;
  qc.setQueryData(query.queryKey, trimMailPages(data, POLL_MAX_PAGES), { updatedAt: dataUpdatedAt });
  // setQueryData 는 무효화 표시를 지운다 — 되살려 돌아올 때 다시 받게 한다.
  if (isInvalidated) await qc.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
}

type OlderMailRequest = { accountId: number; folder: MailFolder };
type OlderMailHeld = { variables: OlderMailRequest; resolve: (result: Promise<MailOlderResult>) => void };

/**
 * WP-965 받은편지함·보낸편지함 이전 메일 더 가져오기 — 목록을 끝까지 내려 로컬이 바닥났을 때 부른다.
 * 새로 넣은 메일이 있으면 그 계정 목록을 다시 받은 뒤에 끝난다 — 끝난 직후 목록 끝이 아직 보여도 옛 목록으로 한 번 더 부르지 않게.
 * 같은 폴더를 이미 가져오는 중이거나 아직 가져올 수 없으면(running — 첫 동기화 전 등) 바로 결과를 돌려준다 — 다시 묻는 때는 화면이 정한다(WP-1878).
 * 실패는 화면이 목록 끝에 「다시 시도」로 보인다(토스트 없음).
 * WP-3401 연결이 끊긴 동안의 요청은 보내지 않고 이 훅이 하나만 들고 있다가 연결되면 보낸다(isPaused). TanStack 에 멈춘 mutation 으로
 * 맡기지 않는다 — QueryClient 는 멈춘 mutation 이 끝난 뒤에야 멈춘 조회를 다시 돌려, 느린 POST 하나가 앱의 다른 화면까지 붙잡는다.
 * 보낸 요청은 끝날 때까지 모두 기억해 계정·폴더마다 도는 중인지 답한다(isPending) — 마지막 요청만 보면 메일함을 오갈 때 같은 요청이 겹친다.
 * 새로 요청하면 들고 있던 것을 바꾸고(떠난 보기의 것), 화면이 사라지면 버린다. 버린 요청의 promise 는 끝나지 않는다.
 */
export function useFetchOlderMail() {
  const qc = useQueryClient();
  const request = useCallback(
    async ({ accountId, folder }: OlderMailRequest): Promise<MailOlderResult> => {
      const refreshList = () => qc.invalidateQueries({ queryKey: ['mail-messages', accountId] });
      let result: MailOlderResult;
      try {
        result = await fetchOlderMail(accountId, folder);
      } catch (e) {
        // 실패해도 서버가 그 전에 받은 메일이 있을 수 있다(더 있는지 확인만 실패) — 목록을 다시 받아 보이게 한다.
        await refreshList();
        throw e;
      }
      // running 이면 기다리지 않는다 — 다시 묻는 때는 화면이 목록 갱신으로 정한다(WP-1878).
      if (!result.running && result.saved > 0) {
        await refreshList();
      }
      return result;
    },
    [qc],
  );
  // useMutation 을 쓰지 않는다 — 마지막 요청의 상태만 주고, 그 변화마다 큰 메일함 화면을 한 번 더 그린다.
  // WP-3401 보내서 아직 끝나지 않은 요청들 — 보기를 옮겨 다른 폴더를 요청해도 앞 요청을 잊지 않는다.
  const [sent, setSent] = useState<readonly OlderMailRequest[]>([]);
  const post = useCallback(
    (variables: OlderMailRequest): Promise<MailOlderResult> => {
      setSent((list) => [...list, variables]);
      const result = request(variables);
      const forget = () => setSent((list) => list.filter((r) => r !== variables));
      result.then(forget, forget);
      return result;
    },
    [request],
  );
  // WP-3401 들고 있는 요청 — ref 는 연결 알림이 바로 읽고 비워 한 번만 보내고, state 는 화면에 알린다.
  const heldRef = useRef<OlderMailHeld | null>(null);
  const [held, setHeld] = useState<OlderMailRequest | null>(null);
  useEffect(() => {
    const unsubscribe = onlineManager.subscribe((online) => {
      const waiting = heldRef.current;
      if (!online || !waiting) return;
      heldRef.current = null;
      // 먼저 보내고 비운다 — 사이에 「도는 중 아님」이 보이면 목록 끝이 한 번 더 보낸다.
      waiting.resolve(post(waiting.variables));
      setHeld(null);
    });
    return () => {
      unsubscribe();
      heldRef.current = null;
    };
  }, [post]);
  const send = useCallback(
    (variables: OlderMailRequest): Promise<MailOlderResult> => {
      heldRef.current = null;
      if (onlineManager.isOnline()) {
        setHeld(null);
        return post(variables);
      }
      setHeld(variables);
      return new Promise((resolve) => {
        heldRef.current = { variables, resolve };
      });
    },
    [post],
  );
  const matches = (r: OlderMailRequest | null, accountId: number | undefined, folder: MailFolder | null) =>
    r != null && r.accountId === accountId && r.folder === folder;
  /** 이 계정·폴더의 요청이 연결을 기다리며 멈춰 있는지. */
  const isPaused = (accountId: number | undefined, folder: MailFolder | null) => matches(held, accountId, folder);
  /** 이 계정·폴더의 요청이 도는 중이거나 멈춰 있는지. */
  const isPending = (accountId: number | undefined, folder: MailFolder | null) =>
    isPaused(accountId, folder) || sent.some((r) => matches(r, accountId, folder));
  return { send, isPending, isPaused };
}

/**
 * 메시지 목록의 최신 N건만(WP-160) — 모바일 홈 메일 목록 타일 요약 한 줄(최신 1건)처럼 목록 전체가 필요 없는 곳용.
 * 키는 같은 필터의 전체 목록 키 끝에 { limit } 을 붙인다 — 'mail-messages' prefix 무효화·읽음 낙관 갱신
 * (setQueriesData, 같은 배열 모양)이 그대로 닿고, 전체 목록 캐시와는 섞이지 않는다.
 */
export function useMailMessagesHead(
  accountId: number | undefined,
  folder: MailFolder,
  query: string,
  unread: boolean,
  limit: number,
) {
  return useQuery({
    queryKey: [...mailMessageKeys.list(accountId ?? 0, folder, query, unread, '', false), { limit }] as const,
    queryFn: () => listMessages(accountId as number, folder, query || undefined, unread, undefined, false, limit),
    enabled: !!accountId,
    // 전체 목록(useMailMessages)과 같은 주기 반영.
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** WP-186 사이드바 안 읽은 수 + AI 분류 활성 여부 쿼리 정의 — 훅과 첫 진입 미리 받기가 같은 키를 쓴다. */
export function unreadCountsQuery(accountId: number) {
  return queryOptions({
    queryKey: mailMessageKeys.unreadCounts(accountId),
    queryFn: () => getUnreadCounts(accountId),
    refetchInterval: 60_000,
  });
}

/** WP-186 사이드바 안 읽은 수 + AI 분류 활성 여부. accountId 없으면 비활성. */
export function useUnreadCounts(accountId: number | undefined) {
  return useQuery({
    ...unreadCountsQuery(accountId ?? 0),
    enabled: !!accountId,
  });
}

/** WP-961 서버 메일함(보관·내 메일함) 목록 쿼리 정의 — 훅과 첫 진입 미리 받기가 같은 키를 쓴다. */
export function mailFoldersQuery(accountId: number) {
  return queryOptions({
    queryKey: mailMessageKeys.folders(accountId),
    queryFn: () => listMailFolders(accountId),
    refetchInterval: 60_000,
  });
}

/**
 * WP-961 서버 메일함(보관·내 메일함) 목록 + 메일함별 안 읽은 수. accountId 없으면 비활성.
 * 키가 안 읽은 수 키 아래라 안 읽은 수 무효화(읽음 전환·모두 읽음·SSE)에 함께 갱신된다(mailMessageKeys.folders).
 */
export function useMailFolders(accountId: number | undefined) {
  return useQuery({
    ...mailFoldersQuery(accountId ?? 0),
    enabled: !!accountId,
  });
}

/**
 * WP-961 서버 메일함 한 개 가져오기 — 메일함을 열 때·새로 고침(older=false), 더 가져오기(older=true).
 * 끝나면 그 계정 목록·메일함 목록(가져온 시각·안 읽은 수)을 다시 받는다. 같은 메일함을 이미 가져오는 중(running)이면
 * 서버가 바로 돌아오므로 잠시 뒤 한 번 더 다시 받아 진행 중이던 결과를 반영한다. 실패는 토스트.
 */
export function useSyncMailFolder(accountId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ folderId, older }: { folderId: number; older: boolean; mailListQueryKey: readonly unknown[]; waitForTrashCount?: boolean }) =>
      syncMailFolder(accountId as number, folderId, older),
    onSuccess: async (result, variables) => {
      // 호출이 겹쳐도 직접 누른 「더 가져오기」 결과를 빠뜨리지 않게 모든 mutation의 훅 수준에서 알린다.
      if (variables.older && !result.running) {
        toast(result.saved > 0 ? `이전 메일 ${result.saved}통을 더 가져왔습니다` : '이전 90일에는 가져올 메일이 없습니다');
      }
      // 응답 전에 같은 메일함에서 필터를 바꿨다면, 지금 보이는 목록 조회까지 기다려 빈 상태를 일찍 확정하지 않는다.
      const activeFolderListKey = qc.getQueryCache()
        .findAll({ queryKey: ['mail-messages', accountId ?? 0] })
        .find((query) => query.isActive() && query.queryKey[7] === variables.folderId)?.queryKey;
      const currentListKey = activeFolderListKey ?? variables.mailListQueryKey;
      const currentListHash = hashKey(currentListKey);
      const refresh = async () => {
        // 현재 목록은 아래에서 기다리므로 빼고, 다른 폴더·홈 위젯만 기다리지 않고 갱신한다.
        void qc.invalidateQueries({
          queryKey: ['mail-messages', accountId ?? 0],
          predicate: (query) => query.queryHash !== currentListHash,
        });
        const currentView = Promise.all([
          qc.invalidateQueries({ queryKey: currentListKey, exact: true }),
          qc.invalidateQueries({ queryKey: mailMessageKeys.folders(accountId ?? 0), exact: true }),
        ]);
        const trashCount = qc.invalidateQueries({ queryKey: mailMessageKeys.trashCount(accountId ?? 0), exact: true });
        if (variables.waitForTrashCount) await Promise.all([currentView, trashCount]);
        else {
          await currentView;
          void trashCount;
        }
      };
      await refresh();
      if (result.running) {
        await new Promise<void>((resolve) => setTimeout(resolve, FOLDER_SYNC_RETRY_MS));
        await refresh();
      }
    },
    onError: (e) => handleApiError(e, '메일함을 가져오지 못했습니다'),
  });
}

/** 이미 가져오는 중(running)일 때 다시 읽기까지 기다리는 시간. */
const FOLDER_SYNC_RETRY_MS = 3_000;

/** WP-186 모바일 탭 배지 합계. 모바일 셸에서만 켠다. */
export function useUnreadSummary(enabled: boolean) {
  return useQuery({
    queryKey: mailMessageKeys.unreadSummary(),
    queryFn: getUnreadSummary,
    enabled,
    refetchInterval: 60_000,
  });
}

/**
 * WP-187 한 통 읽음/안읽음 전환 — 목록 캐시의 seen 을 낙관적으로 바꾸고 실패하면 되돌린다.
 * 안 읽은 수는 낙관 갱신하지 않고(F17) 완료(settle) 시 무효화로 서버 값을 다시 받는다.
 * WP-220: 데이터 없이 첫 조회 중인 목록은 취소하지 않는다 — 취소하면 데이터 없는 idle 로 되돌아가 다시 조회하지 않아
 * "받은 메일이 없습니다"로 멈춘다. 전환 시작 때 목록 조회가 진행 중이었다면(취소한 재조회·읽음 처리 전 응답) 완료 뒤 목록을 다시 받는다
 * (refreshListsAfterToggle). 평소에는 낙관 갱신만으로 끝나 목록을 다시 받지 않는다.
 */
export function useToggleRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, seen }: { id: number; seen: boolean }) => (seen ? markMessageRead(id) : markMessageUnread(id)),
    onMutate: async ({ id, seen }) => {
      // WP-2615: 서버가 이 변경을 내 세션에도 SSE 로 되돌려 보낸다 — 아래 onSettled 가 직접 다시 받는 수 키를 반향이 또 받지 않게 표시한다.
      beginOwnMailRead(id);
      pendingToggles += 1;
      // 진행 중이던 목록 조회(취소할 재조회·첫 조회)가 있으면 완료 뒤 다시 받아야 한다.
      if (qc.isFetching({ queryKey: ['mail-messages'] }) > 0) listsNeedRefresh = true;
      await qc.cancelQueries({ queryKey: ['mail-messages'], predicate: (q) => q.state.data !== undefined });
      const snapshot = qc.getQueriesData<MailListCache>({ queryKey: ['mail-messages'] });
      // WP-965: 목록은 페이지 묶음, 최신 N건은 배열 — 두 모양 모두 바꾼다.
      qc.setQueriesData<MailListCache>({ queryKey: ['mail-messages'], exact: false }, (old) =>
        mapMailListCache(old, (m) => (m.id === id ? { ...m, seen } : m)),
      );
      return { snapshot };
    },
    onError: (e, _v, ctx) => {
      ctx?.snapshot.forEach(([key, data]) => qc.setQueryData(key, data));
      handleApiError(e, '읽음 상태를 바꾸지 못했습니다');
    },
    onSettled: (_data, _error, { id }) => {
      // WP-2615: 성공·실패 무관하게 표시를 마감한다 — 이후 3초 안의 늦은 반향만 더 거르고 잊는다(실패해도 등록이 남지 않는다).
      endOwnMailRead(id);
      pendingToggles -= 1;
      invalidateMailCounts(qc);
      // WP-2982 펼친 대화의 메일별 읽음(굵게)을 서버 값으로 맞춘다 — 대화 캐시는 목록 낙관 갱신이 닿지 않고, 실시간 알림이 없어도 갱신되게 여기서도 한다.
      void qc.invalidateQueries({ queryKey: mailMessageKeys.conversationAll() });
      void refreshListsAfterToggle(qc);
    },
  });
}

/** 일괄 읽음 한 묶음의 동시 요청 수 — 100통을 한꺼번에 쏟지 않고 이 크기씩 순서대로 보낸다(WP-2541 후속). */
const BULK_READ_CHUNK = 5;

/**
 * WP-2541 선택한 여러 통을 한꺼번에 읽음으로 — 낙관 갱신·무효화·실패 알림을 한 번만 한다.
 * 통마다 useToggleRead 를 부르면 하나가 실패할 때 그 스냅샷 되돌림이 성공한 메일까지 안 읽음으로 돌리고 토스트도 실패마다 떴다.
 * 여기서는 목록 캐시를 한 번 낙관 갱신하고, 요청은 BULK_READ_CHUNK 개씩 순서대로 보내며, 실패한 통만 안 읽음으로 되돌린 뒤
 * 토스트 한 번으로 알린다. 성공 값은 실패한 id 목록(호출부가 유지 스냅샷을 되돌릴 때 쓴다). 호출부가 100통 상한을 지킨다.
 */
export function useBulkMarkRead() {
  return useBulkSetSeen(true);
}

/**
 * WP-2982 여러 통을 한꺼번에 안 읽음으로 — 읽은 대화 묶음의 「안 읽음으로 표시」가 그 대화 메일 전부에 쓴다.
 * 낙관 갱신·청크 요청·실패한 통만 되돌림·토스트 한 번은 일괄 읽음(useBulkMarkRead)과 같다.
 */
export function useBulkMarkUnread() {
  return useBulkSetSeen(false);
}

/** 일괄 읽음·안 읽음 공용 — seen 이 목표 값이다(실패하면 그 통만 !seen 으로 되돌린다). */
function useBulkSetSeen(seen: boolean) {
  const qc = useQueryClient();
  const revert = (ids: ReadonlySet<number>) =>
    qc.setQueriesData<MailListCache>({ queryKey: ['mail-messages'], exact: false }, (old) =>
      mapMailListCache(old, (m) => (ids.has(m.id) ? { ...m, seen: !seen } : m)),
    );
  return useMutation({
    mutationFn: async (ids: number[]): Promise<number[]> => {
      const failed: number[] = [];
      for (let i = 0; i < ids.length; i += BULK_READ_CHUNK) {
        const chunk = ids.slice(i, i + BULK_READ_CHUNK);
        const results = await Promise.allSettled(chunk.map((id) => (seen ? markMessageRead(id) : markMessageUnread(id))));
        results.forEach((r, j) => {
          if (r.status === 'rejected') failed.push(chunk[j]);
        });
      }
      return failed;
    },
    onMutate: async (ids) => {
      // WP-2617: 서버가 일괄 읽음을 메일마다 mailChanged 반향으로 내 세션에도 되돌려 보낸다 — onSettled 가 직접 다시 받는 수 키를
      // 그 반향이 또 받지 않게 메일 id 마다 표시한다(요청을 청크로 나눠 보내므로 아직 안 보낸 메일의 반향도 시작 때 함께 등록한다).
      beginOwnMailReads(ids);
      pendingToggles += 1;
      if (qc.isFetching({ queryKey: ['mail-messages'] }) > 0) listsNeedRefresh = true;
      await qc.cancelQueries({ queryKey: ['mail-messages'], predicate: (q) => q.state.data !== undefined });
      const target = new Set(ids);
      qc.setQueriesData<MailListCache>({ queryKey: ['mail-messages'], exact: false }, (old) =>
        mapMailListCache(old, (m) => (target.has(m.id) ? { ...m, seen } : m)),
      );
    },
    onSuccess: (failed) => {
      if (failed.length === 0) return;
      revert(new Set(failed));
      toast.error(`${failed.length}통의 읽음 상태를 바꾸지 못했습니다`);
    },
    onError: (e, ids) => {
      revert(new Set(ids));
      handleApiError(e, '읽음 상태를 바꾸지 못했습니다');
    },
    onSettled: (_data, _error, ids) => {
      // WP-2617: 성공·일부 실패·예외 무관하게 시작 때 등록한 메일 id 를 모두 마감한다 — 한 전환에서 id 마다 정확히 한 번(begin 과 짝).
      endOwnMailReads(ids);
      pendingToggles -= 1;
      invalidateMailCounts(qc);
      void refreshListsAfterToggle(qc);
    },
  });
}

/**
 * WP-1741 한 통 별표 켜기/끄기 — 목록 캐시(페이지 묶음·최신 N건)와 열린 상세 캐시의 flagged 를 함께 낙관적으로 바꾼다.
 * 목록 행 별과 읽기 창 「별표」/「별표 해제」가 같은 값을 보게 하려는 것(상세 단추는 상세 캐시를 본다). 실패하면 둘 다 되돌리고 토스트.
 * 읽음 전환과 같이 데이터가 있는 조회만 취소한다 — 진행 중이던 재조회가 옛 값(flagged:false)으로 내려앉아 별이 도로 꺼지지 않게.
 * 완료 뒤에는 보통 다시 받지 않는다 — 서버가 보내는 메일 변경 알림(mail updated, messageId 포함)이 목록·상세를 다시 받게 한다.
 * 단 누른 순간 진행 중이던 목록 조회(새 메일이 실렸을 수 있다)를 취소했으면 끝난 뒤 한 번 다시 받는다 — 실패하면 알림이 오지 않아
 * 60초 주기까지 새 메일이 늦어지기 때문이다. 읽음 전환과 같은 묶음(pendingToggles·listsNeedRefresh·refreshListsAfterToggle)에
 * 참여해, 읽음·별표를 섞어 연달아 눌러도 마지막 전환이 끝난 뒤 한 번만 다시 받는다.
 * WP-1742: 별표 모아 보기 목록과 사이드바 별표 수(안 읽은 수 응답의 flagged)는 낙관 갱신만으로 맞지 않는다(목록에 행이 들고 나야 한다) —
 * 마지막 전환이 끝나면 별표 목록·계정 계수를 다시 받는다(flaggedViewsStale). 메일함 목록(계수 키 아래)은 별표와 무관해 건드리지 않는다.
 */
export function useToggleFlag() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, flagged }: { id: number; flagged: boolean }) => setMessageFlagged(id, flagged),
    onMutate: async ({ id, flagged }) => {
      const detailKey = mailMessageKeys.detail(id);
      pendingToggles += 1;
      // WP-1742 마지막 전환이 끝나면 별표 목록·별표 수를 다시 받는다(refreshListsAfterToggle).
      flaggedViewsStale = true;
      // 진행 중이던 목록 조회(취소할 재조회·첫 조회)가 있으면 완료 뒤 다시 받아야 한다(읽음 전환과 같은 묶음).
      if (qc.isFetching({ queryKey: ['mail-messages'] }) > 0) listsNeedRefresh = true;
      const hasData = (q: { state: { data: unknown } }) => q.state.data !== undefined;
      await Promise.all([
        qc.cancelQueries({ queryKey: ['mail-messages'], predicate: hasData }),
        qc.cancelQueries({ queryKey: detailKey, exact: true, predicate: hasData }),
      ]);
      const lists = qc.getQueriesData<MailListCache>({ queryKey: ['mail-messages'] });
      const detail = qc.getQueryData<EmailMessageDetail>(detailKey);
      qc.setQueriesData<MailListCache>({ queryKey: ['mail-messages'], exact: false }, (old) =>
        mapMailListCache(old, (m) => (m.id === id ? { ...m, flagged } : m)),
      );
      if (detail) qc.setQueryData<EmailMessageDetail>(detailKey, { ...detail, flagged });
      return { lists, detail, detailKey };
    },
    onError: (e, _v, ctx) => {
      ctx?.lists.forEach(([key, data]) => qc.setQueryData(key, data));
      if (ctx?.detail) qc.setQueryData(ctx.detailKey, ctx.detail);
      handleApiError(e, '별표를 바꾸지 못했습니다');
    },
    onSettled: () => {
      pendingToggles -= 1;
      void refreshListsAfterToggle(qc);
    },
  });
}

/**
 * 진행 중인 읽음·별표(WP-1741) 전환 수 — onMutate 에서 늘리고 onSettled 에서 줄인다(onMutate 가 실패해도 onSettled 는 불린다).
 * qc.isMutating 은 onSettled 안에선 자기 자신을 세지만, 진행 중 조회를 기다린 뒤의 재확인 시점엔 셀지가 타이밍에 달려 있어 직접 센다.
 */
let pendingToggles = 0;
/** 어떤 전환이 진행 중이던 목록 조회와 겹쳤다 — 마지막 전환이 끝난 뒤 목록을 다시 받아야 한다. */
let listsNeedRefresh = false;
/** WP-1742 별표 전환이 있었다 — 마지막 전환이 끝난 뒤 별표 모아 보기 목록·계정 계수(별표 수)를 다시 받아야 한다. */
let flaggedViewsStale = false;

/**
 * WP-220 읽음(WP-1741 별표 포함) 전환 완료 뒤 목록 재조회. 동시에 여러 통을 전환하면 마지막 하나만 다시 받는다 —
 * 앞 전환의 재조회는 다음 전환의 cancelQueries 가 지워 버리므로, 진행 중 전환이 남아 있으면 그쪽 완료에 맡긴다.
 * 데이터 없는 목록은 invalidate 가 진행 중 조회를 끊지 않고 그 결과(읽음 처리 전 값)를 그대로 쓰므로,
 * 진행 중 조회가 끝나기(성공·실패 무관)를 기다린 뒤 다시 받는다.
 */
async function refreshListsAfterToggle(qc: QueryClient) {
  if (pendingToggles > 0) return;
  if (flaggedViewsStale) {
    flaggedViewsStale = false;
    // WP-1742 별표 목록(행이 빠지고 돌아온다)과 계정별 계수(사이드바 별표 수). 계수 키 아래 메일함 목록은 길이가 달라 빠진다.
    void qc.invalidateQueries({ queryKey: ['mail-messages'], predicate: (q) => isFlaggedListKey(q.queryKey) });
    void qc.invalidateQueries({ queryKey: mailMessageKeys.unreadCountsAll(), predicate: (q) => q.queryKey.length === 2 });
  }
  if (!listsNeedRefresh) return;
  await Promise.allSettled(
    qc.getQueryCache().findAll({ queryKey: ['mail-messages'], fetchStatus: 'fetching' }).map((q) => q.promise),
  );
  // 기다리는 사이 새 전환이 시작됐으면 그 완료가 다시 받는다.
  if (pendingToggles > 0) return;
  listsNeedRefresh = false;
  await qc.invalidateQueries({ queryKey: ['mail-messages'] });
}

/** WP-187 모두 읽음 실행 — 성공 시 목록·안 읽은 수·탭 합계를 무효화하고 "N통 읽음 처리" 토스트. */
export function useMarkAllRead(accountId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MailViewScope & { asOf: string }) => markAllRead(accountId as number, body),
    // WP-2617: 서버가 모두 읽음을 계정당 하나(messageId 없음)의 mailChanged 반향으로 내 세션에도 되돌려 보낸다 — 성공 시 직접 다시 받는
    // 수 키를 그 반향이 또 받지 않게 계정 단위로 표시하고, 성공·실패 무관하게 onSettled 에서 마감한다(짝).
    // 마감할 계정은 onMutate 가 context 로 돌려준 값을 쓴다 — 진행 중 mutation 에도 새 옵션(클로저)이 덮어써져 요청 중에 화면 계정이
    // 바뀌면 클로저의 accountId 로 마감하다 원래 계정의 표지가 영구히 남아 그 계정의 다른 기기 반향을 계속 거르게 된다.
    onMutate: () => {
      if (accountId == null) return undefined;
      beginOwnMailMarkAll(accountId);
      return accountId;
    },
    // 수 키 직접 무효화는 성공·실패 모두 한다 — 서버가 모두 읽음을 커밋한 뒤 응답 유실·프록시 타임아웃 등으로 오류를 받으면 표지가 진행 중이라
    // 반향의 수 키 무효화는 걸러지고, 직접 다시 받는 것도 없으면 수가 주기 재조회(60초)까지 낡는다(일괄·한 건 읽음과 같다). 마감을 먼저 한다.
    // 목록도 같은 자리에서 다시 받는다 — 서버 반향의 목록 무효화는 걸러지므로(한 번만 받게) 직접 받고, 시작한 계정(context)을 쓰므로 요청 중에
    // 화면 계정이 바뀌어도 다른 계정을 무효화하지 않는다(WP-2617 후속). 실패해도 받는다 — 서버가 커밋한 뒤 응답만 잃었을 수 있고 그때 반향은 걸러진다.
    onSettled: (_data, _error, _vars, startedAccountId) => {
      if (startedAccountId != null) {
        endOwnMailMarkAll(startedAccountId);
        qc.invalidateQueries({ queryKey: ['mail-messages', startedAccountId] });
      }
      invalidateMailCounts(qc);
    },
    onSuccess: (updated) => {
      toast.success(`${updated}통 읽음 처리`);
    },
    onError: (e) => handleApiError(e, '모두 읽음 처리하지 못했습니다'),
  });
}

/** 메시지 단건 상세 쿼리 정의 — useMailMessage·useMailMessageSeen·임시저장 열기(인용문 원본)가 같은 캐시를 쓰도록 한 곳에 둔다. */
export const mailMessageQuery = (messageId: number | null) =>
  queryOptions({
    queryKey: mailMessageKeys.detail(messageId ?? 0),
    queryFn: () => getMessage(messageId as number),
    enabled: !!messageId,
  });

const selectSeen = (d: EmailMessageDetail) => d.seen;

/** WP-214 메시지 읽음 여부만 구독 — 첫 열람 읽음 처리 판정용. 상세와 같은 쿼리를 공유해 추가 요청이 없다. */
export function useMailMessageSeen(messageId: number | null) {
  return useQuery({ ...mailMessageQuery(messageId), select: selectSeen });
}

/** 메시지 단건 상세. messageId 가 없으면 비활성. 조회는 읽음 처리하지 않는다(WP-214 — 첫 열람 읽음은 메일함 화면이 따로 보낸다). */
export function useMailMessage(messageId: number | null) {
  return useQuery(mailMessageQuery(messageId));
}

/**
 * useQueries combine — 모듈 스코프에 둬 렌더마다 새 함수가 생기지 않게 한다(결과는 구조 공유로 값이 같으면 참조 유지).
 */
function summarizeDataUriResults(rs: { data?: string; isPending: boolean; isError: boolean }[]) {
  return rs.map((r) => ({ data: r.data, pending: r.isPending, failed: r.isError }));
}

/**
 * 메일 HTML 의 인라인 이미지(cid:)를 data URI 로 치환한 HTML(WP-65). 본문 패널과 답장·전달 인용문 미리보기(WP-69)가 공유한다.
 * - 첨부별 개별 쿼리 — 한 이미지 실패가 다른 이미지 캐시를 오염시키지 않고, 실패분만 재시도한다.
 * - 모든 쿼리가 끝난 뒤 한 번에 치환 — 이미지마다 srcDoc 이 바뀌어 iframe 이 N번 다시 로드되는 것을 막는다.
 * - 치환 준비 중·실패한 참조는 원문(cid:) 유지 — 본문 렌더 자체를 막지 않는다.
 *
 * @param enabled false 면 조회하지 않고 원문을 돌려준다(예: text 본문을 보여 iframe 이 없을 때)
 * @returns html: 치환된 HTML. inlinedIds: 본문에 표시되는(또는 표시 준비 중인) 첨부 id — 조회에 실패한 첨부는 빠진다.
 *   첨부 목록 숨김(WP-70)은 이 값을 써야 실패한 이미지가 본문·목록 어디에서도 안 보이는 일이 없다.
 */
export function useInlineMailHtml(
  html: string | null,
  attachments: EmailAttachmentMeta[] | undefined,
  enabled = true,
): { html: string | null; inlinedIds: ReadonlySet<number> } {
  const targets = useMemo(
    () => (html && attachments && enabled ? resolveCidTargets(html, attachments) : []),
    [html, attachments, enabled],
  );

  // combine 결과는 replaceEqualDeep 으로 구조 공유 — 값이 같으면 참조 유지돼 memo 의존성으로 바로 쓸 수 있다.
  const results = useQueries({
    queries: targets.map(({ att }) => ({
      queryKey: ['mail-attachment-data-uri', att.id] as const,
      queryFn: () => fetchMailAttachmentDataUri(att.id, att.contentType as string),
      staleTime: Infinity,
      // 렌더된 iframe 이 결과를 이미 들고 있으므로 base64 캐시는 짧게만 보관(대용량 이미지 메모리 점유 방지)
      gcTime: 30_000,
      // 전부 settle 해야 치환하므로 긴 재시도 백오프가 다른 이미지 표시까지 늦추지 않게 1회만
      retry: 1,
    })),
    combine: summarizeDataUriResults,
  });

  const inlinedIds = useMemo(
    () => new Set(targets.filter((_, i) => !results[i]?.failed).map((t) => t.att.id)),
    [targets, results],
  );

  const resolvedHtml = useMemo(() => {
    // 전부 settle 전에는 원문 유지 — 치환을 한 번에 적용
    if (!html || results.some((r) => r.pending)) return html;
    const urls = new Map<string, string>();
    targets.forEach((t, i) => {
      const uri = results[i]?.data;
      if (uri) urls.set(t.cid, uri);
    });
    return replaceCidRefs(html, urls);
  }, [html, targets, results]);

  return { html: resolvedHtml, inlinedIds };
}

/** 메일 요약 — 열람 시 자동 조회(계정 AI 사용 + messageId 있을 때만). */
export function useMailSummary(messageId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: mailMessageKeys.summary(messageId ?? 0),
    queryFn: () => getMailSummary(messageId as number),
    enabled: !!messageId && enabled,
    staleTime: Infinity,
  });
}

/**
 * WP-149 요약 생략 메일의 "AI 요약" 버튼 — 누를 때만 강제 생성한다. 결과로 요약 캐시를 바로 덮어쓴다
 * (useMailSummary 는 staleTime Infinity 라 무효화해도 다시 불리지 않는다).
 */
export function useGenerateMailSummary() {
  const qc = useQueryClient();
  return useMutation({
    // 메일 id 를 변수로 받는다 — 생성 중에 다른 메일을 열어도 결과가 요청한 메일의 캐시에만 들어가게(클로저 캡처 금지)
    mutationFn: (messageId: number) => generateMailSummary(messageId),
    onSuccess: (data, messageId) => {
      qc.setQueryData(mailMessageKeys.summary(messageId), data);
    },
    onError: (e) => handleApiError(e, 'AI 요약에 실패했습니다'),
  });
}

/**
 * 동기화 진행 상태 폴링 — running 동안 1초 간격, 그 외 정지.
 * 마지막으로 받은 값이 「진행 중」이면 active 가 꺼져도 끝날 때까지 묻는다(WP-3561) — 요청이 실패하거나 화면을 떠났다 와도
 * 캐시에 남은 「진행 중」 때문에 새로고침 단추가 계속 바쁘게 멈추지 않게.
 */
export function useSyncStatus(accountId: number | undefined, active: boolean) {
  return useQuery({
    queryKey: mailMessageKeys.syncStatus(accountId ?? 0),
    queryFn: () => getSyncStatus(accountId as number),
    enabled: (q) => !!accountId && (active || q.state.data?.running === true),
    refetchInterval: (q) => (q.state.data?.running ? 1000 : false),
  });
}

/** 계정 동기화 mutation 의 키 — 동기화 훅과 요청 상태 훅(useMailboxSyncState)이 같은 값을 쓰게 한 곳에 둔다(WP-3561). */
const SYNC_MAILBOX_KEY = ['mail', 'syncMailbox'] as const;

/**
 * 이 계정의 동기화 요청 상태(WP-3561) — pending 은 진행 중인 요청이, succeeded 는 성공한 요청이 있는지다.
 * 훅 하나의 isPending·isSuccess 는 마지막 호출만 말해 다른 계정의 요청과 섞이므로, 호출마다의 variables(계정 id)를 본다.
 */
export function useMailboxSyncState(accountId: number | undefined): { pending: boolean; succeeded: boolean } {
  const statuses = useMutationState({
    filters: { mutationKey: SYNC_MAILBOX_KEY, predicate: (m) => accountId != null && m.state.variables === accountId },
    select: (m) => m.state.status,
  });
  return { pending: statuses.includes('pending'), succeeded: statuses.includes('success') };
}

/**
 * INBOX 수동 동기화 — 성공 시 해당 계정의 목록 캐시 + 홈 메일 요약 무효화.
 * 계정 id 를 변수로 받는다(WP-3561) — 동기화 중에 다른 계정으로 옮겨도 요청한 계정의 캐시를 무효화하게(클로저 캡처 금지).
 */
export function useSyncMailbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: SYNC_MAILBOX_KEY,
    mutationFn: (accountId: number) => syncMailbox(accountId),
    onSuccess: (result, accountId) => {
      qc.invalidateQueries({ queryKey: ['mail-messages', accountId] });
      // 계정 목록(['mail-accounts'])도 무효화 — 받은편지함 헤더의 "N분 전 동기화됨"
      // 표시가 이 쿼리의 lastSyncedAt 에서 오므로, 무효화하지 않으면 동기화 후에도
      // "동기화 안 됨"이 갱신되지 않는다.
      qc.invalidateQueries({ queryKey: ['mail-accounts'] });
      // WP-961: 계정 동기화가 서버 메일함 목록(보관·내 메일함)도 새로 저장한다 — 사이드바 트리를 다시 받는다.
      qc.invalidateQueries({ queryKey: mailMessageKeys.folders(accountId) });
      // WP-1708 동기화가 휴지통 메일도 바꿀 수 있어 실시간 휴지통 수를 다시 받는다.
      qc.invalidateQueries({ queryKey: mailMessageKeys.trashCount(accountId) });
      // 홈 대시보드 안읽은 메일 위젯(useMailSummary, queryKey ['mail-summary'])도 갱신.
      // exact: true — 메시지별 AI 요약 ['mail-summary', messageId]까지 무효화해
      // 불필요한 AI 재생성이 일어나지 않도록 홈 요약 단건만 정확히 무효화한다.
      qc.invalidateQueries({ queryKey: ['mail-summary'], exact: true });
      toast.success(
        result.saved > 0
          ? `새 메일 ${result.saved}건을 받았습니다`
          : '새 메일이 없습니다',
      );
    },
    onError: (e) => handleApiError(e, '동기화에 실패했습니다'),
    // 실패해도 상태를 다시 받는다(WP-3561) — 요청 중에 받은 「진행 중」을 폴링 주기를 기다리지 않고 바로 고쳐 다시 누를 수 있게.
    onSettled: (_result, _error, accountId) => {
      qc.invalidateQueries({ queryKey: mailMessageKeys.syncStatus(accountId) });
    },
  });
}

/** WP-3018: AI 초안 종류 — 답장·이슈. */
type MailDraftKind = 'replyDraft' | 'issueDraft'

/** WP-3018: AI 초안 mutation 의 키 — 초안 훅과 진행 중 판정 훅(useMailDraftPending)이 같은 값을 쓰게 한 곳에 둔다. */
function mailDraftMutationKey(kind: MailDraftKind) {
  return ['mail', kind] as const
}

/** AI 답장 초안 — 버튼 클릭 시 1회 생성. 결과는 호출 측에서 작성 도크에 채움. */
export function useReplyDraft() {
  return useMutation({
    // WP-3018: 어느 메일의 초안이 진행 중인지 useMailDraftPending 이 읽도록 키를 단다.
    mutationKey: mailDraftMutationKey('replyDraft'),
    mutationFn: (messageId: number) => generateReplyDraft(messageId),
    onError: (e) => handleApiError(e, 'AI 답장 초안 생성에 실패했습니다'),
  });
}

/** 초안 코칭 — "AI 검토" 탭 진입 시 1회 호출. 결과는 호출 측 로컬 state. */
export function useCoachDraft() {
  return useMutation({
    mutationFn: (req: DraftCoachingRequest) => coachDraft(req),
    onError: (e) => handleApiError(e, 'AI 검토에 실패했습니다'),
  })
}

/** #520 AI 이슈 초안 — 버튼 클릭 시 1회 생성. */
export function useIssueDraft() {
  return useMutation({
    mutationKey: mailDraftMutationKey('issueDraft'),
    mutationFn: (messageId: number) => generateIssueDraft(messageId),
    onError: (e) => handleApiError(e, 'AI 이슈 초안 생성에 실패했습니다'),
  })
}

/**
 * WP-3018: 이 메일의 AI 초안(답장·이슈)이 진행 중인가 — 상세 ⋯ 의 진행 표시를 그 AI 작업을 시작한 메일에만 보이려고 쓴다.
 * 훅 하나의 isPending 은 마지막 호출만 말해 다른 메일 상세에서도 켜지므로, 호출마다의 variables(메일 id)를 본다.
 */
export function useMailDraftPending(kind: MailDraftKind, messageId: number | null): boolean {
  return useMutationState({
    filters: { mutationKey: mailDraftMutationKey(kind), status: 'pending' },
    select: (m) => m.state.variables,
  }).some((id) => messageId != null && id === messageId)
}

/** 메일→이슈 승격 mutation 의 키 — 만드는 훅과 진행 중 판정 훅이 같은 값을 쓰게 한 곳에 둔다(WP-3427). */
const PROMOTE_TO_ISSUE_KEY = ['mail', 'promoteToIssue'] as const

/**
 * 이 메일로 이슈를 만드는 중인가(WP-3427) — 창을 닫으면 대화상자가 언마운트돼 훅의 isPending 이 사라지므로,
 * 만드는 중에 취소하고 다시 연 창도 알 수 있게 진행 중 mutation 의 variables(메일 id)를 본다.
 */
export function useMailPromotePending(messageId: number): boolean {
  return useMutationState({
    filters: { mutationKey: PROMOTE_TO_ISSUE_KEY, status: 'pending' },
    select: (m) => (m.state.variables as { messageId: number }).messageId,
  }).includes(messageId)
}

/** #520 메일→이슈 승격(생성). 성공 시 linked-issue 무효화로 배지 갱신. */
export function usePromoteToIssue() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: PROMOTE_TO_ISSUE_KEY,
    mutationFn: ({ messageId, payload }: { messageId: number; payload: PromoteToIssuePayload }) =>
      promoteMailToIssue(messageId, payload),
    // 성공이든 실패든 연결 이슈 배지를 다시 불러온다 — #859 이미 이 메일로 만든 이슈가 있으면 서버가 409 로 거절하므로 그 이슈를 드러낸다.
    onSettled: (_d, _e, v) =>
      qc.invalidateQueries({ queryKey: ['mail', 'linked-issue', v.messageId] }),
    onError: (e) => handleApiError(e, '이슈 생성에 실패했습니다'),
  })
}

/** #520 메일 연결 이슈(배지). */
export function useLinkedIssue(messageId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: ['mail', 'linked-issue', messageId],
    queryFn: () => getLinkedIssue(messageId as number),
    enabled: enabled && messageId != null,
  })
}

/** 「메일 보냄」 토스트가 떠 있는 시간 = 되돌릴 수 있는 시간(WP-1786, 서버 MailSendQueueService.SEND_UNDO_SECONDS 와 같다). */
export const SEND_UNDO_MS = 10_000;

/** 보낸 뒤 보낸편지함·임시보관함을 한 번 더 다시 받는 때 — 대기 10초 + 스케줄러 주기(5초)·발송 시간을 넉넉히 덮는다(WP-1786). */
export const SENT_REFRESH_MS = 20_000;

/** 되돌린 임시보관을 쓰기 창으로 연다 — 호출부가 useOpenMailDraft 로 만든다(이 파일이 작성 컨텍스트를 import 하지 않게 받아 쓴다). */
export type OpenSentDraft = (draftId: number, detail: MailDraftDetail) => void | Promise<unknown>;

/**
 * 보내기 뒤 목록 다시 받기(WP-1786) — 지금은 임시보관함만, 대기열이 보낸 뒤(20초) 보낸편지함·임시보관함을 한 번 더.
 * 지금: 대기 행이 임시보관함에서 빠진다(메일은 아직 대기 중이라 보낸편지함은 그대로다 — 다시 받지 않는다).
 * 20초 뒤: 서버가 보낸 메일이 보낸편지함에 들어온다. 보내기에 성공하면 서버가 mailChanged 이벤트도 보내 열린 창이 곧바로 다시 받으므로 이것은 놓친 경우의
 * 대비다. 새 창을 연 창이 아닌 다른 탭도 이것만 한다.
 * immediate=false 면 지금 다시 받기를 건너뛴다 — 예약 「바로 보내기」(WP-1787)는 캐시에서 행을 이미 뺐고, 지금 다시 받으면 아직 QUEUED 인 행이
 * 예약 목록에 되살아난다.
 */
export function scheduleSentRefresh(qc: QueryClient, accountId: number, { immediate = true }: { immediate?: boolean } = {}) {
  if (immediate) void invalidateMailDrafts(qc, accountId);
  setTimeout(() => {
    void qc.invalidateQueries({ queryKey: ['mail-messages', accountId, 'SENT'] });
    void invalidateMailDrafts(qc, accountId);
  }, SENT_REFRESH_MS);
}

/**
 * 「메일 보냄 · 되돌리기」 토스트(WP-1786) — 작성창(useSendMail)과 새 창 알림을 받은 메인 창(MailComposeWindowSync)이 같이 쓴다.
 * 10초 동안 떠 있고, 「되돌리기」는 서버 대기를 풀어 돌려받은 임시보관으로 쓰기 창을 다시 연다. 이미 나갔으면(409·404) 「이미 보냄」.
 */
export function showSentToast(
  qc: QueryClient,
  accountId: number,
  draftId: number,
  openDraft: OpenSentDraft,
  undo: SentUndoCallbacks = {},
) {
  scheduleSentRefresh(qc, accountId);
  toastSendUndo(qc, accountId, draftId, openDraft, { message: '메일 보냄', success: true, duration: SEND_UNDO_MS, undo });
}

/**
 * 「예약됨 · 11월 23일 (월) 오전 9:00」 토스트(WP-1787) — 「예약 취소」는 「되돌리기」와 같은 동작(cancel-send 로 대기를 풀고 쓰기 창을 다시 연다)이다.
 * 예약은 10초 안에 나가지 않으므로 토스트 시간은 sonner 기본이다. 보낸편지함 갱신 시계(scheduleSentRefresh)는 돌리지 않는다 — 예약 시각에 나간다.
 */
export function showScheduledToast(
  qc: QueryClient,
  accountId: number,
  draftId: number,
  sendAt: Date,
  openDraft: OpenSentDraft,
  undo: SentUndoCallbacks = {},
) {
  void invalidateMailDrafts(qc, accountId);
  toastSendUndo(qc, accountId, draftId, openDraft, {
    message: `예약됨 · ${formatScheduleLabel(sendAt, new Date())}`,
    success: true,
    actionLabel: '예약 취소',
    undo,
  });
}

/** toastSendUndo 의 문구·모양 — 「메일 보냄」(성공 토스트, 10초)과 보내는 중인 행 안내(일반 토스트, 설명 덧붙임)가 다르게 준다. */
export interface SendUndoToastOptions {
  message: string;
  description?: string;
  /** 성공 토스트(toast.success)로 띄운다 — 아니면 일반 토스트. */
  success?: boolean;
  /** 떠 있는 시간 — 없으면 토스트 기본값. */
  duration?: number;
  /** 동작 단추 문구 — 기본 「되돌리기」(예약 토스트는 「예약 취소」, 같은 cancel-send 동작). */
  actionLabel?: string;
  undo?: SentUndoCallbacks;
}

/**
 * 「되돌리기」 단추가 달린 토스트(WP-1786) — 누르면 서버 대기를 풀고(undoMailSend) 그 임시보관을 쓰기 창으로 다시 연다.
 * 「메일 보냄」 토스트(showSentToast)와 보내는 중인 행을 열려 할 때의 안내(useOpenMailDraft)가 같은 되돌리기 동작을 쓰도록 한곳에 둔다.
 */
export function toastSendUndo(
  qc: QueryClient,
  accountId: number,
  draftId: number,
  openDraft: OpenSentDraft,
  { message, description, success, duration, actionLabel = '되돌리기', undo = {} }: SendUndoToastOptions,
) {
  const opts = {
    ...(description != null ? { description } : {}),
    ...(duration != null ? { duration } : {}),
    action: {
      label: actionLabel,
      onClick: () => {
        undo.onStart?.();
        void undoMailSend(qc, accountId, draftId, openDraft).then((ok) => undo.onSettled?.(ok));
      },
    },
  };
  if (success) toast.success(message, opts);
  else toast(message, opts);
}

/**
 * 「되돌리기」 진행 알림(WP-1786 코드 리뷰) — 새 창 페이지가 되돌리는 동안 10초 닫기 시계를 멈추고(onStart, 누른 즉시), 되돌리지 못하면 창을 남겨
 * 안내를 볼 수 있게(onSettled(false)) 쓴다.
 */
export interface SentUndoCallbacks {
  onStart?: () => void;
  /** 끝났다 — ok 면 대기를 풀고 쓰기 창으로 다시 열었다. */
  onSettled?: (ok: boolean) => void;
}

/**
 * 되돌리기 — 대기를 풀고 그 임시보관을 쓰기 창으로 연다. 풀었으면 임시보관함에 다시 보이므로 목록·개수도 다시 받는다.
 * 「메일 보냄」 토스트와 보내는 중인 행을 열려 할 때의 안내(useOpenMailDraft)가 같이 쓴다. 대기를 풀었으면 true(늦었거나 실패면 알리고 false).
 */
export async function undoMailSend(qc: QueryClient, accountId: number, draftId: number, openDraft: OpenSentDraft): Promise<boolean> {
  let detail: MailDraftDetail;
  try {
    detail = await cancelMailSend(draftId);
  } catch (e) {
    // 늦었다 — 이미 보내는 중(409 ALREADY_SENDING)이거나 보내고 지워졌다(404). 서버가 둘을 다 「이미 나감」으로 본다.
    if (isConflictError(e) || isNotFoundError(e)) toast('이미 보냄');
    else handleApiError(e, '되돌리지 못했습니다');
    return false;
  }
  // 예약 취소였으면 행을 먼저 뺀다 — 다시 받기가 실패해도 없는 행이 남지 않게(WP-3517). 바로 보낸 메일의 되돌리기는 예약 목록에 없어 개수를 건드리지 않는다.
  if (qc.getQueryData<{ id: number }[]>(mailDraftKeys.scheduled(accountId))?.some((r) => r.id === draftId)) {
    await dropScheduledRow(qc, accountId, draftId);
  }
  void invalidateMailDrafts(qc, accountId);
  await openDraft(draftId, detail);
  return true;
}

/**
 * 메일 보내기 — 서버 대기열에 올리고(WP-1786) 「메일 보냄 · 되돌리기」를 띄운다.
 * openDraft 가 null 이면(새 창 작성 — 보내자마자 창이 닫힌다) 토스트를 띄우지 않는다 — 결과는 새 창을 연 메인 창이 알린다.
 */
export function useSendMail(openDraft: OpenSentDraft | null) {
  const qc = useQueryClient();
  return useMutation({
    // 계정은 요청마다 싣는다 — 보내는 동안 다른 계정의 작성으로 바뀌어도 보낸 계정의 목록·임시보관함을 다시 받게.
    mutationFn: ({ accountId, body }: { accountId: number; body: MailSendRequest }) => sendMail(accountId, body),
    onSuccess: (r, { accountId, body }) => {
      if (openDraft && body.sendAt) showScheduledToast(qc, accountId, r.draftId, new Date(body.sendAt), openDraft);
      else if (openDraft) showSentToast(qc, accountId, r.draftId, openDraft);
      // 새 창은 목록만 다시 받는다(그 창은 곧 닫힌다 — 메인 창이 알림을 받아 다시 받는다).
      else void invalidateMailDrafts(qc, accountId);
    },
    // 실패 알림은 작성창이 정한다 — 보내는 동안 작성창을 닫았으면 「보내지 못해 임시보관함에 저장했습니다」로 함께 알린다(WP-577).
  });
}

/**
 * WP-986 일정 초대 메일에 응답(수락·미정·거절).
 * 성공하면 돌려받은 초대 정보로 상세 캐시의 calendarInvite 를 바로 바꾸고(카드가 새 응답을 강조),
 * 서버가 내 캘린더 일정을 넣거나 고쳤으므로 캘린더 쿼리(목록·상세 전부)를 무효화한다. 실패는 토스트.
 */
export function useRespondToInvite(messageId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (response: InviteResponseRequest['response']) => respondToInvite(messageId, response),
    onSuccess: (invite: CalendarInvite) => {
      qc.setQueryData<EmailMessageDetail>(mailMessageKeys.detail(messageId), (old) =>
        old ? { ...old, calendarInvite: invite } : old,
      );
      qc.invalidateQueries({ queryKey: calendarKeys.all });
    },
    onError: (e) => {
      handleApiError(e, '초대에 응답하지 못했습니다');
      // 409 = 그사이 취소·변경돼 응답할 수 없는 초대 — 카드를 다시 받아 버튼을 내리고 안내를 보인다(PR #962 리뷰).
      if (isAxiosError(e) && e.response?.status === 409) {
        qc.invalidateQueries({ queryKey: mailMessageKeys.detail(messageId) });
      }
    },
  });
}
