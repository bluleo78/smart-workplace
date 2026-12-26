// 채널 화면(헤더·설정·멤버 패널·파일 드로워·제안 카드·빈 상태·입력창 첨부) — 화면 테스트(WP-966, WP-995).
// 권한별 설정 노출·보관 채널 읽기 전용·이름 변경/삭제 payload 와 409·404·멤버 초대/역할/제거/나가기·드로워 폴더 주소·
// 제안 카드 승인/거부 payload·일정 제안 KST 표시와 범위 검사·빈 상태 문구·업로드 중 전송 차단·25MB 거름은 브라우저 없이 판정되므로
// e2e/pages/chat/{chat-channel-crud,chat-members,channel-drive-space,channel-proposal,channel-calendar-proposal,
// messaging-phase-c,messaging-composer-upload,messaging-phase6}.spec.ts 에서 옮겼다.
// 그 spec 들에는 긴 이름 잘림·칸 배치(@layout)와 에디터에 글자를 치는 흐름(@input)만 남는다. 채널 화면 배선(@wiring)은 chat.spec.ts.
// 채팅 라우트만 renderScreen 으로 띄운다(testkit-b5) — 다른 화면(드라이브)으로의 이동은 도착 주소만 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { HelpTrigger } from '@/components/help/HelpTrigger'
import { RightDock } from '@/components/layout/RightDock'
import { closeSearchPalette } from '@/components/search/searchPaletteStore'
import { SearchTrigger } from '@/components/search/SearchTrigger'
import { messagingKeys } from '@/hooks/queries/messagingKeys'
import { channelMessageDraftKey, writeCommentDrafts } from '@/lib/issueCommentDraft'
import { DrivePage } from '@/pages/drive/DrivePage'
import { goBack, settleHistory } from '@/test/history'
import { API, chatEvents, renderChat } from '@/test/kits/chat/testkit-b5'
import { fileSideHandlers } from '@/test/kits/drive/testkit-b6'
import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type { ChannelResponse, MessageProposal, MessageResponse } from '@/types/messaging'

import { createFile } from '../../../e2e/factories/drive.factory'
import { createChannel, createChannelMember, createMessage, createReaction } from '../../../e2e/factories/messaging.factory'

/** 채널 하나를 연다 — 목록·상세가 같은 채널, 메시지는 messages. */
function openChannel(channel: ChannelResponse, opts: Omit<NonNullable<Parameters<typeof renderChat>[1]>, 'channels'> = {}) {
  return renderChat(`/chat/channels/${channel.id}`, { ...opts, channels: [channel] })
}

/** 요청 본문을 모으는 쓰기 핸들러. */
function capture<T = unknown>(method: 'post' | 'patch' | 'delete', path: string, reply: () => Response = () => new HttpResponse(null, { status: 204 })) {
  const bodies: T[] = []
  const handler = http[method](`${API}${path}`, async ({ request }) => {
    const text = await request.text()
    bodies.push((text ? JSON.parse(text) : null) as T)
    return reply()
  })
  return { bodies, handler }
}

describe('채널 입력창', () => {
  // WP-3687: 보내지 않은 글은 채널마다 남아 다시 열면 입력칸에 그대로 있다.
  test('저장해 둔 초안이 그 채널의 입력칸에 보인다', async () => {
    writeCommentDrafts(channelMessageDraftKey({ userId: 1, tenantId: 1 }, 60), [{ text: '쓰다 만 채널 글', mentions: [] }])
    openChannel(createChannel({ id: 60, name: '초안방', role: 'MEMBER', member: true }))
    expect(await screen.findByTestId('message-composer-input')).toHaveTextContent('쓰다 만 채널 글')
  })
})

describe('채널 헤더·설정', () => {
  // WP-2464: 데스크톱 멤버 수 단추도 모바일처럼 「멤버 N명」 으로 읽히고 같은 툴팁이 뜬다.
  test('데스크톱 멤버 수 단추의 접근 이름과 툴팁이 「멤버 N명」이다', async () => {
    openChannel(createChannel({ id: 46, name: '멤버수방', role: 'MEMBER', member: true, memberCount: 3 }))
    const header = await screen.findByTestId('channel-header')
    const btn = within(header).getByRole('button', { name: '멤버 3명' })
    expect(btn).toHaveAttribute('data-testid', 'channel-members-btn')
    expect(btn).toHaveAttribute('title', '멤버 3명')
  })

  // WP-814: 채널을 열면 탭 제목이 「# 채널 · 대화」, 채널명은 h1(refs #121), 헤더는 h-14.
  test('채널 이름이 h1·탭 제목으로 보이고 OWNER 설정에 이름 변경이 있다', async () => {
    const { user } = openChannel(createChannel({ id: 45, name: '헤더테스트', role: 'OWNER', member: true }))
    const header = await screen.findByTestId('channel-header')
    expect(within(header).getByRole('heading', { level: 1, name: '헤더테스트' })).toBeInTheDocument()
    expect(header).toHaveClass('h-14')
    await waitFor(() => expect(document.title).toBe('# 헤더테스트 · 대화 · Gen:iA Works'))
    await user.click(screen.getByTestId('channel-settings-btn'))
    expect(await screen.findByTestId('channel-rename-action')).toBeInTheDocument()
  })

  // 채널 관리 권한이 없는 MEMBER 에게는 설정 드롭다운이 없다.
  test('MEMBER 에게는 설정 버튼이 없다', async () => {
    openChannel(createChannel({ id: 42, name: '일반방', role: 'MEMBER', member: true }))
    expect(await screen.findByTestId('channel-header')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-settings-btn')).not.toBeInTheDocument()
  })

  // WP-2463: 파일·설정 단추는 같은 Button size="sm" — 실제 높이는 jsdom 이 못 재므로 E2E(@layout)가 잰다.
  test('채널 헤더 — 파일·설정 단추는 같은 Button size="sm" 이다 (WP-2463)', async () => {
    openChannel(createChannel({ id: 48, name: '헤더채널', role: 'OWNER', member: true }))
    const files = await screen.findByTestId('channel-files-button')
    const settings = screen.getByTestId('channel-settings-btn')
    expect(files).toHaveTextContent('파일')
    // 설정은 DropdownMenuTrigger asChild 가 data-slot 을 덮어써 data-slot 은 파일 단추만 본다.
    expect(files).toHaveAttribute('data-slot', 'button')
    expect(files).toHaveAttribute('data-size', 'sm')
    expect(settings).toHaveAttribute('data-size', 'sm')
  })

  // 설정 단추가 없는 MEMBER 에게도 파일 단추는 같은 크기(Button size="sm")다.
  test('멤버 — 설정 단추가 없어도 파일 단추는 size="sm" 이다', async () => {
    openChannel(createChannel({ id: 49, name: '멤버채널', role: 'MEMBER', member: true }))
    const files = await screen.findByTestId('channel-files-button')
    expect(screen.queryByTestId('channel-settings-btn')).not.toBeInTheDocument()
    expect(files).toHaveAttribute('data-size', 'sm')
  })

  // WP-1132: 메뉴는 서버 권한과 같다 — 채널 ADMIN 은 이름 변경만(보관·보관 해제는 OWNER·시스템 ADMIN 만 서버가 받는다).
  test('채널 ADMIN 설정에는 이름 변경만 있고 보관은 없다', async () => {
    const { user } = openChannel(createChannel({ id: 49, name: '관리방', role: 'ADMIN', member: true }))
    await user.click(await screen.findByTestId('channel-settings-btn'))
    expect(await screen.findByTestId('channel-rename-action')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-archive-action')).not.toBeInTheDocument()
    expect(screen.queryByTestId('channel-delete-action')).not.toBeInTheDocument()
  })

  // 보관된 채널의 ADMIN 은 이름 변경도 보관 해제도 할 수 없다 — 빈 드롭다운 대신 설정 버튼을 두지 않는다.
  test('보관된 채널의 채널 ADMIN 에게는 설정 버튼이 없다', async () => {
    openChannel(createChannel({ id: 50, name: '보관관리방', archived: true, role: 'ADMIN', member: true }))
    expect(await screen.findByTestId('channel-header')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-settings-btn')).not.toBeInTheDocument()
  })

  // 시스템 ADMIN 은 채널 역할과 무관하게 보관·삭제를 할 수 있다(requireOwner 의 시스템 ADMIN 오버라이드).
  test('시스템 ADMIN 은 채널 MEMBER 여도 보관과 삭제가 보인다', async () => {
    const { user } = openChannel(createChannel({ id: 51, name: '전체방', role: 'MEMBER', member: true }), {
      auth: { isAdmin: true },
    })
    await user.click(await screen.findByTestId('channel-settings-btn'))
    expect(await screen.findByTestId('channel-archive-action')).toBeInTheDocument()
    expect(screen.getByTestId('channel-delete-action')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-rename-action')).not.toBeInTheDocument()
  })

  // OWNER 이름 변경 — PATCH payload 와 성공 뒤 헤더 갱신(상세 재조회).
  test('OWNER 가 이름을 바꾸면 PATCH {name} 을 보내고 헤더가 새 이름이 된다', async () => {
    let renamed = false
    const ch = createChannel({ id: 41, name: '구이름', role: 'OWNER', member: true })
    const patch = capture('patch', '/messaging/channels/41', () => {
      renamed = true
      return HttpResponse.json({ ...ch, name: '새이름' })
    })
    const { user } = openChannel(ch, {
      handlers: [patch.handler, http.get(`${API}/messaging/channels/41`, () => HttpResponse.json(renamed ? { ...ch, name: '새이름' } : ch))],
    })
    await user.click(await screen.findByTestId('channel-settings-btn'))
    await user.click(await screen.findByTestId('channel-rename-action'))
    const input = await screen.findByTestId('rename-channel-name')
    await user.clear(input)
    await user.paste('새이름')
    await user.click(screen.getByTestId('rename-channel-submit'))
    await waitFor(() => expect(screen.getByTestId('channel-header-name')).toHaveTextContent('새이름'))
    expect(patch.bodies).toEqual([{ name: '새이름' }])
  })

  // #688: 이름 중복 409 는 대화상자를 유지한 채 인라인 에러, 헤더는 그대로.
  test('이름 변경이 409 면 인라인 에러를 보이고 대화상자·헤더가 그대로다', async () => {
    const { user } = openChannel(createChannel({ id: 47, name: '구이름', role: 'OWNER', member: true }), {
      handlers: [
        http.patch(`${API}/messaging/channels/47`, () =>
          HttpResponse.json({ message: '이미 존재하는 채널 이름입니다: 다른채널' }, { status: 409 }),
        ),
      ],
    })
    await user.click(await screen.findByTestId('channel-settings-btn'))
    await user.click(await screen.findByTestId('channel-rename-action'))
    const input = await screen.findByTestId('rename-channel-name')
    await user.clear(input)
    await user.paste('다른채널')
    await user.click(screen.getByTestId('rename-channel-submit'))
    expect(await screen.findByTestId('rename-channel-name-error')).toHaveTextContent('이미 존재하는 채널 이름입니다: 다른채널')
    expect(screen.getByTestId('rename-channel-modal')).toBeInTheDocument()
    expect(screen.getByTestId('channel-header-name')).toHaveTextContent('구이름')
    // WP-1150: 같은 오류를 토스트로 또 띄우지 않는다 — 문구는 입력칸 아래 한 곳에만.
    expect(screen.getAllByText('이미 존재하는 채널 이름입니다: 다른채널')).toHaveLength(1)
  })

  // #142·WP-525: 삭제 확인은 destructive 버튼이고, 연동 드라이브 파일도 지워진다고 알린다. 시스템 ADMIN 은 MEMBER 여도 삭제할 수 있다.
  test('시스템 ADMIN — 삭제 확인(destructive·드라이브 안내) 후 DELETE 하고 /chat 으로 간다', async () => {
    const del = capture('delete', '/messaging/channels/44')
    const { user, location } = openChannel(createChannel({ id: 44, name: '삭제대상', role: 'MEMBER', member: true }), {
      auth: { isAdmin: true },
      handlers: [del.handler],
    })
    await user.click(await screen.findByTestId('channel-settings-btn'))
    await user.click(await screen.findByTestId('channel-delete-action'))
    const confirm = await screen.findByTestId('channel-delete-confirm')
    expect(confirm.className).toMatch(/bg-destructive/)
    expect(screen.getByRole('alertdialog')).toHaveTextContent('채널 드라이브의 파일도 함께 삭제됩니다')
    await user.click(confirm)
    await waitFor(() => expect(location()).toBe('/chat'))
    expect(del.bodies).toHaveLength(1)
  })

  // 비공개 비멤버(404)·숫자가 아닌 번호(WP-925)는 채널 없음 안내 — 「불러오는 중…」·「다시 시도」에 멈추지 않는다.
  test('404 면 채널 없음 안내', async () => {
    renderChat('/chat/channels/43', { channels: [] })
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  // WP-2455: 받아 둔 상세가 있으면 다시 받기 일시 오류(500)에 화면을 갈아치우지 않고 배너로 알린다.
  test('받아 둔 상세가 있으면 다시 받기가 500 이어도 화면을 두고 배너로 알린다 — 다시 시도에 성공하면 배너가 사라진다', async () => {
    // 요청 횟수 대신 「다음 한 번만 실패」 표시로 — 다른 곳이 상세를 먼저 다시 받아도 실패가 엉뚱한 요청에 떨어지지 않는다.
    let failNext = false
    const channel = createChannel({ id: 61, name: '유지방', role: 'OWNER', member: true })
    const detailHandler = http.get(`${API}/messaging/channels/61`, () => {
      if (!failNext) return HttpResponse.json(channel)
      failNext = false
      return new HttpResponse(null, { status: 500 })
    })
    const { user, queryClient } = openChannel(channel, { handlers: [detailHandler] })
    const header = await screen.findByTestId('channel-header')
    failNext = true
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: messagingKeys.detail(61) })
    })
    const banner = await screen.findByTestId('channel-detail-refetch-error')
    expect(within(banner).getByText('채널 정보를 새로 받지 못했습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-not-found')).not.toBeInTheDocument()
    // 같은 헤더 요소가 남아 있다 — 화면을 갈아치우고 다시 그리지 않았다.
    expect(screen.getByTestId('channel-header')).toBe(header)
    expect(within(header).getByRole('heading', { level: 1, name: '유지방' })).toBeInTheDocument()
    await user.click(within(banner).getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(screen.queryByTestId('channel-detail-refetch-error')).toBeNull())
    expect(within(screen.getByTestId('channel-header')).getByRole('heading', { level: 1, name: '유지방' })).toBeInTheDocument()
  })

  test('받아 둔 상세가 있어도 다시 받기가 404 면 채널 없음 안내', async () => {
    let gone = false
    const channel = createChannel({ id: 62, name: '숨김방', role: 'MEMBER', member: true })
    const detailHandler = http.get(`${API}/messaging/channels/62`, () =>
      gone ? new HttpResponse(null, { status: 404 }) : HttpResponse.json(channel))
    const { queryClient } = openChannel(channel, { handlers: [detailHandler] })
    await screen.findByTestId('channel-header')
    gone = true
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: messagingKeys.detail(62) })
    })
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  // WP-2456: 받아 둔 상세가 없는 첫 조회가 일시 오류(500)면 「없음」이 아니라 불러오기 실패 안내 + 「다시 시도」다.
  test('첫 조회가 500 이면 채널 없음이 아니라 불러오기 실패 안내와 「다시 시도」', async () => {
    const channel = createChannel({ id: 63, name: '첫실패방', role: 'MEMBER', member: true })
    const detailHandler = http.get(`${API}/messaging/channels/63`, () => new HttpResponse(null, { status: 500 }))
    openChannel(channel, { handlers: [detailHandler] })
    const err = await screen.findByTestId('channel-load-error')
    expect(within(err).getByText('채널을 불러오지 못했습니다')).toBeInTheDocument()
    expect(within(err).getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(screen.queryByTestId('channel-not-found')).not.toBeInTheDocument()
    expect(screen.queryByTestId('channel-detail-refetch-error')).not.toBeInTheDocument()
  })

  test('첫 조회 500 뒤 다시 시도에 성공하면 채널이 열린다', async () => {
    let failNext = true
    const channel = createChannel({ id: 64, name: '재시도방', role: 'MEMBER', member: true })
    const detailHandler = http.get(`${API}/messaging/channels/64`, () => {
      if (failNext) {
        failNext = false
        return new HttpResponse(null, { status: 500 })
      }
      return HttpResponse.json(channel)
    })
    openChannel(channel, { handlers: [detailHandler] })
    const err = await screen.findByTestId('channel-load-error')
    fireEvent.click(within(err).getByRole('button', { name: '다시 시도' }))
    const header = await screen.findByTestId('channel-header')
    expect(within(header).getByRole('heading', { level: 1, name: '재시도방' })).toBeInTheDocument()
    expect(screen.queryByTestId('channel-load-error')).not.toBeInTheDocument()
  })

  test('다시 시도 중(응답 전)에도 불러오기 실패 안내가 남는다', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let calls = 0
    const channel = createChannel({ id: 65, name: '대기방', role: 'MEMBER', member: true })
    const detailHandler = http.get(`${API}/messaging/channels/65`, async () => {
      calls += 1
      if (calls === 1) return new HttpResponse(null, { status: 500 })
      await gate
      return HttpResponse.json(channel)
    })
    openChannel(channel, { handlers: [detailHandler] })
    const err = await screen.findByTestId('channel-load-error')
    fireEvent.click(within(err).getByRole('button', { name: '다시 시도' }))
    // 단언이 실패해도 붙잡은 응답을 풀어 요청이 정리 뒤까지 남지 않게 한다.
    try {
      await waitFor(() => expect(calls).toBe(2))
      expect(screen.getByTestId('channel-load-error')).toBeInTheDocument()
      expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()
      // 같은 다시 시도 단추가 남아 잠겨 있다 — 단추가 바뀌지 않아야 초점이 body 로 빠지지 않는다.
      expect(within(err).getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-busy', 'true')
    } finally {
      release()
    }
    await screen.findByTestId('channel-header')
  })

  test('첫 조회 500 뒤 다시 시도가 404 면 채널 없음 안내', async () => {
    let calls = 0
    const channel = createChannel({ id: 66, name: '사라진방', role: 'MEMBER', member: true })
    const detailHandler = http.get(`${API}/messaging/channels/66`, () => {
      calls += 1
      return new HttpResponse(null, { status: calls === 1 ? 500 : 404 })
    })
    openChannel(channel, { handlers: [detailHandler] })
    const err = await screen.findByTestId('channel-load-error')
    fireEvent.click(within(err).getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  test('채널 번호가 숫자가 아니면 채널 없음 안내만 있고 「다시 시도」는 없다', async () => {
    renderChat('/chat/channels/abc')
    const notFound = await screen.findByTestId('channel-not-found')
    expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()
    expect(within(notFound).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
  })
})

describe('보관 채널', () => {
  // Phase 4: 보관 채널은 입력기 대신 안내만.
  test('보관 배지와 안내가 보이고 입력기는 없다', async () => {
    openChannel(createChannel({ id: 40, name: '보관됨', archived: true, role: 'OWNER', member: true }))
    expect(await screen.findByTestId('channel-archived-badge')).toBeInTheDocument()
    expect(await screen.findByText('이 채널은 보관되었습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('message-composer-input')).not.toBeInTheDocument()
  })

  // WP-508: 읽기 전용 — 내 메시지라도 반응 추가·수정·삭제가 없고 반응 칩은 눌리지 않는다(답글 보기는 남는다).
  test('메시지 툴바에 반응·수정·삭제가 없고 반응 칩은 비활성', async () => {
    const msg = createMessage({ id: 480, channelId: 48, body: '보관 전 내 글', reactions: [createReaction({ emoji: '👍', count: 1 })] })
    openChannel(createChannel({ id: 48, name: '보관됨', archived: true, role: 'OWNER', member: true }), { messages: { 48: [msg] } })
    expect(await screen.findByTestId('message-body-480')).toHaveTextContent('보관 전 내 글')
    expect(screen.getByTestId('message-reply-480')).toBeInTheDocument()
    expect(screen.queryByTestId('message-480-react')).not.toBeInTheDocument()
    expect(screen.queryByTestId('message-edit-480')).not.toBeInTheDocument()
    expect(screen.queryByTestId('message-delete-480')).not.toBeInTheDocument()
    expect(screen.getByTestId('reaction-pill-480-👍')).toBeDisabled()
  })

  // WP-621: 보관된 공개 채널은 나간 사람도 읽기 전용으로 본다 — 멤버 전용인 채널 파일 버튼은 없다.
  // 읽음 요청이 없는지는 화면에 보이는 순간(IntersectionObserver) 판정이라 E2E(chat-channel-crud.spec.ts @layout)가 지킨다.
  test('보관된 공개 채널 비멤버 — 메시지·보관 안내만, 입력기·파일 버튼 없음', async () => {
    openChannel(createChannel({ id: 49, name: '보관공개', visibility: 'PUBLIC', archived: true, role: null, member: false }), {
      messages: { 49: [createMessage({ id: 490, channelId: 49, body: '보관 전 결정 사항' })] },
    })
    expect(await screen.findByTestId('message-body-490')).toHaveTextContent('보관 전 결정 사항')
    expect(screen.getByText('이 채널은 보관되었습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('message-composer-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('channel-files-button')).not.toBeInTheDocument()
  })

  // WP-843: 보관된 채널은 이름을 바꿀 수 없다 — 설정엔 보관 해제만.
  test('보관된 채널 OWNER 설정엔 이름 변경 없이 보관 해제만', async () => {
    const { user } = openChannel(createChannel({ id: 42, name: '보관됨', archived: true, role: 'OWNER', member: true }))
    await user.click(await screen.findByTestId('channel-settings-btn'))
    expect(await screen.findByTestId('channel-unarchive-action')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-rename-action')).not.toBeInTheDocument()
  })

  // WP-1084: 같은 이름의 채널이 새로 생기면 보관 해제가 409(CHANNEL_NAME_TAKEN)로 거절된다.
  // 뭉뚱그린 오류 토스트 대신 새 이름 대화창을 열고, 받은 이름으로 해제 요청을 다시 보낸다.
  test('보관 해제가 이름 겹침으로 거절되면 새 이름 대화창에서 그 이름으로 해제한다', async () => {
    const ch = createChannel({ id: 61, name: '일반', archived: true, role: 'OWNER', member: true })
    let unarchived = false
    let calls = 0
    const post = capture<{ name: string } | null>('post', '/messaging/channels/61/unarchive', (): Response => {
      // 첫 요청(이름 없음)은 이름 겹침으로 거절, 새 이름으로 다시 보낸 요청은 성공.
      if (calls++ === 0) {
        return HttpResponse.json(
          { message: '같은 이름의 채널이 있어 보관을 해제할 수 없습니다. 새 이름으로 해제해 주세요.', errors: { code: 'CHANNEL_NAME_TAKEN' } },
          { status: 409 },
        )
      }
      unarchived = true
      return new HttpResponse(null, { status: 204 })
    })
    const { user } = openChannel(ch, {
      handlers: [
        post.handler,
        http.get(`${API}/messaging/channels/61`, () => HttpResponse.json(unarchived ? { ...ch, name: '일반-옛날', archived: false } : ch)),
      ],
    })
    await user.click(await screen.findByTestId('channel-settings-btn'))
    await user.click(await screen.findByTestId('channel-unarchive-action'))

    const modal = await screen.findByTestId('rename-channel-modal')
    expect(within(modal).getByRole('heading', { name: '새 이름으로 보관 해제' })).toBeInTheDocument()
    expect(screen.getByTestId('rename-channel-unarchive-hint')).toHaveTextContent('같은 이름의 채널이 있어 「일반」 이름으로는 보관을 해제할 수 없습니다')
    // 거절된 이름 그대로는 다시 보낼 수 없다.
    const submit = screen.getByTestId('rename-channel-submit')
    expect(submit).toHaveTextContent('보관 해제')
    expect(submit).toBeDisabled()
    // 이 거절은 대화창으로 안내하므로 오류 토스트를 띄우지 않는다.
    expect(screen.queryByText(/같은 이름의 채널이 있어 보관을/)).not.toBeInTheDocument()

    await user.clear(screen.getByTestId('rename-channel-name'))
    await user.paste('일반-옛날')
    await user.click(submit)
    await waitFor(() => expect(screen.queryByTestId('rename-channel-modal')).not.toBeInTheDocument())
    expect(post.bodies).toEqual([null, { name: '일반-옛날' }])
    await waitFor(() => expect(screen.getByTestId('channel-header-name')).toHaveTextContent('일반-옛날'))
    expect(screen.queryByTestId('channel-archived-badge')).not.toBeInTheDocument()
  })

  // WP-1084: 새 이름도 다른 채널과 겹치면 대화창에 그대로 남아 이유를 보인다(해제되지 않음).
  test('새 이름이 다른 채널과 겹치면 대화창에 인라인 오류를 보인다', async () => {
    const ch = createChannel({ id: 62, name: '일반', archived: true, role: 'OWNER', member: true })
    let calls = 0
    const post = capture<{ name: string } | null>('post', '/messaging/channels/62/unarchive', (): Response =>
      calls++ === 0
        ? HttpResponse.json({ message: '같은 이름의 채널이 있어 보관을 해제할 수 없습니다.', errors: { code: 'CHANNEL_NAME_TAKEN' } }, { status: 409 })
        : HttpResponse.json({ message: '이미 존재하는 채널 이름입니다: 공지' }, { status: 409 }),
    )
    const { user } = openChannel(ch, { handlers: [post.handler] })
    await user.click(await screen.findByTestId('channel-settings-btn'))
    await user.click(await screen.findByTestId('channel-unarchive-action'))
    await user.clear(await screen.findByTestId('rename-channel-name'))
    await user.paste('공지')
    await user.click(screen.getByTestId('rename-channel-submit'))
    expect(await screen.findByTestId('rename-channel-name-error')).toHaveTextContent('이미 존재하는 채널 이름입니다: 공지')
    expect(screen.getByTestId('rename-channel-modal')).toBeInTheDocument()
    expect(post.bodies).toEqual([null, { name: '공지' }])
  })

  // 이름이 겹치지 않으면 지금처럼 본문 없이 바로 해제된다(대화창 없음).
  test('이름이 겹치지 않으면 본문 없이 바로 해제하고 대화창은 열리지 않는다', async () => {
    const ch = createChannel({ id: 63, name: '보관됨', archived: true, role: 'OWNER', member: true })
    const post = capture<null>('post', '/messaging/channels/63/unarchive')
    const { user } = openChannel(ch, { handlers: [post.handler] })
    await user.click(await screen.findByTestId('channel-settings-btn'))
    await user.click(await screen.findByTestId('channel-unarchive-action'))
    await waitFor(() => expect(post.bodies).toEqual([null]))
    expect(screen.queryByTestId('rename-channel-modal')).not.toBeInTheDocument()
  })
})

describe('멤버 패널', () => {
  const CID = 50
  const members = (...extra: Parameters<typeof createChannelMember>[0][]) => ({
    [CID]: [createChannelMember({ userId: 1, name: '나', role: 'OWNER' }), ...extra.map((m) => createChannelMember(m))],
  })

  /** 채널을 열고 멤버 패널을 연다. */
  async function openPanel(over: Partial<ChannelResponse>, opts: Parameters<typeof openChannel>[1] = {}) {
    const view = openChannel(createChannel({ id: CID, member: true, role: 'OWNER', ...over }), opts)
    await view.user.click(await screen.findByTestId('channel-members-btn'))
    await screen.findByTestId('channel-members-panel')
    return view
  }

  // 본인 행은 select 대신 역할 배지, 다른 멤버는 행으로.
  test('OWNER — 멤버 목록과 본인 역할 배지', async () => {
    await openPanel({}, { members: members({ userId: 2, name: '동료', role: 'MEMBER' }) })
    expect(await screen.findByTestId('member-row-2')).toHaveTextContent('동료')
    expect(screen.getByTestId('member-role-1')).toHaveTextContent('소유자')
  })

  // WP-723: 정지된 멤버는 「비활성」 배지(멘션 후보 제외는 lib/mentionCandidates.test.ts 가 지킨다).
  test('정지된 멤버에만 「비활성」 배지', async () => {
    await openPanel({}, {
      members: members({ userId: 2, name: '동료', role: 'MEMBER', active: true }, { userId: 3, name: '퇴사자', role: 'MEMBER', active: false }),
    })
    expect(await screen.findByTestId('member-inactive-3')).toHaveTextContent('비활성')
    expect(screen.queryByTestId('member-inactive-2')).not.toBeInTheDocument()
  })

  // 제거는 확인 대화상자를 거친다 — 확인하면 DELETE 뒤 목록에서 빠지고, 취소하면 남는다.
  test('제거 확인 → DELETE 후 행이 사라지고, 취소하면 남는다', async () => {
    let removed = false
    const del = capture('delete', `/messaging/channels/${CID}/members/2`, () => {
      removed = true
      return new HttpResponse(null, { status: 204 })
    })
    const { user } = await openPanel({}, {
      handlers: [
        del.handler,
        http.get(`${API}/messaging/channels/${CID}/members`, () =>
          HttpResponse.json([
            createChannelMember({ userId: 1, name: '나', role: 'OWNER' }),
            ...(removed ? [] : [createChannelMember({ userId: 2, name: '동료', role: 'MEMBER' })]),
          ]),
        ),
      ],
    })
    // 취소 — 확인 단계 없이 즉시 지워지지 않는다.
    await user.click(await screen.findByTestId('member-remove-2'))
    expect(await screen.findByTestId('member-remove-confirm')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('member-remove-confirm')).not.toBeInTheDocument())
    expect(screen.getByTestId('member-row-2')).toBeInTheDocument()
    expect(del.bodies).toHaveLength(0)
    // 확인 — DELETE 후 재조회로 행이 빠진다.
    await user.click(screen.getByTestId('member-remove-2'))
    await user.click(await screen.findByTestId('member-remove-confirm'))
    await waitFor(() => expect(screen.queryByTestId('member-row-2')).not.toBeInTheDocument())
    expect(del.bodies).toHaveLength(1)
  })

  // 비공개 초대 — 사람·조직 선택 창(WP-1058)에서 사람을 찾아 고르면 POST {userId}. 멘션 에이전트 조회(kind=AGENT)는 빈 목록.
  // 조직·내 그룹 추가와 공개 채널의 조직 숨김은 components/chat/ChannelMembersPanel.test.tsx 가 본다.
  test('비공개 채널 OWNER 가 검색해 추가하면 POST {userId} 를 보낸다', async () => {
    const add = capture('post', `/messaging/channels/${CID}/members`)
    const { user } = await openPanel({ visibility: 'PRIVATE' }, {
      handlers: [
        add.handler,
        // 선택 창이 조직도·내 그룹 트리를 받는다 — 이 테스트는 사람만 고른다.
        http.get(`${API}/user-groups`, () => HttpResponse.json({ shared: [], personal: [] })),
        http.get(`${API}/members`, ({ request }) =>
          HttpResponse.json(
            new URL(request.url).searchParams.get('kind') === 'AGENT'
              ? { content: [], totalElements: 0 }
              : { content: [{ userId: 2, name: '동료', username: 'colleague', email: 'c@x.com', kind: 'HUMAN', active: true }], totalElements: 1 },
          ),
        ),
      ],
    })
    await user.click(screen.getByTestId('member-add-trigger'))
    expect(await screen.findByTestId('channel-member-picker-search')).toBeInTheDocument()
    // 검색어 없이 기본 후보에서 고른다 — 검색어를 치면 300ms 디바운스가 끝나기 전 사람 줄은 고를 수 없게 막혀 있다(선택 창 규칙).
    await user.click(await screen.findByTestId('channel-member-picker-person-2'))
    await waitFor(() => expect(add.bodies).toEqual([{ userId: 2 }]))
  })

  // 소유권 이전 — 역할 select 로 OWNER 를 고르면 확인 창(WP-1131)을 거쳐 PATCH {role}, 나는 ADMIN 으로 내려가 배지로 보이고, 나가기 확인 후 /chat.
  test('소유권을 넘기고(PATCH role=OWNER) 나가면 /chat 으로 간다', async () => {
    let transferred = false
    const ch = createChannel({ id: CID, role: 'OWNER', member: true })
    const patch = capture('patch', `/messaging/channels/${CID}/members/2`, () => {
      transferred = true
      return new HttpResponse(null, { status: 204 })
    })
    const leave = capture('post', `/messaging/channels/${CID}/leave`)
    const { user, location } = await openPanel({}, {
      handlers: [
        patch.handler,
        leave.handler,
        http.get(`${API}/messaging/channels/${CID}`, () => HttpResponse.json({ ...ch, role: transferred ? 'ADMIN' : 'OWNER' })),
        http.get(`${API}/messaging/channels/${CID}/members`, () =>
          HttpResponse.json([
            createChannelMember({ userId: 1, name: '나', role: transferred ? 'ADMIN' : 'OWNER' }),
            createChannelMember({ userId: 2, name: '동료', role: transferred ? 'OWNER' : 'MEMBER' }),
          ]),
        ),
      ],
    })
    await user.selectOptions(await screen.findByTestId('member-role-select-2'), 'OWNER')
    await user.click(await screen.findByTestId('member-transfer-confirm'))
    await waitFor(() => expect(screen.getByTestId('member-role-2')).toHaveTextContent('소유자'))
    expect(screen.getByTestId('member-role-1')).toHaveTextContent('관리자')
    expect(patch.bodies).toEqual([{ role: 'OWNER' }])
    await user.click(screen.getByTestId('channel-leave-btn'))
    await user.click(await screen.findByTestId('channel-leave-confirm'))
    await waitFor(() => expect(location()).toBe('/chat'))
    expect(leave.bodies).toHaveLength(1)
  })

  // WP-1131: OWNER 를 고르기만 해서는 소유권이 넘어가지 않는다 — 확인 창이 누구에게 넘기는지·나는 관리자가 됨을 알리고,
  // 취소하면 요청 없이 원래 역할로 보인다. 관리자·멤버 사이 변경은 되돌릴 수 있어 확인 없이 바로 PATCH 한다. 역할은 한국어 이름이다.
  test('OWNER 를 고르면 확인 창을 거치고, 취소하면 PATCH 없이 그대로 — 관리자 변경은 바로 보낸다', async () => {
    const patch = capture('patch', `/messaging/channels/${CID}/members/2`, () => new HttpResponse(null, { status: 204 }))
    const { user } = await openPanel({ memberCount: 2 }, {
      members: members({ userId: 2, name: '동료', role: 'MEMBER' }),
      handlers: [patch.handler],
    })
    const select = await screen.findByTestId('member-role-select-2')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['소유자', '관리자', '멤버'])

    await user.selectOptions(select, 'OWNER')
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('소유권 넘기기')
    expect(dialog).toHaveTextContent('동료에게 채널 소유권을 넘기면 나는 관리자가 됩니다')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('member-role-select-2')).toHaveValue('MEMBER')
    expect(patch.bodies).toEqual([])

    await user.selectOptions(screen.getByTestId('member-role-select-2'), 'ADMIN')
    await waitFor(() => expect(patch.bodies).toEqual([{ role: 'ADMIN' }]))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  // WP-1131 리뷰: 넘긴 뒤 목록·내 역할이 다시 올 때까지 select 를 잠근다 — PATCH 만 끝나고 낡은 내 역할(OWNER)로 다시 풀리면 또 넘기다 403.
  test('소유권을 넘긴 뒤 재조회가 끝날 때까지 역할 select 가 잠겨 있다', async () => {
    let transferred = false
    let releaseMembers: () => void = () => {}
    // 넘긴 뒤의 재조회(목록·내 역할)를 함께 붙잡아 둔다 — 그 사이 select 가 잠겨 있는지 본다.
    const held = new Promise<void>((r) => (releaseMembers = r))
    const ch = createChannel({ id: CID, role: 'OWNER', member: true })
    const patch = capture('patch', `/messaging/channels/${CID}/members/2`, () => {
      transferred = true
      return new HttpResponse(null, { status: 204 })
    })
    const { user } = await openPanel({}, {
      handlers: [
        patch.handler,
        http.get(`${API}/messaging/channels/${CID}`, async () => {
          if (transferred) await held
          return HttpResponse.json({ ...ch, role: transferred ? 'ADMIN' : 'OWNER' })
        }),
        http.get(`${API}/messaging/channels/${CID}/members`, async () => {
          if (transferred) await held
          return HttpResponse.json([
            createChannelMember({ userId: 1, name: '나', role: transferred ? 'ADMIN' : 'OWNER' }),
            createChannelMember({ userId: 2, name: '동료', role: transferred ? 'OWNER' : 'MEMBER' }),
            createChannelMember({ userId: 3, name: '이웃', role: 'MEMBER' }),
          ])
        }),
      ],
    })
    await user.selectOptions(await screen.findByTestId('member-role-select-2'), 'OWNER')
    await user.click(await screen.findByTestId('member-transfer-confirm'))
    await waitFor(() => expect(patch.bodies).toEqual([{ role: 'OWNER' }]))
    // PATCH 는 끝났지만 목록이 아직 오지 않았다 — 다른 사람의 select 도 잠겨 있다.
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByTestId('member-role-select-3')).toBeDisabled()
    releaseMembers()
    // 목록이 오면 나는 관리자 — select 대신 배지만 남는다.
    await waitFor(() => expect(screen.getByTestId('member-role-1')).toHaveTextContent('관리자'))
    expect(screen.queryByTestId('member-role-select-3')).not.toBeInTheDocument()
    expect(patch.bodies).toHaveLength(1)
  })

  // WP-1131 리뷰: 확인 창을 연 사이 대상이 나가면 확인 상태를 비운다 — 그 사람이 다시 들어와도 창이 저절로 뜨지 않는다.
  test('확인 창을 연 사이 대상이 나갔다 다시 들어와도 창이 저절로 다시 뜨지 않는다', async () => {
    let roster: 'with' | 'without' = 'with'
    const patch = capture('patch', `/messaging/channels/${CID}/members/2`)
    const view = await openPanel({ memberCount: 2 }, {
      handlers: [
        patch.handler,
        http.get(`${API}/messaging/channels/${CID}/members`, () =>
          HttpResponse.json([
            createChannelMember({ userId: 1, name: '나', role: 'OWNER' }),
            ...(roster === 'with' ? [createChannelMember({ userId: 2, name: '동료', role: 'MEMBER' })] : []),
          ]),
        ),
      ],
    })
    await view.user.selectOptions(await screen.findByTestId('member-role-select-2'), 'OWNER')
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    roster = 'without'
    await act(() => view.queryClient.invalidateQueries())
    await waitFor(() => expect(screen.queryByTestId('member-row-2')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    roster = 'with'
    await act(() => view.queryClient.invalidateQueries())
    expect(await screen.findByTestId('member-row-2')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(patch.bodies).toEqual([])
  })

  // #598: AGENT 는 채널 소유자가 될 수 없다 — 역할 select 에 OWNER 선택지가 없다(서버도 409 로 막는다).
  test('AGENT 멤버의 역할 select 에는 OWNER 선택지가 없다', async () => {
    await openPanel({ memberCount: 2 }, { members: members({ userId: 2, name: 'My AI', role: 'MEMBER', kind: 'AGENT' }) })
    const select = await screen.findByTestId('member-role-select-2')
    expect(select).toHaveValue('MEMBER')
    expect(within(select).queryByRole('option', { name: '소유자' })).not.toBeInTheDocument()
  })

  // WP-1131: 정지된 사람에게는 소유권을 넘길 수 없다 — 로그인할 수 없는 소유자는 역할을 바꾸거나 되돌려 줄 수 없다.
  test('정지된 멤버의 역할 select 에는 「소유자」 선택지가 없다', async () => {
    await openPanel({ memberCount: 2 }, { members: members({ userId: 2, name: '퇴사자', role: 'MEMBER', active: false }) })
    const select = await screen.findByTestId('member-role-select-2')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['관리자', '멤버'])
  })

  // #780: 역할 select·제거 버튼은 멤버 이름으로 구분되는 접근 가능한 이름을 가진다 — 그 이름으로 고른 버튼이 그 멤버를 지목한다.
  test('역할 select·제거 버튼의 접근 가능한 이름이 멤버별로 구분된다', async () => {
    const { user } = await openPanel({ memberCount: 3 }, {
      members: members({ userId: 2, name: '동료', role: 'MEMBER' }, { userId: 3, name: '이웃', role: 'MEMBER' }),
    })
    const panel = screen.getByTestId('channel-members-panel')
    expect(await within(panel).findByRole('combobox', { name: '동료 역할 변경' })).toBeInTheDocument()
    expect(within(panel).getByRole('combobox', { name: '이웃 역할 변경' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: '이웃 제거' })).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: '동료 제거' }))
    expect(await screen.findByTestId('member-remove-confirm')).toBeInTheDocument()
  })

  // #780: 나가기는 멤버 목록과 구분선(border-t)으로 나뉜다.
  test('채널 나가기 버튼은 구분선 아래에 있다', async () => {
    await openPanel({ role: 'MEMBER' }, { members: { [CID]: [createChannelMember({ userId: 1, name: '나', role: 'MEMBER' })] } })
    const leave = await screen.findByTestId('channel-leave-btn')
    expect(leave.parentElement).toHaveClass('border-t')
  })
})

describe('채널 파일 드로워 (#76)', () => {
  const CHANNEL_ID = 880
  const SPACE_ID = 8800
  const FOLDER_ID = 100
  const channel = createChannel({ id: CHANNEL_ID, name: '파일채널', role: 'OWNER', member: true })
  const space = { id: SPACE_ID, type: 'CHANNEL', name: '파일채널', ownerId: 1, role: 'EDITOR', archived: false, createdAt: '2026-06-01T00:00:00Z' }
  const driveHandlers = [
    http.post(`${API}/messaging/channels/${CHANNEL_ID}/drive-space`, () => HttpResponse.json({ spaceId: SPACE_ID, archived: false })),
    http.get(`${API}/drive/spaces/${SPACE_ID}`, () => HttpResponse.json(space)),
    http.get(`${API}/drive/spaces/${SPACE_ID}/items`, ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get('parentId') === String(FOLDER_ID)
          ? { folders: [], files: [] }
          : { folders: [{ id: FOLDER_ID, parentId: null, name: '테스트폴더', createdAt: '2026-06-01T00:00:00Z' }], files: [] },
      ),
    ),
    http.get(`${API}/drive/folders/${FOLDER_ID}/path`, () => HttpResponse.json([{ id: FOLDER_ID, name: '테스트폴더' }])),
  ]

  async function openDrawer(extra: ReturnType<typeof http.get>[] = []) {
    const view = openChannel(channel, { handlers: [...extra, ...driveHandlers] })
    await view.user.click(await screen.findByTestId('channel-files-button'))
    const drawer = await screen.findByTestId('drive-space-drawer')
    await within(drawer).findByTestId('drive-page')
    return { ...view, drawer }
  }

  // WP-2569: 서랍 안의 공간 처음 목록이 404 면 찾을 수 없음 안내만 — 「드라이브로」는 채널 화면을 떠나므로 그리지 않는다.
  test('서랍의 공간 처음 목록이 404 면 찾을 수 없음 안내에 이동 단추가 없고 채널 주소에 머문다', async () => {
    const { drawer, location } = await openDrawer([
      http.get(`${API}/drive/spaces/${SPACE_ID}/items`, () => HttpResponse.json({ message: 'x' }, { status: 404 })),
    ])
    const gone = await within(drawer).findByTestId('drive-folder-not-found')
    expect(within(gone).getByText('폴더를 찾을 수 없습니다')).toBeInTheDocument()
    expect(within(gone).queryByRole('button')).toBeNull()
    expect(location()).toMatch(new RegExp(`^/chat/channels/${CHANNEL_ID}(\\?|$)`))
  })

  // 파일 버튼 → 드로워 안에 드라이브 화면, 주소·채널 헤더는 그대로. 「전체에서 열기」는 풀페이지 드라이브로.
  test('파일 버튼은 채널 주소를 유지한 채 드로워를 열고, 「전체에서 열기」는 드라이브 공간으로 간다', async () => {
    const { user, location } = await openDrawer()
    // 드로워 열림은 ?files 로만 남고 채널 경로는 그대로다.
    expect(location()).toMatch(new RegExp(`^/chat/channels/${CHANNEL_ID}(\\?|$)`))
    expect(screen.getByTestId('channel-header')).toBeInTheDocument()
    await user.click(screen.getByTestId('drive-drawer-open-full'))
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
  })

  // WP-3557: 누른 단추가 사라지면 Radix 가 초점을 드로워 상자로 가져간다 — 상자에 멈추지 않고 파일 목록 영역으로 가야 한다.
  test('드로워에서 키보드로 「선택 해제」를 누르면 초점이 파일 목록 영역에 있다', async () => {
    const { user, drawer } = await openDrawer()
    await user.click(await within(drawer).findByTestId(`select-folder-${FOLDER_ID}`))
    within(drawer).getByTestId('bulk-clear').focus()
    await user.keyboard('{Enter}')
    expect(within(drawer).queryByTestId('bulk-toolbar')).not.toBeInTheDocument()
    await waitFor(() => expect(within(drawer).getByTestId('drive-dropzone')).toHaveFocus())
  })

  test('드로워에서 선택을 풀고 바로 다른 단추로 옮긴 초점은 빼앗지 않는다', async () => {
    const { user, drawer } = await openDrawer()
    await user.click(await within(drawer).findByTestId(`select-folder-${FOLDER_ID}`))
    const openFull = within(drawer).getByTestId('drive-drawer-open-full')
    // user.click 은 끝나기 전에 판정 타이머까지 돌리므로, 판정보다 먼저 초점을 옮기려고 fireEvent 로 누른다.
    fireEvent.click(within(drawer).getByTestId('bulk-clear'))
    openFull.focus()
    // 초점 판정은 최대 400ms 까지 미뤄진다 — 그 동안 옮겨지지 않는지 본다.
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)))
    expect(openFull).toHaveFocus()
  })

  // WP-1534: 드로워(모달 시트)가 열려 있으면 셸의 떠 있는 패널은 덮개 아래에 깔려 눌리지 않는다 — 패널을 드로워 안에 하나만 그린다.
  // 드로워를 닫으면 같은 배치가 떠 있는 패널로 이어진다.
  test('드로워에서 올리면 업로드 패널이 드로워 안에 하나만 보이고, 닫으면 셸 패널로 이어진다', async () => {
    let posts = 0
    const upload = http.post(`${API}/drive/spaces/${SPACE_ID}/files`, async () => {
      posts += 1
      await new Promise(() => {})
      return HttpResponse.json({})
    })
    const { user, drawer } = await openDrawer([upload])
    fireEvent.change(within(drawer).getByTestId('file-input'), {
      target: { files: [new File(['hello'], 'memo.txt', { type: 'text/plain' })] },
    })
    await waitFor(() => expect(posts).toBe(1))
    const panels = screen.getAllByTestId('drive-upload-panel')
    expect(panels).toHaveLength(1)
    expect(within(drawer).getByTestId('drive-upload-panel')).toBe(panels[0])
    expect(panels[0]).toHaveAttribute('data-placement', 'inline')
    expect(within(panels[0]).getByTestId('drive-upload-panel-cancel')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('drive-space-drawer')).not.toBeInTheDocument())
    const floating = screen.getByTestId('drive-upload-panel')
    expect(floating).toHaveAttribute('data-placement', 'floating')
    expect(within(floating).getByText('업로드 0/1')).toBeInTheDocument()
    // 남은 요청을 끊어 다음 테스트로 새지 않게 한다.
    await user.click(within(floating).getByTestId('drive-upload-panel-cancel'))
  })

  /** 「파일」 단추에 초점을 두고 키보드로 드로워를 연다 — 닫힘 초점 복원을 보려면 연 요소가 초점을 갖고 있어야 한다. */
  async function openByKeyboard(user: ReturnType<typeof openChannel>['user']) {
    const button = await screen.findByTestId('channel-files-button')
    button.focus()
    await user.keyboard('{Enter}')
    const drawer = await screen.findByTestId('drive-space-drawer')
    await within(drawer).findByTestId('drive-page')
    return drawer
  }

  const expectDrawerClosed = () => waitFor(() => expect(screen.queryByTestId('drive-space-drawer')).toBeNull())

  // WP-3563: 드로워는 SheetTrigger 없이 상태로 열려 Radix 기본 복원이 비어 있다 — 닫으면 연 단추로 돌려줘야 한다.
  test.each<[string, (user: ReturnType<typeof openChannel>['user'], drawer: HTMLElement) => Promise<void>]>([
    ['Esc', (user) => user.keyboard('{Escape}')],
    ['브라우저 뒤로 가기', () => goBack()],
    ['「닫기」 단추', async (user, drawer) => {
      within(drawer).getByRole('button', { name: '닫기' }).focus()
      await user.keyboard('{Enter}')
    }],
  ])('서랍을 %s 로 닫으면 초점이 「파일」 단추로 돌아온다 (WP-3563)', async (_how, close) => {
    const { user } = openChannel(channel, { handlers: driveHandlers })
    const drawer = await openByKeyboard(user)
    await close(user, drawer)
    await expectDrawerClosed()
    const button = screen.getByTestId('channel-files-button')
    expect(button).toHaveFocus()
    // 다음 Tab 은 문서 처음(「본문 바로가기」)이 아니라 단추 뒤로 이어진다.
    await user.tab()
    expect(button.compareDocumentPosition(document.activeElement!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('서랍 안 폴더에 들어갔다 닫거나 다시 열었다 닫아도 「파일」 단추로 돌아온다 (WP-3563)', async () => {
    const { user, location } = openChannel(channel, { handlers: driveHandlers })
    const drawer = await openByKeyboard(user)
    await user.click(await within(drawer).findByRole('button', { name: '테스트폴더' }))
    await waitFor(() => expect(location()).toContain('filesFolder='))
    await user.keyboard('{Escape}')
    await expectDrawerClosed()
    expect(screen.getByTestId('channel-files-button')).toHaveFocus()

    // 두 번째 열림에서도 복원 대상을 새로 잡는다.
    await settleHistory()
    await openByKeyboard(user)
    await user.keyboard('{Escape}')
    await expectDrawerClosed()
    expect(screen.getByTestId('channel-files-button')).toHaveFocus()
  })

  // 연 요소가 없는 진입(주소로 바로 열림)은 돌려줄 곳이 없다 — 오류 없이 닫히고 채널에 남는다.
  test('주소로 바로 열린 서랍도 Esc 로 닫히고 채널에 남는다 (WP-3563)', async () => {
    const { user, location } = renderChat(`/chat/channels/${CHANNEL_ID}?files=1`, { channels: [channel], handlers: driveHandlers })
    const drawer = await screen.findByTestId('drive-space-drawer')
    await within(drawer).findByTestId('drive-page')
    await user.keyboard('{Escape}')
    await expectDrawerClosed()
    await waitFor(() => expect(location()).not.toContain('files='))
    expect(location().split('?')[0]).toBe(`/chat/channels/${CHANNEL_ID}`)
    // 돌려줄 단추가 없으면 문서 맨 위가 아니라 대화 칸이 초점을 받는다(WP-3635 리뷰 후속).
    await waitFor(() => expect(screen.getByTestId('channel-column')).toHaveFocus())
  })

  // WP-207: 드로워 안 폴더 이동은 상위 주소에 folderId 를 남기지 않는다(별도 키).
  test('드로워에서 폴더에 들어가도 주소에 folderId 가 없다', async () => {
    const { user, drawer, location } = await openDrawer()
    await user.click(await within(drawer).findByRole('button', { name: '테스트폴더' }))
    expect(await within(drawer).findByTestId('drive-empty-folder')).toBeInTheDocument()
    expect(location()).toMatch(new RegExp(`^/chat/channels/${CHANNEL_ID}`))
    expect(new URLSearchParams(location().split('?')[1] ?? '').get('folderId')).toBeNull()
  })

  // WP-1356: 드로워(embedded)에도 경로 줄 아래 「이 폴더 거르기」가 있고 헤더 검색칸은 없다 — 지금 폴더 항목을 이름으로 좁힌다.
  test('드로워에서도 이 폴더 거르기로 목록을 좁히고 헤더 검색칸은 없다', async () => {
    const { user, drawer } = await openDrawer()
    await within(drawer).findByRole('button', { name: '테스트폴더' })
    expect(within(drawer).queryByLabelText('파일명 및 콘텐츠 검색')).not.toBeInTheDocument()
    await user.click(within(drawer).getByTestId('drive-filter-input'))
    await user.paste('없는이름')
    expect(await within(drawer).findByTestId('drive-filter-empty')).toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: '테스트폴더' })).not.toBeInTheDocument()
    expect(within(drawer).getByTestId('drive-filter-count')).toHaveTextContent('1개 중 0개')
  })

  // 보관 채널의 드라이브 공간은 읽기 전용 — 배너와 함께 새 폴더·업로드가 실제로 비활성이다.
  test('보관 채널 공간은 읽기 전용 배너와 쓰기 비활성', async () => {
    renderScreen(
      // WP-1534: DrivePage 는 전역 업로드 큐를 구독하므로 Provider 안에서 띄운다.
      <DriveUploadProvider>
        <Routes>
          <Route path="/drive/spaces/:spaceId" element={<DrivePage />} />
        </Routes>
      </DriveUploadProvider>,
      {
        path: `/drive/spaces/${SPACE_ID}`,
        handlers: [
          http.get(`${API}/drive/spaces/${SPACE_ID}`, () => HttpResponse.json({ ...space, name: '보관채널', archived: true })),
          http.get(`${API}/drive/spaces/${SPACE_ID}/items`, () => HttpResponse.json({ folders: [], files: [] })),
          http.get(`${API}/drive/spaces`, () => HttpResponse.json([])),
        ],
      },
    )
    expect(await screen.findByTestId('drive-readonly-banner')).toBeInTheDocument()
    expect(screen.getByTestId('drive-new-folder')).toBeDisabled()
    expect(screen.getByTestId('drive-upload')).toBeDisabled()
  })
})

// WP-3538: 파일 서랍은 도움말 패널 옆으로 비켜선다 — 도움말을 쓰는 동안 닫히지 않고, 서랍 안의 상태가 그대로 남아야 한다.
// 폭·겹침은 jsdom 이 못 재므로 배치 클래스만 보고, 여기서는 DOM 노드 유지·닫힘·포커스·업로드를 본다.
describe('채널 파일 서랍과 도움말 패널 (WP-3538)', () => {
  const CHANNEL_ID = 881
  const SPACE_ID = 8810
  const FOLDER_ID = 101
  const channel = createChannel({ id: CHANNEL_ID, name: '도움말채널', role: 'OWNER', member: true })
  const space = { id: SPACE_ID, type: 'CHANNEL', name: '도움말채널', ownerId: 1, role: 'EDITOR', archived: false, createdAt: '2026-06-01T00:00:00Z' }
  const memo = createFile({ id: 74, fileId: 1074, name: '메모.txt', mimeType: 'text/plain', category: 'TEXT' })
  const driveHandlers = [
    http.post(`${API}/messaging/channels/${CHANNEL_ID}/drive-space`, () => HttpResponse.json({ spaceId: SPACE_ID, archived: false })),
    http.get(`${API}/drive/spaces/${SPACE_ID}`, () => HttpResponse.json(space)),
    http.get(`${API}/drive/spaces/${SPACE_ID}/items`, ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get('parentId') === String(FOLDER_ID)
          ? { folders: [], files: [memo] }
          : { folders: [{ id: FOLDER_ID, parentId: null, name: '테스트폴더', createdAt: '2026-06-01T00:00:00Z' }], files: [] },
      ),
    ),
    http.get(`${API}/drive/folders/${FOLDER_ID}/path`, () => HttpResponse.json([{ id: FOLDER_ID, name: '테스트폴더' }])),
    http.get(`${API}/drive/files/${memo.id}/content`, () => new HttpResponse('메모 본문', { headers: { 'Content-Type': 'text/plain' } })),
    ...fileSideHandlers(memo.id),
    ...helpBundleHandlers(),
  ]

  // 도움말 열림은 localStorage 에 기억된다 — 앞 테스트의 열림으로 시작하지 않게 비운다.
  beforeEach(() => localStorage.clear())
  // 검색 팔레트의 열림은 모듈 스토어에 남는다.
  afterEach(() => {
    closeSearchPalette()
    localStorage.clear()
  })

  /** 앱 셸 흉내 — 본문(#main), 상단의 「?」, 오른쪽 도킹 칸의 실제 도움말 패널. 서랍은 body 포털이라 셸 밖이다. */
  function HelpShell({ children }: { children: ReactNode }) {
    return (
      <div data-ai-page-root="">
        <div id="main">{children}</div>
        <div data-ai-chip="">
          <HelpTrigger />
        </div>
        <RightDock aiAvailable={false} />
      </div>
    )
  }

  /** 위 셸에 실제 통합 검색(트리거·팔레트)을 더한 것 — 「/」 단축키가 다른 테스트에 걸리지 않게 따로 둔다. */
  function SearchShell({ children }: { children: ReactNode }) {
    return (
      <HelpShell>
        <SearchTrigger />
        {children}
      </HelpShell>
    )
  }

  /** 「파일」 단추를 키보드로 눌러 서랍을 연다 — 닫힘 포커스 복원을 보려면 연 단추가 포커스를 갖고 있어야 한다. */
  async function openDrawer(extra: ReturnType<typeof http.get>[] = [], frame = HelpShell) {
    const view = renderChat(`/chat/channels/${CHANNEL_ID}`, { channels: [channel], handlers: [...extra, ...driveHandlers], frame })
    const filesButton = await screen.findByTestId('channel-files-button')
    filesButton.focus()
    await view.user.keyboard('{Enter}')
    const drawer = await screen.findByTestId('drive-space-drawer')
    await within(drawer).findByTestId('drive-page')
    return { ...view, drawer, filesButton }
  }

  type User = Awaited<ReturnType<typeof openDrawer>>['user']

  const main = () => document.getElementById('main') as HTMLElement
  const currentDrawer = () => screen.queryByTestId('drive-space-drawer')

  /** 「?」를 눌러 도움말을 열고 검색 칸이 뜰 때까지 기다린다. */
  async function openHelp(user: User) {
    await user.click(screen.getByTestId('help-toggle'))
    const panel = await screen.findByTestId('help-panel')
    const search = await within(panel).findByRole('combobox', { name: '도움말 검색' })
    return { panel, search }
  }

  async function closeHelp(user: User) {
    await user.click(screen.getByTestId('help-toggle'))
    await waitFor(() => expect(screen.queryByTestId('help-panel')).toBeNull())
  }

  /** 서랍 안에서 테스트폴더로 들어가 파일이 보일 때까지 기다린다. */
  async function enterFolder(user: User, drawer: HTMLElement) {
    await user.click(await within(drawer).findByRole('button', { name: '테스트폴더' }))
    return within(drawer).findByRole('button', { name: memo.name })
  }

  test('파일 창의 도움말 단추를 눌러도 창이 닫히지 않는다', async () => {
    const { user, drawer, location } = await openDrawer()
    const { panel, search } = await openHelp(user)
    expect(currentDrawer()).toBe(drawer)
    expect(panel).toBeVisible()

    await user.type(search, '홈')
    expect(search).toHaveValue('홈')
    const url = location()
    await user.click(panel)
    // 닫힘은 history 이동(비동기)이라, 이동이 끝난 뒤에 봐야 「안 닫혔다」가 헛통과하지 않는다.
    await settleHistory()
    expect(currentDrawer()).toBe(drawer)
    expect(location()).toBe(url)
    // 비켜선 동안은 모달이 아니고, 도움말 패널은 막히지 않으며, 창은 도킹 칸 왼쪽에 붙는다.
    expect(drawer).not.toHaveAttribute('aria-modal')
    expect(drawer).toHaveAttribute('data-beside-panels')
    expect(drawer).toHaveClass('lg:right-[var(--right-dock-width)]')
    expect(drawer).toHaveClass('lg:max-w-[min(32rem,calc(100%-var(--right-dock-width)))]', 'sm:max-w-[32rem]')
    expect(panel.inert).not.toBe(true)
    expect(main().inert).toBe(true)

    await closeHelp(user)
    expect(currentDrawer()).toBe(drawer)
    expect(drawer).toHaveAttribute('aria-modal', 'true')
  })

  test('도움말을 여닫아도 체크·폴더·이름 필터가 그대로다', async () => {
    const { user, drawer, location } = await openDrawer()
    await enterFolder(user, drawer)
    const filter = within(drawer).getByTestId('drive-filter-input')
    await user.click(filter)
    await user.paste('메모')
    const check = within(drawer).getByTestId(`select-file-${memo.id}`)
    await user.click(check)
    const row = within(drawer).getByRole('button', { name: memo.name })
    const url = location()

    await openHelp(user)
    await closeHelp(user)

    expect(currentDrawer()).toBe(drawer)
    expect(within(drawer).getByTestId('drive-filter-input')).toBe(filter)
    expect(filter).toHaveValue('메모')
    expect(within(drawer).getByTestId(`select-file-${memo.id}`)).toBe(check)
    expect(check).toBeChecked()
    expect(within(drawer).getByRole('button', { name: memo.name })).toBe(row)
    expect(location()).toBe(url)
    expect(url).toContain(`filesFolder=${FOLDER_ID}`)
  })

  test('업로드 중 도움말을 여닫아도 업로드가 이어진다', async () => {
    const hold = gate()
    let posts = 0
    const upload = http.post(`${API}/drive/spaces/${SPACE_ID}/files`, async () => {
      posts += 1
      await hold.promise
      return HttpResponse.json(createFile({ id: 75, fileId: 1075, name: '올림.txt', mimeType: 'text/plain' }))
    })
    const { user, drawer } = await openDrawer([upload])
    fireEvent.change(within(drawer).getByTestId('file-input'), {
      target: { files: [new File(['hello'], '올림.txt', { type: 'text/plain' })] },
    })
    await waitFor(() => expect(posts).toBe(1))
    const panel = within(drawer).getByTestId('drive-upload-panel')

    await openHelp(user)
    await closeHelp(user)

    expect(currentDrawer()).toBe(drawer)
    expect(within(drawer).getByTestId('drive-upload-panel')).toBe(panel)
    expect(within(panel).getByText('업로드 0/1')).toBeInTheDocument()
    hold.release()
    expect(await within(panel).findByText('1개 업로드 완료')).toBeInTheDocument()
    expect(posts).toBe(1)
  })

  test('미리 보기를 열고 닫아도 파일 창과 도움말이 그대로다', async () => {
    const { user, drawer, location } = await openDrawer()
    const fileButton = await enterFolder(user, drawer)
    const { panel } = await openHelp(user)

    await user.click(fileButton)
    const viewer = await screen.findByTestId('attachment-viewer')
    await within(viewer).findByTestId('preview-body')
    // 뷰어는 body 포털이지만 서랍의 React 트리 안이라, 뷰어를 눌러도 서랍에는 바깥 클릭이 아니다.
    const url = location()
    await user.click(within(viewer).getByTestId('preview-body'))
    await settleHistory()
    expect(location()).toBe(url)
    expect(screen.getByTestId('attachment-viewer')).toBe(viewer)
    expect(currentDrawer()).toBe(drawer)
    expect(drawer).toHaveAttribute('inert')

    await user.click(within(viewer).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByTestId('attachment-viewer')).toBeNull())
    await settleHistory()
    expect(currentDrawer()).toBe(drawer)
    expect(drawer).not.toHaveAttribute('inert')
    expect(screen.getByTestId('help-panel')).toBe(panel)
    // 뷰어만 한 단계 되돌아갔다 — 서랍과 그 안 폴더 항목은 남는다.
    expect(location()).toContain('files=1')
    expect(location()).toContain(`filesFolder=${FOLDER_ID}`)
    expect(within(drawer).getByRole('button', { name: memo.name })).toBe(fileButton)
  })

  test('파일 창 안에서 연 대화상자를 닫아도 파일 창이 남는다', async () => {
    const { user, drawer, location } = await openDrawer()
    await openHelp(user)
    const url = location()
    await user.click(within(drawer).getByTestId('drive-new-folder'))
    await user.click(await screen.findByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '취소' })).toBeNull())
    await settleHistory()
    expect(location()).toBe(url)
    expect(currentDrawer()).toBe(drawer)
    expect(screen.getByTestId('help-panel')).toBeInTheDocument()
  })

  test.each<[string, (user: User, drawer: HTMLElement) => Promise<void>]>([
    ['흐린 영역을 누르면', (user) => user.click(screen.getByTestId('ai-aware-dialog-overlay'))],
    ['창 안에서 Esc 를 누르면', async (user, drawer) => {
      within(drawer).getByTestId('drive-filter-input').focus()
      await user.keyboard('{Escape}')
    }],
  ])('도움말을 연 채 %s 닫히고 연 단추로 포커스가 간다', async (_how, close) => {
    const { user, drawer, filesButton } = await openDrawer()
    await openHelp(user)
    await close(user, drawer)
    await waitFor(() => expect(currentDrawer()).toBeNull())
    expect(filesButton).toHaveFocus()
    // 도움말은 창과 함께 닫히지 않는다.
    expect(screen.getByTestId('help-panel')).toBeInTheDocument()
    expect(main().inert).not.toBe(true)
  })

  // 검색 창을 누르면 그 뒤의 파일 창은 바깥 클릭으로 닫힌다 — 닫히면서 「파일」 단추로 포커스를 돌리면 치던 검색어가 사라진다.
  test('드라이브 전체에서 찾기로 연 검색 창을 눌러 파일 창이 닫혀도 검색 입력이 이어진다', async () => {
    const search = [
      http.get(`${API}/search/drive`, () => HttpResponse.json({ items: [], hasMore: false })),
      http.get(`${API}/wiki/search`, () => HttpResponse.json([])),
    ]
    const { user, drawer, filesButton } = await openDrawer(search, SearchShell)
    await user.click(within(drawer).getByTestId('drive-filter-input'))
    await user.paste('없는이름')
    await user.click(await within(drawer).findByRole('button', { name: '드라이브 전체에서 찾기' }))
    const input = await screen.findByTestId('global-search-input')
    expect(input).toHaveFocus()

    await user.click(screen.getByTestId('global-search-tab-wiki'))
    await waitFor(() => expect(currentDrawer()).toBeNull())
    await settleHistory()
    // Radix 는 닫힘 자동 포커스를 다음 태스크로 미룬다.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(filesButton).not.toHaveFocus()
    expect(input).toHaveFocus()
    // user.type 은 입력칸을 다시 눌러 빼앗긴 포커스를 가린다 — 지금 포커스가 있는 곳에 친다.
    await user.keyboard('ab')
    expect(input).toHaveValue('없는이름ab')
  })
})

describe('L3 위임 확인 카드', () => {
  const CHANNEL_ID = 9
  const PROPOSAL_ID = 55
  const base: MessageProposal = {
    id: PROPOSAL_ID,
    proposedByUserId: 1,
    actionType: 'CREATE_ISSUE',
    status: 'PENDING',
    title: '로그인 버그',
    priority: 'HIGH',
    projectName: '제품팀 프로젝트',
    projectKey: null,
    candidates: [],
    resultIssueKey: null,
    startsAt: null,
    endsAt: null,
    location: null,
    allDay: null,
    conflicts: null,
    attendees: null,
  }
  const proposalMessage = (proposal: MessageProposal): MessageResponse =>
    createMessage({ id: 200, channelId: CHANNEL_ID, authorId: 99, authorName: 'AI 어시스턴트', authorKind: 'AGENT', body: '이슈 생성을 제안합니다.', proposal })

  function openWith(proposal: MessageProposal, handlers: ReturnType<typeof http.post>[] = []) {
    return openChannel(createChannel({ id: CHANNEL_ID, member: true }), {
      messages: { [CHANNEL_ID]: [proposalMessage(proposal), createMessage({ id: 199, channelId: CHANNEL_ID, body: '일반 메시지' })] },
      handlers,
    })
  }

  // 위임자(제안을 요청한 본인)에겐 제목·프로젝트·우선순위와 승인/거부 버튼, 승인하면 confirm 엔드포인트.
  test('위임자 — 카드 내용과 승인/거부 버튼, 승인하면 confirm 을 부른다', async () => {
    const confirm = capture('post', `/messaging/proposals/${PROPOSAL_ID}/confirm`, () =>
      HttpResponse.json(proposalMessage({ ...base, status: 'CONFIRMED', resultIssueKey: 'SWP-42' })),
    )
    const { user } = openWith(base, [confirm.handler])
    const card = await screen.findByTestId(`proposal-card-${PROPOSAL_ID}`)
    expect(card).toHaveTextContent('로그인 버그')
    expect(card).toHaveTextContent('제품팀 프로젝트')
    expect(card).toHaveTextContent('높음')
    expect(card).toHaveTextContent('담당: AI')
    expect(screen.getByTestId(`proposal-reject-${PROPOSAL_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`proposal-pending-${PROPOSAL_ID}`)).not.toBeInTheDocument()
    await user.click(screen.getByTestId(`proposal-confirm-${PROPOSAL_ID}`))
    await waitFor(() => expect(confirm.bodies).toHaveLength(1))
  })

  // 다른 사람이 요청한 제안 — 버튼 대신 「확인 대기 중」.
  test('비위임자 — 버튼 없이 대기 표시만', async () => {
    openWith({ ...base, proposedByUserId: 99 })
    expect(await screen.findByTestId(`proposal-pending-${PROPOSAL_ID}`)).toBeInTheDocument()
    expect(screen.getByTestId(`proposal-card-${PROPOSAL_ID}`)).toHaveTextContent('로그인 버그')
    expect(screen.queryByTestId(`proposal-confirm-${PROPOSAL_ID}`)).not.toBeInTheDocument()
    expect(screen.queryByTestId(`proposal-reject-${PROPOSAL_ID}`)).not.toBeInTheDocument()
  })

  test('거부하면 reject 엔드포인트를 부른다', async () => {
    const reject = capture('post', `/messaging/proposals/${PROPOSAL_ID}/reject`, () =>
      HttpResponse.json(proposalMessage({ ...base, status: 'REJECTED' })),
    )
    const { user } = openWith(base, [reject.handler])
    await user.click(await screen.findByTestId(`proposal-reject-${PROPOSAL_ID}`))
    await waitFor(() => expect(reject.bodies).toHaveLength(1))
  })

  // 후보 프로젝트를 바꾸고 승인하면 projectKey 를 함께 보낸다.
  test('프로젝트 드롭다운을 바꾸고 승인하면 {projectKey} 를 보낸다', async () => {
    const withCandidates = {
      ...base,
      projectName: '개인 작업',
      projectKey: 'P1',
      candidates: [
        { key: 'P1', name: '개인 작업' },
        { key: 'DESIGN', name: '디자인팀' },
      ],
    }
    const confirm = capture('post', `/messaging/proposals/${PROPOSAL_ID}/confirm`, () =>
      HttpResponse.json(proposalMessage({ ...withCandidates, status: 'CONFIRMED', resultIssueKey: 'DESIGN-1' })),
    )
    const { user } = openWith(withCandidates, [confirm.handler])
    await user.click(await screen.findByTestId(`proposal-project-${PROPOSAL_ID}`))
    await user.click(await screen.findByRole('option', { name: '디자인팀' }))
    await user.click(screen.getByTestId(`proposal-confirm-${PROPOSAL_ID}`))
    await waitFor(() => expect(confirm.bodies).toEqual([{ projectKey: 'DESIGN' }]))
  })
})

describe('일정 제안 카드', () => {
  // vitest 시간대는 Asia/Seoul — UTC 06:00Z 가 KST 15:00 으로 보여야 한다(나이브 slice 면 06:00).
  const CHANNEL_ID = 9
  const PROPOSAL_ID = 77
  const eventProposal: MessageProposal = {
    id: PROPOSAL_ID,
    proposedByUserId: 1,
    actionType: 'calendar.create_event',
    status: 'PENDING',
    title: '스프린트 리뷰',
    priority: null,
    projectName: null,
    projectKey: null,
    candidates: [],
    resultIssueKey: null,
    startsAt: '2026-07-05T06:00:00Z',
    endsAt: '2026-07-05T07:00:00Z',
    location: null,
    allDay: false,
    conflicts: [{ id: 7, title: '기존 회의', startsAt: '2026-07-05T06:30:00Z', endsAt: '2026-07-05T07:30:00Z' }],
    attendees: null,
  }
  function openWith(handlers: ReturnType<typeof http.post>[] = []) {
    const msg = createMessage({ id: 300, channelId: CHANNEL_ID, authorId: 99, authorName: 'AI 어시스턴트', authorKind: 'AGENT', body: '💡 일정 생성을 제안했어요', proposal: eventProposal })
    return openChannel(createChannel({ id: CHANNEL_ID, member: true }), { messages: { [CHANNEL_ID]: [msg] }, handlers })
  }

  // UTC payload → KST 표시, 충돌 배지, 제목·장소 200자 상한(WP-687), 제목만 고쳐 승인하면 시각 instant 가 그대로 돌아간다.
  test('KST 로 표시하고 충돌 배지·200자 상한, 승인 payload 는 원래 instant 를 보존한다', async () => {
    const confirm = capture<Record<string, unknown>>('post', `/messaging/proposals/${PROPOSAL_ID}/confirm`, () =>
      HttpResponse.json(createMessage({ id: 300, channelId: CHANNEL_ID, authorKind: 'AGENT', proposal: { ...eventProposal, status: 'CONFIRMED', resultIssueKey: 'event:501' } })),
    )
    const { user } = openWith([confirm.handler])
    expect(await screen.findByTestId(`event-proposal-conflicts-${PROPOSAL_ID}`)).toHaveTextContent('충돌 1건')
    expect(screen.getByTestId(`event-proposal-starts-${PROPOSAL_ID}`)).toHaveValue('2026-07-05T15:00')
    expect(screen.getByTestId(`event-proposal-ends-${PROPOSAL_ID}`)).toHaveValue('2026-07-05T16:00')
    const title = screen.getByTestId(`event-proposal-title-${PROPOSAL_ID}`)
    const location = screen.getByTestId(`event-proposal-location-${PROPOSAL_ID}`)
    // 서버 상한 200자 — 입력 칸이 maxLength 로 막는다.
    await user.clear(title)
    await user.paste('가'.repeat(201))
    expect(title).toHaveValue('가'.repeat(200))
    await user.click(location)
    await user.paste('나'.repeat(201))
    expect(location).toHaveValue('나'.repeat(200))
    await user.clear(location)
    await user.clear(title)
    await user.paste('스프린트 리뷰(수정)')
    await user.click(screen.getByTestId(`event-proposal-confirm-${PROPOSAL_ID}`))
    await waitFor(() => expect(confirm.bodies).toHaveLength(1))
    expect(confirm.bodies[0]).toMatchObject({
      title: '스프린트 리뷰(수정)',
      startsAt: '2026-07-05T06:00:00.000Z',
      endsAt: '2026-07-05T07:00:00.000Z',
    })
  })

  // WP-727: 종료가 시작보다 앞이거나 같으면 안내 + aria-invalid + 승인 비활성, 고치면 풀린다.
  test('종료를 시작보다 앞으로 고치면 안내가 뜨고 승인이 막힌다', async () => {
    const confirm = capture('post', `/messaging/proposals/${PROPOSAL_ID}/confirm`)
    openWith([confirm.handler])
    const ends = await screen.findByTestId(`event-proposal-ends-${PROPOSAL_ID}`)
    const button = screen.getByTestId(`event-proposal-confirm-${PROPOSAL_ID}`)
    const setEnds = (v: string) => act(() => {
      // datetime-local 은 user-event 로 칠 수 없다 — 값 바꾸기 이벤트로 넣는다.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(ends, v)
      ends.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(button).toBeEnabled()
    setEnds('2026-07-05T14:30')
    expect(await screen.findByTestId(`event-proposal-range-error-${PROPOSAL_ID}`)).toHaveTextContent('종료는 시작보다 뒤여야 합니다')
    expect(ends).toHaveAttribute('aria-invalid', 'true')
    expect(button).toBeDisabled()
    setEnds('2026-07-05T15:00')
    expect(button).toBeDisabled()
    setEnds('2026-07-05T16:30')
    await waitFor(() => expect(screen.queryByTestId(`event-proposal-range-error-${PROPOSAL_ID}`)).not.toBeInTheDocument())
    expect(button).toBeEnabled()
    expect(confirm.bodies).toHaveLength(0)
  })
})

describe('빈 상태', () => {
  // 메시지 0건 채널은 채널명을 넣은 시작 안내.
  test('메시지 0건 채널은 「이것은 #채널 채널의 시작입니다.」', async () => {
    openChannel(createChannel({ id: 800, name: '테스트채널', memberCount: 1 }))
    expect(await screen.findByTestId('chat-empty-state')).toHaveTextContent('이것은 #테스트채널 채널의 시작입니다.')
  })

  test('#으로 시작하는 채널 이름은 시작 안내에 #을 한 번만 붙인다(WP-2581)', async () => {
    openChannel(createChannel({ id: 800, name: '#테스트해시', memberCount: 1 }))
    const empty = await screen.findByTestId('chat-empty-state')
    expect(empty).toHaveTextContent('이것은 #테스트해시 채널의 시작입니다.')
    expect(screen.getAllByText('#테스트해시').length).toBeGreaterThan(0)
    expect(screen.queryByText(/##테스트해시/)).not.toBeInTheDocument()
    // 탭 제목도 「# 」를 덧붙이지 않는다
    await waitFor(() => expect(document.title).toContain('#테스트해시 · 대화'))
    expect(document.title).not.toContain('# #테스트해시')
  })

  // WP-1859: 초대 권한(OWNER)이 있으면 「멤버 초대」 — 누르면 멤버 패널이 열린다.
  test('OWNER 의 빈 채널은 「멤버 초대」 버튼이 멤버 패널을 연다', async () => {
    const { user } = openChannel(createChannel({ id: 800, name: '테스트채널', memberCount: 1, role: 'OWNER' }))
    const empty = await screen.findByTestId('chat-empty-state')
    await user.click(within(empty).getByRole('button', { name: '멤버 초대' }))
    expect(await screen.findByTestId('channel-members-panel')).toBeInTheDocument()
  })

  // 초대 권한이 없으면 「첫 메시지 보내기」 — 누르면 입력 칸에 초점이 간다.
  test('MEMBER 의 빈 채널은 「멤버 초대」 없이 「첫 메시지 보내기」가 입력 칸에 초점을 준다', async () => {
    const { user } = openChannel(createChannel({ id: 800, name: '테스트채널', memberCount: 1, role: 'MEMBER' }))
    const empty = await screen.findByTestId('chat-empty-state')
    expect(within(empty).queryByRole('button', { name: '멤버 초대' })).not.toBeInTheDocument()
    await user.click(within(empty).getByRole('button', { name: '첫 메시지 보내기' }))
    // 입력기 testid 는 contenteditable 요소 자체에 달린다(RichInput editorProps).
    expect(screen.getByTestId('message-composer-input')).toHaveFocus()
  })

  // 보관된 채널은 보낼 수 없으니 버튼이 없다.
  test('보관된 빈 채널은 버튼이 없다', async () => {
    openChannel(createChannel({ id: 800, name: '테스트채널', memberCount: 1, role: 'OWNER', archived: true }))
    const empty = await screen.findByTestId('chat-empty-state')
    expect(within(empty).queryByRole('button')).not.toBeInTheDocument()
    // 행동이 없으면 action 슬롯의 감싸개(mt-2)도 그리지 않는다 — 설명 아래 빈 여백이 생기지 않게(WP-1859).
    expect(empty.querySelector('.mt-2')).toBeNull()
  })
})

describe('메시지 목록 조회 실패(WP-3052)', () => {
  const CHANNEL_ID = 810
  const channel = () => createChannel({ id: CHANNEL_ID, name: '실패방', memberCount: 1, role: 'OWNER' })
  const messagesPath = `${API}/messaging/channels/${CHANNEL_ID}/messages`

  // 메시지 목록이 데이터 없이 실패하면 빈 영역이 아니라 실패 안내 + 다시 시도다(「이 채널의 시작」으로 오인하지 않게).
  test.each([
    ['500', () => HttpResponse.json({}, { status: 500 })],
    ['연결 끊김', () => HttpResponse.error()],
  ])('메시지 목록이 %s 이면 실패 안내와 다시 시도를 보인다', async (_name, reply) => {
    openChannel(channel(), { handlers: [http.get(messagesPath, reply)] })
    const error = await screen.findByTestId('channel-messages-load-error')
    expect(error).toHaveTextContent('메시지를 불러오지 못했습니다')
    expect(screen.getByTestId('channel-messages-load-error-retry')).toBeInTheDocument()
    expect(screen.queryByText(/채널의 시작입니다/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '멤버 초대' })).not.toBeInTheDocument()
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
    const { user } = openChannel(channel(), { handlers: [handler] })
    try {
      // 다시 부르는 중(pending)에도 안내·초점이 남는다
      await clickRetryAndExpectErrorKept(user, 'channel-messages-load-error', () => calls)
    } finally {
      second.release()
    }
    expect(await screen.findByText(/채널의 시작입니다/)).toBeInTheDocument()
    expect(screen.queryByTestId('channel-messages-load-error')).not.toBeInTheDocument()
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
    const { user } = openChannel(channel(), { handlers: [handler] })
    try {
      await clickRetryAndExpectErrorKept(user, 'channel-messages-load-error', () => calls)
    } finally {
      second.release()
    }
    await waitFor(() => expect(screen.getByTestId('channel-messages-load-error-retry')).not.toHaveAttribute('aria-busy'))
    expect(screen.getByTestId('channel-messages-load-error')).toHaveTextContent('메시지를 불러오지 못했습니다')
    expect(screen.queryByText(/채널의 시작입니다/)).not.toBeInTheDocument()
  })

  // 실패한 채로 보내도 낙관 행이 빈 캐시를 채우지 않는다 — 안내가 사라지고 보낸 메시지 하나만 남으면 대화가 빈 것처럼 보인다.
  test.each([
    ['목록이 계속 실패하면 안내가 남는다', false],
    ['전송 뒤 다시 받은 목록이 성공하면 목록이 보인다', true],
  ])('실패한 채로 메시지를 보내도 %s', async (_name, recovers) => {
    const saved = createMessage({ id: 9811, channelId: CHANNEL_ID, authorId: 1, body: '안녕' })
    let gets = 0
    const send = capture('post', `/messaging/channels/${CHANNEL_ID}/messages`, () => HttpResponse.json(saved, { status: 201 }))
    const list = http.get(messagesPath, () => {
      gets += 1
      if (!recovers || gets === 1) return HttpResponse.json({}, { status: 500 })
      return HttpResponse.json({ items: [saved], nextCursor: null, hasMore: false })
    })
    const { user } = openChannel({ ...channel(), member: true }, { handlers: [list, send.handler] })
    await screen.findByTestId('channel-messages-load-error')
    await user.type(await screen.findByTestId('message-composer-input'), '안녕')
    await user.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(send.bodies).toHaveLength(1))
    // 목록에 낙관 행이 없어 보낸 흔적이 없다 — 전송 성공을 토스트로 알린다(WP-3052 리뷰 후속).
    expect(await screen.findByText('메시지를 보냈습니다 — 목록을 다시 불러오면 대화에 보입니다')).toBeInTheDocument()
    // 전송이 끝나면 목록을 다시 받는다(복구 재조회).
    await waitFor(() => expect(gets).toBe(2))
    if (recovers) {
      expect(await screen.findByTestId('message-body-9811')).toBeInTheDocument()
      expect(screen.queryByTestId('channel-messages-load-error')).not.toBeInTheDocument()
    } else {
      await waitFor(() => expect(screen.getByTestId('channel-messages-load-error-retry')).not.toHaveAttribute('aria-busy'))
      expect(screen.getByTestId('channel-messages-load-error')).toHaveTextContent('메시지를 불러오지 못했습니다')
      expect(screen.queryByTestId('message-body-9811')).not.toBeInTheDocument()
    }
  })
})

describe('입력창 첨부', () => {
  const CHANNEL_ID = 601
  const channel = createChannel({ id: CHANNEL_ID, name: '파일채널', member: true })
  const meta = (fileId: number, name: string, mimeType = 'text/plain') => ({ fileId, originalName: name, mimeType, sizeBytes: 5 })

  // Phase 6: 본문 없이 첨부만으로 보낼 수 있다 — payload {body:'', fileIds}, 비이미지는 파일 카드.
  test('본문 없이 파일만 첨부해도 전송되고 파일 카드가 보인다', async () => {
    const send = capture<{ body: string; fileIds: number[] }>('post', `/messaging/channels/${CHANNEL_ID}/messages`, () =>
      HttpResponse.json(
        createMessage({
          id: 9710, channelId: CHANNEL_ID, authorId: 1, body: '',
          attachments: [{ fileId: 8810, messageId: 9710, originalName: 'spec.pdf', mimeType: 'application/pdf', sizeBytes: 2048, attachedById: 1, attachedByName: '나', attachedAt: '2026-06-03T00:00:00Z' }],
        }),
      ),
    )
    const { user } = openChannel(channel, {
      handlers: [send.handler, http.post(`${API}/messaging/channels/${CHANNEL_ID}/attachments`, () => HttpResponse.json([meta(8810, 'spec.pdf', 'application/pdf')]))],
    })
    await user.upload(await screen.findByTestId('composer-file-input'), new File(['%PDF-1.4'], 'spec.pdf', { type: 'application/pdf' }))
    expect(await screen.findByTestId('composer-attachments')).toHaveTextContent('spec.pdf')
    await waitFor(() => expect(screen.getByTestId('message-composer-submit')).toBeEnabled())
    await user.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(send.bodies).toHaveLength(1))
    expect(send.bodies[0]).toMatchObject({ body: '', fileIds: [8810] })
    expect(await screen.findByTestId('attachment-card-8810')).toHaveTextContent('spec.pdf')
    // 목록이 정상이면 보낸 메시지가 대화에 보이므로 따로 알리지 않는다(WP-3052 리뷰 후속의 토스트는 목록 실패 때만).
    expect(screen.queryByText('메시지를 보냈습니다 — 목록을 다시 불러오면 대화에 보입니다')).not.toBeInTheDocument()
  })

  // #152: 업로드가 끝나기 전엔 전송이 막힌다(「업로드 중…」) — 눌러도 전송 요청이 없고, 끝나면 「보내기」로 돌아온다.
  // 먼저 첨부 하나를 올려 둬 「보낼 것이 있는」 상태(전송 가능)에서 시작해야 업로드 중 차단만 따로 판정된다(E2E 는 글자를 쳐서 만든 상태).
  test('보낼 것이 있어도 업로드 중엔 전송 버튼이 「업로드 중…」으로 막히고 전송 요청이 없다', async () => {
    let calls = 0
    let release!: () => void
    const send = capture('post', `/messaging/channels/${CHANNEL_ID}/messages`)
    const { user } = openChannel(channel, {
      handlers: [
        send.handler,
        http.post(`${API}/messaging/channels/${CHANNEL_ID}/attachments`, async () => {
          const nth = ++calls
          if (nth === 2) await new Promise<void>((r) => (release = r))
          return HttpResponse.json([meta(9000 + nth, nth === 1 ? 'first.txt' : 'test.txt')])
        }),
      ],
    })
    const input = await screen.findByTestId('composer-file-input')
    const submit = screen.getByTestId('message-composer-submit')
    await user.upload(input, new File(['a'], 'first.txt', { type: 'text/plain' }))
    await waitFor(() => expect(submit).toBeEnabled())
    expect(submit).toHaveTextContent('보내기')
    await user.upload(input, new File(['hello'], 'test.txt', { type: 'text/plain' }))
    await waitFor(() => expect(submit).toBeDisabled())
    expect(submit).toHaveTextContent('업로드 중…')
    // 비활성 버튼을 눌러도(원시 클릭) 전송은 나가지 않는다.
    act(() => submit.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await new Promise((r) => setTimeout(r, 100))
    expect(send.bodies).toHaveLength(0)
    release()
    await waitFor(() => expect(submit).toBeEnabled())
    expect(submit).toHaveTextContent('보내기')
  })

  // WP-848: 25MB 를 넘는 파일은 올리지 않고 이름과 함께 알린다 — 같이 고른 작은 파일만 올라가고, 큰 파일만이면 요청이 없다.
  test('25MB 를 넘는 파일은 빼고 알리며, 작은 파일만 업로드한다', async () => {
    const uploaded: string[][] = []
    const { user } = openChannel(channel, {
      handlers: [
        http.post(`${API}/messaging/channels/${CHANNEL_ID}/attachments`, async ({ request }) => {
          // multipart 본문의 파일 파트 수와 크기만 본다 — jsdom FormData 는 파일 이름을 「blob」으로 직렬화해 이름으로는 못 가린다.
          const raw = await request.text()
          uploaded.push([...raw.matchAll(/filename="([^"]+)"/g)].map(() => (raw.length > 1024 * 1024 ? 'big' : 'small')))
          return HttpResponse.json([meta(9101, 'small.txt')])
        }),
      ],
    })
    const big = (name: string) => new File([new Uint8Array(25 * 1024 * 1024 + 1)], name, { type: 'application/octet-stream' })
    const input = await screen.findByTestId('composer-file-input')
    await user.upload(input, [big('big.bin'), new File(['hello'], 'small.txt', { type: 'text/plain' })])
    expect(await screen.findByText('big.bin는 25MB 한도를 초과합니다')).toBeInTheDocument()
    // 업로드는 한 번, 파일 파트는 작은 파일 하나뿐이다(25MB 본문이 실리지 않았다).
    await waitFor(() => expect(uploaded).toEqual([['small']]))
    expect(await screen.findByTestId('composer-attachments')).toHaveTextContent('small.txt')
    expect(screen.getByTestId('composer-attachments')).not.toHaveTextContent('big.bin')
    await user.upload(input, big('only-big.bin'))
    expect(await screen.findByText('only-big.bin는 25MB 한도를 초과합니다')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 200))
    expect(uploaded).toHaveLength(1)
  })

  // WP-1857: 나눠 붙여도 메시지당 10개를 넘기기 전에 막는다 — 받은 파일 수만큼 meta 를 돌려주는 업로드 핸들러.
  const uploadHandler = (calls: number[], { hold, failFirst = false }: { hold?: { nth: number; release: Promise<void> }; failFirst?: boolean } = {}) => {
    let nextId = 7000
    return http.post(`${API}/messaging/channels/${CHANNEL_ID}/attachments`, async ({ request }) => {
      const raw = await request.text()
      const n = [...raw.matchAll(/filename="([^"]+)"/g)].length
      calls.push(n)
      if (failFirst && calls.length === 1) return new HttpResponse(null, { status: 500 })
      if (hold && calls.length === hold.nth) await hold.release
      return HttpResponse.json(Array.from({ length: n }, () => { nextId += 1; return meta(nextId, `f${nextId}.txt`) }))
    })
  }
  const files = (n: number, prefix = 'a') => Array.from({ length: n }, (_, i) => new File(['x'], `${prefix}${i}.txt`, { type: 'text/plain' }))
  const chipCount = () => screen.queryAllByLabelText(/첨부 제거$/).length

  test('첨부가 10개인 채 2개를 더 붙이면 올리지 않고 남은 자리를 알린다', async () => {
    const calls: number[] = []
    const { user } = openChannel(channel, { handlers: [uploadHandler(calls)] })
    const input = await screen.findByTestId('composer-file-input')
    await user.upload(input, files(10))
    await waitFor(() => expect(chipCount()).toBe(10))
    await user.upload(input, files(2, 'b'))
    expect(await screen.findByText('첨부는 메시지당 최대 10개예요 — 더 붙일 수 없어요')).toBeInTheDocument()
    // 개수 검사는 업로드 전에 동기로 거절하므로 토스트가 보인 시점에 요청이 없으면 나가지 않은 것이다.
    expect(calls).toEqual([10])
    expect(chipCount()).toBe(10)
  })

  test('9개 뒤 1개는 받고, 칩을 빼면 다시 붙일 수 있다', async () => {
    const calls: number[] = []
    const { user } = openChannel(channel, { handlers: [uploadHandler(calls)] })
    const input = await screen.findByTestId('composer-file-input')
    await user.upload(input, files(9))
    await waitFor(() => expect(chipCount()).toBe(9))
    await user.upload(input, files(1, 'b'))
    await waitFor(() => expect(chipCount()).toBe(10))
    await user.upload(input, files(1, 'c'))
    expect(await screen.findByText('첨부는 메시지당 최대 10개예요 — 더 붙일 수 없어요')).toBeInTheDocument()
    expect(calls).toEqual([9, 1])
    await user.click(screen.getAllByLabelText(/첨부 제거$/)[0])
    await waitFor(() => expect(chipCount()).toBe(9))
    await user.upload(input, files(1, 'd'))
    await waitFor(() => expect(chipCount()).toBe(10))
    expect(calls).toEqual([9, 1, 1])
  })

  test('업로드 중인 묶음도 세어 겹친 묶음을 막는다', async () => {
    const calls: number[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { user } = openChannel(channel, { handlers: [uploadHandler(calls, { hold: { nth: 1, release: gate } })] })
    const input = await screen.findByTestId('composer-file-input')
    await user.upload(input, files(6))
    await waitFor(() => expect(calls).toEqual([6]))
    await user.upload(input, files(6, 'b'))
    expect(await screen.findByText('첨부는 메시지당 최대 10개예요 — 4개 더 붙일 수 있어요')).toBeInTheDocument()
    // 개수 검사는 업로드 전에 동기로 거절하므로 토스트가 보인 시점에 요청이 없으면 나가지 않은 것이다.
    expect(calls).toEqual([6])
    release()
    await waitFor(() => expect(chipCount()).toBe(6))
  })

  test('25MB 초과는 세지 않고 한도를 본다', async () => {
    const calls: number[] = []
    const { user } = openChannel(channel, { handlers: [uploadHandler(calls)] })
    const input = await screen.findByTestId('composer-file-input')
    await user.upload(input, files(9))
    await waitFor(() => expect(chipCount()).toBe(9))
    const big = new File(['x'], 'big.bin', { type: 'application/octet-stream' })
    Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 + 1 })
    await user.upload(input, [big, new File(['x'], 'small.txt', { type: 'text/plain' })])
    expect(await screen.findByText('big.bin는 25MB 한도를 초과합니다')).toBeInTheDocument()
    await waitFor(() => expect(chipCount()).toBe(10))
    expect(calls).toEqual([9, 1])
    expect(screen.queryByText(/첨부는 메시지당 최대/)).not.toBeInTheDocument()
  })

  test('업로드가 실패한 묶음은 세지 않는다', async () => {
    const calls: number[] = []
    const { user } = openChannel(channel, { handlers: [uploadHandler(calls, { failFirst: true })] })
    const input = await screen.findByTestId('composer-file-input')
    await user.upload(input, files(6))
    await waitFor(() => expect(calls).toEqual([6]))
    // 실패 안내가 뜬 뒤(업로드 중 집계가 내려간 뒤)에 다음 묶음을 붙인다.
    expect(await screen.findByText('첨부 업로드에 실패했습니다')).toBeInTheDocument()
    await user.upload(input, files(10, 'b'))
    await waitFor(() => expect(chipCount()).toBe(10))
    expect(calls).toEqual([6, 10])
  })
})

describe('참여하지 않은 공개 채널 (WP-3635)', () => {
  const CHANNEL_ID = 820
  const root = createMessage({ id: 1, channelId: CHANNEL_ID, authorId: 2, body: '구성원만 보는 대화' })

  /** 구성원 여부를 서버 상태로 둔다 — 상세는 그에 맞춰 답하고, 메시지는 비구성원이면 403 이다. */
  function server(initialMember: boolean, beforeMessages: () => Promise<void> = async () => {}) {
    const state = { member: initialMember, served: 0 }
    const channel = () =>
      createChannel({ id: CHANNEL_ID, name: '공개방', member: state.member, role: state.member ? 'MEMBER' : null })
    const handlers = [
      http.get(`${API}/messaging/channels/${CHANNEL_ID}`, () => HttpResponse.json(channel())),
      http.get(`${API}/messaging/channels/${CHANNEL_ID}/messages`, async () => {
        if (!state.member) return HttpResponse.json({ message: '채널에 참여하지 않은 사용자입니다' }, { status: 403 })
        state.served += 1
        await beforeMessages()
        return HttpResponse.json({ items: [root], nextCursor: null, hasMore: false })
      }),
      http.get(`${API}/messaging/messages/${root.id}/replies`, () =>
        HttpResponse.json({ items: [], nextCursor: null, hasMore: false }),
      ),
      http.post(`${API}/messaging/channels/${CHANNEL_ID}/join`, () => {
        state.member = true
        return new HttpResponse(null, { status: 204 })
      }),
    ]
    return { state, handlers, channel: channel() }
  }

  /** 다른 사람이 이 채널의 구성원을 바꿨다는 서버 이벤트. */
  const pushChannelChanged = (events: ReturnType<typeof chatEvents>) =>
    events.push('resource.changed', {
      resource: 'channel',
      op: 'updated',
      scopeType: 'CHANNEL',
      scopeId: CHANNEL_ID,
      channelId: CHANNEL_ID,
      actorId: 99,
    })

  /** 파일 공간 보장 요청 수를 센다 — 서랍 안의 화면은 보지 않으므로 실패로 답한다. */
  function driveSpaceCounter() {
    let count = 0
    const handler = http.post(`${API}/messaging/channels/${CHANNEL_ID}/drive-space`, () => {
      count += 1
      return HttpResponse.json({ message: 'x' }, { status: 500 })
    })
    return { handler, count: () => count }
  }

  /** 안내만 남고 메시지·오류·입력창·스레드 칸이 없는지. */
  function expectOnlyNotice() {
    expect(screen.getByTestId('channel-join-notice')).toBeInTheDocument()
    expect(screen.queryByText(root.body)).not.toBeInTheDocument()
    expect(screen.queryByTestId('channel-messages-load-error')).not.toBeInTheDocument()
    expect(screen.queryByTestId('message-composer')).not.toBeInTheDocument()
    expect(screen.queryByTestId('composer-blocked-notice')).not.toBeInTheDocument()
    expect(screen.queryByTestId('thread-panel')).not.toBeInTheDocument()
  }

  test('비멤버 공개 채널 — 참여 안내만 보이고 오류·입력창이 없다', async () => {
    const { handlers, channel } = server(false)
    openChannel(channel, { handlers })
    await screen.findByTestId('channel-join-notice')
    expectOnlyNotice()
  })

  test('참여를 누르면 새로고침 없이 메시지와 입력창이 보이고 그 사이 오류 안내가 뜨지 않는다', async () => {
    const held = gate()
    const { state, handlers, channel } = server(false, () => held.promise)
    const { user } = openChannel(channel, { handlers })
    await user.click(await screen.findByTestId('channel-join-notice-btn'))
    try {
      // 참여 뒤 메시지 응답을 받기 전 — 비멤버 때의 403 이 다시 보이면 안 된다.
      await waitFor(() => expect(state.served).toBe(1))
      await waitFor(() => expect(screen.queryByTestId('channel-join-notice')).not.toBeInTheDocument())
      expect(screen.queryByTestId('channel-messages-load-error')).not.toBeInTheDocument()
    } finally {
      held.release()
    }
    expect(await screen.findByText(root.body)).toBeInTheDocument()
    expect(await screen.findByTestId('message-composer-input')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-join-notice')).not.toBeInTheDocument()
    // 누른 단추가 사라져도 초점이 문서 맨 위로 빠지지 않고 대화 칸에 남는다.
    expect(screen.getByTestId('channel-column')).toHaveFocus()
  })

  test('참여하면 상세 재조회를 기다리지 않고 바로 대화로 바뀐다', async () => {
    const held = gate()
    const { state, handlers, channel } = server(false)
    const { user, queryClient } = openChannel(channel, {
      handlers: [
        // 참여 뒤의 상세 재조회는 늦게 온다 — 그 전에도 안내가 남지 않아야 한다.
        http.get(`${API}/messaging/channels/${CHANNEL_ID}`, async () => {
          if (state.member) await held.promise
          return HttpResponse.json({ ...channel, member: state.member, role: state.member ? 'MEMBER' : null })
        }),
        ...handlers,
      ],
    })
    try {
      await user.click(await screen.findByTestId('channel-join-notice-btn'))
      expect(await screen.findByText(root.body)).toBeInTheDocument()
      expect(queryClient.getQueryData(messagingKeys.detail(CHANNEL_ID))).toMatchObject({ member: true, role: 'MEMBER' })
      expect(screen.queryByTestId('channel-join-notice')).not.toBeInTheDocument()
    } finally {
      held.release()
    }
  })

  test('참여가 거절되면 상세를 다시 받아, 그 사이 보관된 채널은 안내가 사라진다', async () => {
    const { channel } = server(false)
    let archived = false
    const { user } = openChannel(channel, {
      handlers: [
        http.get(`${API}/messaging/channels/${CHANNEL_ID}`, () => HttpResponse.json({ ...channel, archived })),
        http.post(`${API}/messaging/channels/${CHANNEL_ID}/join`, () => {
          archived = true
          return HttpResponse.json({ message: '보관된 채널입니다' }, { status: 409 })
        }),
      ],
    })
    await user.click(await screen.findByTestId('channel-join-notice-btn'))
    await waitFor(() => expect(screen.queryByTestId('channel-join-notice')).not.toBeInTheDocument())
  })

  test('스스로 나가면 /chat 으로 옮기기 전에 상세가 먼저 바뀌어도 참여 안내가 비치지 않는다', async () => {
    const held = gate()
    const { state, handlers, channel } = server(true)
    const { user, queryClient, location } = openChannel(channel, {
      handlers: [
        http.post(`${API}/messaging/channels/${CHANNEL_ID}/leave`, async () => {
          state.member = false
          await held.promise
          return new HttpResponse(null, { status: 204 })
        }),
        ...handlers,
      ],
    })
    await screen.findByText(root.body)
    await user.click(screen.getByTestId('channel-members-btn'))
    await user.click(await screen.findByTestId('channel-leave-btn'))
    try {
      await user.click(await screen.findByTestId('channel-leave-confirm'))
      await waitFor(() => expect(state.member).toBe(false))
      // 서버의 채널 변경 이벤트가 나가기 응답보다 먼저 온 순서.
      await act(() => queryClient.invalidateQueries({ queryKey: messagingKeys.detail(CHANNEL_ID) }))
      expect(queryClient.getQueryData(messagingKeys.detail(CHANNEL_ID))).toMatchObject({ member: false })
      await new Promise((r) => setTimeout(r, 50))
      expect(screen.queryByTestId('channel-join-notice')).not.toBeInTheDocument()
      // 열려 있는 멤버 창에도 「채널 참여」가 비치지 않는다 — 눌리면 방금 나간 채널에 다시 들어간다.
      expect(screen.queryByTestId('channel-join-btn')).not.toBeInTheDocument()
      expect(screen.getByTestId('channel-files-button')).toBeInTheDocument()
    } finally {
      held.release()
    }
    await waitFor(() => expect(location()).toBe('/chat'))
  })

  test('나간 채널을 곧바로 다시 열면 상세 재조회를 기다리지 않고 옛 대화 대신 참여 안내가 보인다', async () => {
    const held = gate()
    const { state, handlers, channel } = server(true)
    const { user, location } = openChannel(channel, {
      handlers: [
        http.post(`${API}/messaging/channels/${CHANNEL_ID}/leave`, () => {
          state.member = false
          return new HttpResponse(null, { status: 204 })
        }),
        // 나간 뒤의 상세 재조회는 늦게 온다.
        http.get(`${API}/messaging/channels/${CHANNEL_ID}`, async () => {
          if (!state.member) await held.promise
          return HttpResponse.json({ ...channel, member: state.member, role: state.member ? 'MEMBER' : null })
        }),
        ...handlers,
      ],
    })
    await screen.findByText(root.body)
    await user.click(screen.getByTestId('channel-members-btn'))
    await user.click(await screen.findByTestId('channel-leave-btn'))
    await user.click(await screen.findByTestId('channel-leave-confirm'))
    await waitFor(() => expect(location()).toBe('/chat'))
    await waitFor(() => expect(screen.queryByTestId('channel-column')).not.toBeInTheDocument())
    try {
      await goBack()
      await screen.findByTestId('channel-column')
      expectOnlyNotice()
    } finally {
      held.release()
    }
  })

  test('파일 서랍을 연 채 내보내지면 서랍이 닫혀 참여 안내가 드러나고 초점이 대화 칸으로 간다', async () => {
    const events = chatEvents()
    const { state, handlers, channel } = server(true)
    const driveSpace = driveSpaceCounter()
    const { user, location } = openChannel(channel, {
      events: events.handler,
      handlers: [...handlers, driveSpace.handler],
    })
    await user.click(await screen.findByTestId('channel-files-button'))
    await screen.findByTestId('drive-space-drawer')
    await waitFor(() => expect(driveSpace.count()).toBe(1))
    state.member = false
    await pushChannelChanged(events)
    await screen.findByTestId('channel-join-notice')
    await waitFor(() => expect(screen.queryByTestId('drive-space-drawer')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('channel-column')).toHaveFocus())

    // 주소의 열림 표시도 지워, 다시 참여한 순간 서랍이 저절로 열리지 않는다.
    await waitFor(() => expect(location()).toBe(`/chat/channels/${CHANNEL_ID}`))
    await user.click(screen.getByTestId('channel-join-notice-btn'))
    expect(await screen.findByText(root.body)).toBeInTheDocument()
    expect(screen.queryByTestId('drive-space-drawer')).not.toBeInTheDocument()
    expect(driveSpace.count()).toBe(1)
  })

  test('구성원이 아니면 주소에 ?files=1 이 있어도 서랍을 열지도 공간을 요청하지도 않는다', async () => {
    const { handlers, channel } = server(false)
    const driveSpace = driveSpaceCounter()
    renderChat(`/chat/channels/${CHANNEL_ID}?files=1`, {
      channels: [channel],
      handlers: [...handlers, driveSpace.handler],
    })
    await screen.findByTestId('channel-join-notice')
    expect(screen.queryByTestId('drive-space-drawer')).not.toBeInTheDocument()
    expect(driveSpace.count()).toBe(0)
  })

  test('보던 중 내보내지면 옛 메시지·스레드·입력창이 사라지고 안내로 바뀌며, 다시 초대되면 메시지가 돌아온다', async () => {
    const events = chatEvents()
    const { state, handlers, channel } = server(true)
    renderChat(`/chat/channels/${CHANNEL_ID}?thread=${root.id}`, { channels: [channel], handlers, events: events.handler })
    expect(await screen.findByTestId('thread-panel')).toBeInTheDocument()
    const changed = () => pushChannelChanged(events)

    const input = await within(screen.getByTestId('channel-column')).findByTestId('message-composer-input')
    act(() => input.focus())
    state.member = false
    await changed()
    await screen.findByTestId('channel-join-notice')
    await waitFor(expectOnlyNotice)
    // 쓰던 입력창이 사라져도 초점이 문서 맨 위로 빠지지 않는다.
    expect(screen.getByTestId('channel-column')).toHaveFocus()

    state.member = true
    await changed()
    expect((await screen.findAllByText(root.body)).length).toBeGreaterThan(0)
    // 주소에 ?thread 가 남아 스레드 칸(답글 입력창 포함)도 다시 열리므로 채널 컬럼 안에서 본다.
    expect(await within(screen.getByTestId('channel-column')).findByTestId('message-composer-input')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-join-notice')).not.toBeInTheDocument()
    expect(screen.queryByTestId('channel-messages-load-error')).not.toBeInTheDocument()
  })
})
