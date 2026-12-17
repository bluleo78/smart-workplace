// 대화 사이드바(채널·DM 목록)·채널 만들기/탐색·첫 화면·스레드 인박스 빈 상태 — 화면 테스트(WP-966, WP-995).
// 채널 만들기 payload·409 인라인 에러·탐색 후 참여 반영·자물쇠·DM 아바타/에이전트 배지·표준 LNB 제목·전환 클래스·첫 화면 CTA·
// 인박스 빈 상태는 브라우저 없이 판정되므로 e2e/pages/chat/{chat-channel-crud,chat,chat-dm,chat-members,messaging-phase-c,
// messaging-threads-inbox}.spec.ts 에서 옮겼다. 선택 행의 실제 배경색·배지 잘림·정렬(@layout)은 그 spec 들에 남는다.
// 채팅 라우트만 renderScreen 으로 띄운다(testkit-b5) — 사이드바에서 채널을 만들면 그 채널 화면으로 가는지까지 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { API, renderChat } from '@/test/kits/chat/testkit-b5'
import { testAuthValue } from '@/test/renderWithProviders'

import { createChannel, createDm, createDmParticipant } from '../../../e2e/factories/messaging.factory'

const auth = { user: { ...testAuthValue.user!, name: '테스트 사용자' } }

describe('채널 만들기', () => {
  /** /chat 에서 만들기 대화상자를 열고 이름을 넣는다. */
  async function openCreate(handlers: ReturnType<typeof http.post>[]) {
    const view = renderChat('/chat', { auth, handlers })
    await view.user.click(await screen.findByTestId('channel-create-btn'))
    await view.user.click(await screen.findByTestId('create-channel-name'))
    return view
  }

  // WP-816·WP-814: 채널을 고르기 전 첫 화면에도 숨은 h1 「대화」, 탭 제목은 화면 이름. 공개 채널을 만들면 새 채널로 가고 탭 제목이 채널 이름이 된다.
  test('공개 채널을 만들면 {name, PUBLIC} 을 보내고 새 채널로 간다', async () => {
    const created = createChannel({ id: 7, name: '신규채널', visibility: 'PUBLIC', role: 'OWNER' })
    const bodies: unknown[] = []
    const view = await openCreate([
      http.post(`${API}/messaging/channels`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json(created, { status: 201 })
      }),
      http.get(`${API}/messaging/channels/7`, () => HttpResponse.json(created)),
    ])
    expect(screen.getByRole('heading', { level: 1, name: '대화', hidden: true })).toBeInTheDocument()
    expect(document.title).toBe('대화 · Gen:iA Works')
    await view.user.paste('신규채널')
    await view.user.click(screen.getByTestId('create-channel-submit'))
    await waitFor(() => expect(view.location()).toBe('/chat/channels/7'))
    expect(bodies).toEqual([{ name: '신규채널', visibility: 'PUBLIC' }])
    await waitFor(() => expect(document.title).toBe('# 신규채널 · 대화 · Gen:iA Works'))
  })

  test('비공개를 고르면 visibility=PRIVATE 로 보낸다', async () => {
    const created = createChannel({ id: 8, name: '비밀', visibility: 'PRIVATE', role: 'OWNER' })
    const bodies: unknown[] = []
    const view = await openCreate([
      http.post(`${API}/messaging/channels`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json(created, { status: 201 })
      }),
      http.get(`${API}/messaging/channels/8`, () => HttpResponse.json(created)),
    ])
    await view.user.paste('비밀')
    await view.user.click(screen.getByTestId('create-channel-visibility-private'))
    await view.user.click(screen.getByTestId('create-channel-submit'))
    await waitFor(() => expect(view.location()).toBe('/chat/channels/8'))
    expect(bodies).toEqual([{ name: '비밀', visibility: 'PRIVATE' }])
  })

  // #688: 이름 중복 409 는 대화상자를 유지한 채 인라인 에러, 이름을 고치면 에러가 사라진다.
  test('이름이 중복(409)이면 인라인 에러, 대화상자 유지, 고치면 에러가 사라진다', async () => {
    const view = await openCreate([
      http.post(`${API}/messaging/channels`, () => HttpResponse.json({ message: '이미 존재하는 채널 이름입니다: 중복채널' }, { status: 409 })),
    ])
    await view.user.paste('중복채널')
    await view.user.click(screen.getByTestId('create-channel-submit'))
    expect(await screen.findByTestId('create-channel-name-error')).toHaveTextContent('이미 존재하는 채널 이름입니다: 중복채널')
    expect(screen.getByTestId('create-channel-modal')).toBeInTheDocument()
    expect(view.location()).toBe('/chat')
    await view.user.type(screen.getByTestId('create-channel-name'), '2')
    expect(screen.queryByTestId('create-channel-name-error')).not.toBeInTheDocument()
  })
})

describe('채널 탐색·목록', () => {
  // 탐색에서 참여하면 내 채널 목록을 다시 불러 사이드바에 나타난다.
  test('탐색 → 참여하면 사이드바에 그 채널이 나타난다', async () => {
    let joined = false
    const target = createChannel({ id: 30, name: '공개방', visibility: 'PUBLIC', member: false, role: null })
    const view = renderChat('/chat', {
      auth,
      handlers: [
        http.get(`${API}/messaging/channels`, () => HttpResponse.json(joined ? [{ ...target, member: true, role: 'MEMBER' }] : [])),
        http.get(`${API}/messaging/channels/discover`, () => HttpResponse.json([target])),
        http.post(`${API}/messaging/channels/30/join`, () => {
          joined = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await view.user.click(await screen.findByTestId('channel-browse-btn'))
    expect(await screen.findByTestId('channel-browser')).toBeInTheDocument()
    await view.user.click(await screen.findByTestId('channel-browser-join-30'))
    expect(await screen.findByTestId('channel-link-30')).toBeInTheDocument()
  })

  // 리뷰 후속(WP-2453): 참여에 성공하면 탐색 목록을 다시 받기 전에도 그 줄이 「참여 중」이 되어 「참여」를 다시 누를 수 없다.
  test('탐색에서 참여하면 목록을 다시 받기 전에도 그 줄이 「참여 중」이 되고 참여 단추가 사라진다', async () => {
    let joins = 0
    const target = createChannel({ id: 31, name: '공개방2', visibility: 'PUBLIC', member: false, role: null })
    const view = renderChat('/chat', {
      auth,
      handlers: [
        http.get(`${API}/messaging/channels`, () => HttpResponse.json([])),
        // 참여 뒤 탐색 목록 다시 받기를 붙잡아 둔다 — 그동안 보이는 것은 화면의 로컬 표시뿐이다.
        http.get(`${API}/messaging/channels/discover`, async () => {
          if (joins > 0) await new Promise((r) => setTimeout(r, 4000))
          return HttpResponse.json([target])
        }),
        http.post(`${API}/messaging/channels/31/join`, () => {
          joins += 1
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await view.user.click(await screen.findByTestId('channel-browse-btn'))
    await view.user.click(await screen.findByTestId('channel-browser-join-31'))
    const row = screen.getByTestId('channel-browser-row-31')
    expect(await within(row).findByText('참여 중', {}, { timeout: 1500 })).toBeInTheDocument()
    expect(within(row).queryByTestId('channel-browser-join-31')).toBeNull()
    expect(joins).toBe(1)
  })

  // 비공개 채널(초대받아 들어온 채널 포함)은 자물쇠로 표시한다.
  test('비공개 채널은 사이드바에 자물쇠로 표시', async () => {
    renderChat('/chat', { auth, channels: [createChannel({ id: 9, name: '비공개방', visibility: 'PRIVATE', member: true })] })
    expect(await screen.findByTestId('channel-lock-9')).toBeInTheDocument()
    expect(screen.getByTestId('channel-link-9')).toHaveTextContent('비공개방')
  })

  // WP-2581 리뷰 후속: # 아이콘 옆 공개 채널 이름은 앞 # 을 떼 「##공지」 처럼 읽히지 않게 — 자물쇠 옆 비공개 이름은 그대로.
  test('# 으로 시작하는 공개 채널 이름은 # 을 떼고, 비공개 채널 이름은 그대로 보인다', async () => {
    renderChat('/chat', {
      auth,
      channels: [
        createChannel({ id: 11, name: '#공지', visibility: 'PUBLIC', member: true }),
        createChannel({ id: 12, name: '#비밀', visibility: 'PRIVATE', member: true }),
      ],
    })
    const pub = await screen.findByTestId('channel-link-11')
    expect(within(pub).getByText('공지', { exact: true })).toBeInTheDocument()
    expect(pub).not.toHaveTextContent('#공지')
    expect(screen.getByTestId('channel-link-12')).toHaveTextContent('#비밀')
  })

  // #98: 표준 LNB — 레일과 같은 「대화」 제목 헤더. #297: 채널·셀프 DM 링크는 hover 전환(transition-colors). WP-135: 미리보기 행은 모바일 전용.
  test('표준 「대화」 제목 헤더, 링크 전환 클래스, 데스크톱엔 미리보기 행이 없다', async () => {
    renderChat('/chat', { auth, channels: [createChannel({ id: 1, member: true })] })
    const sidebar = await screen.findByTestId('channel-sidebar')
    expect(within(sidebar).getByText('대화', { exact: true })).toBeInTheDocument()
    expect(await screen.findByTestId('channel-link-1')).toHaveClass('transition-colors')
    expect(screen.queryByTestId('conv-preview-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('dm-self-link')).toHaveClass('transition-colors')
  })

  // 첫 화면(채널·DM 미선택)의 「새 메시지」 CTA 는 /chat/new 링크.
  test('첫 화면의 「새 메시지」 CTA 는 /chat/new 로 간다', async () => {
    renderChat('/chat', { auth })
    expect(await screen.findByTestId('channel-empty-new-message')).toHaveAttribute('href', '/chat/new')
  })
})

describe('DM 목록', () => {
  // #298: DM 마다 상대를 알아볼 아바타 — 셀프는 본인 이니셜, 1:1 은 상대, AI 는 상대 아바타 + 에이전트 배지. 같은 말풍선 아이콘은 없다.
  test('DM 항목은 상대 아바타로 구분되고 AI DM 엔 에이전트 배지', async () => {
    const me = createDmParticipant({ userId: 1, name: '테스트 사용자' })
    renderChat('/chat', {
      auth,
      dms: [
        createDm({ id: 2, participants: [me, createDmParticipant({ userId: 2, name: '밥' })] }),
        createDm({ id: 3, participants: [me, createDmParticipant({ userId: 10, name: 'My AI', kind: 'AGENT' })] }),
        createDm({ id: 4, participants: [me, createDmParticipant({ userId: 2, name: '밥' }), createDmParticipant({ userId: 3, name: '캐럴' })] }),
      ],
    })
    expect(within(await screen.findByTestId('dm-self-link')).getByTestId('user-avatar-1')).toHaveTextContent('테')
    expect(within(await screen.findByTestId('dm-link-2')).getByTestId('user-avatar-2')).toHaveTextContent('밥')
    const ai = screen.getByTestId('dm-link-3')
    expect(within(ai).getByTestId('user-avatar-10')).toBeInTheDocument()
    expect(within(ai).getByTestId('agent-badge')).toBeInTheDocument()
    expect(screen.getByTestId('dm-list').querySelector('svg.lucide-message-square')).toBeNull()
  })

  // WP-1466: 그룹 DM 은 첫 상대 한 명이 아니라 앞의 두 명을 반씩 나눈 동그라미 — 같은 상대와의 1:1 방과 다르게 보인다.
  test('그룹 DM 은 앞의 두 상대로 나눈 아바타, 1:1 은 한 사람 아바타', async () => {
    const me = createDmParticipant({ userId: 1, name: '테스트 사용자' })
    renderChat('/chat', {
      auth,
      dms: [
        createDm({ id: 2, participants: [me, createDmParticipant({ userId: 2, name: '밥' })] }),
        createDm({
          id: 4,
          participants: [
            me,
            createDmParticipant({ userId: 2, name: '밥' }),
            createDmParticipant({ userId: 3, name: '캐럴' }),
            createDmParticipant({ userId: 5, name: '데이브' }),
          ],
        }),
      ],
    })
    const one = await screen.findByTestId('dm-link-2')
    expect(within(one).queryByTestId('group-avatar')).toBeNull()
    expect(within(one).getByTestId('user-avatar-2')).toHaveTextContent('밥')

    const group = within(screen.getByTestId('dm-link-4')).getByTestId('group-avatar')
    const halves = within(group).getAllByTestId(/^group-avatar-part-/)
    expect(halves.map((h) => h.getAttribute('data-testid'))).toEqual(['group-avatar-part-2', 'group-avatar-part-3'])
    expect(halves.map((h) => h.textContent)).toEqual(['밥', '캐'])
    expect(within(screen.getByTestId('dm-link-4')).queryByTestId('user-avatar-2')).toBeNull()
  })
})

describe('스레드 인박스', () => {
  // 미읽음 스레드가 없으면 빈 상태, 사이드바 스레드 배지도 없다.
  test('미읽음 스레드가 없으면 빈 상태가 보이고 배지가 없다', async () => {
    renderChat('/chat/threads/inbox', {
      auth,
      channels: [createChannel({ id: 901, name: '빈채널' })],
      handlers: [http.get(`${API}/messaging/threads/inbox`, () => HttpResponse.json({ items: [], nextCursor: null, hasMore: false }))],
    })
    expect(await screen.findByTestId('threads-inbox-page')).toBeInTheDocument()
    expect(await screen.findByText('새 스레드 답글이 없습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-threads-badge')).not.toBeInTheDocument()
  })
})

// WP-1774: 랜드마크(aside·nav)에 고유한 한글 이름을 붙이고, 채널이 없을 때 빈 nav 를 내지 않는다.
describe('랜드마크 이름(WP-1774)', () => {
  test('채널 0건이면 채널 목록 navigation 이 없고, 대화 사이드바·메시지 목록은 이름이 있다', async () => {
    renderChat('/chat', { auth, handlers: [http.get(`${API}/messaging/channels`, () => HttpResponse.json([]))] })
    expect(await screen.findByRole('complementary', { name: '대화 사이드바' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '메시지 목록' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '채널 목록' })).toBeNull()
  })

  test('채널이 있으면 「채널 목록」 navigation 안에 채널 링크가 있다', async () => {
    const ch = createChannel({ id: 41, name: '일반', visibility: 'PUBLIC', role: 'MEMBER' })
    renderChat('/chat', { auth, handlers: [http.get(`${API}/messaging/channels`, () => HttpResponse.json([ch]))] })
    const nav = await screen.findByRole('navigation', { name: '채널 목록' })
    expect(within(nav).getByTestId('channel-link-41')).toBeInTheDocument()
  })

  test('채널 조회 실패 시 채널 목록 navigation 없이 오류 안내만', async () => {
    renderChat('/chat', {
      auth,
      handlers: [http.get(`${API}/messaging/channels`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))],
    })
    expect(await screen.findByTestId('channel-list-error')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '채널 목록' })).toBeNull()
  })
})

// WP-2851: 채널·메시지 섹션 헤더 단추(채널 탐색·만들기·새 메시지)는 주 동작이라 최소 32px(icon-sm) 여야 한다.
describe('채널·메시지 섹션 헤더 단추 크기(WP-2851)', () => {
  test('채널 탐색·만들기·새 메시지 단추는 icon-sm(32px) 이고 24px 덮어쓰기가 없다', async () => {
    renderChat('/chat', { auth })
    for (const id of ['channel-browse-btn', 'channel-create-btn', 'dm-new-btn']) {
      const btn = await screen.findByTestId(id)
      expect(btn).toHaveAttribute('data-size', 'icon-sm')
      expect(btn).not.toHaveClass('h-6')
      expect(btn).not.toHaveClass('w-6')
    }
  })
})
