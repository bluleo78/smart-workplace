// 채널 머리 줄 접기(WP-3657) — 제목 자리가 모자란 판정(folded)이 서면 「파일」·「설정」 항목이 ⋯ 하나로 모인다.
// 접을지 말지의 폭 판정은 jsdom 이 못 재므로 useHeaderDensity 만 대신하고, 실제 폭은 E2E(chat-channel-crud @layout)가 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { API, renderChat } from '@/test/kits/chat/testkit-b5'
import type { ChannelResponse } from '@/types/messaging'

import { createChannel } from '../../../e2e/factories/messaging.factory'

// 화면이 떠 있는 채 접힘을 바꿀 수 있게 구독 가능한 값으로 둔다.
const density = vi.hoisted(() => {
  let folded = false
  const listeners = new Set<() => void>()
  return {
    get: () => folded,
    set(next: boolean) {
      folded = next
      listeners.forEach((listener) => listener())
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
})

vi.mock('@/components/layout/HeaderDensityContext', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react')
  return {
    ...(await importOriginal<typeof import('@/components/layout/HeaderDensityContext')>()),
    useHeaderDensity: () => ({ folded: useSyncExternalStore(density.subscribe, density.get), circle: false, docked: false }),
  }
})

/** 채널 화면을 열고 머리 줄을 돌려준다. */
async function openChannel(channel: ChannelResponse, opts: Omit<NonNullable<Parameters<typeof renderChat>[1]>, 'channels'> = {}) {
  const view = renderChat(`/chat/channels/${channel.id}`, { ...opts, channels: [channel] })
  return { ...view, header: await screen.findByTestId('channel-header') }
}

/** ⋯ 메뉴를 열고 항목 글자를 순서대로 돌려준다. */
async function menuTexts(user: Awaited<ReturnType<typeof openChannel>>['user']) {
  await user.click(screen.getByTestId('mobile-header-more'))
  const items = within(screen.getByTestId('mobile-header-more-menu')).getAllByRole('menuitem')
  return items.map((item) => item.textContent?.trim())
}

afterEach(() => {
  density.set(false)
  vi.restoreAllMocks()
})

describe('채널 머리 줄 접기', () => {
  test('접히면 파일·설정 항목이 ⋯ 메뉴 하나에 평평하게 들어간다', async () => {
    density.set(true)
    const { user } = await openChannel(createChannel({ id: 61, name: '소유방', role: 'OWNER', member: true }))
    expect(screen.queryByTestId('channel-settings-btn')).not.toBeInTheDocument()
    expect(await menuTexts(user)).toEqual(['파일', '이름 변경', '보관'])
    await user.click(screen.getByTestId('channel-rename-action'))
    expect(await screen.findByRole('dialog')).toHaveTextContent('이름 변경')
  })

  // 항목이 하나면 ⋯ 메뉴는 글자 단추로 바로 두지만, 접힌 데스크톱에서는 제목 자리를 지키려 메뉴에 남긴다.
  test('일반 멤버는 접혀도 파일이 ⋯ 안에 있다', async () => {
    density.set(true)
    await openChannel(createChannel({ id: 62, name: '멤버방', role: 'MEMBER', member: true }))
    expect(screen.getByTestId('mobile-header-more')).toBeInTheDocument()
    expect(screen.queryByTestId('mobile-header-inline-action')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('mobile-header-more-menu')).getByTestId('channel-files-button')).toBeInTheDocument()
  })

  test('펴져 있으면 파일·설정 단추가 그대로 보인다', async () => {
    await openChannel(createChannel({ id: 63, name: '넓은방', role: 'OWNER', member: true }))
    expect(screen.queryByTestId('mobile-header-more')).not.toBeInTheDocument()
    expect(screen.getByTestId('channel-files-button')).toBeInTheDocument()
    expect(screen.getByTestId('channel-settings-btn')).toBeInTheDocument()
  })

  test('할 수 있는 것이 없으면 단추 자리도 없다', async () => {
    density.set(true)
    const { header } = await openChannel(
      createChannel({ id: 64, name: '보관공개', visibility: 'PUBLIC', archived: true, role: null, member: false }),
    )
    expect(within(header).queryByTestId('mobile-header-more')).not.toBeInTheDocument()
    expect(header.querySelector('[data-ai-actions]')).toBeNull()
  })

  test('접힌 시스템 관리자 메뉴는 파일·이름 변경·보관·채널 삭제 순서다', async () => {
    density.set(true)
    const { user } = await openChannel(createChannel({ id: 65, name: '관리방', role: 'OWNER', member: true }), {
      auth: { isAdmin: true },
    })
    expect(await menuTexts(user)).toEqual(['파일', '이름 변경', '보관', '채널 삭제'])
  })

  test('접힌 보관 채널 메뉴에는 보관 해제가 있다', async () => {
    density.set(true)
    const { user } = await openChannel(createChannel({ id: 66, name: '보관방', archived: true, role: 'OWNER', member: true }))
    expect(await menuTexts(user)).toEqual(['파일', '보관 해제'])
  })

  test('접힌 동안만 멤버 수 단추의 왼쪽 여백이 빠진다', async () => {
    await openChannel(createChannel({ id: 67, name: '여백방', role: 'MEMBER', member: true }))
    const members = screen.getByTestId('channel-members-btn')
    expect(members).toHaveClass('ml-2')
    act(() => density.set(true))
    expect(members).not.toHaveClass('ml-2')
    expect(members).toHaveClass('px-1')
    act(() => density.set(false))
    expect(members).toHaveClass('ml-2')
    expect(members).not.toHaveClass('px-1')
  })
})

// 파일 창을 연 채 도움말·AI 패널을 여닫으면 접힘이 바뀌어 연 단추가 DOM 에서 사라진다 — 닫으면 지금 보이는 단추로 돌아와야 한다.
describe('파일 창을 연 채 접힘이 바뀐 뒤 닫기', () => {
  const channel = createChannel({ id: 68, name: '파일방', role: 'OWNER', member: true })
  const space = { id: 6800, type: 'CHANNEL', name: '파일방', ownerId: 1, role: 'EDITOR', archived: false, createdAt: '2026-06-01T00:00:00Z' }
  const handlers = [
    http.post(`${API}/messaging/channels/${channel.id}/drive-space`, () => HttpResponse.json({ spaceId: space.id, archived: false })),
    http.get(`${API}/drive/spaces/${space.id}`, () => HttpResponse.json(space)),
    http.get(`${API}/drive/spaces/${space.id}/items`, () => HttpResponse.json({ folders: [], files: [] })),
  ]

  /** jsdom 은 레이아웃이 없다 — 닫힌 ⋯ 메뉴(hidden) 안의 항목은 브라우저처럼 「안 보임」으로 답하게 한다. */
  function mimicHiddenMenu() {
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      return (this.closest('.hidden') ? [] : [new DOMRect(0, 0, 1, 1)]) as unknown as DOMRectList
    })
  }

  async function closeDrawer(user: Awaited<ReturnType<typeof openChannel>>['user']) {
    await within(screen.getByTestId('drive-space-drawer')).findByTestId('drive-page')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('drive-space-drawer')).not.toBeInTheDocument())
  }

  test('펴진 「파일」 단추로 연 뒤 접히면 초점이 ⋯ 로 간다', async () => {
    mimicHiddenMenu()
    const { user } = await openChannel(channel, { handlers })
    await user.click(screen.getByTestId('channel-files-button'))
    await screen.findByTestId('drive-space-drawer')
    act(() => density.set(true))
    await closeDrawer(user)
    await waitFor(() => expect(screen.getByTestId('mobile-header-more')).toHaveFocus())
  })

  test('⋯ 에서 연 뒤 펴지면 초점이 「파일」 단추로 간다', async () => {
    mimicHiddenMenu()
    density.set(true)
    const { user } = await openChannel(channel, { handlers })
    await user.click(screen.getByTestId('mobile-header-more'))
    await user.click(screen.getByTestId('channel-files-button'))
    await screen.findByTestId('drive-space-drawer')
    act(() => density.set(false))
    await closeDrawer(user)
    await waitFor(() => expect(screen.getByTestId('channel-files-button')).toHaveFocus())
  })

  // 창이 닫힌 순간 머리 줄이 펴져 있다가 곧 다시 접히면 방금 초점을 받은 「파일」 단추가 사라진다 — ⋯ 로 옮긴다.
  test('닫은 직후 다시 접히면 초점이 ⋯ 로 간다', async () => {
    mimicHiddenMenu()
    const { user } = await openChannel(channel, { handlers })
    await user.click(screen.getByTestId('channel-files-button'))
    await screen.findByTestId('drive-space-drawer')
    await closeDrawer(user)
    await waitFor(() => expect(screen.getByTestId('channel-files-button')).toHaveFocus())
    act(() => density.set(true))
    expect(screen.getByTestId('mobile-header-more')).toHaveFocus()
  })

  test('닫은 뒤 다른 곳을 누르고 나서 접히면 초점을 가져오지 않는다', async () => {
    mimicHiddenMenu()
    const { user } = await openChannel(channel, { handlers })
    await user.click(screen.getByTestId('channel-files-button'))
    await screen.findByTestId('drive-space-drawer')
    await closeDrawer(user)
    await waitFor(() => expect(screen.getByTestId('channel-files-button')).toHaveFocus())
    await user.click(document.body)
    act(() => density.set(true))
    expect(screen.getByTestId('mobile-header-more')).not.toHaveFocus()
  })
})
