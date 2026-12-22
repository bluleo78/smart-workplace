// 메일 첫 진입 미리 받기의 실행부(WP-3212) — 메일 쿼리 정의(useMailMessages 등)를 끌어오므로 진입 번들에 넣지 않고,
// 첫 주소가 메일일 때만 useInitialMailPrefetch 가 동적 import 로 불러온다(화면 청크와 같은 공용 청크를 나눠 쓴다).
import type { FetchQueryOptions, QueryClient, QueryKey } from '@tanstack/react-query';

import { shouldGroup } from '@/lib/mailConversation';
import { mailClassificationActive, resolveMailView } from '@/lib/mailView';

import { mailAccountsQuery } from './queries/useMailAccounts';
import { mailFoldersQuery, mailMessagesInfiniteQuery, unreadCountsQuery } from './queries/useMailMessages';
import { DEFAULT_LIST_VIEW, mailSettingsQuery } from './queries/useMailSettings';

/** 관찰자 없이 실패로 끝난 캐시를 지운다 — 남겨 두면 나중에 마운트한 화면이 오류 상태로 시작한다(이슈 미리 받기와 같은 규칙). */
function dropUnobservedError(queryClient: QueryClient, queryKey: readonly unknown[]): void {
  const cached = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (cached?.state.status === 'error' && cached.getObserversCount() === 0) {
    queryClient.removeQueries({ queryKey, exact: true });
  }
}

/** 쿼리 하나를 미리 받고, 실패하면 관찰자 없는 실패 캐시를 지운다. */
function prefetch<TData, TKey extends QueryKey>(queryClient: QueryClient, query: FetchQueryOptions<TData, Error, TData, TKey>): Promise<void> {
  return queryClient.prefetchQuery(query).then(() => dropUnobservedError(queryClient, query.queryKey));
}

/** 메시지 목록(무한 스크롤) 첫 페이지를 미리 받고, 실패하면 관찰자 없는 실패 캐시를 지운다. */
function prefetchList(queryClient: QueryClient, query: ReturnType<typeof mailMessagesInfiniteQuery>): Promise<void> {
  return queryClient.prefetchInfiniteQuery(query).then(() => dropUnobservedError(queryClient, query.queryKey));
}

/**
 * 계정·설정·안 읽은 수·메일함·기본 받은편지함 목록을 화면과 같은 키로 미리 받는다. 끝나면(실패 포함) 푼다.
 * search·inAppSelection 은 부른 쪽이 첫 주소에서 복사한 값이다(화면 MailInbox 가 location 으로 계산하는 것과 같은 입력).
 */
export async function prefetchMail(queryClient: QueryClient, accountId: number | null, list: boolean, search: string, inAppSelection: boolean): Promise<void> {
  const accountsQuery = mailAccountsQuery();
  const settingsQuery = mailSettingsQuery();
  // 계정 하나의 안 읽은 수·메일함을 나란히 받는다 — 목록 키(category)는 안 읽은 수를 기다린다.
  const warm = (id: number) => ({ unread: prefetch(queryClient, unreadCountsQuery(id)), folders: prefetch(queryClient, mailFoldersQuery(id)) });
  // 경로에 계정이 있으면 계정 목록을 기다리지 않고 바로 받는다. 설정은 대화 묶기만 정하므로 나란히 받아 두고 목록 직전에 기다린다.
  const path = accountId != null ? warm(accountId) : null;
  const settings = prefetch(queryClient, settingsQuery);
  await prefetch(queryClient, accountsQuery);
  // 대상 계정 — 경로 계정이 목록에 있으면 그것, /mail 이면 첫 계정. 없으면 화면이 빈·찾을 수 없음 안내를 그리므로 목록을 받지 않는다.
  const accounts = list ? (queryClient.getQueryData(accountsQuery.queryKey) ?? []) : [];
  const account = accountId != null ? accounts.find((a) => a.id === accountId) : accounts[0];
  if (account) {
    const { unread, folders } = path ?? warm(account.id);
    // 분류 활성 여부가 목록 키(category)를 정하므로 안 읽은 수를 기다린다 — 실패하면 계정 목록 값으로 본다(화면과 같은 규칙).
    await unread;
    const counts = queryClient.getQueryData(unreadCountsQuery(account.id).queryKey);
    // 화면과 같은 보기가 나오도록 실제 주소의 messageId 를 넘긴다 — 딥링크(?messageId=N)는 분류가 켜져 있어도 전체 보기(category 없음)다.
    // 새로고침한 주소는 열림 마크가 남아 앱 안 선택(inAppSelection)일 수 있다 — 화면(MailInbox)이 location.state 로 계산하는 것과 같게 본다.
    // list 가 true 면 search 에는 messageId 만 있다(/mail 루트는 쿼리가 없다).
    const view = resolveMailView(new URLSearchParams(search), mailClassificationActive(counts, account), { inAppSelection });
    await settings;
    // 설정 조회가 실패하면(실패 캐시는 지웠다) 목록을 받지 않는다 — 화면이 설정을 다시 받으며 목록 보기(대화 묶기)가 바뀔 수 있어, 기본값으로 받은 목록이 헛 요청이 되기 쉽다.
    const settingsData = queryClient.getQueryData(settingsQuery.queryKey);
    if (settingsData) {
      // 설정에 목록 보기가 없으면 화면도 기본(한 통씩)으로 본다.
      const grouping = shouldGroup(settingsData.listView ?? DEFAULT_LIST_VIEW, { flaggedView: false, trashView: false, search: '' });
      await prefetchList(queryClient, mailMessagesInfiniteQuery(account.id, 'INBOX', '', view.unreadOnly, view.apiCategory, view.kind === 'needsReply', {
        folderId: view.folderId,
        flagged: false,
        view: grouping ? 'conversation' : undefined,
      }));
    }
    await folders;
  }
  // 끝 신호 — 시작한 요청이 모두 끝난 뒤에 푼다(prefetch 는 실패해도 거부하지 않는다).
  await Promise.all([settings, path?.unread, path?.folders]);
}
