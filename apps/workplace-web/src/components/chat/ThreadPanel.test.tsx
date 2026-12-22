// WP-1470(그룹 DM 스레드 미읽음 배지 잔존) 회귀 테스트 — 열려 둔 패널에 답글이 "표시"되면 스레드 읽음 처리가 다시 발화해야 한다.
// 수정 전 코드는 읽음 효과 deps 가 [parent.id] 뿐이라 답글 도착이 트리거가 아니었다(수정 본체는 Task 2 소유 — 이 파일은 계약을 고정만 한다).
// 데이터 훅은 vi.mock 으로 끊고, 이중(double)은 실제 훅 계약(미읽음 ≤0 이면 생략)을 미러링해 "유효 발화"만 기록한다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { AxiosError } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { MentionCandidate } from '@/components/mentions/types'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { MessagePage, MessageResponse, UserKind } from '@/types/messaging'

import { ThreadPanel } from './ThreadPanel'

/** 더미 useThreadReplies 가 돌려줄 쿼리 상태 — 실패 시험(WP-3064)이 data 없이 오류 상태로 통째로 바꿔 끼운다. */
type RepliesQueryMock = {
  data: { pages: MessagePage[] } | undefined
  errorUpdateCount: number
  isError: boolean
  isFetching: boolean
  refetch: () => unknown
}

const mocks = vi.hoisted(() => {
  // 기본은 정상 shape(데이터 있음·오류 없음) + 다시 시도 연결(queries)이 요구하는 isFetching·refetch.
  const repliesQuery: RepliesQueryMock = {
    data: { pages: [{ items: [], nextCursor: null, hasMore: false }] },
    errorUpdateCount: 0,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }
  return {
    replies: [] as MessageResponse[],
    markThreadRead: vi.fn(),
    replyMutate: vi.fn(),
    // 답글 목록 쿼리 상태(WP-3064) — 실패 시험이 통째로 갈아 끼우고 beforeEach 는 NORMAL_REPLIES_QUERY 로 되돌린다.
    repliesQuery,
  }
})

// 정상 쿼리 상태 — 실패 시험이 덮어 쓴 뒤 beforeEach 에서 이 참조로 되돌린다(테스트는 객체를 고치지 않고 통째로 교체만 한다).
const NORMAL_REPLIES_QUERY = mocks.repliesQuery

// 답글 목록 쿼리 — 쿼리 상태(오류·다시 시도)는 mocks.repliesQuery 를 그대로 흘린다.
// 정상 모드(q.data 정의)의 data 만 호출 때마다 현재 mocks.replies 를 담아, 재렌더 시험(WP-1470)이 답글을 바꿔도 반영된다.
// 실패 시험(WP-3064)은 data: undefined 을 넣어 통째로 덮어써, 그대로 흘린 값으로 컴포넌트가 실패 판정을 한다.
vi.mock('@/hooks/queries/useThreadReplies', () => ({
  useThreadReplies: () => {
    const q = mocks.repliesQuery
    return {
      ...q,
      data: q.data === undefined ? undefined : { pages: [{ items: mocks.replies, nextCursor: null, hasMore: false }] },
    }
  },
}))

vi.mock('@/hooks/queries/useMarkThreadRead', () => ({
  // 실제 훅 계약 미러: currentUnread <= 0 이면 아무 것도 하지 않는다(useMarkThreadRead.ts:18 "미읽음 없으면 호출 생략").
  // 그 생략 결정은 훅 몫이라 성분에는 기대하지 않는다 — 이중이 계약을 그대로 옮겨 유효 발화만 스파이로 남긴다.
  useMarkThreadRead: () => {
    return (rootId: number, currentUnread: number) => {
      if (currentUnread > 0) mocks.markThreadRead(rootId, currentUnread)
    }
  },
}))

vi.mock('@/hooks/queries/useCreateReply', () => ({
  useCreateReply: () => ({ mutateAsync: mocks.replyMutate }),
}))

// 패널이 그리는 자식은 관심사가 아니다 — 답글 "표시 수"는 성분이 계산해 효과에 넣으므로, 프로바이더 무거운 실제
// 컴포넌트 대신 named export 이중으로 렌더를 가볍게 유지한다.
// 빈 안내(emptyState)·막힘 안내(blockedNotice)는 WP-2716 이 확인하므로 이중이 그린다.
vi.mock('@/components/chat/MessageList', () => ({
  MessageList: ({ messages, emptyState, listLabel }: { messages: unknown[]; emptyState?: React.ReactNode; listLabel?: string }) => (
    // 실제 목록처럼 메시지가 있을 때만 이름 있는 목록을 그려 listLabel 전달을 확인할 수 있게 한다(WP-3164).
    <div role={messages.length > 0 ? 'list' : undefined} aria-label={messages.length > 0 ? listLabel : undefined}>
      {messages.length === 0 ? (emptyState ?? null) : null}
    </div>
  ),
}))
vi.mock('@/components/chat/MessageComposer', () => ({
  MessageComposer: ({ ariaLabel, blockedNotice, onSend, sendDisabled }: { ariaLabel?: string; blockedNotice?: string; sendDisabled?: boolean; onSend?: (b: string, f: number[], d: number[]) => Promise<unknown> | void }) =>
    blockedNotice ? (
      <p>{blockedNotice}</p>
    ) : (
      <>
        <textarea aria-label={ariaLabel} defaultValue="쓰던 답글" />
        {/* 실제 작성기처럼 전송 실패(reject)는 삼키고 초안(위 textarea)을 그대로 둔다 */}
        <button type="button" disabled={sendDisabled} onClick={() => void Promise.resolve(onSend?.('쓰던 답글', [], [])).catch(() => {})}>
          보내기
        </button>
      </>
    ),
}))

function makeParent(overrides: { id?: number; unreadReplyCount?: number; deleted?: boolean } = {}) {
  return {
    id: 1,
    channelId: 7,
    authorId: 2,
    authorName: '김하나',
    authorKind: 'HUMAN',
    body: '스레드 부모 메시지',
    mentions: [],
    parentMessageId: null,
    replyCount: 3,
    unreadReplyCount: 3,
    followed: true,
    reactions: [],
    attachments: [],
    driveLinks: [],
    createdAt: '2026-11-09T12:00:00Z',
    editedAt: null,
    deleted: false,
    ...overrides,
  } as unknown as MessageResponse
}

// 답글은 개수만 쓰인다(MessageList 이중) — 최소 필드만 채운 현지 픽스처(저장소 기존 관례).
function makeReply(id: number) {
  return { id, parentMessageId: 1, body: `답글 ${id}` } as unknown as MessageResponse
}

const ME: { id: number; name: string; kind: UserKind } = { id: 1, name: '나', kind: 'HUMAN' }
const MEMBERS: MentionCandidate[] = [{ userId: 2, username: 'hana', name: '김하나', kind: 'HUMAN' }]

function panelElement({ parent, canMarkRead, blockedNotice }: { parent?: MessageResponse; canMarkRead?: boolean; blockedNotice?: string } = {}) {
  return (
    <ThreadPanel
      channelId={7}
      channelName="일반"
      parent={parent ?? makeParent()}
      members={MEMBERS}
      me={ME}
      // 열람 전용 아님(기본) — 저장소가 요구하는 명시 전달.
      archived={false}
      canMarkRead={canMarkRead}
      blockedNotice={blockedNotice}
      onClose={() => {}}
    />
  )
}

function renderPanel(overrides: { parent?: MessageResponse; canMarkRead?: boolean; blockedNotice?: string } = {}) {
  return renderWithProviders(panelElement(overrides))
}

describe('ThreadPanel — 화면 낭독기 식별(WP-2518)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.replies = []
  })

  it('이름 있는 영역(complementary)으로 노출한다', () => {
    renderPanel()
    expect(screen.getByRole('complementary', { name: '스레드' })).toBeTruthy()
  })

  it('데스크톱 소제목이 h2 제목이다', () => {
    renderPanel()
    expect(screen.getByRole('heading', { level: 2, name: '스레드' })).toBeTruthy()
  })

  it('답글 입력칸 이름이 본문 작성기와 구분된다', () => {
    renderPanel()
    expect(screen.getByRole('textbox', { name: '스레드 답글 작성' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '채팅 메시지 작성' })).toBeNull()
  })
})

// WP-3164: 부모 목록과 답글 목록이 화면 읽기에서 서로 다른 이름의 목록으로 읽힌다.
describe('ThreadPanel — 목록 이름 (WP-3164)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.replies = []
  })

  it('원본 메시지 목록과 답글 목록이 다른 이름으로 함께 있다', () => {
    mocks.replies = [makeReply(11)]
    renderPanel()
    expect(screen.getByRole('list', { name: '스레드 원본 메시지' })).toBeTruthy()
    expect(screen.getByRole('list', { name: '답글 목록' })).toBeTruthy()
  })
})

// WP-3103: 데스크톱 스레드 패널 닫기 단추도 최소 32px 클릭 타겟(size-8)을 확보한다.
describe('ThreadPanel — 닫기 단추 타겟 크기 (WP-3103)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.replies = []
  })

  it('닫기 단추는 size-8 이고 h-6·w-6 이 아니다', () => {
    renderPanel()
    const closeBtn = screen.getByTestId('thread-close')
    expect(closeBtn).toHaveClass('size-8')
    expect(closeBtn).not.toHaveClass('h-6')
    expect(closeBtn).not.toHaveClass('w-6')
  })
})

describe('ThreadPanel — 열린 채 답글 도착 시 스레드 읽음 처리(WP-1470)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.replies = []
  })

  it('패널을 열면 부모를 1회 읽음 처리한다', () => {
    renderPanel()
    expect(mocks.markThreadRead).toHaveBeenCalledTimes(1)
    expect(mocks.markThreadRead).toHaveBeenCalledWith(1, 3)
  })

  it('열린 채 답글이 표시되면 같은 부모 미읽음 수로 다시 읽음 처리한다', () => {
    const { rerender } = renderPanel()
    mocks.replies = [makeReply(11), makeReply(12)] // 0건 → 2건 도달(표시)
    rerender(panelElement())
    expect(mocks.markThreadRead).toHaveBeenCalledTimes(2)
    expect(mocks.markThreadRead).toHaveBeenLastCalledWith(1, 3)
  })

  it('미읽음 수만 변해도(답글 수 그대로) 다시 읽음 처리한다', () => {
    const { rerender } = renderPanel()
    rerender(panelElement({ parent: makeParent({ unreadReplyCount: 4 }) }))
    expect(mocks.markThreadRead).toHaveBeenCalledTimes(2)
    expect(mocks.markThreadRead).toHaveBeenLastCalledWith(1, 4)
  })

  it('답글이 먼저 와도(미읽음 0) 미읽음이 오르면 다시 읽음 처리한다(0 복귀 시 생략)', () => {
    const { rerender } = renderPanel({ parent: makeParent({ unreadReplyCount: 0 }) })
    mocks.replies = [makeReply(11)] // 답글 렌더 도착, 미읽음은 아직 0 → 생략
    rerender(panelElement({ parent: makeParent({ unreadReplyCount: 0 }) }))
    expect(mocks.markThreadRead).not.toHaveBeenCalled()
    rerender(panelElement({ parent: makeParent({ unreadReplyCount: 1 }) })) // 미읽음 렌더 도착 → 재발화
    expect(mocks.markThreadRead).toHaveBeenCalledTimes(1)
    expect(mocks.markThreadRead).toHaveBeenCalledWith(1, 1)
    rerender(panelElement({ parent: makeParent({ unreadReplyCount: 0 }) })) // bump 반영(0) → 생략, 반복 없음
    expect(mocks.markThreadRead).toHaveBeenCalledTimes(1)
  })

  it('부모 미읽음 수 0이면 처리하지 않는다', () => {
    renderPanel({ parent: makeParent({ unreadReplyCount: 0 }) })
    expect(mocks.markThreadRead).not.toHaveBeenCalled()
  })

  it('canMarkRead=false 이면 처리하지 않는다', () => {
    renderPanel({ canMarkRead: false })
    expect(mocks.markThreadRead).not.toHaveBeenCalled()
  })

  it('부모가 바뀌면 새 부모(id·미읽음 수) 기준으로 처리한다', () => {
    const { rerender } = renderPanel()
    rerender(panelElement({ parent: makeParent({ id: 9, unreadReplyCount: 2 }) }))
    expect(mocks.markThreadRead).toHaveBeenCalledTimes(2)
    expect(mocks.markThreadRead).toHaveBeenLastCalledWith(9, 2)
  })
})

describe('ThreadPanel 삭제된 루트 (WP-2716)', () => {
  const NOTICE = '삭제된 메시지에는 답글을 달 수 없습니다'
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.replies = []
  })

  it('루트가 삭제됐으면 작성기 대신 안내를 보인다', () => {
    renderPanel({ parent: makeParent({ deleted: true }) })
    expect(screen.getByText(NOTICE)).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '스레드 답글 작성' })).toBeNull()
    expect(screen.queryByText('첫 번째 답글을 남겨보세요.')).toBeNull()
    expect(screen.getByText('답글이 없습니다.')).toBeTruthy()
  })

  it('열린 채 루트가 삭제되면 안내로 바뀐다', () => {
    const { rerender } = renderPanel()
    expect(screen.getByRole('textbox', { name: '스레드 답글 작성' })).toBeTruthy()
    rerender(panelElement({ parent: makeParent({ deleted: true }) }))
    expect(screen.getByText(NOTICE)).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '스레드 답글 작성' })).toBeNull()
  })

  it('DM 정지 안내가 있으면 그것이 우선이다', () => {
    const blocked = '비활성화된 구성원이라 메시지를 보낼 수 없습니다'
    renderPanel({ parent: makeParent({ deleted: true }), blockedNotice: blocked })
    expect(screen.getByText(blocked)).toBeTruthy()
    expect(screen.queryByText(NOTICE)).toBeNull()
  })

  it('미삭제 루트는 작성기가 있고 답글 권유가 보인다', () => {
    renderPanel()
    expect(screen.getByRole('textbox', { name: '스레드 답글 작성' })).toBeTruthy()
    expect(screen.getByText('첫 번째 답글을 남겨보세요.')).toBeTruthy()
  })
})

// 인박스에서 연 스레드는 루트 사본이 deleted:false 라 작성기가 남는다 — 서버 400 을 받으면 안내로 바꾸되 입력한 글은 버리지 않는다.
describe('ThreadPanel 서버가 거절한 루트 (WP-2716)', () => {
  const NOTICE = '이 메시지에는 답글을 달 수 없습니다'
  function rejection(status: number, message: string) {
    return new AxiosError('fail', 'ERR_BAD_REQUEST', undefined, undefined, {
      status,
      data: { message },
    } as never)
  }
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.replies = []
  })

  it('스레드 부모 부적합 400 이면 안내를 보이고 작성기와 입력은 남긴다', async () => {
    mocks.replyMutate.mockRejectedValue(rejection(400, '스레드를 달 수 없는 메시지입니다 — 없거나 삭제됐거나 다른 채널의 메시지이거나 이미 답글입니다'))
    renderPanel()
    expect(screen.queryByText(NOTICE)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '보내기' }))
    await waitFor(() => expect(screen.getByText(NOTICE)).toBeTruthy())
    const box = screen.getByRole('textbox', { name: '스레드 답글 작성' }) as HTMLTextAreaElement
    expect(box.value).toBe('쓰던 답글')
    expect(screen.getByText('답글이 없습니다.')).toBeTruthy()
    // 같은 400 이 다시 나지 않게 보내기는 막힌다 — 두 번째로 눌러도 요청이 가지 않는다.
    expect((screen.getByRole('button', { name: '보내기' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '보내기' }))
    expect(mocks.replyMutate).toHaveBeenCalledTimes(1)
  })

  it('다른 400(본문 검증 등)은 안내로 바꾸지 않는다', async () => {
    mocks.replyMutate.mockRejectedValue(rejection(400, '본문이 비어 있습니다'))
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: '보내기' }))
    await waitFor(() => expect(mocks.replyMutate).toHaveBeenCalled())
    expect(screen.queryByText(NOTICE)).toBeNull()
  })

  it('다른 스레드로 바뀌면 안내가 풀린다', async () => {
    mocks.replyMutate.mockRejectedValue(rejection(400, '스레드를 달 수 없는 메시지입니다'))
    const { rerender } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: '보내기' }))
    await waitFor(() => expect(screen.getByText(NOTICE)).toBeTruthy())
    rerender(panelElement({ parent: makeParent({ id: 2 }) }))
    expect(screen.queryByText(NOTICE)).toBeNull()
  })
})

// WP-3064: 답글 목록이 데이터 없이 실패하면 빈 스레드(「아직 답글이 없습니다」)가 아니라 실패 안내 + 다시 시도다.
// 두 안내가 글자가 비슷해 testId 로 가른다.
describe('답글 목록 조회 실패 (WP-3064)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.replies = []
    // 실패 시험이 바꾼 쿼리 상태를 정상 값으로 되돌린다 — 뒤 테스트가 실패 안내를 보지 않게.
    mocks.repliesQuery = NORMAL_REPLIES_QUERY
  })

  it('답글 목록이 실패하면 「아직 답글이 없습니다」 대신 실패 안내와 다시 시도를 보인다', () => {
    mocks.repliesQuery = { data: undefined, errorUpdateCount: 1, isError: true, isFetching: false, refetch: vi.fn() }
    renderPanel()
    expect(screen.getByTestId('thread-replies-error')).toHaveTextContent('답글을 불러오지 못했습니다')
    expect(screen.getByTestId('thread-replies-error-retry')).toBeInTheDocument()
    expect(screen.queryByText('아직 답글이 없습니다.')).not.toBeInTheDocument()
  })

  it('답글이 정상적으로 0건이면 실패 안내 없이 「아직 답글이 없습니다」가 나온다', () => {
    renderPanel()
    expect(screen.getByText('아직 답글이 없습니다.')).toBeInTheDocument()
    expect(screen.queryByTestId('thread-replies-error')).not.toBeInTheDocument()
  })

  // WP-3064 리뷰: 실패한 채로 보낸 답글은 합성 행이 막혀 목록에 남지 않고 성공 토스트도 없다 —
  // 보낸 사실만 안내로 남기고, 목록이 살아나면(실패가 풀리면) 안내가 없어진다.
  it('실패 중 보낸 답글은 보낸 사실 안내를 남기고, 목록이 살아나면 없어진다', async () => {
    mocks.repliesQuery = { data: undefined, errorUpdateCount: 1, isError: true, isFetching: false, refetch: vi.fn() }
    mocks.replyMutate.mockResolvedValue({ id: 50 })
    const { rerender } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: '보내기' }))
    await waitFor(() => expect(screen.getByTestId('thread-send-unconfirmed')).toBeInTheDocument())
    expect(screen.getByTestId('thread-send-unconfirmed')).toHaveTextContent('보냈지만 목록을 새로 받지 못했습니다')
    expect(screen.getByTestId('thread-replies-error')).toBeInTheDocument()
    expect(screen.queryByText('아직 답글이 없습니다.')).not.toBeInTheDocument()

    // 목록이 살아나면 안내는 없어진다.
    mocks.repliesQuery = NORMAL_REPLIES_QUERY
    rerender(panelElement())
    await waitFor(() => expect(screen.queryByTestId('thread-send-unconfirmed')).not.toBeInTheDocument())
    expect(screen.queryByTestId('thread-replies-error')).not.toBeInTheDocument()
  })
})
