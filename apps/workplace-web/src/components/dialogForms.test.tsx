// 여러 화면의 폼 대화상자 공통 동작 — 화면 컴포넌트 테스트(WP-971, WP-995).
// 닫았다 다시 열면 입력이 남지 않음(#178, 역할 추가), 필수 칸 표시 *(외부 연락처), 제출 중 「… 중…」 표시·비활성(#131, 채널 만들기·이름 바꾸기)은
// 브라우저 없이 판정되므로 e2e/pages/dialog-state-reset.spec.ts · required-field-indicators.spec.ts · submit-loading-state.spec.ts 에서 옮겼다.
// 이슈·프로젝트 만들기 대화상자의 같은 판정은 src/pages/projects/issueCreateValidation.test.tsx · projectCreateValidation.test.tsx 에 있다.
// 대화상자(또는 대화상자를 가진 가장 작은 화면)만 renderScreen 으로 띄운다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { CalendarEditDialog } from '@/components/calendar/CalendarEditDialog'
import { CreateChannelModal } from '@/components/chat/CreateChannelModal'
import { RenameChannelModal } from '@/components/chat/RenameChannelModal'
import { ExternalContactFormDialog } from '@/components/contacts/ExternalContactFormDialog'
import RoleListPage from '@/pages/admin/RoleListPage'
import { renderScreen } from '@/test/renderScreen'
import type { Calendar, CalendarRequest } from '@/types/calendar'
import type { ExternalContactDetail } from '@/types/contact'
import type { RoleResponse } from '@/types/role'

import { calendar as makeCalendar } from '../../e2e/factories/calendar.factory'
import { externalDetail } from '../../e2e/factories/contacts.factory'
import { createChannel } from '../../e2e/factories/messaging.factory'

/** 외부 연락처 대화상자가 열리면 받는 소속 추천 후보(WP-3320) — 추천을 보지 않는 테스트는 빈 목록. */
const emptyContactFacets = http.get('/api/v1/contacts/facets', () =>
  HttpResponse.json({ organizations: [], titles: [], organizationCounts: [] }),
)

/** 응답을 붙잡아 두는 지연 — release() 전까지 요청이 끝나지 않아 「제출 중」 상태를 관찰할 수 있다. */
function hold() {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  return { held, release }
}

describe('역할 추가 대화상자 (#178)', () => {
  const roles: RoleResponse[] = [
    { id: 1, name: 'ADMIN', description: '시스템 관리자', isSystem: true },
    { id: 2, name: 'USER', description: '일반 사용자', isSystem: true },
  ]

  test('Escape 로 닫고 다시 열면 역할 이름이 비어 있다', async () => {
    const { user } = renderScreen(<RoleListPage />, {
      path: '/settings/roles',
      handlers: [http.get('/api/v1/roles', () => HttpResponse.json(roles))],
      auth: { isAdmin: true },
    })
    await user.click(await screen.findByRole('button', { name: '역할 추가' }))
    await screen.findByRole('dialog', { name: '새 역할 생성' })
    await user.click(screen.getByLabelText('역할 이름'))
    await user.paste('테스트 역할')
    expect(screen.getByLabelText('역할 이름')).toHaveValue('테스트 역할')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '새 역할 생성' })).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: '역할 추가' }))
    await screen.findByRole('dialog', { name: '새 역할 생성' })
    expect(screen.getByLabelText('역할 이름')).toHaveValue('')
  })
})

describe('외부 연락처 대화상자 — 필수 표시', () => {
  // FormField 의 required 가 라벨 끝에 붉은 별표(text-destructive *)를 그린다 — 이름만 필수다.
  test('이름 라벨에 필수 표시(*)가 있다', async () => {
    renderScreen(<ExternalContactFormDialog open onOpenChange={() => {}} />, { handlers: [emptyContactFacets] })
    const dialog = await screen.findByTestId('external-contact-dialog')
    const label = dialog.querySelector('label[for="c-name"]') as HTMLElement
    expect(label).toHaveTextContent('*')
    expect(label.querySelector('span.text-destructive')).toHaveTextContent('*')
  })
})

describe('외부 연락처 대화상자 — 소속 입력 추천 (WP-3320)', () => {
  /** 소속 후보와 생성 요청 바디를 모으는 핸들러와 함께 새 연락처 대화상자를 띄운다. */
  function renderCreate() {
    const bodies: unknown[] = []
    const r = renderScreen(<ExternalContactFormDialog open onOpenChange={() => {}} />, {
      handlers: [
        http.get('/api/v1/contacts/facets', () =>
          HttpResponse.json({ organizations: ['가나상사', '다라물산'], titles: [], organizationCounts: [] }),
        ),
        http.post('/api/v1/contacts/external', async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json(externalDetail({ id: 8 }))
        }),
      ],
    })
    return { ...r, bodies }
  }

  test('「소속」 칸이 기존 소속 목록(datalist)에 이어져 있다', async () => {
    renderCreate()
    const input = await screen.findByTestId('c-org')
    await waitFor(() => {
      const list = document.getElementById(input.getAttribute('list') ?? '')
      const values = Array.from(list?.querySelectorAll('option') ?? [], (o) => o.value)
      expect(values).toEqual(['가나상사', '다라물산'])
    })
  })

  test('목록에 없는 새 소속도 입력한 그대로 저장한다', async () => {
    const { user, bodies } = renderCreate()
    await user.click(await screen.findByTestId('c-name'))
    await user.paste('박외부')
    await user.click(screen.getByTestId('c-org'))
    await user.paste('마바 연구소')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ name: '박외부', organization: '마바 연구소' })
  })
})

describe('외부 연락처 수정 — 저장된 옛 형식 이메일 (WP-2837 리뷰 후속)', () => {
  // 규칙을 좁히기 전에 저장된 따옴표 로컬 파트 이메일. 지금 규칙으로는 거절되는 값이다.
  const contact = externalDetail({ id: 7, name: '박외부', email: '"a"@x.com', phone: '010-1', visibility: 'SHARED' })

  /** PATCH 바디·force 값을 모으는 핸들러와 함께 수정 대화상자를 띄운다. duplicateFirst 면 강행(force=true) 전까지 409 로 답한다. */
  function renderEdit({ duplicateFirst = false } = {}) {
    const bodies: unknown[] = []
    const forced: string[] = []
    const r = renderScreen(<ExternalContactFormDialog open onOpenChange={() => {}} contact={contact} />, {
      handlers: [
        emptyContactFacets,
        http.patch('/api/v1/contacts/external/7', async ({ request }) => {
          bodies.push(await request.json())
          const force = new URL(request.url).searchParams.get('force') ?? ''
          forced.push(force)
          if (duplicateFirst && force !== 'true') return HttpResponse.json({ message: '중복' }, { status: 409 })
          return HttpResponse.json({ ...contact, phone: '010-2' })
        }),
      ],
    })
    return { ...r, bodies, forced }
  }

  test('이메일을 그대로 두고 전화만 고치면 칸 오류 없이 저장되고 PATCH 에 이메일이 없다', async () => {
    const { user, bodies } = renderEdit()
    const phone = await screen.findByTestId('c-phone')
    await user.clear(phone)
    await user.paste('010-2')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    // 바뀐 칸만 보낸다(WP-3637)
    expect(bodies[0]).toEqual({ phone: '010-2' })
    expect(screen.queryByText('유효한 이메일을 입력하세요')).not.toBeInTheDocument()
  })

  test('중복 경고(409) 뒤 「그래도 수정」으로 강행할 때도 그대로인 이메일은 PATCH 에 없다', async () => {
    const { user, bodies, forced } = renderEdit({ duplicateFirst: true })
    await user.click(await screen.findByTestId('c-phone'))
    await user.paste('9')
    await user.click(screen.getByTestId('c-save'))
    await user.click(await screen.findByTestId('contact-duplicate-confirm'))
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(forced).toEqual(['false', 'true'])
    expect(bodies[1]).toEqual({ phone: '010-19' })
  })

  test('이메일을 다른 잘못된 값으로 바꾸면 칸 아래 안내가 뜨고 요청하지 않는다', async () => {
    const { user, bodies } = renderEdit()
    const email = await screen.findByTestId('c-email')
    await user.clear(email)
    await user.paste('a..b@x.com')
    await user.click(screen.getByTestId('c-save'))
    expect(await screen.findByText('유효한 이메일을 입력하세요')).toBeInTheDocument()
    expect(bodies).toHaveLength(0)
  })

  test('이메일을 올바른 새 값으로 바꾸면 PATCH 에 새 이메일을 보낸다', async () => {
    const { user, bodies } = renderEdit()
    const email = await screen.findByTestId('c-email')
    await user.clear(email)
    await user.paste('new@x.com')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ email: 'new@x.com' })
  })
})

describe('외부 연락처 수정 — 편집 중 다른 곳의 저장 (WP-3637)', () => {
  const base = externalDetail({ id: 7, name: '박외부', phone: '010-1', notes: '옛 메모', visibility: 'PERSONAL' })

  /**
   * 열림 여부와 contact 를 바꿔 끼울 수 있는 래퍼 — 상세 패널이 재조회 때마다 새 객체를 넘기는 것을 흉내낸다.
   * duplicateFirst 면 강행(force=true) 전까지 409 로 답한다.
   */
  function renderLive({ duplicateFirst = false, initial = base, hold = Promise.resolve() } = {}) {
    const bodies: unknown[] = []
    // 다른 연락처(8)로 간 PATCH — 409 강행이 엉뚱한 곳에 가지 않는지 본다.
    const otherBodies: unknown[] = []
    let setContact!: (c: ExternalContactDetail) => void
    let setOpen!: (open: boolean) => void
    function Harness() {
      const [contact, changeContact] = useState(initial)
      const [open, changeOpen] = useState(true)
      setContact = changeContact
      setOpen = changeOpen
      return <ExternalContactFormDialog open={open} onOpenChange={changeOpen} contact={contact} />
    }
    const r = renderScreen(<Harness />, {
      handlers: [
        emptyContactFacets,
        http.patch('/api/v1/contacts/external/7', async ({ request }) => {
          bodies.push(await request.json())
          await hold
          if (duplicateFirst && new URL(request.url).searchParams.get('force') !== 'true') {
            return HttpResponse.json({ message: '중복' }, { status: 409 })
          }
          return HttpResponse.json(base)
        }),
        http.patch('/api/v1/contacts/external/8', async ({ request }) => {
          otherBodies.push(await request.json())
          return HttpResponse.json(base)
        }),
      ],
    })
    /** 다른 곳에서 저장돼 재조회된 새 객체를 넘긴다. */
    const refetch = (over: Partial<ExternalContactDetail>) =>
      act(() => setContact({ ...initial, updatedAt: '2026-06-04T00:00:00Z', ...over }))
    const reopen = () => {
      act(() => setOpen(false))
      act(() => setOpen(true))
    }
    /** 창을 연 채 다른 연락처로 바꿔 넘긴다. */
    const switchTo = (next: ExternalContactDetail) => act(() => setContact(next))
    return { ...r, bodies, otherBodies, refetch, reopen, switchTo }
  }

  /** 칸의 값을 바꾼다. */
  const fill = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } })
  const notice = () => screen.getByTestId('c-remote-change')

  test('손대지 않은 칸은 새 값으로 바꾸고, 적던 메모는 남기고, 바꾼 칸을 알린다', async () => {
    const { refetch } = renderLive()
    await screen.findByTestId('c-notes')
    expect(notice()).toHaveTextContent('')
    fill('c-notes', '적던 메모')
    refetch({ phone: '010-9' })
    expect(screen.getByTestId('c-notes')).toHaveValue('적던 메모')
    expect(screen.getByTestId('c-phone')).toHaveValue('010-9')
    expect(notice()).toHaveAttribute('role', 'status')
    expect(notice()).toHaveTextContent('창을 연 뒤 다른 곳에서 이 연락처를 고쳤습니다.')
    expect(notice()).toHaveTextContent('새 값으로 바꾼 칸: 전화')
    expect(notice()).not.toHaveTextContent('입력하신 값을 남긴 칸')
  })

  test('같은 칸이 부딪히면 내 값을 남기고 덮어쓴다고 알리며, 저장하면 내 값을 보낸다', async () => {
    const { user, bodies, refetch } = renderLive()
    await screen.findByTestId('c-notes')
    fill('c-notes', '내 메모')
    refetch({ notes: '상대 메모' })
    expect(screen.getByTestId('c-notes')).toHaveValue('내 메모')
    expect(notice()).toHaveTextContent('입력하신 값을 남긴 칸: 메모 (저장하면 상대가 고친 값을 덮어씁니다)')
    expect(notice()).not.toHaveTextContent('새 값으로 바꾼 칸')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toEqual([{ notes: '내 메모' }]))
  })

  test('여러 번 바뀌면 목록이 쌓이고, 남긴 칸은 바꾼 칸에서 빠진다', async () => {
    const { refetch } = renderLive()
    await screen.findByTestId('c-notes')
    refetch({ phone: '010-9' })
    refetch({ phone: '010-9', notes: '상대 메모' })
    expect(notice()).toHaveTextContent('새 값으로 바꾼 칸: 전화, 메모')
    fill('c-phone', '010-5')
    refetch({ phone: '010-8', notes: '상대 메모' })
    expect(notice()).toHaveTextContent('새 값으로 바꾼 칸: 메모')
    expect(notice()).not.toHaveTextContent('바꾼 칸: 전화')
    expect(notice()).toHaveTextContent('입력하신 값을 남긴 칸: 전화')
  })

  test('남긴 칸이 상대도 같은 값이 되면 덮어쓴다는 안내를 거둔다', async () => {
    const { refetch } = renderLive()
    await screen.findByTestId('c-notes')
    fill('c-notes', '내 메모')
    refetch({ notes: '상대 메모' })
    refetch({ notes: '내 메모' })
    expect(notice()).toHaveTextContent('')
  })

  test('상대가 내 값과 같은 값을 저장한 뒤 또 바꿔도 내가 친 값은 남는다', async () => {
    const { refetch } = renderLive()
    await screen.findByTestId('c-phone')
    fill('c-phone', '010-5')
    refetch({ phone: '010-5' })
    refetch({ phone: '010-6' })
    expect(screen.getByTestId('c-phone')).toHaveValue('010-5')
    expect(notice()).toHaveTextContent('입력하신 값을 남긴 칸: 전화')
  })

  test('공개 범위만 고른 뒤 재조회돼도 고른 값이 남는다', async () => {
    const { user, refetch } = renderLive()
    await user.click(await screen.findByTestId('c-visibility'))
    await user.click(await screen.findByRole('option', { name: '공유' }))
    refetch({ phone: '010-9' })
    expect(screen.getByTestId('c-visibility')).toHaveTextContent('공유')
    expect(notice()).not.toHaveTextContent('공개 범위')
  })

  test('칸 값이 같고 updatedAt 만 다른 재조회에는 안내가 없다', async () => {
    const { refetch } = renderLive()
    await screen.findByTestId('c-notes')
    fill('c-notes', '적던 메모')
    refetch({})
    expect(screen.getByTestId('c-notes')).toHaveValue('적던 메모')
    expect(notice()).toHaveTextContent('')
  })

  test('내 입력과 같은 값이 오면(내 저장의 재조회) 앞뒤 공백이 달라도 안내가 없다', async () => {
    const { refetch } = renderLive()
    await screen.findByTestId('c-notes')
    fill('c-phone', '010-5')
    fill('c-notes', '내 메모 ')
    refetch({ phone: '010-5', notes: '내 메모' })
    expect(notice()).toHaveTextContent('')
  })

  test('409 확인창이 뜬 사이 전화가 바뀌어도 강행 PATCH 는 제출 때 고친 칸만 보낸다', async () => {
    const { user, bodies, refetch } = renderLive({ duplicateFirst: true })
    await screen.findByTestId('c-notes')
    fill('c-notes', '내 메모')
    await user.click(screen.getByTestId('c-save'))
    await screen.findByTestId('contact-duplicate-dialog')
    refetch({ phone: '010-9' })
    await user.click(screen.getByTestId('contact-duplicate-confirm'))
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toEqual({ notes: '내 메모' })
  })

  test('닫았다 다시 열면 최신 값이고 안내가 없다', async () => {
    const { refetch, reopen } = renderLive()
    await screen.findByTestId('c-notes')
    fill('c-notes', '적던 메모')
    refetch({ phone: '010-9', notes: '상대 메모' })
    reopen()
    expect(await screen.findByTestId('c-notes')).toHaveValue('상대 메모')
    expect(screen.getByTestId('c-phone')).toHaveValue('010-9')
    expect(notice()).toHaveTextContent('')
  })

  /**
   * 입력 없이 칸을 지나간다. react-hook-form 은 blur 때 DOM 값을 다시 읽는데, 브라우저의 textarea 는 CRLF 를 LF 로 돌려준다.
   * jsdom 은 textarea 를 다듬지 않아 여기서 브라우저처럼 넣는다(type=email 의 앞뒤 공백 제거는 jsdom 도 한다).
   */
  async function passThrough(user: ReturnType<typeof renderLive>['user'], testId: string) {
    const field = (await screen.findByTestId(testId)) as HTMLInputElement | HTMLTextAreaElement
    await user.click(field)
    if (field instanceof HTMLTextAreaElement) field.value = field.value.replace(/\r\n/g, '\n')
    await user.tab()
  }

  test.each([
    { label: '메모', testId: 'c-notes', key: 'notes', stored: 'a\r\nb', shown: 'a\nb', next: '상대 메모' },
    { label: '이메일', testId: 'c-email', key: 'email', stored: ' a@x.com ', shown: 'a@x.com', next: 'b@x.com' },
  ])('$label 칸을 지나가기만 했으면 새 값으로 바꾸고 PATCH 에 넣지 않는다', async ({ label, testId, key, stored, shown, next }) => {
    const { user, bodies, refetch } = renderLive({ initial: { ...base, [key]: stored } })
    await passThrough(user, testId)
    expect(screen.getByTestId(testId)).toHaveValue(shown)
    refetch({ [key]: next })
    expect(screen.getByTestId(testId)).toHaveValue(next)
    expect(notice()).toHaveTextContent(`새 값으로 바꾼 칸: ${label}`)
    expect(notice()).not.toHaveTextContent('입력하신 값을 남긴 칸')
    fill('c-phone', '010-5')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toEqual([{ phone: '010-5' }]))
  })

  test('CRLF 메모 칸을 지나가기만 하고 저장하면 메모를 보내지 않는다', async () => {
    const { user, bodies } = renderLive({ initial: { ...base, notes: 'a\r\nb' } })
    await passThrough(user, 'c-notes')
    fill('c-phone', '010-5')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toEqual([{ phone: '010-5' }]))
  })

  test('남긴 칸을 상대 값에 맞춰 고치면 안내를 거두고, 다시 달라지면 보여 준다', async () => {
    const { refetch } = renderLive()
    await screen.findByTestId('c-notes')
    fill('c-notes', '내 메모')
    refetch({ notes: '상대 메모' })
    fill('c-notes', '상대 메모')
    expect(notice()).toHaveTextContent('')
    fill('c-notes', '다시 내 메모')
    expect(notice()).toHaveTextContent('입력하신 값을 남긴 칸: 메모')
  })

  test('저장된 메모의 앞뒤 빈 줄만 지워도 다듬은 메모를 보낸다', async () => {
    const { user, bodies } = renderLive({ initial: { ...base, notes: '\n옛 메모\n\n' } })
    await screen.findByTestId('c-notes')
    fill('c-notes', '옛 메모')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toEqual([{ notes: '옛 메모' }]))
  })

  test('손대지 않은 공개 범위에는 다른 곳에서 바꾼 값이 들어온다', async () => {
    const { refetch } = renderLive()
    await screen.findByTestId('c-notes')
    refetch({ visibility: 'SHARED' })
    expect(screen.getByTestId('c-visibility')).toHaveTextContent('공유')
    expect(notice()).toHaveTextContent('새 값으로 바꾼 칸: 공개 범위')
  })

  test('409 확인창이 뜬 채 다른 연락처로 바뀌면 확인창을 거두고 그 연락처를 새로 채운다', async () => {
    const { user, bodies, otherBodies, refetch, switchTo } = renderLive({ duplicateFirst: true })
    await screen.findByTestId('c-notes')
    fill('c-notes', '내 메모')
    refetch({ phone: '010-9' })
    expect(notice()).toHaveTextContent('새 값으로 바꾼 칸: 전화')
    await user.click(screen.getByTestId('c-save'))
    await screen.findByTestId('contact-duplicate-dialog')
    switchTo(externalDetail({ id: 8, name: '최다른', phone: '010-8', notes: '다른 메모' }))
    await waitFor(() => expect(screen.queryByTestId('contact-duplicate-dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('c-name')).toHaveValue('최다른')
    expect(screen.getByTestId('c-phone')).toHaveValue('010-8')
    expect(screen.getByTestId('c-notes')).toHaveValue('다른 메모')
    expect(notice()).toHaveTextContent('')
    expect(bodies).toHaveLength(1)
    expect(otherBodies).toEqual([])
  })

  test('저장 중에 다른 연락처로 바뀐 뒤 늦게 온 409 는 확인창을 열지 않는다', async () => {
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const { user, bodies, otherBodies, switchTo } = renderLive({ duplicateFirst: true, hold })
    await screen.findByTestId('c-notes')
    fill('c-notes', '내 메모')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    switchTo(externalDetail({ id: 8, name: '최다른' }))
    await act(async () => release())
    await waitFor(() => expect(screen.getByTestId('c-save')).not.toHaveAttribute('aria-busy'))
    expect(screen.queryByTestId('contact-duplicate-dialog')).not.toBeInTheDocument()
    expect(otherBodies).toEqual([])
  })

  // 저장 상한(2,000자)을 넘긴 채 남은 옛 메모 — 고치지 않았으면 다른 칸의 저장을 막지 않아야 한다(WP-3660).
  const LONG_NOTES = '가'.repeat(2001)
  const NOTES_ERROR = '메모는 2000자 이하여야 합니다'

  test('2,000자를 넘는 옛 메모를 두고 전화만 고치면 전화만 보내 저장한다(WP-3660)', async () => {
    const { user, bodies } = renderLive({ initial: { ...base, notes: LONG_NOTES } })
    await screen.findByTestId('c-notes')
    fill('c-phone', '010-2')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toEqual([{ phone: '010-2' }]))
    expect(screen.queryByText(NOTES_ERROR)).not.toBeInTheDocument()
  })

  test('긴 옛 메모를 다른 긴 메모로 고치면 안내하고 요청하지 않는다(WP-3660)', async () => {
    const { user, bodies } = renderLive({ initial: { ...base, notes: LONG_NOTES } })
    await screen.findByTestId('c-notes')
    fill('c-notes', LONG_NOTES + '나')
    await user.click(screen.getByTestId('c-save'))
    expect(await screen.findByText(NOTES_ERROR)).toBeInTheDocument()
    expect(bodies).toEqual([])
  })

  test('긴 옛 메모를 고쳤다가 되돌리면 안내가 사라지고 저장된다(WP-3660)', async () => {
    const { user, bodies } = renderLive({ initial: { ...base, notes: LONG_NOTES } })
    await screen.findByTestId('c-notes')
    fill('c-notes', LONG_NOTES + '나')
    await user.click(screen.getByTestId('c-save'))
    expect(await screen.findByText(NOTES_ERROR)).toBeInTheDocument()
    fill('c-notes', LONG_NOTES)
    await waitFor(() => expect(screen.queryByText(NOTES_ERROR)).not.toBeInTheDocument())
    fill('c-phone', '010-2')
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toEqual([{ phone: '010-2' }]))
  })

  test('창을 연 동안 메모가 긴 값으로 바뀌어도 손대지 않았으면 저장된다(WP-3660)', async () => {
    const { user, bodies, refetch } = renderLive()
    await screen.findByTestId('c-notes')
    fill('c-phone', '010-2')
    refetch({ notes: LONG_NOTES })
    await user.click(screen.getByTestId('c-save'))
    await waitFor(() => expect(bodies).toEqual([{ phone: '010-2' }]))
  })
})

describe('채널 대화상자 — 제출 중 표시 (#131)', () => {
  test('채널 만들기 — 응답을 기다리는 동안 버튼이 「생성 중…」 이고 비활성, 끝나면 새 채널로 간다', async () => {
    const { held, release } = hold()
    const bodies: unknown[] = []
    const created = createChannel({ id: 9, name: '테스트채널', visibility: 'PUBLIC', role: 'OWNER' })
    const { user, location } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', async ({ request }) => {
          bodies.push(await request.json())
          await held
          return HttpResponse.json(created, { status: 201 })
        }),
      ],
    })
    await user.click(await screen.findByTestId('create-channel-name'))
    await user.paste('테스트채널')
    const submit = screen.getByTestId('create-channel-submit')
    await user.click(submit)
    await waitFor(() => expect(submit).toHaveTextContent('생성 중…'))
    expect(submit).toBeDisabled()
    expect(bodies).toEqual([{ name: '테스트채널', visibility: 'PUBLIC' }])

    release()
    await waitFor(() => expect(location()).toBe('/chat/channels/9'))
  })

  test('채널 이름 바꾸기 — 응답을 기다리는 동안 버튼이 「저장 중…」 이고 비활성이다', async () => {
    const { held, release } = hold()
    const bodies: unknown[] = []
    const ch = createChannel({ id: 5, name: '기존채널', visibility: 'PUBLIC', role: 'OWNER', member: true })
    const { user } = renderScreen(<RenameChannelModal channelId={5} currentName="기존채널" open onOpenChange={() => {}} />, {
      handlers: [
        http.patch('/api/v1/messaging/channels/5', async ({ request }) => {
          bodies.push(await request.json())
          await held
          return HttpResponse.json({ ...ch, name: '변경채널' })
        }),
      ],
    })
    const input = await screen.findByTestId('rename-channel-name')
    await user.clear(input)
    await user.paste('변경채널')
    const submit = screen.getByTestId('rename-channel-submit')
    await user.click(submit)
    await waitFor(() => expect(submit).toHaveTextContent('저장 중…'))
    expect(submit).toBeDisabled()
    expect(bodies).toEqual([expect.objectContaining({ name: '변경채널' })])
    release()
    await waitFor(() => expect(submit).not.toHaveTextContent('저장 중…'))
  })
})

// 채널 이름 변경 창 — 입력칸에 보이는 라벨 「채널 이름」 이 이어지고, Enter 로도 저장된다(WP-1615).
// Enter 저장도 「저장」 단추의 비활성 조건(빈 이름·지금 이름 그대로·처리 중)을 그대로 지키고, 한글 조합 Enter 는 저장으로 보지 않는다.
describe('채널 이름 변경 창 — 라벨과 Enter 저장 (WP-1615)', () => {
  /**
   * 이름 변경 창을 띄우고 이름 변경(PATCH)·보관 해제(POST unarchive) 요청 본문을 모은다.
   * held 를 주면 응답을 붙잡아 「처리 중」 을 관찰할 수 있고, error 를 주면 그 상태·문구로 실패 응답한다.
   */
  async function renderRename({
    mode = 'rename',
    currentName = '기존채널',
    held,
    error,
  }: {
    mode?: 'rename' | 'unarchive'
    currentName?: string
    held?: Promise<void>
    error?: { status: number; message: string }
  } = {}) {
    const bodies: unknown[] = []
    const closes: boolean[] = []
    const respond = async (request: Request, ok: () => Response) => {
      bodies.push(await request.json())
      if (held) await held
      return error ? HttpResponse.json({ message: error.message }, { status: error.status }) : ok()
    }
    const { user } = renderScreen(
      <RenameChannelModal
        channelId={5}
        currentName={currentName}
        mode={mode}
        open
        onOpenChange={(v) => closes.push(v)}
      />,
      {
        handlers: [
          http.patch('/api/v1/messaging/channels/5', ({ request }) => respond(request, () => HttpResponse.json({}))),
          http.post('/api/v1/messaging/channels/5/unarchive', ({ request }) =>
            respond(request, () => new HttpResponse(null, { status: 204 })),
          ),
        ],
      },
    )
    const input = await screen.findByRole<HTMLInputElement>('textbox', { name: '채널 이름' })
    /** 입력칸을 비우고 새 이름을 채운다. */
    const fill = async (value: string) => {
      await user.clear(input)
      await user.paste(value)
    }
    return { user, input, fill, bodies, closes }
  }

  /** 「요청이 없다」 를 네트워크 계층에서 확인하기 전 잠시 기다린다 — 요청이 나갔다면 이 사이 핸들러에 닿는다. */
  const letStrayRequestArrive = () => new Promise((r) => setTimeout(r, 50))

  test.each(['rename', 'unarchive'] as const)('%s 모드 — 입력칸을 「채널 이름」 으로 찾을 수 있다', async (mode) => {
    const { input } = await renderRename({ mode })
    expect(input).toHaveValue('기존채널')
  })

  test('이름을 바꾸고 Enter 를 누르면 이름 변경 요청이 한 번 가고 창이 닫힌다', async () => {
    const { user, fill, bodies, closes } = await renderRename()
    await fill('변경채널')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(closes).toEqual([false]))
    expect(bodies).toEqual([{ name: '변경채널' }])
  })

  test('처리 중에 Enter 를 거듭 눌러도 요청은 한 번만 간다', async () => {
    const { held, release } = hold()
    const { user, fill, bodies } = await renderRename({ held })
    await fill('변경채널')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByTestId('rename-channel-submit')).toHaveTextContent('저장 중…'))
    await user.keyboard('{Enter}')
    await user.keyboard('{Enter}')
    release()
    await waitFor(() => expect(screen.getByTestId('rename-channel-submit')).not.toHaveTextContent('저장 중…'))
    expect(bodies).toEqual([{ name: '변경채널' }])
  })

  test('같은 틱에 Enter 와 저장 클릭이 겹쳐도(다시 그리기 전) 요청은 한 번만 간다', async () => {
    const { held, release } = hold()
    const { input, fill, bodies } = await renderRename({ held })
    await fill('변경채널')
    const submit = screen.getByTestId('rename-channel-submit')
    // fireEvent 는 매번 다시 그려 두 번째가 pending(비활성)에 막힌다 — 한 act 안에서 연달아 보내 렌더 전 경합을 만든다.
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await waitFor(() => expect(bodies).toHaveLength(1))
    release()
    await waitFor(() => expect(submit).not.toHaveTextContent('저장 중…'))
    expect(bodies).toEqual([{ name: '변경채널' }])
  })

  test('공백만 남긴 이름으로 Enter 를 누르면 요청을 보내지 않는다', async () => {
    const { user, fill, bodies } = await renderRename()
    await fill('   ')
    await user.keyboard('{Enter}')
    await letStrayRequestArrive()
    expect(bodies).toEqual([])
    expect(screen.getByTestId('rename-channel-modal')).toBeInTheDocument()
  })

  test('이름 변경 — 지금 이름 그대로면 저장 단추가 비활성이고 Enter 로도 요청이 가지 않는다', async () => {
    const { user, input, bodies } = await renderRename()
    expect(screen.getByTestId('rename-channel-submit')).toBeDisabled()
    await user.click(input)
    await user.keyboard('{Enter}')
    await letStrayRequestArrive()
    expect(bodies).toEqual([])
  })

  test('이름 변경 — 대소문자만 바꾸는 변경은 보낸다', async () => {
    const { user, fill, bodies } = await renderRename({ currentName: 'general' })
    await fill('General')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(bodies).toEqual([{ name: 'General' }]))
  })

  test('보관 해제 — 같은 이름 그대로 Enter 는 요청이 없고, 새 이름으로 Enter 하면 그 이름으로 해제한다', async () => {
    const { user, input, fill, bodies, closes } = await renderRename({ mode: 'unarchive' })
    await user.click(input)
    await user.keyboard('{Enter}')
    await letStrayRequestArrive()
    expect(bodies).toEqual([])

    await fill('새채널')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(closes).toEqual([false]))
    expect(bodies).toEqual([{ name: '새채널' }])
  })

  test.each([
    ['조합 중(isComposing)', { isComposing: true }],
    ['keyCode 229(Safari 조합 확정)', { keyCode: 229 }],
  ])('%s Enter 는 저장하지 않는다', async (_label, init) => {
    const { input, fill, bodies } = await renderRename()
    await fill('변경채널')
    fireEvent.keyDown(input, { key: 'Enter', ...init })
    await letStrayRequestArrive()
    expect(bodies).toEqual([])
    expect(screen.getByTestId('rename-channel-modal')).toBeInTheDocument()
  })

  test('서버가 이름 중복(409)을 돌려주면 오류 문구가 보이고 입력칸이 그 문구를 설명으로 가리킨다', async () => {
    const { user, input, fill } = await renderRename({
      error: { status: 409, message: '이미 같은 이름의 채널이 있습니다.' },
    })
    // 오류가 없을 때는 없는 id 를 가리키지 않는다.
    expect(input).not.toHaveAttribute('aria-describedby')
    await fill('겹치는채널')
    await user.keyboard('{Enter}')
    const error = await screen.findByTestId('rename-channel-name-error')
    expect(error).toHaveTextContent('이미 같은 이름의 채널이 있습니다.')
    expect(input).toHaveAccessibleDescription('이미 같은 이름의 채널이 있습니다.')
    expect(input).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('채널 대화상자 — 이름 오류 안내는 alert 로 읽힌다 (WP-1901)', () => {
  test('채널 만들기 이름 오류는 alert 로 읽히고, 이름을 고치면 사라진다', async () => {
    const { user } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', () =>
          HttpResponse.json({ message: '이미 같은 이름의 채널이 있습니다.' }, { status: 409 }),
        ),
      ],
    })
    await user.click(await screen.findByTestId('create-channel-name'))
    await user.paste('겹치는채널')
    await user.click(screen.getByTestId('create-channel-submit'))
    const alert = await screen.findByRole('alert')
    // alert 와 오류 문단이 같은 노드인지 + 서버가 준 문구가 실제로 들어 있는지(같은 노드끼리 비교는 아무것도 검증하지 않는다)
    expect(alert).toBe(screen.getByTestId('create-channel-name-error'))
    expect(alert).toHaveTextContent('이미 같은 이름의 채널이 있습니다.')
    // 오류를 고치면 빈 alert 가 남지 않는다
    await user.type(screen.getByTestId('create-channel-name'), 'X')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('채널 이름 바꾸기 오류 alert 는 id 를 유지하고 입력칸이 가리킨다', async () => {
    const { user } = renderScreen(<RenameChannelModal channelId={5} currentName="기존채널" open onOpenChange={() => {}} />, {
      handlers: [
        http.patch('/api/v1/messaging/channels/5', () =>
          HttpResponse.json({ message: '이미 같은 이름의 채널이 있습니다.' }, { status: 409 }),
        ),
      ],
    })
    const input = await screen.findByRole<HTMLInputElement>('textbox', { name: '채널 이름' })
    await user.clear(input)
    await user.paste('겹치는채널')
    await user.keyboard('{Enter}')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('id', 'rename-channel-name-error')
    expect(alert).toHaveTextContent('이미 같은 이름의 채널이 있습니다.')
    expect(input.getAttribute('aria-describedby')).toContain('rename-channel-name-error')
    // 오류를 고치면 alert 도 사라진다
    await user.type(input, 'X')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('채널 만들기 — Enter 로 만들기 (WP-1614)', () => {
  // 이름 칸에서 Enter 를 누르면 「만들기」 단추를 누른 것과 같이 채널이 만들어져야 한다.
  test('이름을 넣고 Enter 를 누르면 채널이 한 번 만들어지고 새 채널로 간다', async () => {
    const bodies: unknown[] = []
    const created = createChannel({ id: 11, name: '엔터채널', visibility: 'PUBLIC', role: 'OWNER' })
    const { user, location } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json(created, { status: 201 })
        }),
      ],
    })
    await user.click(await screen.findByTestId('create-channel-name'))
    await user.paste('엔터채널')
    await user.keyboard('{Enter}')

    await waitFor(() => expect(location()).toBe('/chat/channels/11'))
    expect(bodies).toEqual([{ name: '엔터채널', visibility: 'PUBLIC' }])
  })

  // 공백만 넣은 이름은 Enter 로도 만들지 않는다 — 단추가 비활성인 것과 같은 판정.
  test('공백만 넣고 Enter 를 누르면 요청하지 않고 창이 그대로다', async () => {
    // 요청이 들어오는 순간 센다 — 본문을 읽은 뒤 세면 비동기라 단언보다 늦게 늘어 회귀를 놓친다.
    let posts = 0
    const { user, location } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', () => {
          posts += 1
          return HttpResponse.json({}, { status: 201 })
        }),
      ],
    })
    await user.click(await screen.findByTestId('create-channel-name'))
    await user.paste('   ')
    await user.keyboard('{Enter}')
    // 「일어나지 않음」 확인 — 요청이 나갔다면 도착할 만큼 잠시 기다린다.
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(posts).toBe(0)
    expect(screen.getByTestId('create-channel-modal')).toBeInTheDocument()
    expect(location()).toBe('/chat')
  })

  // 같은 틱에 Enter 가 두 번 들어와도(Safari 229 Enter + 진짜 Enter, 빠른 연타) 한 번만 만든다 — isPending 은 다시 그린 뒤에야 바뀐다.
  test('같은 틱에 Enter 를 두 번 눌러도 요청은 한 번이다', async () => {
    const { held, release } = hold()
    let posts = 0
    const created = createChannel({ id: 12, name: '연타채널', visibility: 'PUBLIC', role: 'OWNER' })
    const { user, location } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', async () => {
          posts += 1
          await held
          return HttpResponse.json(created, { status: 201 })
        }),
      ],
    })
    const input = await screen.findByTestId('create-channel-name')
    await user.click(input)
    await user.paste('연타채널')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await waitFor(() => expect(posts).toBe(1))
    release()
    await waitFor(() => expect(location()).toBe('/chat/channels/12'))
    expect(posts).toBe(1)
  })
})

// 채널 이름 칸 — 앞에 `#` 을 고정 글자로 보이고, 입력·붙여넣기로 들어온 앞쪽 `#` 은 떼어 낸다(WP-2583).
describe('채널 이름 칸 — 앞쪽 # 처리 (WP-2583)', () => {
  test('채널 만들기 — 「AI #개발」에서 앞 낱말을 지우면 「 #」도 떼어지고 커서는 맨 앞에 남는다(리뷰 후속 #2471)', async () => {
    const { user } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, { path: '/chat' })
    const input = (await screen.findByTestId('create-channel-name')) as HTMLInputElement
    await user.click(input)
    await user.paste('AI #개발')
    input.setSelectionRange(2, 2)
    await user.keyboard('{Backspace}{Backspace}')
    expect(input).toHaveValue('개발')
    await waitFor(() => expect(input.selectionStart).toBe(0))
    // 이어 친 글자가 맨 앞에 들어간다 — 커서가 끝으로 가 있었다면 「개발새」가 된다.
    await user.keyboard('새')
    expect(input).toHaveValue('새개발')
  })

  test('채널 만들기 — # 고정 글자가 보이고, #팀 을 붙여넣으면 칸 값 팀, payload name 도 팀', async () => {
    const bodies: unknown[] = []
    const created = createChannel({ id: 31, name: '팀', visibility: 'PUBLIC', role: 'OWNER' })
    const { user } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json(created, { status: 201 })
        }),
      ],
    })
    expect(await screen.findByTestId('create-channel-name-prefix')).toHaveTextContent('#')
    const input = screen.getByTestId('create-channel-name')
    await user.click(input)
    await user.paste('#팀')
    expect(input).toHaveValue('팀')
    await user.click(screen.getByTestId('create-channel-submit'))
    await waitFor(() => expect(bodies).toEqual([{ name: '팀', visibility: 'PUBLIC' }]))
  })

  test('채널 만들기 — # 뒤 80자를 붙여넣으면 # 만 떼고 80자가 그대로 남아 만들 수 있다(길이는 뗀 값으로 센다)', async () => {
    const { user } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, { path: '/chat' })
    const input = await screen.findByTestId('create-channel-name')
    await user.click(input)
    await user.paste('#' + 'a'.repeat(80))
    expect((input as HTMLInputElement).value).toBe('a'.repeat(80))
    expect(screen.getByTestId('create-channel-submit')).toBeEnabled()
  })

  test('채널 이름 변경 — 옛 #공지 로 열면 칸 값 공지, 그대로 저장할 수 있다(# 를 떼는 변경), #새이름 입력 시 payload 새이름', async () => {
    const bodies: unknown[] = []
    const ch = createChannel({ id: 5, name: '공지', visibility: 'PUBLIC', role: 'OWNER', member: true })
    const { user } = renderScreen(<RenameChannelModal channelId={5} currentName="#공지" open onOpenChange={() => {}} />, {
      handlers: [
        http.patch('/api/v1/messaging/channels/5', async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json({ ...ch, name: '새이름' })
        }),
      ],
    })
    expect(await screen.findByTestId('rename-channel-name-prefix')).toHaveTextContent('#')
    const input = screen.getByTestId('rename-channel-name')
    expect(input).toHaveValue('공지')
    // 저장된 이름(#공지)과 칸 값(공지)이 달라 저장 단추가 켜진다 — 이전(V385)이 건너뛴 옛 이름을 고칠 수 있게.
    expect(screen.getByTestId('rename-channel-submit')).toBeEnabled()
    await user.clear(input)
    await user.paste('#새이름')
    expect(input).toHaveValue('새이름')
    await user.click(screen.getByTestId('rename-channel-submit'))
    await waitFor(() => expect(bodies).toEqual([expect.objectContaining({ name: '새이름' })]))
  })
})

// 캘린더 추가·편집 창 — 이름 칸 Enter 가 「추가/저장」 단추와 같다(WP-1623).
// 제출은 화면(CalendarPage)이 mutation 으로 하고 그 Promise 를 돌려주며 isPending 을 내려 준다 — 같은 모양의 작은 틀로 띄운다:
// 제출하면 처리 중이 되고, succeed()·fail() 로 요청을 끝낸다. 틀은 성공해도 창을 닫지 않아(닫히는 애니메이션 동안과 같다)
// 성공 뒤 Enter 가 다시 보내지 않는지, 실패 뒤에는 다시 보낼 수 있는지 본다.
describe('캘린더 추가·편집 창 — Enter 로 추가 (WP-1623)', () => {
  function renderCalendarDialog(cal: Calendar | null = null) {
    const submits: CalendarRequest[] = []
    let settle: { resolve: () => void; reject: (e: Error) => void } | null = null
    function Harness() {
      const [pending, setPending] = useState(false)
      return (
        <CalendarEditDialog
          open
          onOpenChange={() => {}}
          calendar={cal}
          isPending={pending}
          onSubmit={(body) => {
            submits.push(body)
            setPending(true)
            return new Promise<void>((resolve, reject) => {
              settle = { resolve, reject }
            }).finally(() => setPending(false))
          }}
        />
      )
    }
    const view = renderScreen(<Harness />, { path: '/calendar' })
    const finish = async (ok: boolean) => {
      await act(async () => {
        if (ok) settle?.resolve()
        else settle?.reject(new Error('실패'))
      })
    }
    return { ...view, submits, succeed: () => finish(true), fail: () => finish(false) }
  }

  test('이름을 넣고 Enter 를 누르면 그 이름·기본 색으로 한 번 추가한다', async () => {
    const { user, submits } = renderCalendarDialog()
    await user.click(await screen.findByTestId('calendar-edit-name'))
    await user.paste('  엔터캘린더  ')
    await user.keyboard('{Enter}')
    expect(submits).toEqual([{ name: '엔터캘린더', color: 'blue' }])
    // 처리 중에는 단추가 꺼지고 Enter 를 거듭 눌러도 다시 보내지 않는다.
    expect(screen.getByTestId('calendar-edit-submit')).toBeDisabled()
    await user.keyboard('{Enter}{Enter}')
    expect(submits).toHaveLength(1)
  })

  test('공백만 넣고 Enter 를 누르면 추가하지 않는다 — 단추가 꺼진 것과 같은 판정', async () => {
    const { user, submits } = renderCalendarDialog()
    await user.click(await screen.findByTestId('calendar-edit-name'))
    await user.paste('   ')
    expect(screen.getByTestId('calendar-edit-submit')).toBeDisabled()
    await user.keyboard('{Enter}')
    expect(submits).toEqual([])
  })

  test.each([
    ['조합 중(isComposing)', { isComposing: true }],
    ['keyCode 229(Safari 조합 확정)', { keyCode: 229 }],
  ])('%s Enter 는 추가하지 않는다', async (_label, init) => {
    const { user, submits } = renderCalendarDialog()
    const input = await screen.findByTestId('calendar-edit-name')
    await user.click(input)
    await user.paste('조합캘린더')
    fireEvent.keyDown(input, { key: 'Enter', ...init })
    expect(submits).toEqual([])
  })

  // isPending 은 다시 그린 뒤에야 켜진다 — 같은 틱 Enter 두 번에도 한 번만 보내야 캘린더가 둘 생기지 않는다.
  test('같은 틱에 Enter 를 두 번 눌러도 한 번만 추가한다', async () => {
    const { user, submits } = renderCalendarDialog()
    const input = await screen.findByTestId('calendar-edit-name')
    await user.click(input)
    await user.paste('연타캘린더')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(submits).toHaveLength(1)
  })

  test('요청이 실패해 창이 남으면 다시 Enter 로 추가할 수 있다', async () => {
    const { user, submits, fail } = renderCalendarDialog()
    await user.click(await screen.findByTestId('calendar-edit-name'))
    await user.paste('재시도캘린더')
    await user.keyboard('{Enter}')
    await fail()
    expect(screen.getByTestId('calendar-edit-submit')).toBeEnabled()
    await user.keyboard('{Enter}')
    expect(submits).toEqual([
      { name: '재시도캘린더', color: 'blue' },
      { name: '재시도캘린더', color: 'blue' },
    ])
  })

  // 성공하면 화면이 창을 닫지만 닫히는 동안에도 입력칸에 포커스가 남는다 — 그 사이 Enter 로 하나 더 만들지 않아야 한다.
  test('추가가 끝난 뒤 창이 닫히기 전에 Enter 를 눌러도 다시 추가하지 않는다', async () => {
    const { user, submits, succeed } = renderCalendarDialog()
    await user.click(await screen.findByTestId('calendar-edit-name'))
    await user.paste('한번만캘린더')
    await user.keyboard('{Enter}')
    await succeed()
    await user.keyboard('{Enter}')
    expect(submits).toEqual([{ name: '한번만캘린더', color: 'blue' }])
  })

  test('편집 — 이름을 바꾸고 Enter 를 누르면 바꾼 이름·기존 색으로 저장한다', async () => {
    const { user, submits } = renderCalendarDialog(makeCalendar({ id: 7, name: '업무', color: 'green', isDefault: false }))
    const input = await screen.findByTestId('calendar-edit-name')
    expect(input).toHaveValue('업무')
    await user.clear(input)
    await user.paste('업무2')
    await user.keyboard('{Enter}')
    expect(submits).toEqual([{ name: '업무2', color: 'green' }])
  })
})
