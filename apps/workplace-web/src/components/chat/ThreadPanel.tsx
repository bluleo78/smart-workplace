// 우측 스레드 패널 — 부모 메시지 + 답글 목록 + 답글 컴포저. 부모는 채널 메시지 캐시에서 찾고,
// 답글은 useThreadReplies. 답글 작성은 useCreateReply(낙관적).
import { MessageSquare, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { MessageComposer } from '@/components/chat/MessageComposer'
import { MessageList } from '@/components/chat/MessageList'
import { subPaneHeaderClass } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import type { MentionCandidate } from '@/components/mentions/types'
import { MobileDetailBar } from '@/components/mobile/MobileDetailBar'
import { Button } from '@/components/ui/button'
import { useCreateReply } from '@/hooks/queries/useCreateReply'
import { useMarkThreadRead } from '@/hooks/queries/useMarkThreadRead'
import { useThreadReplies } from '@/hooks/queries/useThreadReplies'
import { useIsMobile } from '@/hooks/useIsMobile'
import { channelHashName } from '@/lib/channelHashName'
import { failedWithoutData } from '@/lib/queryFailure'
import { isThreadParentRejected } from '@/lib/threadParentRejected'
import { cn } from '@/lib/utils'
import type { MessageResponse, UserKind } from '@/types/messaging'

interface ThreadPanelProps {
  channelId: number
  /** 모바일 상세 헤더 보조 표기(#채널명) — 채널 컬럼을 숨겨 맥락이 사라지므로 헤더에 남긴다(WP-207). */
  channelName: string
  /** DM 스레드면 보조 표기에 # 를 붙이지 않는다 — channelName 에 상대 이름을 넘긴다(WP-1083). */
  isDm?: boolean
  parent: MessageResponse
  members: MentionCandidate[]
  me: { id: number; name: string; kind: UserKind }
  archived: boolean
  /** 입력창 대신 보일 안내 — DM 받는 사람이 모두 정지됐을 때(WP-723·WP-1083). 있으면 답글을 보낼 수 없다. */
  blockedNotice?: string
  /** 읽음 표시 여부 — 멤버가 아닌 열람자(보관된 공개 채널, WP-621)는 읽음 상태가 없어 보내지 않는다. 기본 true. */
  canMarkRead?: boolean
  onClose: () => void
}

/** 루트가 삭제된 것으로 알려진 경우의 안내 문구. */
const DELETED_ROOT_NOTICE = '삭제된 메시지에는 답글을 달 수 없습니다'

/** 서버가 스레드 부모로 거절했을 때의 안내 — 같은 400 이 삭제 외(다른 채널·이미 답글·없음)에도 나므로 원인을 단정하지 않는다. */
const REJECTED_ROOT_NOTICE = '이 메시지에는 답글을 달 수 없습니다'

export function ThreadPanel({ channelId, channelName, isDm = false, parent, members, me, archived, blockedNotice, canMarkRead = true, onClose }: ThreadPanelProps) {
  const isMobile = useIsMobile()
  const repliesQ = useThreadReplies(parent.id)
  const { data } = repliesQ
  const repliesFailed = failedWithoutData(repliesQ)
  // 스레드 답글은 ASC 페이지. MessageList 가 내부에서 reverse 하므로 reverse 해서 넘긴다(원복).
  const replies = (data?.pages.flatMap((p) => p.items) ?? []).slice().reverse()
  const reply = useCreateReply(channelId, parent.id, me)
  const markThreadRead = useMarkThreadRead(channelId)
  // 삭제된 루트에는 서버가 답글을 400 으로 거절하므로 작성기 대신 안내를 보인다. DM 정지 안내가 있으면 그쪽이 우선(WP-2716).
  const composerNotice = blockedNotice ?? (parent.deleted ? DELETED_ROOT_NOTICE : undefined)
  // 스레드 인박스에서 연 스레드는 루트가 채널 캐시에 없으면 인박스가 넘긴 사본(deleted:false)을 써서 삭제를 모른다.
  // 그때 서버가 답글을 400(스레드 부모 부적합)으로 거절하면 같은 안내로 바꾼다 — 루트를 따로 읽는 단건 API 가 없어 이 쪽이 더 작고 확실하다.
  // 작성기는 그대로 두어(교체하면 입력한 글이 사라진다) 안내만 위에 덧붙인다. 어느 루트에서 거절됐는지 id 로 들어 스레드를 바꾸면 자연히 풀린다(WP-2716).
  const [rejectedRootId, setRejectedRootId] = useState<number | null>(null)
  const serverRejectedRoot = rejectedRootId === parent.id
  const rootDeleted = parent.deleted || serverRejectedRoot

  // WP-3064 리뷰: 목록이 실패한 채로 보낸 답글은 합성 행이 막혀 목록에 남지 않고 성공 토스트도 없다 —
  // 보낸 사실만 안내로 남기고, 목록이 살아나면(실패가 풀리면) 없앤다. 없애기는 렌더 중 상태 고치기로 한다
  // (효과 없이 같은 트리에서 다시 그리는 React 권장 패턴 — set-state-in-effect 를 피하기 위해).
  const [sentUnconfirmed, setSentUnconfirmed] = useState(false)
  if (sentUnconfirmed && !repliesFailed) setSentUnconfirmed(false)

  // 패널을 열 때 1회 + 열린 채 신호가 바뀔 때마다 읽음 처리한다 — 표시 답글 도달 수(replies.length)와
  // 내 미읽음 수(unreadReplyCount)가 따로 렌더로 도착해도(어느 순서든) 커버된다.
   
  // 미읽음 수는 클로저 시점 값 그대로 전달한다(생략 ≤0·낙관적 bump·서버 호출·무효화는 훅 담당).
  useEffect(() => {
    if (canMarkRead) markThreadRead(parent.id, parent.unreadReplyCount)
  }, [parent.id, replies.length, parent.unreadReplyCount, canMarkRead])

  return (
    // 모바일: 채널 컬럼을 숨기고 전체폭(메일·연락처 상세와 같은 "목록 숨김 + 전체폭 상세" 규칙, WP-207).
    // 데스크톱(≥1024px)은 채널 헤더 아래 본문 안 w-96 보조 칸(헤더 옆 화면 맨 위로 올라가지 않음).
    // WP-2518: 화면 낭독기가 영역 이동으로 찾도록 이름 있는 aside(complementary). 모바일·데스크톱 분기 밖 루트에 둔다.
    <aside
      aria-label="스레드"
      className={cn('flex h-full min-h-0 flex-col', isMobile ? 'w-full' : 'w-96 border-l')}
      data-testid="thread-panel"
    >
      {isMobile ? (
        // 모바일 상세 헤더 패턴 재사용(‹ + 제목 + 보조). ‹ 는 onClose(=히스토리 닫기) — 기본 useMobileBack(경로 단위)을 쓰지 않는다.
        <MobileDetailBar
          title="스레드"
          // 긴 채널명이 먼저 말줄임되고 "스레드" 제목은 온전히 남는다(제목 shrink-0, 채널명 min-w-0 truncate).
          titleClassName="shrink-0"
          titleAccessory={
            <span data-testid="thread-channel-name" className="min-w-0 truncate text-xs text-muted-foreground">
              {isDm ? channelName : channelHashName(channelName)}
            </span>
          }
          onBack={onClose}
        />
      ) : (
        // 데스크톱: 보조 칸 소제목 줄(34px) — 페이지 헤더가 아니라 채널 헤더 아래 본문 안 칸임을 드러낸다.
        <div data-testid="thread-panel-header" className={subPaneHeaderClass}>
          {/* WP-2518: 제목 탐색용 h2 — 글자 스타일은 부모 subPaneHeaderClass 가 준다 */}
          <h2>스레드</h2>
          {/* 데스크톱 최소 클릭 타겟 32px(size-8) 확보 — hover 툴바 액션과 닫기 버튼 크기를 맞춘다(WP-3103). */}
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            aria-label="스레드 닫기"
            data-testid="thread-close"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* 부모 메시지(단건) — onOpenThread 미전달 → 답글/링크 비노출. disableMarkRead 로 채널 watermark 미전진. */}
        <MessageList
          messages={[parent]}
          channelId={channelId}
          currentUserId={me.id}
          linkDm={isDm}
          members={members}
          disableMarkRead
          readOnly={archived}
          listLabel="스레드 원본 메시지"
        />
        <div className="border-t" />
        {/* 답글 목록 — 답글 id 로 채널 watermark 가 전진하면 안 되므로 mark-read 비활성. */}
        <MessageList
          // 답글 조회가 실패하면 합성/빈 안내를 그리지 않는다 — 실패 안내(LoadErrorState)가 대신 보인다(WP-3064).
          messages={repliesFailed ? [] : replies}
          // 답글 첫 조회 전엔 첨부 뷰어 열림 표식을 지우지 않는다(WP-279).
          ready={data !== undefined}
          channelId={channelId}
          // 패널은 key 없이 재사용된다 — 스레드를 바꾸면 초점 행 기억을 버린다(WP-3165).
          rovingKey={parent.id}
          currentUserId={me.id}
          linkDm={isDm}
          members={members}
          disableMarkRead
          readOnly={archived}
          listLabel="답글 목록"
          emptyState={
            repliesFailed
              ? undefined
              : /* 답글 0건일 때 빈 공백 대신 안내 메시지 표시. 보관된 채널은 답글을 쓸 수 없으니 답글을 권하지 않는다(WP-843). */
                <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
                  <MessageSquare className="h-6 w-6" />
                  {archived || rootDeleted ? (
                    <p>답글이 없습니다.</p>
                  ) : (
                    <>
                      <p>아직 답글이 없습니다.</p>
                      <p className="text-xs">첫 번째 답글을 남겨보세요.</p>
                    </>
                  )}
                </div>
          }
        />
      </div>
      {repliesFailed && (
        <div className="border-t px-1 py-1">
          <LoadErrorState
            variant="inline"
            title="답글을 불러오지 못했습니다"
            queries={[repliesQ]}
            testId="thread-replies-error"
          />
        </div>
      )}
      {serverRejectedRoot && !composerNotice && (
        <p role="alert" className="border-t px-3 pt-2 text-sm text-muted-foreground" data-testid="thread-root-deleted-notice">
          {REJECTED_ROOT_NOTICE}
        </p>
      )}
      {/* 실패한 채로 보낸 답글 — 목록에 남지 않으므로 보낸 사실만 알린다. 목록이 살아나면 렌더 중 상태 고치기로 없어진다(WP-3064 리뷰). */}
      {sentUnconfirmed && (
        <p className="border-t px-3 pt-2 text-xs text-muted-foreground" data-testid="thread-send-unconfirmed">
          보냈지만 목록을 새로 받지 못했습니다 — 목록을 다시 받으면 확인할 수 있습니다.
        </p>
      )}
      <MessageComposer
        channelId={channelId}
        members={members}
        archived={archived}
        // WP-2518: 본문 작성기와 입력칸 이름을 구분한다
        ariaLabel="스레드 답글 작성"
        blockedNotice={composerNotice}
        // 거절된 루트엔 다시 보내도 같은 400 이라 보내기를 막는다. 입력한 글은 남아 복사할 수 있다.
        sendDisabled={serverRejectedRoot}
        onSend={(body, fileIds, driveFileIds) =>
          reply
            .mutateAsync({
              body,
              fileIds,
              driveFileIds: driveFileIds.length ? driveFileIds : undefined,
            })
            .then((r) => {
              // 목록이 실패한 채로 보냈으면 목록에 남지 않는다(합성 행 막기) — 보낸 사실만 알린다(WP-3064 리뷰).
              if (repliesFailed) setSentUnconfirmed(true)
              return r
            })
            .catch((err: unknown) => {
              // 서버가 이 메시지를 스레드 부모로 거절한 400 만 안내로 바꾼다. 그대로 다시 던져 작성기가 입력(초안)을 지우지 않게 한다.
              if (isThreadParentRejected(err)) setRejectedRootId(parent.id)
              throw err
            })
        }
      />
    </aside>
  )
}
