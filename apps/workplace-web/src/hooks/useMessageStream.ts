// messaging.* SSE 이벤트 핸들러 — 통합 스트림 라우터(Task 4)가 호출.
// 트랜스포트(fetch 루프·백오프·401) 제거, 캐시 변이 + 이벤트 버스 발행만 담당.
// 이벤트 버스(onMessagingProgress 등)와 타입 export 는 소비처 import 경로 보존을 위해 그대로 유지.
// Phase 5: 스레드 답글 라우팅(parentMessageId) + 리액션 이벤트 패치.

import { type InfiniteData, type Query, type QueryClient, replaceEqualDeep } from '@tanstack/react-query';

import { sleep } from '../lib/abortableWait';
import { keyedSubscribe } from '../lib/aiWorkingProgress';
import { isCachedQuery } from '../lib/queryCacheWrite';
import { applyReaction } from '../lib/reactions';
import { applyReadEvent } from '../lib/readReceipts';
import { withTimeout } from '../lib/withTimeout';
import type { ChannelReadState, ChannelResponse, DmResponse, LinkPreview, MessageAttachment, MessagePage, MessageResponse } from '../types/messaging';
import { messagingKeys } from './queries/messagingKeys';
import { bumpReplyCount, bumpUnreadReplyCount, isParentFollowed } from './queries/useCreateReply';
import { patchReactionEverywhere } from './queries/useToggleReaction';

// 메시징 진행 이벤트 버스 — AI 에이전트 스트리밍 진행 상황을 컴포넌트에 전달.
// onMessagingProgress 로 구독, messaging.message.progress SSE 이벤트 수신 시 emitMessagingProgress 로 발행.
export interface MessagingProgressEvent {
  channelId: number;
  streamId: string;
  agentName: string;
  phase: 'started' | 'tool' | 'done' | 'error';
  steps: { label: string; status: 'running' | 'done' }[];
}
type MessagingProgressListener = (e: MessagingProgressEvent) => void;
const messagingProgressListeners = new Set<MessagingProgressListener>();
export function onMessagingProgress(listener: MessagingProgressListener): () => void {
  messagingProgressListeners.add(listener);
  return () => {
    messagingProgressListeners.delete(listener);
  };
}
/** 한 채널(=DM, channelId)의 진행 이벤트만 받는 구독 — useAiWorkingBubbles 의 subscribe 인자(WP-418). */
export const onChannelProgress = keyedSubscribe(onMessagingProgress, (e) => e.channelId);
function emitMessagingProgress(e: MessagingProgressEvent) {
  messagingProgressListeners.forEach((l) => l(e));
}

// messages 캐시 첫 페이지에 메시지 prepend (없으면 무시 — 미오픈 채널). id 중복 시 교체.
function upsertMessage(qc: QueryClient, channelId: number, msg: MessageResponse) {
  const key = messagingKeys.messages(channelId);
  qc.setQueryData<InfiniteData<MessagePage>>(key, (old) => {
    if (!old) return old; // 미오픈 채널 → 열 때 refetch 로 정합
    const exists = old.pages.some((p) => p.items.some((m) => m.id === msg.id));
    if (exists) {
      return {
        ...old,
        pages: old.pages.map((p) => ({
          ...p,
          items: p.items.map((m) => (m.id === msg.id ? msg : m)),
        })),
      };
    }
    const [first, ...rest] = old.pages;
    return { ...old, pages: [{ ...first, items: [msg, ...first.items] }, ...rest] };
  });
}

// 캐시 내 기존 메시지를 부분 patch(merge). updated/deleted 이벤트는 부분 payload 이므로
// full replace 가 아닌 merge 로 적용한다(authorId/authorName 등 보존). 미존재 시 no-op
// (미오픈 채널 → 열 때 refetch 로 정합. created 와 달리 prepend 하지 않음).
// 채널 캐시와 스레드 캐시 모두에 적용 — 답글은 thread 캐시에만 존재하므로 양쪽 모두 필요.
export function patchMessage(
  qc: QueryClient,
  channelId: number,
  id: number,
  patch: Partial<MessageResponse>,
) {
  const apply = (old?: InfiniteData<MessagePage>) =>
    !old
      ? old
      : {
          ...old,
          pages: old.pages.map((p) => ({
            ...p,
            items: p.items.map((m) => (m.id === id ? { ...m, ...patch } : m)),
          })),
        };
  qc.setQueryData<InfiniteData<MessagePage>>(messagingKeys.messages(channelId), apply);
  for (const query of qc.getQueryCache().findAll({ queryKey: messagingKeys.threads() })) {
    writeThread(qc, query, (old) => {
      const next = replaceEqualDeep(old, apply(old));
      return next === old ? undefined : next;
    });
  }
}

/**
 * 스레드 캐시 하나를 고친다(WP-3678). 가져오는 중(첫 조회·다음 쪽)이면 그 결과가 시작할 때의 캐시로 덮으므로,
 * 끝난 뒤(성공·실패 모두) 같은 고침을 온 순서대로 한 번 더 쓴다(again=true).
 * 바꿀 것이 없으면 update 가 undefined 를 돌려 캐시를 건드리지 않는다 — 그대로 다시 써도 다음 쪽 실패 상태가 지워진다.
 */
function writeThread(
  qc: QueryClient,
  query: Query,
  update: (old: InfiniteData<MessagePage>, again: boolean) => InfiniteData<MessagePage> | undefined,
  again = false,
) {
  if (!isCachedQuery(qc, query)) return;
  if (query.state.fetchStatus !== 'idle') {
    const retry = () => writeThread(qc, query, update, true);
    void query.promise?.then(retry, retry);
  }
  qc.setQueryData<InfiniteData<MessagePage>>(query.queryKey, (old) => old && update(old, again));
}

/** 홈 「대화」 요약을 다시 받는 최소 간격(ms) — 대화가 활발해도 요약 계산을 이보다 자주 시키지 않는다. */
export const SUMMARY_REFRESH_INTERVAL_MS = 1000;
/** 응답을 기다리는 한도(ms) — 응답 없이 멈춘 요청이 뒤에 온 이벤트까지 막지 않게, 지나면 새로 받는다(앞 요청은 취소된다). */
export const SUMMARY_REFRESH_MAX_WAIT_MS = 10_000;
// 다시 받는 중인 클라이언트와, 그동안 이벤트가 더 왔는지.
const summaryRefreshes = new WeakMap<QueryClient, { again: boolean }>();

/**
 * 홈 「대화」 요약을 무효화하되 몰려 오는 이벤트를 모은다(WP-3632 리뷰 후속).
 * 이벤트마다 무효화하면 받던 요청이 취소되고 새로 시작해, 메시지가 응답보다 빠르게 이어지는 동안 위젯이 바뀌지 않는다.
 * 첫 이벤트는 바로 다시 받고, 응답이 오고 최소 간격이 지날 때까지 온 이벤트는 그 뒤 한 번으로 모은다 — 마지막 이벤트 뒤에는 꼭 한 번 다시 받는다.
 */
async function refreshSummary(qc: QueryClient) {
  const running = summaryRefreshes.get(qc);
  if (running) {
    running.again = true;
    return;
  }
  const state = { again: false };
  summaryRefreshes.set(qc, state);
  try {
    do {
      // 첫 조회 중(받아 둔 값 없음)이면 무효화가 새 요청 대신 받던 요청에 얹힌다 — 이 이벤트가 빠진 응답일 수 있어 한 번 더 받는다.
      const summary = qc.getQueryState(['messaging-summary']);
      state.again = summary?.fetchStatus === 'fetching' && summary.data === undefined;
      const refetched = qc.invalidateQueries({ queryKey: ['messaging-summary'], exact: true });
      await Promise.all([withTimeout(refetched, SUMMARY_REFRESH_MAX_WAIT_MS), sleep(SUMMARY_REFRESH_INTERVAL_MS)]);
    } while (state.again);
  } finally {
    summaryRefreshes.delete(qc);
  }
}

// 사이드바 unread 배지는 서버 재계산이 진실원 — created/read 이벤트에 채널·DM 목록 키를
// invalidate 하면 REST 가 최신 unreadCount 를 다시 가져온다(낙관적 ±1 금지, 스펙 결정).
// 다만 그 대화가 속한 목록만 다시 받는다(WP-1663) — 메시지마다 채널·DM 목록을 모두 다시 받으면 활발한 대화에서
// 요청이 이벤트 수만큼 두 배로 는다. 이벤트에는 대화 종류가 없어 받아 둔 목록에서 그 id 를 찾는다. 어느 목록에도 없으면
// (새 DM·막 들어간 채널·목록을 아직 안 받음) 어느 쪽인지 모르므로 둘 다 다시 받는다.
// 홈 「대화」 요약(WP-3632)은 채널·DM 을 함께 담으므로 종류를 가리지 않고 늘 무효화한다. 요약을 쓰는 곳은 홈 위젯뿐이라
// 홈이 열려 있을 때만 다시 받고, 그 밖의 화면에서는 낡음 표시만 남아 요청이 늘지 않는다. 몰려 오는 이벤트는 refreshSummary 가 모은다.
function invalidateLists(qc: QueryClient, channelId: number) {
  const inChannels = qc.getQueryData<ChannelResponse[]>(messagingKeys.channels())?.some((c) => c.id === channelId) ?? false;
  // 채널 목록에서 찾았으면 DM 목록은 볼 필요가 없다(흔한 경우).
  const inDms = !inChannels && (qc.getQueryData<DmResponse[]>(messagingKeys.dms())?.some((x) => x.id === channelId) ?? false);
  // DM 이라고 확인된 때만 채널 목록을, 채널이라고 확인된 때만 DM 목록을 건너뛴다.
  if (!inDms) qc.invalidateQueries({ queryKey: messagingKeys.channels() });
  if (!inChannels) qc.invalidateQueries({ queryKey: messagingKeys.dms() });
  void refreshSummary(qc);
}

// 스레드 답글을 thread 캐시에 반영. 미오픈 스레드면 no-op(열 때 refetch).
function upsertReply(qc: QueryClient, msg: MessageResponse) {
  if (msg.parentMessageId == null) return;
  const query = qc.getQueryCache().find({ queryKey: messagingKeys.thread(msg.parentMessageId), exact: true });
  if (!query) return;
  // 이미 있는 id 는 바꾸고, 없으면 끝까지 받은 때만 끝에 붙인다 — 뒤가 남았으면 다음 쪽이 순서대로 실어 온다(WP-3678).
  // 다시 쓸 때(again)는 빠진 답글을 넣기만 한다 — 응답에 실려 온 값이 이 이벤트보다 새로울 수 있다.
  writeThread(qc, query, (old, again) => {
    if (old.pages.some((p) => p.items.some((m) => m.id === msg.id))) {
      if (again) return undefined;
      return {
        ...old,
        pages: old.pages.map((p) => ({ ...p, items: p.items.map((m) => (m.id === msg.id ? msg : m)) })),
      };
    }
    const last = old.pages[old.pages.length - 1];
    if (last.nextCursor != null) return undefined;
    return { ...old, pages: [...old.pages.slice(0, -1), { ...last, items: [...last.items, msg] }] };
  });
}

// messaging.* SSE 이벤트를 처리한다(통합 스트림 라우터가 호출). currentUserId 로 self-echo·본인 읽음을 가린다.
export function handleMessagingEvent(
  qc: QueryClient,
  eventName: string,
  data: unknown,
  currentUserId: number,
) {
  const d = data as Record<string, unknown>;
  // read 이벤트: payload {channelId,userId,lastReadMessageId,readAt}. 본인 읽음이면 배지 재계산,
  // 다른 사람 읽음이면 그 대화의 읽음 표시(WP-1176)를 고친다 — 받아 둔 목록이 없으면(DM 이 아니거나 아직 안 열었음) 건드리지 않는다.
  if (eventName === 'messaging.message.read') {
    const userId = Number(d.userId);
    if (userId === currentUserId) {
      invalidateLists(qc, Number(d.channelId));
      return;
    }
    const key = messagingKeys.readStates(Number(d.channelId));
    const states = qc.getQueryData<ChannelReadState[]>(key);
    if (!states) return;
    const next = applyReadEvent(states, {
      userId,
      lastReadMessageId: Number(d.lastReadMessageId),
      readAt: typeof d.readAt === 'string' ? d.readAt : null,
    });
    if (next) {
      qc.setQueryData(key, next);
      return;
    }
    // 목록에 없던 사람(처음 읽음)은 이름을 몰라 다시 받는다. 다만 AI 멤버는 서버가 목록에서 빼므로 다시 받아도 늘 없다 —
    // AI 가 답할 때마다 읽음을 올려 매번 다시 받게 되지 않도록, DM 목록에서 사람이 아닌 참여자로 보이면 건너뛴다.
    const dm = qc.getQueryData<DmResponse[]>(messagingKeys.dms())?.find((x) => x.id === Number(d.channelId));
    const reader = dm?.participants.find((p) => p.userId === userId);
    if (reader && reader.kind !== 'HUMAN') return;
    void qc.invalidateQueries({ queryKey: key, exact: true });
    return;
  }
  const channelId = Number(d.channelId);
  if (!channelId) return;
  if (eventName === 'messaging.message.created') {
    const msg = data as MessageResponse;
    if (msg.parentMessageId != null) {
      // 스레드 답글 → 스레드 캐시 upsert(id 멱등) + 부모 replyCount +1. 메인 목록엔 넣지 않음.
      // self-echo 가드 없음: 작성자 본인 echo 도 bump 해야 한다(onMutate 가 낙관적 bump 를 안 하므로).
      // 모든 클라이언트가 동일하게 +1 → 멀티기기 정합. upsertReply 는 id 멱등이라 중복 없음.
      upsertReply(qc, msg);
      bumpReplyCount(qc, channelId, msg.parentMessageId, +1);
      // 내가 팔로우하는 스레드이고 내 답글이 아닐 때만 미읽음 +1(부모 캐시 confirmed=followed 확인).
      if (msg.authorId !== currentUserId && isParentFollowed(qc, channelId, msg.parentMessageId)) {
        bumpUnreadReplyCount(qc, channelId, msg.parentMessageId, +1);
      }
    } else {
      upsertMessage(qc, channelId, msg);
    }
    // 미오픈 채널 포함 사이드바 배지 갱신.
    invalidateLists(qc, channelId);
    // 인박스(크로스채널 미읽음 스레드)도 답글 생성 시 갱신.
    qc.invalidateQueries({ queryKey: messagingKeys.threadsInbox() });
    qc.invalidateQueries({ queryKey: messagingKeys.threadsInboxUnreadCount() });
    return;
  } else if (eventName === 'messaging.message.updated') {
    // payload: {channelId,id,body,mentions,editedAt,attachments}
    const id = Number(d.id);
    if (!id) return;
    patchMessage(qc, channelId, id, {
      body: d.body as string,
      mentions: d.mentions as MessageResponse['mentions'],
      editedAt: d.editedAt as string | null,
      // 수정 뒤 첨부 전체 목록(WP-1679) — 키가 있을 때만 통째로 바꾼다(빈 배열이면 모두 뺀 것).
      // 키가 없는 옛 서버 payload 는 첨부를 건드리지 않는다. 링크 미리보기는 link-previews 이벤트가 진실원이라 여기서 바꾸지 않는다(WP-874).
      ...('attachments' in d ? { attachments: (d.attachments ?? []) as MessageAttachment[] } : {}),
    });
    // 목록 행 미리보기(WP-135)가 이 메시지일 수 있으므로 채널·DM 목록 재조회.
    invalidateLists(qc, channelId);
  } else if (eventName === 'messaging.message.link-previews') {
    // payload: {channelId,id,linkPreviews} — 보낸 뒤 서버가 비동기로 가져온 미리보기, 또는 작성자가 지운 뒤의 빈 배열(WP-874).
    // 목록 행 미리보기(WP-135)는 본문만 보이므로 채널·DM 목록은 다시 부르지 않는다.
    const id = Number(d.id);
    if (!id) return;
    // 같은 스트림에서 created 가 늘 먼저 오므로(서버 보장) 캐시에 있는 메시지를 patch 하면 된다.
    // 작성자가 지운 경우엔 linkPreviewsDismissed:true 가 함께 온다(WP-896) — 앱 링크 카드도 감춘다. 가져오기 결과엔 없다.
    patchMessage(qc, channelId, id, {
      linkPreviews: (d.linkPreviews ?? []) as LinkPreview[],
      ...(d.linkPreviewsDismissed === true ? { linkPreviewsDismissed: true } : {}),
    });
  } else if (eventName === 'messaging.message.deleted') {
    // payload: {channelId,id}
    const id = Number(d.id);
    if (!id) return;
    patchMessage(qc, channelId, id, { deleted: true, body: '(삭제됨)' });
    // 목록 행 미리보기(WP-135)가 이 메시지일 수 있으므로 채널·DM 목록 재조회.
    invalidateLists(qc, channelId);
    // 인박스(크로스채널 미읽음 스레드)도 답글 삭제 시 갱신.
    qc.invalidateQueries({ queryKey: messagingKeys.threadsInbox() });
    qc.invalidateQueries({ queryKey: messagingKeys.threadsInboxUnreadCount() });
  } else if (eventName === 'messaging.message.progress') {
    // AI 에이전트 스트리밍 진행 — progress 버스로 ghost bubble 컴포넌트에 전달.
    emitMessagingProgress({
      channelId,
      streamId: String(d.streamId),
      agentName: String(d.agentName ?? 'AI'),
      phase: d.phase as MessagingProgressEvent['phase'],
      steps: (d.steps ?? []) as MessagingProgressEvent['steps'],
    });
  } else if (
    eventName === 'messaging.reaction.added' ||
    eventName === 'messaging.reaction.removed'
  ) {
    // payload: {channelId, messageId, emoji, userId}
    // 내 액션은 낙관적 반영이 진실원(중복 방지). 자기 echo 는 skip.
    if (Number(d.userId) === currentUserId) return;
    const messageId = Number(d.messageId);
    if (!messageId) return;
    const delta: 1 | -1 = eventName === 'messaging.reaction.added' ? 1 : -1;
    const isMe = false; // self-echo 가드로 이미 걸러졌으므로 항상 false
    patchReactionEverywhere(qc, channelId, messageId, (rs) =>
      applyReaction(rs, String(d.emoji), delta, isMe),
    );
    // 반응자 목록(WP-106) 캐시는 무효화만 — 열려 있으면 다시 받고, 닫혀 있으면 다음에 열 때 받는다.
    qc.invalidateQueries({ queryKey: messagingKeys.reactorsOf(messageId) });
  }
}
