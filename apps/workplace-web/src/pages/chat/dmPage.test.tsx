// DM 화면·새 메시지(받는 사람 고르기)·나에게(self-DM) — 화면 테스트(WP-966, WP-995).
// 정지된 상대 안내·대화 없음/목록 오류 구분·빈 상태 문구·AGENT 배지·받는 사람 7명 상한·kind=ALL 검색·칩 제거·
// 「보관됨」 오표시 금지·첨부만 보내기의 DM 생성 → 업로드 → 전송 순서·self-DM 리다이렉트는 브라우저 없이 판정되므로
// e2e/pages/chat/{chat-dm,messaging-compose-selfdm,messaging-phase-c}.spec.ts 에서 옮겼다. DM 스레드(인박스 → DM 화면, 채널 주소 → DM 화면)는 WP-1083.
// 그 spec 들에는 받는 사람 입력의 포커스·키보드 탐색(@input), 에디터에 글자를 쳐서 보내는 흐름(@input·@flow), 헤더 정렬·잘림(@layout)이 남는다.
// 채팅 라우트만 renderScreen 으로 띄운다(testkit-b5).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { channelMessageDraftKey, writeCommentDrafts } from '@/lib/issueCommentDraft'
import { API, recorder, renderChat } from '@/test/kits/chat/testkit-b5'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { testAuthValue } from '@/test/renderWithProviders'
import type { DmResponse } from '@/types/messaging'

import { createChannel, createDm, createDmParticipant, createMessage, createThreadInboxItem } from '../../../e2e/factories/messaging.factory'

const MY_NAME = '테스트 사용자'
/** E2E 의 로그인 사용자와 같은 이름 — 셀프 DM 라벨 「테스트 사용자 (나)」를 그대로 단언한다. */
const auth = { user: { ...testAuthValue.user!, name: MY_NAME } }

/** DM 하나를 연다 — DM 목록과 채널 상세(DM 도 채널이다)를 함께 준다. */
function openDm(dm: DmResponse, messages = [] as ReturnType<typeof createMessage>[], handlers = [] as ReturnType<typeof http.get>[]) {
  return renderChat(`/chat/dms/${dm.id}`, {
    auth,
    dms: [dm],
    channels: [],
    handlers: [http.get(`${API}/messaging/channels/${dm.id}`, () => HttpResponse.json(createChannel({ id: dm.id, kind: 'DM', member: true }))), ...handlers],
    messages: { [dm.id]: messages },
  })
}

/** 구성원 디렉터리(/members) — 실제 백엔드처럼 search 로 이름·아이디를 거르고, 요청 주소를 기록한다. */
function membersHandler(content: { userId: number; name: string; username: string; kind: 'HUMAN' | 'AGENT' }[], urls: URL[] = []) {
  return http.get(`${API}/members`, ({ request }) => {
    const url = new URL(request.url)
    urls.push(url)
    const search = url.searchParams.get('search') ?? ''
    const matched = content.filter((m) => m.name.includes(search) || m.username.includes(search))
    return HttpResponse.json({ content: matched, totalElements: matched.length })
  })
}

describe('DM 화면', () => {
  // WP-3687: 보내지 않은 글은 DM 마다 남아 다시 열면 입력칸에 그대로 있다.
  test('저장해 둔 초안이 그 DM 의 입력칸에 보인다', async () => {
    writeCommentDrafts(channelMessageDraftKey({ userId: 1, tenantId: 1 }, 930), [{ text: '쓰다 만 DM 글', mentions: [] }])
    openDm(createDm({ id: 930, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '홍길동' })] }))
    expect(await screen.findByTestId('message-composer-input')).toHaveTextContent('쓰다 만 DM 글')
  })

  // WP-723: 정지된 상대와의 DM — 헤더 「비활성」, 입력창 대신 보낼 수 없다는 안내, 지난 대화는 읽힌다.
  test('정지된 상대 — 비활성 배지와 보낼 수 없다는 안내, 지난 메시지는 보인다', async () => {
    openDm(
      createDm({ id: 105, participants: [createDmParticipant({ userId: 1, name: '나', active: true }), createDmParticipant({ userId: 2, name: '퇴사자', active: false })] }),
      [createMessage({ id: 9, channelId: 105, authorId: 1, body: '퇴사 전 메시지' })],
    )
    expect(await screen.findByTestId('dm-title')).toHaveTextContent('퇴사자')
    expect(screen.getByTestId('dm-inactive-badge')).toHaveTextContent('비활성')
    expect(await screen.findByTestId('composer-blocked-notice')).toHaveTextContent('비활성화된 구성원이라 메시지를 보낼 수 없습니다')
    expect(await screen.findByTestId('message-body-9')).toHaveTextContent('퇴사 전 메시지')
    expect(screen.queryByTestId('message-composer-input')).not.toBeInTheDocument()
  })

  // 내 DM 목록에 없는 id 로 들어오면 「대화 없음」.
  test('참여하지 않은 DM 은 대화 없음', async () => {
    renderChat('/chat/dms/999', { auth })
    expect(await screen.findByTestId('dm-not-found')).toBeInTheDocument()
  })

  // #190: 목록 조회 실패는 「대화를 찾을 수 없음」이 아니라 오류로 보인다.
  test('DM 목록 API 가 500 이면 오류 안내를 보이고 대화 없음으로 오표시하지 않는다', async () => {
    renderChat('/chat/dms/100', { auth, handlers: [http.get(`${API}/messaging/dms`, () => new HttpResponse('Internal Server Error', { status: 500 }))] })
    expect(await screen.findByTestId('dm-load-error')).toHaveTextContent('대화 목록을 불러오지 못했습니다')
    expect(screen.queryByTestId('dm-not-found')).not.toBeInTheDocument()
  })

  // 빈 DM — 1:1 은 상대 이름, 셀프 DM 은 「나에게만 보이는 공간」.
  test('1:1 DM 빈 상태에 상대 이름이 들어간다', async () => {
    openDm(createDm({ id: 900, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '홍길동' })] }))
    expect(await screen.findByTestId('chat-empty-state')).toHaveTextContent('홍길동 님과의 메시지 시작입니다.')
  })

  // WP-1859: 「첫 메시지 보내기」 — 누르면 입력 칸에 초점이 간다.
  test('1:1 빈 DM 의 「첫 메시지 보내기」가 입력 칸에 초점을 준다', async () => {
    const { user } = openDm(createDm({ id: 900, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '홍길동' })] }))
    const empty = await screen.findByTestId('chat-empty-state')
    await user.click(within(empty).getByRole('button', { name: '첫 메시지 보내기' }))
    // 입력기 testid 는 contenteditable 요소 자체에 달린다(RichInput editorProps).
    expect(screen.getByTestId('message-composer-input')).toHaveFocus()
  })

  test('셀프 DM 빈 상태는 「나에게만 보이는 공간입니다.」', async () => {
    openDm(createDm({ id: 901, participants: [createDmParticipant({ userId: 1, name: MY_NAME })] }))
    expect(await screen.findByTestId('chat-empty-state')).toHaveTextContent('나에게만 보이는 공간입니다.')
  })

  // AGENT 와의 DM 은 헤더에 에이전트 배지.
  test('AGENT DM 헤더에 에이전트 배지', async () => {
    openDm(createDm({ id: 902, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 50, name: 'AI 어시스턴트', kind: 'AGENT' })] }))
    const header = await screen.findByTestId('dm-header')
    expect(within(header).getByTestId('agent-badge')).toBeInTheDocument()
  })

  // WP-1176: 상대가 읽은 내 마지막 메시지 아래에만 상대 얼굴이 붙는다 — 그 뒤 메시지·상대 메시지에는 붙지 않는다.
  test('읽음 표시 — 상대가 읽은 내 마지막 메시지 아래에 상대 얼굴', async () => {
    openDm(
      createDm({ id: 910, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '김민준' })] }),
      // 페이지는 최신 먼저(DESC)로 온다.
      [
        createMessage({ id: 13, channelId: 910, authorId: 1, body: '아직 안 읽음' }),
        createMessage({ id: 12, channelId: 910, authorId: 1, body: '수정본 공유' }),
        createMessage({ id: 11, channelId: 910, authorId: 2, authorName: '김민준', body: '확인했어요' }),
        createMessage({ id: 10, channelId: 910, authorId: 1, body: '초안 공유' }),
      ],
      [http.get(`${API}/messaging/channels/910/read-states`, () => HttpResponse.json([{ userId: 2, name: '김민준', lastReadMessageId: 12, readAt: null }]))],
    )
    const receipts = await screen.findByTestId('read-receipts')
    expect(within(receipts).getByRole('img', { name: '김민준 읽음' })).toBeInTheDocument()
    expect(screen.getAllByTestId('read-receipts')).toHaveLength(1)
    // 얼굴은 「수정본 공유」(12) 행 안에 있다.
    expect(receipts.closest('[data-message-id]')?.getAttribute('data-message-id')).toBe('12')
  })
})

describe('DM 숨기기(WP-1676)', () => {
  const ONE = createDm({ id: 920, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '김민준' })] })

  // 헤더 오른쪽 「⋯」(대화 메뉴)에는 「대화 숨기기」 하나만 있고, 누르면 그 DM 을 숨기고 대화 첫 화면으로 간다.
  test('⋯ 메뉴의 대화 숨기기를 누르면 hide 를 보내고 /chat 으로 간다', async () => {
    const hidden: string[] = []
    // 숨긴 뒤 목록을 다시 받으면 그 DM 은 빠진다(서버와 같게).
    let dms = [ONE]
    const { user, location } = renderChat(`/chat/dms/${ONE.id}`, {
      auth,
      channels: [],
      handlers: [
        http.get(`${API}/messaging/dms`, () => HttpResponse.json(dms)),
        http.get(`${API}/messaging/channels/${ONE.id}`, () => HttpResponse.json(createChannel({ id: ONE.id, kind: 'DM', member: true }))),
        http.post(`${API}/messaging/dms/:id/hide`, ({ params }) => {
          hidden.push(String(params.id))
          dms = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
      messages: { [ONE.id]: [] },
    })
    const header = await screen.findByTestId('dm-header')
    await user.click(within(header).getByRole('button', { name: '대화 메뉴' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['대화 숨기기'])
    await user.click(screen.getByTestId('dm-hide-action'))
    await waitFor(() => expect(location()).toBe('/chat'))
    expect(hidden).toEqual([String(ONE.id)])
    expect(screen.queryByTestId('dm-not-found')).not.toBeInTheDocument()
  })

  // 그룹 DM·나 혼자 DM 에도 같은 메뉴가 있다.
  test('그룹 DM·셀프 DM 헤더에도 대화 메뉴가 있다', async () => {
    openDm(createDm({ id: 921, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '가' }), createDmParticipant({ userId: 3, name: '나' })] }))
    expect(within(await screen.findByTestId('dm-header')).getByRole('button', { name: '대화 메뉴' })).toBeInTheDocument()
  })

  test('셀프 DM 헤더에도 대화 메뉴가 있다', async () => {
    openDm(createDm({ id: 922, participants: [createDmParticipant({ userId: 1, name: MY_NAME })] }))
    expect(within(await screen.findByTestId('dm-header')).getByRole('button', { name: '대화 메뉴' })).toBeInTheDocument()
  })

  // 서버 오류(500)면 오류 토스트를 띄우고 그 DM 에 머문다.
  test('숨기기가 500 이면 DM 화면에 머문다', async () => {
    const { user, location } = openDm(ONE, [], [
      http.post(`${API}/messaging/dms/:id/hide`, () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })),
    ])
    await user.click(within(await screen.findByTestId('dm-header')).getByRole('button', { name: '대화 메뉴' }))
    await user.click(await screen.findByTestId('dm-hide-action'))
    expect(await screen.findByText('서버 오류')).toBeInTheDocument()
    expect(location()).toBe(`/chat/dms/${ONE.id}`)
  })
})

describe('그룹 DM 나가기(WP-1677)', () => {
  const GROUP = createDm({
    id: 940,
    participants: [
      createDmParticipant({ userId: 1, name: MY_NAME }),
      createDmParticipant({ userId: 2, name: '김민준' }),
      createDmParticipant({ userId: 3, name: '이서연' }),
    ],
  })

  /** 대화 메뉴(⋯)를 연다. */
  async function openMenu(user: ReturnType<typeof openDm>['user']) {
    await user.click(within(await screen.findByTestId('dm-header')).getByRole('button', { name: '대화 메뉴' }))
  }

  // 그룹 DM 메뉴에는 숨기기 아래 구분선과 위험 글자색의 「대화 나가기」가 붙는다.
  test('그룹 DM 메뉴에 구분선과 위험 글자색의 대화 나가기가 있다', async () => {
    const { user } = openDm(GROUP)
    await openMenu(user)
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['대화 숨기기', '대화 나가기'])
    expect(screen.getByRole('separator')).toBeInTheDocument()
    expect(screen.getByTestId('dm-leave-action')).toHaveAttribute('data-variant', 'destructive')
  })

  // 1:1·나 혼자 DM 은 나갈 수 없다(서버도 400) — 메뉴에 항목이 없다.
  test('1:1 DM·셀프 DM 메뉴에는 대화 나가기가 없다', async () => {
    const one = createDm({ id: 941, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '김민준' })] })
    const { user, unmount } = openDm(one)
    await openMenu(user)
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['대화 숨기기'])
    expect(screen.queryByRole('separator')).not.toBeInTheDocument()
    unmount()

    const self = createDm({ id: 942, participants: [createDmParticipant({ userId: 1, name: MY_NAME })] })
    const second = openDm(self)
    await openMenu(second.user)
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['대화 숨기기'])
  })

  // 확인 창에서 「나가기」를 누르면 leave 를 보내고 대화 첫 화면(/chat — 숨기기와 같은 곳)으로 간다.
  test('대화 나가기 → 확인 창 → 나가기를 누르면 leave 를 보내고 /chat 으로 간다', async () => {
    const left: string[] = []
    let dms = [GROUP]
    const { user, location } = renderChat(`/chat/dms/${GROUP.id}`, {
      auth,
      channels: [],
      handlers: [
        http.get(`${API}/messaging/dms`, () => HttpResponse.json(dms)),
        http.get(`${API}/messaging/channels/${GROUP.id}`, () => HttpResponse.json(createChannel({ id: GROUP.id, kind: 'DM', member: true }))),
        http.post(`${API}/messaging/channels/:id/leave`, ({ params }) => {
          left.push(String(params.id))
          dms = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
      messages: { [GROUP.id]: [] },
    })
    await openMenu(user)
    await user.click(await screen.findByTestId('dm-leave-action'))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('heading', { name: '대화 나가기' })).toBeInTheDocument()
    expect(within(dialog).getByText('나가면 새 메시지·알림을 받지 않고 참여자 목록에서 빠집니다')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '취소' })).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: '나가기' })
    // 채널 나가기 확인 창과 같은 위험 단추 모양.
    expect(confirm).toHaveAttribute('data-variant', 'destructive')
    await user.click(confirm)
    await waitFor(() => expect(location()).toBe('/chat'))
    expect(left).toEqual([String(GROUP.id)])
    expect(screen.queryByTestId('dm-not-found')).not.toBeInTheDocument()
  })

  // 채널 목록 재조회가 느려도 DM 목록이 먼저 와 「대화를 찾을 수 없습니다」가 잠깐이라도 뜨면 안 된다 — 이동은 무효화(재조회)를 기다리지 않는다.
  test('채널 목록 재조회가 늦어도 /chat 으로 갈 때까지 대화 없음이 한 번도 보이지 않는다', async () => {
    let dms = [GROUP]
    let left = false
    // 나간 뒤의 채널 목록 응답은 테스트가 풀어 줄 때까지 멈춘다.
    let releaseChannels: () => void = () => {}
    const channelsHeld = new Promise<void>((resolve) => {
      releaseChannels = resolve
    })
    // dm-not-found 가 DOM 에 한 번이라도 붙었는지 기록한다(잠깐 떴다 사라지는 것까지).
    let sawNotFound = false
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="dm-not-found"]')) sawNotFound = true
    })
    observer.observe(document.body, { childList: true, subtree: true })
    try {
      const { user, location } = renderChat(`/chat/dms/${GROUP.id}`, {
        auth,
        channels: [],
        handlers: [
          http.get(`${API}/messaging/dms`, () => HttpResponse.json(dms)),
          http.get(`${API}/messaging/channels`, async () => {
            if (left) await channelsHeld
            return HttpResponse.json([])
          }),
          http.get(`${API}/messaging/channels/${GROUP.id}`, () => HttpResponse.json(createChannel({ id: GROUP.id, kind: 'DM', member: true }))),
          http.post(`${API}/messaging/channels/:id/leave`, () => {
            left = true
            dms = []
            return new HttpResponse(null, { status: 204 })
          }),
        ],
        messages: { [GROUP.id]: [] },
      })
      await openMenu(user)
      await user.click(await screen.findByTestId('dm-leave-action'))
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '나가기' }))
      await waitFor(() => expect(location()).toBe('/chat'))
      expect(sawNotFound).toBe(false)
    } finally {
      releaseChannels()
      observer.disconnect()
    }
  })

  // 취소하면 아무 요청 없이 그 DM 에 머문다.
  test('확인 창에서 취소하면 leave 를 보내지 않는다', async () => {
    const left: string[] = []
    const { user, location } = openDm(GROUP, [], [
      http.post(`${API}/messaging/channels/:id/leave`, ({ params }) => {
        left.push(String(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
    ])
    await openMenu(user)
    await user.click(await screen.findByTestId('dm-leave-action'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(left).toEqual([])
    expect(location()).toBe(`/chat/dms/${GROUP.id}`)
  })

  // 서버가 거절하면(예: 그사이 2명만 남아 400) 사유를 토스트로 보이고 그 DM 에 머문다.
  test('나가기가 400 이면 사유 토스트를 보이고 DM 화면에 머문다', async () => {
    const { user, location } = openDm(GROUP, [], [
      http.post(`${API}/messaging/channels/:id/leave`, () =>
        HttpResponse.json({ status: 400, message: '1:1 대화는 나갈 수 없습니다' }, { status: 400 }),
      ),
    ])
    await openMenu(user)
    await user.click(await screen.findByTestId('dm-leave-action'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '나가기' }))
    expect(await screen.findByText('1:1 대화는 나갈 수 없습니다')).toBeInTheDocument()
    expect(location()).toBe(`/chat/dms/${GROUP.id}`)
  })
})

describe('새 메시지 — 받는 사람', () => {
  /** /chat/new 를 열고 받는 사람 입력에 검색어를 붙여 넣는다. */
  async function search(view: ReturnType<typeof renderChat>, q: string) {
    const input = await screen.findByTestId('new-message-recipient-input')
    await view.user.clear(input)
    await view.user.click(input)
    await view.user.paste(q)
    return input
  }

  // 접근성: 받는 사람 입력은 「받는 사람 검색」 이름의 combobox, 후보 목록은 한국어 이름(cmdk 기본 「Suggestions」 아님, WP-731).
  test('받는 사람 입력을 이름으로 찾고, 후보 목록은 「받는 사람 후보」로 읽힌다', async () => {
    const view = renderChat('/chat/new', { auth, handlers: [membersHandler([{ userId: 2, name: '밥', username: 'bob', kind: 'HUMAN' }])] })
    expect(await screen.findByRole('combobox', { name: '받는 사람 검색' })).toBeInTheDocument()
    expect(screen.getAllByLabelText('받는 사람 검색')).toHaveLength(1)
    await search(view, '밥')
    expect(await screen.findByTestId('member-search-row-2')).toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '받는 사람 후보' })).toBeInTheDocument()
    expect(screen.queryByRole('listbox', { name: 'Suggestions' })).not.toBeInTheDocument()
  })

  // #691: 받는 사람 검색은 kind=ALL — 에이전트도 후보·칩에 나온다.
  test('검색은 kind=ALL 로 요청해 AGENT 도 후보·칩에 나온다', async () => {
    const urls: URL[] = []
    const view = renderChat('/chat/new', {
      auth,
      handlers: [
        http.get(`${API}/members`, ({ request }) => {
          const url = new URL(request.url)
          urls.push(url)
          const users = url.searchParams.get('kind') === 'ALL' ? [{ userId: 9, name: 'My AI', username: 'myai', kind: 'AGENT' }] : []
          return HttpResponse.json({ content: users, totalElements: users.length })
        }),
      ],
    })
    await search(view, 'My AI')
    const row = await screen.findByTestId('member-search-row-9')
    expect(urls.at(-1)?.searchParams.get('kind')).toBe('ALL')
    expect(row).toHaveTextContent('My AI')
    await view.user.click(row)
    expect(await screen.findByTestId('recipient-chip-9')).toHaveTextContent('My AI')
  })

  // #118: 받는 사람이 없을 땐 시작 안내만(「보관됨」 오표시·입력기 없음), 한 명 고르면 입력기가 뜬다.
  test('받는 사람이 없으면 「보관됨」 없이 안내만, 고르면 입력기가 뜬다', async () => {
    const view = renderChat('/chat/new', { auth, handlers: [membersHandler([{ userId: 2, name: '밥', username: 'bob', kind: 'HUMAN' }])] })
    expect(await screen.findByText('받는 사람을 추가하면 대화를 시작할 수 있습니다.')).toBeInTheDocument()
    expect(screen.queryByText('이 채널은 보관되었습니다')).not.toBeInTheDocument()
    expect(screen.queryByTestId('message-composer-input')).not.toBeInTheDocument()
    await search(view, '밥')
    await view.user.click(await screen.findByTestId('member-search-row-2'))
    expect(await screen.findByTestId('message-composer-input')).toBeInTheDocument()
    expect(screen.queryByText('이 채널은 보관되었습니다')).not.toBeInTheDocument()
  })

  // #314: 칩의 ✕(「밥 제거」)는 눌리는 버튼이고 누르면 칩이 빠진다.
  test('칩의 제거 버튼을 누르면 칩이 사라진다', async () => {
    const view = renderChat('/chat/new', { auth, handlers: [membersHandler([{ userId: 2, name: '밥', username: 'bob', kind: 'HUMAN' }])] })
    await search(view, '밥')
    await view.user.click(await screen.findByTestId('member-search-row-2'))
    const chip = await screen.findByTestId('recipient-chip-2')
    const remove = within(chip).getByRole('button', { name: '밥 제거' })
    expect(remove).toBeEnabled()
    await view.user.click(remove)
    expect(screen.queryByTestId('recipient-chip-2')).not.toBeInTheDocument()
  })

  /** 후보가 둘인 새 메시지 화면 — 잘못 추가될 사람(캐럴)이 있어야 결함이 드러난다(WP-3709). */
  function openTwoCandidates(urls: URL[] = []) {
    const people = [
      { userId: 2, name: '밥', username: 'bob', kind: 'HUMAN' as const },
      { userId: 3, name: '캐럴', username: 'carol', kind: 'HUMAN' as const },
    ]
    return renderChat('/chat/new', { auth, handlers: [membersHandler(people, urls)] })
  }

  /** 지금 칩으로 올라간 받는 사람들. */
  const recipientChips = () => within(screen.getByTestId('new-message-recipients')).queryAllByTestId(/^recipient-chip-/)

  // WP-3709: 단추의 Enter 는 cmdk(강조 후보 선택)가 아니라 그 단추의 것이다.
  test('칩의 제거 단추에서 Enter 를 누르면 그 칩만 빠진다 (WP-3709)', async () => {
    const view = openTwoCandidates()
    const input = await screen.findByTestId('new-message-recipient-input')
    await view.user.click(input)
    await view.user.click(await screen.findByTestId('member-search-row-2'))
    expect(await screen.findByTestId('member-search-row-3')).toBeInTheDocument()
    await view.user.tab({ shift: true })
    expect(screen.getByRole('button', { name: '밥 제거' })).toHaveFocus()
    await view.user.keyboard('{Enter}')
    expect(recipientChips()).toHaveLength(0)
    expect(input).toHaveFocus()
  })

  test('필터 단추에서 Enter 를 누르면 필터가 바뀌고 사람이 추가되지 않는다 (WP-3709)', async () => {
    const urls: URL[] = []
    const view = openTwoCandidates(urls)
    await view.user.click(await screen.findByTestId('new-message-recipient-input'))
    await view.user.click(await screen.findByTestId('member-search-row-2'))
    expect(await screen.findByTestId('member-search-row-3')).toBeInTheDocument()
    const agent = screen.getByTestId('member-search-filter-AGENT')
    act(() => agent.focus())
    await view.user.keyboard('{Enter}')
    expect(agent).toHaveAttribute('aria-pressed', 'true')
    expect(recipientChips()).toHaveLength(1)
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('kind')).toBe('AGENT'))
    expect(screen.getByTestId('recipient-suggestions')).toBeInTheDocument()
    // Space 는 전처럼 단추를 누른다.
    const human = screen.getByTestId('member-search-filter-HUMAN')
    act(() => human.focus())
    await view.user.keyboard(' ')
    expect(human).toHaveAttribute('aria-pressed', 'true')
    expect(recipientChips()).toHaveLength(1)
  })

  // 칩 제거 단추에서 누르고 있던 Enter 는 초점이 입력칸으로 옮겨온 뒤 반복 입력으로 이어진다.
  test('입력칸에서 Enter 를 누른 채 있어도 한 사람만 추가된다 (WP-3709)', async () => {
    const view = openTwoCandidates()
    const input = await screen.findByTestId('new-message-recipient-input')
    await view.user.click(input)
    expect(await screen.findByTestId('member-search-row-3')).toBeInTheDocument()
    await view.user.keyboard('{Enter}')
    expect(recipientChips()).toHaveLength(1)
    expect(await screen.findByTestId('member-search-row-3')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter', repeat: true })
    expect(recipientChips()).toHaveLength(1)
    await view.user.keyboard('{Enter}')
    expect(recipientChips()).toHaveLength(2)
  })

  // 검색어를 지우려고 누르고 있던 Backspace 는 검색어가 빈 뒤에도 반복 입력으로 이어진다.
  test('Backspace 를 누른 채 있으면 고른 사람은 남고, 새로 누르면 마지막 사람이 빠진다 (WP-3709)', async () => {
    const view = openTwoCandidates()
    const input = await screen.findByTestId('new-message-recipient-input')
    await view.user.click(input)
    expect(await screen.findByTestId('member-search-row-3')).toBeInTheDocument()
    await view.user.keyboard('{Enter}')
    expect(recipientChips()).toHaveLength(1)
    await view.user.keyboard('x{Backspace}')
    expect(input).toHaveValue('')
    fireEvent.keyDown(input, { key: 'Backspace', repeat: true })
    expect(recipientChips()).toHaveLength(1)
    await view.user.keyboard('{Backspace}')
    expect(recipientChips()).toHaveLength(0)
  })

  // 본인 포함 8명 상한 — 7명을 고르면 후보 자리에 안내가 뜨고 더 추가되지 않는다. 입력은 살아 있어 Backspace 로 지우면 다시 고른다(#883).
  test('받는 사람은 7명까지 — 8번째는 안내만 뜨고 추가되지 않는다', async () => {
    const people = ['밥', '캐럴', '데이브', '이브', '프랭크', '그레이스', '하이디'].map((name, i) => ({ userId: i + 2, name, username: `u${i + 2}`, kind: 'HUMAN' as const }))
    const extra = { userId: 9, name: '아이반', username: 'ivan', kind: 'HUMAN' as const }
    const view = renderChat('/chat/new', { auth, handlers: [membersHandler([...people, extra])] })
    for (const p of people) {
      await search(view, p.name)
      await view.user.click(await screen.findByTestId(`member-search-row-${p.userId}`))
      expect(await screen.findByTestId(`recipient-chip-${p.userId}`)).toBeInTheDocument()
    }
    const input = await search(view, extra.name)
    expect(await screen.findByTestId('recipient-limit-notice')).toHaveTextContent('최대 7명까지 선택할 수 있습니다')
    expect(screen.queryByTestId(`member-search-row-${extra.userId}`)).not.toBeInTheDocument()
    await view.user.keyboard('{Enter}')
    const chips = () => within(screen.getByTestId('new-message-recipients')).queryAllByTestId(/^recipient-chip-/)
    expect(chips()).toHaveLength(7)
    expect(input).toBeEnabled()
    await view.user.clear(input)
    await view.user.keyboard('{Backspace}')
    await waitFor(() => expect(chips()).toHaveLength(6))
    expect(screen.queryByTestId('recipient-limit-notice')).not.toBeInTheDocument()
    expect(await screen.findByTestId(`member-search-row-${extra.userId}`)).toBeInTheDocument()
  })

  // WP-99: 새 메시지의 첨부는 고를 때 올리지 않는다(아직 DM 이 없어 channels/0 업로드가 403). 보내면 DM 생성 → 그 DM 으로 업로드 → 실제 fileId 로 전송.
  test('첨부만 보내면 DM 생성 → 업로드 → 전송 순서로 가고 channels/0 업로드는 없다', async () => {
    const DM_ID = 201
    const dm = createDm({ id: DM_ID, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '밥' })] })
    const steps: string[] = []
    const sends: unknown[] = []
    let created = false
    const view = renderChat('/chat/new', {
      auth,
      handlers: [
        membersHandler([{ userId: 2, name: '밥', username: 'bob', kind: 'HUMAN' }]),
        http.post(`${API}/messaging/channels/0/attachments`, () => {
          steps.push('zero')
          return HttpResponse.json({}, { status: 403 })
        }),
        http.get(`${API}/messaging/dms`, () => HttpResponse.json(created ? [dm] : [])),
        http.post(`${API}/messaging/dms`, async ({ request }) => {
          steps.push('dm')
          expect(await request.json()).toEqual({ userIds: [2] })
          created = true
          return HttpResponse.json(dm, { status: 201 })
        }),
        http.get(`${API}/messaging/channels/${DM_ID}`, () => HttpResponse.json(createChannel({ id: DM_ID, kind: 'DM', member: true }))),
        http.post(`${API}/messaging/channels/${DM_ID}/attachments`, () => {
          steps.push('upload')
          return HttpResponse.json([{ fileId: 77, originalName: 'report.txt', mimeType: 'text/plain', sizeBytes: 5 }])
        }),
        http.post(`${API}/messaging/channels/${DM_ID}/messages`, async ({ request }) => {
          steps.push('message')
          sends.push(await request.json())
          return HttpResponse.json(createMessage({ id: 11, channelId: DM_ID, authorId: 1, body: '' }), { status: 201 })
        }),
      ],
    })
    await search(view, '밥')
    await view.user.click(await screen.findByTestId('member-search-row-2'))
    await view.user.upload(await screen.findByTestId('composer-file-input'), new File(['hello'], 'report.txt', { type: 'text/plain' }))
    expect(await screen.findByTestId('composer-attachments')).toHaveTextContent('report.txt')
    expect(steps).toEqual([])
    await view.user.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(view.location()).toBe(`/chat/dms/${DM_ID}`))
    expect(steps).toEqual(['dm', 'upload', 'message'])
    expect(sends).toEqual([expect.objectContaining({ fileIds: [77] })])
  })

  // WP-1922: 전송 중(DM 생성 대기 중)에 붙인 첨부 칩은 실패 뒤 다시 보내기를 깨지 않고, 성공 시에는 함께 보내지 않은 개수를 안내한다.
  describe('전송 중 붙인 첨부(WP-1922)', () => {
    const NOTICE = '보내는 동안 붙인 첨부 1개는 함께 보내지 않았습니다. 대화에서 다시 붙여 주세요.'
    const DM_ID = 201
    const dm = createDm({ id: DM_ID, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '밥' })] })
    const fail500 = () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })

    /** 새 메시지 화면 — createDm 은 dmGate 로 늦추고(첫 호출만 dmFirst 가 응답을 정함), 업로드·전송 요청을 기록한다. 업로드 응답 id 는 100 부터. */
    function openNew(opts: { dmGate?: Promise<void>; dmFirst?: () => Response; messageFirst?: () => Response } = {}) {
      const uploads: string[][] = []
      const sends = recorder<{ fileIds?: number[] }>()
      let dmCalls = 0
      let messageCalls = 0
      let nextFileId = 100
      const view = renderChat('/chat/new', {
        auth,
        handlers: [
          membersHandler([{ userId: 2, name: '밥', username: 'bob', kind: 'HUMAN' }]),
          http.get(`${API}/messaging/dms`, () => HttpResponse.json([dm])),
          http.post(`${API}/messaging/dms`, async () => {
            await opts.dmGate
            return (dmCalls++ === 0 && opts.dmFirst?.()) || HttpResponse.json(dm, { status: 201 })
          }),
          http.get(`${API}/messaging/channels/${DM_ID}`, () => HttpResponse.json(createChannel({ id: DM_ID, kind: 'DM', member: true }))),
          http.post(`${API}/messaging/channels/${DM_ID}/attachments`, async ({ request }) => {
            const files = (await request.formData()).getAll('files') as File[]
            uploads.push(files.map((f) => f.name))
            return HttpResponse.json(files.map((f) => ({ fileId: nextFileId++, originalName: f.name, mimeType: 'text/plain', sizeBytes: f.size })))
          }),
          http.post(`${API}/messaging/channels/${DM_ID}/messages`, async ({ request }) => {
            sends.push((await request.json()) as { fileIds?: number[] })
            return (messageCalls++ === 0 && opts.messageFirst?.()) || HttpResponse.json(createMessage({ id: 11, channelId: DM_ID, authorId: 1, body: '' }), { status: 201 })
          }),
        ],
      })
      return { ...view, uploads, sends: sends.bodies }
    }

    /** 받는 사람(밥)을 고른다. */
    async function pickBob(view: ReturnType<typeof openNew>) {
      const input = await screen.findByTestId('new-message-recipient-input')
      await view.user.click(input)
      await view.user.paste('밥')
      await view.user.click(await screen.findByTestId('member-search-row-2'))
    }

    /** 첨부 하나를 붙이고 칩이 보일 때까지 기다린다. */
    async function attach(view: ReturnType<typeof openNew>, name: string) {
      await view.user.upload(await screen.findByTestId('composer-file-input'), new File([name], name, { type: 'text/plain' }))
      await waitFor(() => expect(screen.getByTestId('composer-attachments')).toHaveTextContent(name))
    }

    // 정리 반복은 DM 생성 직후 돌았으므로 B 는 DM 생성 전(전송 중)에 붙인다 — 지우면 다시 보낼 때 보관분이 없어 깨졌다.
    test('메시지 전송 실패 뒤 전송 중 붙인 첨부와 함께 다시 보내면 전송된다', async () => {
      const g = gate()
      const view = openNew({ dmGate: g.promise, messageFirst: fail500 })
      await pickBob(view)
      await attach(view, 'a.txt')
      await view.user.click(screen.getByTestId('message-composer-submit'))
      await attach(view, 'b.txt')
      g.release()
      await screen.findByText('서버 오류')
      expect(screen.getByTestId('composer-attachments')).toHaveTextContent('a.txt')
      expect(screen.getByTestId('composer-attachments')).toHaveTextContent('b.txt')
      await view.user.click(screen.getByTestId('message-composer-submit'))
      await waitFor(() => expect(view.location()).toBe(`/chat/dms/${DM_ID}`))
      // A 는 이미 올라가 있어 B 만 새로 올리고, 두 번째 전송에는 A·B 서버 id 가 모두 실린다.
      expect(view.uploads).toEqual([['a.txt'], ['b.txt']])
      expect(view.sends[1].fileIds).toEqual([100, 101])
    })

    test('DM 만들기 실패 뒤 전송 중 붙인 첨부와 함께 다시 보내면 전송된다', async () => {
      const g = gate()
      const view = openNew({ dmGate: g.promise, dmFirst: fail500 })
      await pickBob(view)
      await attach(view, 'a.txt')
      await view.user.click(screen.getByTestId('message-composer-submit'))
      await attach(view, 'b.txt')
      g.release()
      await screen.findByText('서버 오류')
      expect(screen.getByTestId('composer-attachments')).toHaveTextContent('a.txt')
      expect(screen.getByTestId('composer-attachments')).toHaveTextContent('b.txt')
      await view.user.click(screen.getByTestId('message-composer-submit'))
      await waitFor(() => expect(view.location()).toBe(`/chat/dms/${DM_ID}`))
      expect(view.uploads).toEqual([['a.txt', 'b.txt']])
      expect(view.sends[0].fileIds).toEqual([100, 101])
    })

    test('성공 시 전송 중 붙인 첨부 수를 안내하고 그 첨부는 보내지 않는다', async () => {
      const g = gate()
      const view = openNew({ dmGate: g.promise })
      await pickBob(view)
      await attach(view, 'a.txt')
      await view.user.click(screen.getByTestId('message-composer-submit'))
      await attach(view, 'b.txt')
      g.release()
      await waitFor(() => expect(view.location()).toBe(`/chat/dms/${DM_ID}`))
      expect(await screen.findByText(NOTICE)).toBeInTheDocument()
      expect(view.sends[0].fileIds).toEqual([100])
    })

    test('전송 중 붙인 첨부가 없으면 안내하지 않는다', async () => {
      const view = openNew()
      await pickBob(view)
      await attach(view, 'a.txt')
      await view.user.click(screen.getByTestId('message-composer-submit'))
      await waitFor(() => expect(view.location()).toBe(`/chat/dms/${DM_ID}`))
      expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
    })
  })
})

describe('나에게(self-DM)', () => {
  // 사이드바 「테스트 사용자 (나)」 → /chat/dms/self 가 POST {userIds:[나]} 로 찾거나 만들고 그 DM 으로 간다.
  test('셀프 DM 링크를 누르면 POST {userIds:[1]} 후 그 DM 으로 가고 제목은 「이름 (나)」', async () => {
    const SELF_DM_ID = 300
    const selfDm = createDm({ id: SELF_DM_ID, participants: [createDmParticipant({ userId: 1, name: MY_NAME })] })
    const posts: unknown[] = []
    let created = false
    const view = renderChat('/chat', {
      auth,
      handlers: [
        http.get(`${API}/messaging/dms`, () => HttpResponse.json(created ? [selfDm] : [])),
        http.post(`${API}/messaging/dms`, async ({ request }) => {
          posts.push(await request.json())
          created = true
          return HttpResponse.json(selfDm, { status: 201 })
        }),
        http.get(`${API}/messaging/channels/${SELF_DM_ID}`, () => HttpResponse.json(createChannel({ id: SELF_DM_ID, kind: 'DM', member: true }))),
      ],
    })
    const selfLink = await screen.findByTestId('dm-self-link')
    expect(selfLink).toHaveTextContent(`${MY_NAME} (나)`)
    await view.user.click(selfLink)
    await waitFor(() => expect(view.location()).toBe(`/chat/dms/${SELF_DM_ID}`))
    expect(posts).toEqual([{ userIds: [1] }])
    expect(await screen.findByTestId('dm-title')).toHaveTextContent(`${MY_NAME} (나)`)
  })
})

// WP-1083: DM 스레드 — 스레드 인박스의 DM 스레드는 DM 화면에서 열리고, 채널 주소로 들어온 DM 은 DM 화면으로 넘긴다.
describe('DM 스레드', () => {
  const dm = createDm({ id: 5, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '김사원' })] })
  const root = createMessage({ id: 4, channelId: 5, authorId: 1, body: 'DM 루트', replyCount: 1, unreadReplyCount: 1, followed: true })
  const reply = createMessage({ id: 6, channelId: 5, authorId: 2, authorName: '김사원', body: 'DM 답글', parentMessageId: 4 })
  /** 스레드 답글 목록·스레드 읽음 — ThreadPanel 이 부른다. */
  const threadHandlers = [
    http.get(`${API}/messaging/messages/4/replies`, () => HttpResponse.json({ items: [reply], nextCursor: null, hasMore: false })),
    http.post(`${API}/messaging/messages/4/thread/read`, () => new HttpResponse(null, { status: 204 })),
    http.get(`${API}/messaging/channels/5`, () => HttpResponse.json(createChannel({ id: 5, kind: 'DM', name: null as unknown as string, member: true }))),
  ]

  test('인박스의 DM 스레드 카드는 # 대신 상대 이름을 보이고, 누르면 DM 화면에서 스레드가 열린다', async () => {
    const { user, location } = renderChat('/chat/threads/inbox', {
      auth,
      dms: [dm],
      channels: [],
      messages: { 5: [root] },
      handlers: [
        http.get(`${API}/messaging/threads/inbox`, () =>
          HttpResponse.json({
            items: [createThreadInboxItem({ rootMessage: root, channelName: null, channelKind: 'DM' })],
            nextCursor: null,
            hasMore: false,
          }),
        ),
        ...threadHandlers,
      ],
    })
    const label = await screen.findByTestId('thread-inbox-card-label-4')
    await waitFor(() => expect(label).toHaveTextContent('김사원'))
    expect(label.textContent).not.toContain('#')
    await user.click(screen.getByTestId('thread-inbox-card-4'))
    await waitFor(() => expect(location()).toBe('/chat/dms/5?thread=4'))
    const panel = await screen.findByTestId('thread-panel')
    expect(await within(panel).findByText('DM 답글')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-not-found')).not.toBeInTheDocument()
  })

  test('DM 화면의 「답글 N개」를 누르면 그 자리에서 스레드 칸이 열린다', async () => {
    const { user, location } = openDm(dm, [root], threadHandlers)
    await user.click(await screen.findByText('답글 1개'))
    await waitFor(() => expect(location()).toBe('/chat/dms/5?thread=4'))
    expect(await within(await screen.findByTestId('thread-panel')).findByText('DM 답글')).toBeInTheDocument()
  })

  test('받는 사람이 모두 정지된 DM 은 스레드 칸에서도 답글 대신 보낼 수 없다는 안내가 보인다', async () => {
    const stopped = createDm({ id: 5, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '김사원', active: false })] })
    const { user } = openDm(stopped, [root], threadHandlers)
    await user.click(await screen.findByText('답글 1개'))
    const panel = await screen.findByTestId('thread-panel')
    expect(await within(panel).findByTestId('composer-blocked-notice')).toHaveTextContent('비활성화된 구성원이라 메시지를 보낼 수 없습니다')
    expect(within(panel).queryByTestId('message-composer-input')).not.toBeInTheDocument()
  })

  test('DM 을 채널 주소(/chat/channels/5?thread=4)로 열면 깨지지 않고 같은 스레드를 연 DM 화면으로 넘어간다', async () => {
    const { location } = renderChat('/chat/channels/5?thread=4', { auth, dms: [dm], channels: [], messages: { 5: [root] }, handlers: threadHandlers })
    await waitFor(() => expect(location()).toBe('/chat/dms/5?thread=4'))
    expect(await screen.findByTestId('dm-title')).toHaveTextContent('김사원')
    expect(await within(await screen.findByTestId('thread-panel')).findByText('DM 답글')).toBeInTheDocument()
    expect(screen.queryByTestId('rename-channel-modal')).not.toBeInTheDocument()
  })
})

describe('메시지 목록 조회 실패(WP-3052)', () => {
  const DM_ID = 940
  const dm = () => createDm({ id: DM_ID, participants: [createDmParticipant({ userId: 1, name: MY_NAME }), createDmParticipant({ userId: 2, name: '홍길동' })] })
  const messagesPath = `${API}/messaging/channels/${DM_ID}/messages`
  // 빈 DM 의 시작 안내(dmEmptyDescription) — 실패 안내가 떠 있는 동안에는 없어야 한다.
  const START_NOTICE = /홍길동 님과의 메시지 시작입니다/

  // 메시지 목록이 데이터 없이 실패하면 빈 영역이 아니라 실패 안내 + 다시 시도다(「메시지 시작」으로 오인하지 않게).
  test.each([
    ['500', () => HttpResponse.json({}, { status: 500 })],
    ['연결 끊김', () => HttpResponse.error()],
  ])('메시지 목록이 %s 이면 실패 안내와 다시 시도를 보인다', async (_name, reply) => {
    openDm(dm(), [], [http.get(messagesPath, reply)])
    const error = await screen.findByTestId('dm-messages-load-error')
    expect(error).toHaveTextContent('메시지를 불러오지 못했습니다')
    expect(screen.getByTestId('dm-messages-load-error-retry')).toBeInTheDocument()
    expect(screen.queryByText(START_NOTICE)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '첫 메시지 보내기' })).not.toBeInTheDocument()
  })

  // 상세(/channels/{id})가 아직 pending 이어도(entryPending) 메시지 실패 안내가 먼저 보여야 한다 — 분기 순서 회귀를 막는다.
  test('상세 조회가 아직 끝나지 않았어도 메시지 목록이 실패하면 실패 안내를 보인다', async () => {
    const detailGate = gate()
    const target = dm()
    renderChat(`/chat/dms/${DM_ID}`, {
      auth,
      dms: [target],
      channels: [],
      handlers: [
        http.get(`${API}/messaging/channels/${DM_ID}`, async () => {
          await detailGate.promise
          return HttpResponse.json(createChannel({ id: DM_ID, kind: 'DM', member: true }))
        }),
        http.get(messagesPath, () => HttpResponse.json({}, { status: 500 })),
      ],
    })
    try {
      expect(await screen.findByTestId('dm-messages-load-error')).toHaveTextContent('메시지를 불러오지 못했습니다')
      expect(screen.queryByText(START_NOTICE)).not.toBeInTheDocument()
    } finally {
      detailGate.release()
    }
  })

  test('다시 시도가 성공하면 시작 안내가 보인다', async () => {
    let calls = 0
    const second = gate()
    const handler = http.get(messagesPath, async () => {
      calls += 1
      if (calls === 1) return HttpResponse.json({}, { status: 500 })
      await second.promise
      return HttpResponse.json({ items: [], nextCursor: null, hasMore: false })
    })
    const { user } = openDm(dm(), [], [handler])
    try {
      // 다시 부르는 중(pending)에도 안내·초점이 남는다
      await clickRetryAndExpectErrorKept(user, 'dm-messages-load-error', () => calls)
    } finally {
      second.release()
    }
    expect(await screen.findByText(START_NOTICE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '첫 메시지 보내기' })).toBeInTheDocument()
    expect(screen.queryByTestId('dm-messages-load-error')).not.toBeInTheDocument()
  })

  test('다시 시도도 실패하면 안내가 남는다', async () => {
    let calls = 0
    const second = gate()
    const handler = http.get(messagesPath, async () => {
      calls += 1
      // 둘째 응답을 붙잡아 다시 부르는 중의 안내 유지를 본 뒤 풀면 또 500 이다.
      if (calls === 2) await second.promise
      return HttpResponse.json({}, { status: 500 })
    })
    const { user } = openDm(dm(), [], [handler])
    try {
      await clickRetryAndExpectErrorKept(user, 'dm-messages-load-error', () => calls)
    } finally {
      second.release()
    }
    await waitFor(() => expect(screen.getByTestId('dm-messages-load-error-retry')).not.toHaveAttribute('aria-busy'))
    expect(screen.getByTestId('dm-messages-load-error')).toHaveTextContent('메시지를 불러오지 못했습니다')
    expect(screen.queryByText(START_NOTICE)).not.toBeInTheDocument()
  })

  // 실패한 채로 보내도 낙관 행이 빈 캐시를 채우지 않는다 — 안내가 사라지고 보낸 메시지 하나만 남으면 대화가 빈 것처럼 보인다.
  test('실패한 채로 메시지를 보내도 목록이 계속 실패하면 안내가 남는다', async () => {
    const saved = createMessage({ id: 9941, channelId: DM_ID, authorId: 1, body: '안녕' })
    const posts: unknown[] = []
    let gets = 0
    const { user } = openDm(dm(), [], [
      http.get(messagesPath, () => {
        gets += 1
        return HttpResponse.json({}, { status: 500 })
      }),
      http.post(messagesPath, async ({ request }) => {
        posts.push(await request.json())
        return HttpResponse.json(saved, { status: 201 })
      }),
    ])
    await screen.findByTestId('dm-messages-load-error')
    await user.type(await screen.findByTestId('message-composer-input'), '안녕')
    await user.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(posts).toHaveLength(1))
    // 목록에 낙관 행이 없어 보낸 흔적이 없다 — 전송 성공을 토스트로 알린다(WP-3052 리뷰 후속).
    expect(await screen.findByText('메시지를 보냈습니다 — 목록을 다시 불러오면 대화에 보입니다')).toBeInTheDocument()
    // 전송이 끝나면 목록을 다시 받는다(복구 재조회) — 또 실패해도 안내가 남는다.
    await waitFor(() => expect(gets).toBe(2))
    await waitFor(() => expect(screen.getByTestId('dm-messages-load-error-retry')).not.toHaveAttribute('aria-busy'))
    expect(screen.getByTestId('dm-messages-load-error')).toHaveTextContent('메시지를 불러오지 못했습니다')
    expect(screen.queryByTestId('message-body-9941')).not.toBeInTheDocument()
  })
})
