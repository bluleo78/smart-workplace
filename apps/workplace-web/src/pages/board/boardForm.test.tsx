// @vitest-environment jsdom
// 게시판 만들기·설정 폼 — 범위별 payload, 필수 검증, 서버 거절, 삭제 이름 확인, 저장·삭제 뒤 이동(WP-3158).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { invalidationTargets } from '@/lib/resourceInvalidation'
import { BoardCreatePage } from '@/pages/board/BoardCreatePage'
import { BoardPostListPage } from '@/pages/board/BoardPostListPage'
import { BoardSettingsPage } from '@/pages/board/BoardSettingsPage'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { BoardDetail, BoardSummary, SaveBoardRequest } from '@/types/board'

import { createBoardDetail, createBoardSummary, createPersonRef, createPostPage } from '../../test/kits/board/factories'

const ui = (
  <Routes>
    <Route path="/board/new" element={<BoardCreatePage />} />
    <Route path="/board/:boardId/settings" element={<BoardSettingsPage />} />
    <Route path="*" element={<p>다른 화면</p>} />
  </Routes>
)

/** 조직도 — 개발본부 아래 플랫폼팀. */
const tree = {
  shared: [
    {
      id: 10, code: null, name: '개발본부', parentId: null, ownerId: null, visibility: 'SHARED', sortOrder: 0,
      children: [{ id: 11, code: null, name: '플랫폼팀', parentId: 10, ownerId: null, visibility: 'SHARED', sortOrder: 0, children: [] }],
    },
  ],
  personal: [
    { id: 20, code: null, name: '스터디', parentId: null, ownerId: 1, visibility: 'PERSONAL', sortOrder: 0, children: [] },
  ],
}

/** 고르기 창·부서 선택이 부르는 조회. */
const lookupHandlers = [
  http.get('/api/v1/user-groups', () => HttpResponse.json(tree)),
  http.get('/api/v1/members', () =>
    HttpResponse.json({
      content: [{ userId: 5, username: 'lee', name: '이영희', email: 'lee@example.com', title: null, kind: 'HUMAN', active: true, membershipRole: 'MEMBER', membershipStatus: 'ACTIVE' }],
      page: 0, size: 20, totalElements: 1, totalPages: 1,
    }),
  ),
  http.get('/api/v1/auth/me/permissions', () => HttpResponse.json(['board:manage'])),
]

/** 만들기 화면을 띄우고 이름을 넣는다. 저장 요청 본문은 sent 에 모인다. */
async function openCreate(respond: () => Response = () => HttpResponse.json(createBoardDetail({ id: 9 }), { status: 201 })) {
  const sent: SaveBoardRequest[] = []
  const view = renderScreen(ui, {
    path: '/board/new',
    handlers: [
      ...lookupHandlers,
      // 만든 뒤 읽을 수 있는지 목록으로 확인한다.
      http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary({ id: 9 })])),
      http.post('/api/v1/boards', async ({ request }) => {
        sent.push((await request.json()) as SaveBoardRequest)
        return respond()
      }),
    ],
  })
  fireEvent.change(await screen.findByLabelText('이름'), { target: { value: '  개발 공지 ' } })
  return { ...view, sent }
}

/** 고르기 창을 열어 구성원 한 명(이영희)을 더하고 닫는다. */
async function addPerson(user: ScreenUser, trigger: string) {
  await user.click(screen.getByRole('button', { name: trigger }))
  await user.click(await screen.findByRole('option', { name: /이영희/ }))
  await user.keyboard('{Escape}')
}

/** 부서 선택 칸에서 하나를 고른다. */
async function pickDepartment(user: ScreenUser, name: RegExp) {
  await user.click(await screen.findByRole('combobox', { name: '부서' }))
  await user.click(await screen.findByRole('option', { name }))
}

const submit = (user: ScreenUser, name = '만들기') => user.click(screen.getByRole('button', { name }))

const basePayload = {
  name: '개발 공지',
  description: null,
  scope: 'COMPANY',
  departmentId: null,
  memberUserIds: [],
  memberGroupIds: [],
  writePolicy: 'ALL',
  commentsEnabled: true,
  // 글 기능(WP-3167) — 만들기 폼은 셋 다 켠 채 연다.
  mustReadEnabled: true,
  readStatusEnabled: true,
  pinEnabled: true,
  adminUserIds: [1],
  listLayout: 'TABLE',
}
/** 설정 화면은 저장한 값(팩토리 기본은 꺼짐)을 그대로 보낸다. */
const FEATURES_OFF = { mustReadEnabled: false, readStatusEnabled: false, pinEnabled: false }

describe('게시판 만들기', () => {
  test('submits spec payload for each scope — 전사, 만든 뒤 새 게시판으로', async () => {
    const { user, sent, location } = await openCreate()
    await submit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([basePayload])
    expect(location()).toBe('/board/9')
  })

  test('submits spec payload for each scope — 부서, 설명·글쓰기·댓글·관리자', async () => {
    const { user, sent } = await openCreate()
    fireEvent.change(screen.getByLabelText('설명'), { target: { value: ' 일정·정책 ' } })
    await user.click(screen.getByRole('radio', { name: '부서' }))
    await pickDepartment(user, /플랫폼팀/)
    await user.click(screen.getByRole('radio', { name: '관리자만' }))
    await user.click(screen.getByRole('checkbox', { name: '댓글' }))
    await addPerson(user, '관리자 추가')
    await submit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([
      { ...basePayload, description: '일정·정책', scope: 'DEPARTMENT', departmentId: 11, writePolicy: 'ADMINS', commentsEnabled: false, adminUserIds: [1, 5] },
    ])
  })

  test('submits spec payload for each scope — 지정한 사람·부서', async () => {
    const { user, sent } = await openCreate()
    await user.click(screen.getByRole('radio', { name: '지정한 사람·그룹' }))
    await addPerson(user, '지정 대상 추가')
    await user.click(screen.getByRole('button', { name: '지정 대상 추가' }))
    await user.click(await screen.findByRole('option', { name: /개발본부/ }))
    await user.keyboard('{Escape}')
    await submit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ ...basePayload, scope: 'MEMBERS', memberUserIds: [5], memberGroupIds: [10] }])
  })

  test('목록 모양은 기본이 표이고, 카드를 고르면 그대로 보낸다', async () => {
    const { user, sent } = await openCreate()
    const group = screen.getByRole('radiogroup', { name: '목록 모양' })
    expect(within(group).getByRole('radio', { name: '표' })).toBeChecked()
    await user.click(within(group).getByRole('radio', { name: '카드' }))
    await submit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ ...basePayload, listLayout: 'CARD' }])
  })

  test('내 그룹은 구성원을 한 명씩 더하고 외부 연락처는 뺀다', async () => {
    const { user, sent } = await openCreate()
    server.use(
      http.get('/api/v1/user-groups/20', () =>
        HttpResponse.json({
          ...tree.personal[0],
          members: [
            { targetType: 'MEMBER', targetId: 6, name: '최영업', email: null, title: null, organization: null },
            { targetType: 'EXTERNAL', targetId: 7, name: '외부인', email: null, title: null, organization: null },
          ],
        }),
      ),
    )
    await user.click(screen.getByRole('radio', { name: '지정한 사람·그룹' }))
    await user.click(screen.getByRole('button', { name: '지정 대상 추가' }))
    await user.click(await screen.findByRole('option', { name: /스터디/ }))
    expect(await screen.findByText('스터디에서 1명 추가')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await submit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ ...basePayload, scope: 'MEMBERS', memberUserIds: [6] }])
  })

  test('만들기도 바꾼 것이 있을 때만 이탈을 확인하고, 만들면 걷힌다', async () => {
    const view = renderScreen(ui, {
      path: '/board/new',
      handlers: [
        ...lookupHandlers,
        http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary({ id: 9 })])),
        http.post('/api/v1/boards', () => HttpResponse.json(createBoardDetail({ id: 9 }), { status: 201 })),
      ],
    })
    const name = await screen.findByLabelText('이름')
    expect(unload()).toBe(false)
    fireEvent.change(name, { target: { value: '새 게시판' } })
    expect(unload()).toBe(true)
    await submit(view.user)
    await screen.findByText('다른 화면')
    expect(unload()).toBe(false)
  })

  test('만든 게시판을 내가 읽을 수 없으면 /board 로 간다', async () => {
    const { user, location } = await openCreate()
    server.use(http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])))
    await submit(user)
    await screen.findByText('다른 화면')
    expect(location()).toBe('/board')
  })

  test('부서를 받는 중과 부서가 하나도 없을 때를 알린다', async () => {
    const { user } = await openCreate()
    let finish = () => {}
    const gate = new Promise<void>((resolve) => (finish = resolve))
    server.use(
      http.get('/api/v1/user-groups', async () => {
        await gate
        return HttpResponse.json({ shared: [], personal: [] })
      }),
    )
    await user.click(screen.getByRole('radio', { name: '부서' }))
    expect(await screen.findByText('부서를 불러오는 중…')).toBeInTheDocument()
    await act(async () => finish())
    expect(await screen.findByText('조직도에 등록된 부서가 없습니다')).toBeInTheDocument()
  })

  test('requires department / at least one member', async () => {
    const { user, sent } = await openCreate()
    await user.click(screen.getByRole('radio', { name: '부서' }))
    await submit(user)
    expect(await screen.findByText('부서를 골라 주세요')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '부서' })).toHaveAccessibleDescription('부서를 골라 주세요')
    await user.click(screen.getByRole('radio', { name: '지정한 사람·그룹' }))
    await submit(user)
    expect(await screen.findByText('사람이나 부서를 한 명(곳) 이상 지정해 주세요')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '지정 대상' })).toHaveAccessibleDescription('사람이나 부서를 한 명(곳) 이상 지정해 주세요')
    expect(sent).toEqual([])
  })

  test('이름이 비면 보내지 않고 칸에 오류를 잇는다', async () => {
    const { user, sent } = await openCreate()
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '   ' } })
    await submit(user)
    expect(await screen.findByText('게시판 이름을 입력해 주세요')).toBeInTheDocument()
    expect(screen.getByLabelText('이름')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('이름')).toHaveAccessibleDescription('게시판 이름을 입력해 주세요')
    expect(sent).toEqual([])
  })

  test('server 400 message shown, input kept', async () => {
    const { user, location } = await openCreate(() =>
      HttpResponse.json({ message: '이 워크스페이스의 구성원만 지정할 수 있습니다' }, { status: 400 }),
    )
    await submit(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('이 워크스페이스의 구성원만 지정할 수 있습니다')
    expect(screen.getByLabelText('이름')).toHaveValue('  개발 공지 ')
    expect(location()).toBe('/board/new')
  })

  test('만들 권한이 없으면 폼을 보이지 않는다', async () => {
    renderScreen(ui, { path: '/board/new', handlers: [http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([]))] })
    expect(await screen.findByText('게시판을 만들 권한이 없습니다')).toBeInTheDocument()
    expect(screen.queryByLabelText('이름')).not.toBeInTheDocument()
  })
})

/** 설정 화면을 띄운다. 저장·삭제 요청 본문과 게시판 목록은 테스트가 본다. */
async function openSettings(
  detail: BoardDetail,
  { listAfter = [createBoardSummary({ id: 3 })] as BoardSummary[], deleteStatus = 204 } = {},
) {
  const saved: SaveBoardRequest[] = []
  const deleted: unknown[] = []
  const view = renderScreen(ui, {
    path: '/board/3/settings',
    handlers: [
      ...lookupHandlers,
      http.get('/api/v1/boards', () => HttpResponse.json(listAfter)),
      http.get('/api/v1/boards/3', () => HttpResponse.json(detail)),
      http.put('/api/v1/boards/3', async ({ request }) => {
        saved.push((await request.json()) as SaveBoardRequest)
        return HttpResponse.json(detail)
      }),
      http.delete('/api/v1/boards/3', async ({ request }) => {
        deleted.push(await request.json())
        return deleteStatus === 204
          ? new HttpResponse(null, { status: 204 })
          : HttpResponse.json({ message: '게시판 이름이 일치하지 않습니다' }, { status: deleteStatus })
      }),
    ],
  })
  await screen.findByLabelText('이름')
  return { ...view, saved, deleted }
}

const managed = createBoardDetail({ id: 3, name: '개발 공지', canManage: true, version: 3 })

/** 브라우저의 이탈 확인이 걸리는가. */
const unload = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

const conflict = () =>
  HttpResponse.json({ message: '충돌', errors: { code: 'BOARD_CONFLICT' } }, { status: 409 })

describe('게시판 설정', () => {
  test('저장하면 기존 값을 그대로 보내고(지워진 사용자는 빼고) 게시판으로 간다', async () => {
    const { user, saved, location } = await openSettings(
      createBoardDetail({
        ...managed,
        scope: 'MEMBERS',
        members: [createPersonRef({ userId: 4, name: '박개발' }), createPersonRef({ userId: null, name: '알 수 없음' })],
        memberGroups: [{ id: 10, name: '개발본부' }],
      }),
    )
    await submit(user, '저장')
    await screen.findByText('다른 화면')
    expect(saved).toEqual([
      { ...basePayload, ...FEATURES_OFF, scope: 'MEMBERS', memberUserIds: [4], memberGroupIds: [10], adminUserIds: [2], version: 3 },
    ])
    expect(location()).toBe('/board/3')
  })

  test('설정 화면은 지금 목록 모양을 고른 채로 열고 그대로 보낸다', async () => {
    const { user, saved } = await openSettings(createBoardDetail({ ...managed, listLayout: 'CARD' }))
    expect(screen.getByRole('radio', { name: '카드' })).toBeChecked()
    await submit(user, '저장')
    await screen.findByText('다른 화면')
    expect(saved).toEqual([{ ...basePayload, ...FEATURES_OFF, adminUserIds: [2], version: 3, listLayout: 'CARD' }])
  })

  test('409 면 입력을 두고 새로 불러오기를 권한다 — 불러오면 최신 값·version 으로 다시 채운다', async () => {
    const { user, saved } = await openSettings(managed)
    const sent: SaveBoardRequest[] = []
    server.use(
      http.put('/api/v1/boards/3', async ({ request }) => {
        sent.push((await request.json()) as SaveBoardRequest)
        return conflict()
      }),
    )
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '내 이름' } })
    await submit(user, '저장')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('다른 사람이 먼저 고쳤습니다')
    // 안내는 한 번만, 스크롤 본문 밖에 있다.
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByTestId('page-body')).not.toContainElement(alert)
    expect(screen.getByLabelText('이름')).toHaveValue('내 이름')
    expect(unload()).toBe(true)

    server.use(
      http.get('/api/v1/boards/3', () => HttpResponse.json({ ...managed, name: '남의 이름', version: 4 })),
      http.put('/api/v1/boards/3', async ({ request }) => {
        saved.push((await request.json()) as SaveBoardRequest)
        return HttpResponse.json(managed)
      }),
    )
    await user.click(within(alert).getByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '계속 고치기' }))
    expect(screen.getByLabelText('이름')).toHaveValue('내 이름')
    await user.click(within(alert).getByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue('남의 이름'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(unload()).toBe(false)
    await submit(user, '저장')
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ ...basePayload, ...FEATURES_OFF, name: '내 이름', adminUserIds: [2], version: 3 }])
    expect(saved).toEqual([{ ...basePayload, ...FEATURES_OFF, name: '남의 이름', adminUserIds: [2], version: 4 }])
  })

  test('새로 불러온 설정에서 관리 권한이 없으면 폼 대신 권한 안내를 보인다', async () => {
    const { user } = await openSettings(managed)
    server.use(
      http.put('/api/v1/boards/3', conflict),
      http.get('/api/v1/boards/3', () => HttpResponse.json({ ...managed, canManage: false, version: 4 })),
    )
    await submit(user, '저장')
    await user.click(await screen.findByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    expect(await screen.findByText('게시판을 관리할 권한이 없습니다')).toBeInTheDocument()
    expect(screen.queryByLabelText('이름')).not.toBeInTheDocument()
  })

  test('새로 불러오기가 실패하면 쓰던 설정을 둔다', async () => {
    const { user } = await openSettings(managed)
    server.use(http.put('/api/v1/boards/3', conflict))
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '내 이름' } })
    await submit(user, '저장')
    server.use(http.get('/api/v1/boards/3', () => HttpResponse.json({ message: '오류' }, { status: 500 })))
    await user.click(await screen.findByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    expect(await screen.findByText('오류')).toBeInTheDocument()
    expect(screen.getByLabelText('이름')).toHaveValue('내 이름')
    expect(screen.getByRole('button', { name: '새로 불러오기' })).toBeInTheDocument()
  })

  test('백그라운드에서 새 version 을 받아도 연 때의 version 으로 보낸다', async () => {
    const { user, saved, queryClient } = await openSettings(managed)
    server.use(
      http.get('/api/v1/boards/3', () =>
        HttpResponse.json({ ...managed, name: '남의 이름', scope: 'DEPARTMENT', departmentId: 11, version: 4 }),
      ),
    )
    await act(() => queryClient.refetchQueries())
    // 머리말은 최신 이름을 보여도 폼과 범위 안내는 연 때 값 기준이다.
    await screen.findByText('남의 이름')
    expect(screen.getByLabelText('이름')).toHaveValue('개발 공지')
    expect(screen.queryByText('범위 밖이 된 사람은 더는 볼 수 없습니다')).not.toBeInTheDocument()
    await submit(user, '저장')
    await screen.findByText('다른 화면')
    expect(saved).toEqual([{ ...basePayload, ...FEATURES_OFF, adminUserIds: [2], version: 3 }])
  })

  test('바꾼 것이 있을 때만 이탈을 확인한다 — 저장에 실패하면 계속, 성공하면 걷힌다', async () => {
    const { user } = await openSettings(managed)
    expect(unload()).toBe(false)
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '바꾼 이름' } })
    expect(unload()).toBe(true)
    server.use(http.put('/api/v1/boards/3', () => HttpResponse.json({ message: '거절' }, { status: 400 })))
    await submit(user, '저장')
    await screen.findByText('거절')
    expect(unload()).toBe(true)
    server.use(http.put('/api/v1/boards/3', () => HttpResponse.json(managed)))
    await submit(user, '저장')
    await screen.findByText('다른 화면')
    expect(unload()).toBe(false)
  })

  /** 저장 요청이 오면 그 뒤의 상세는 after 로 답하고, 목록은 release 를 부를 때까지 멈춘다 — 저장이 끝나기 전에 변경 신호가 먼저 온 순서. */
  async function saveWithSignalFirst(after: () => Response, listAfter: BoardSummary[]) {
    const view = await openSettings(managed)
    const { promise, release } = gate()
    let reread = 0
    server.use(
      http.get('/api/v1/boards/3', () => {
        reread++
        return after()
      }),
      http.get('/api/v1/boards', async () => {
        await promise
        return HttpResponse.json(listAfter)
      }),
    )
    await submit(view.user, '저장')
    await waitFor(() => expect(view.saved).toHaveLength(1))
    await act(async () => {
      const targets = invalidationTargets({ resource: 'board', op: 'updated', ids: [3], boardId: 3 })
      await view.queryClient.invalidateQueries({ queryKey: targets.find((t) => t.queryKey[1] === 'detail')!.queryKey })
      // 받은 결과는 다음 타이머에 화면으로 전해진다 — 그것까지 그린 뒤에 저장을 마친다.
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(reread).toBe(1)
    // 상세가 먼저 바뀌어도 폼은 그대로다.
    expect(screen.getByLabelText('이름')).toBeInTheDocument()
    await act(async () => release())
    await screen.findByText('다른 화면')
    expect(await screen.findByText('게시판 설정을 저장했습니다')).toBeInTheDocument()
    return view
  }

  test('나를 관리자에서 빼고 저장하면 상세가 먼저 바뀌어도 저장 안내 뒤 게시판으로 간다', async () => {
    const { location } = await saveWithSignalFirst(
      () => HttpResponse.json({ ...managed, canManage: false, version: 4 }),
      [createBoardSummary({ id: 3 })],
    )
    expect(location()).toBe('/board/3')
  })

  test('나를 범위에서 빼고 저장하면 상세가 먼저 403 이 돼도 저장 안내 뒤 /board 로 간다', async () => {
    const { location } = await saveWithSignalFirst(() => HttpResponse.json({ message: '권한 없음' }, { status: 403 }), [])
    expect(location()).toBe('/board')
  })

  test('저장한 뒤 읽을 수 없게 되면 /board 로 간다', async () => {
    const { user, location } = await openSettings(managed, { listAfter: [] })
    await submit(user, '저장')
    await screen.findByText('다른 화면')
    expect(location()).toBe('/board')
  })

  test('관리자를 모두 빼면 보내지 않는다', async () => {
    const { user, saved } = await openSettings(managed)
    await user.click(screen.getByRole('button', { name: '김경영 빼기' }))
    await submit(user, '저장')
    expect(await screen.findByText('게시판 관리자를 한 명 이상 지정해 주세요')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '관리자' })).toHaveAccessibleDescription('게시판 관리자를 한 명 이상 지정해 주세요')
    expect(saved).toEqual([])
  })

  test('지정 대상을 더하면 지금 범위 안 인원 수를 감춘다', async () => {
    const { user } = await openSettings(
      createBoardDetail({ ...managed, scope: 'MEMBERS', members: [createPersonRef({ userId: 4, name: '박개발' })], memberCount: 1 }),
    )
    expect(screen.getByText('지금 범위 안 1명')).toBeInTheDocument()
    await addPerson(user, '지정 대상 추가')
    expect(screen.queryByText('지금 범위 안 1명')).not.toBeInTheDocument()
  })

  test('범위를 바꾸면 안내한다', async () => {
    const { user } = await openSettings(managed)
    const warning = '범위 밖이 된 사람은 더는 볼 수 없습니다'
    expect(screen.queryByText(warning)).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: '부서' }))
    expect(screen.getByText(warning)).toBeInTheDocument()
  })

  test('부서가 지워진 게시판은 부서를 다시 고르라고 안내한다', async () => {
    await openSettings(createBoardDetail({ ...managed, scope: 'DEPARTMENT', departmentId: null }))
    expect(screen.getByText('연결된 부서가 삭제되었습니다. 부서를 다시 골라 주세요.')).toBeInTheDocument()
  })

  test('관리 권한이 없으면 폼을 보이지 않는다', async () => {
    renderScreen(ui, {
      path: '/board/3/settings',
      handlers: [http.get('/api/v1/boards/3', () => HttpResponse.json(createBoardDetail({ id: 3 })))],
    })
    expect(await screen.findByText('게시판을 관리할 권한이 없습니다')).toBeInTheDocument()
    expect(screen.queryByLabelText('이름')).not.toBeInTheDocument()
  })

  test('캐시가 있어도 다시 받지 못하면 옛 값으로 폼을 열지 않는다', async () => {
    let calls = 0
    const { user } = renderScreen(
      <Routes>
        <Route path="/board/:boardId" element={<BoardPostListPage />} />
        <Route path="/board/:boardId/settings" element={<BoardSettingsPage />} />
      </Routes>,
      {
        path: '/board/3',
        handlers: [
          http.get('/api/v1/boards/3', () =>
            ++calls === 1 ? HttpResponse.json(managed) : HttpResponse.json({ message: 'boom' }, { status: 500 }),
          ),
          http.get('/api/v1/boards/3/posts', () => HttpResponse.json(createPostPage([]))),
        ],
      },
    )
    await user.click(await screen.findByRole('link', { name: '게시판 설정' }))
    expect(await screen.findByText('게시판을 불러오지 못했습니다')).toBeInTheDocument()
    expect(screen.queryByLabelText('이름')).not.toBeInTheDocument()
  })

  test('delete enabled only when name matches', async () => {
    const { user, deleted, location } = await openSettings(managed, { listAfter: [] })
    const trigger = screen.getByRole('button', { name: '게시판 삭제' })
    await user.click(trigger)
    const dialog = await screen.findByRole('alertdialog')
    const confirm = within(dialog).getByRole('button', { name: '삭제' })
    const input = within(dialog).getByLabelText('게시판 이름')
    expect(confirm).toBeDisabled()
    fireEvent.change(input, { target: { value: '개발' } })
    expect(confirm).toBeDisabled()
    // 취소하면 입력이 비고 초점이 여는 단추로 돌아온다.
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(trigger).toHaveFocus())
    await user.click(trigger)
    const again = await screen.findByRole('alertdialog')
    expect(within(again).getByLabelText('게시판 이름')).toHaveValue('')
    fireEvent.change(within(again).getByLabelText('게시판 이름'), { target: { value: ' 개발 공지 ' } })
    await user.click(within(again).getByRole('button', { name: '삭제' }))
    await screen.findByText('다른 화면')
    expect(deleted).toEqual([{ confirmName: '개발 공지' }])
    expect(location()).toBe('/board')
  })

  test('삭제가 거절되면 창에 사유를 보이고 남는다', async () => {
    const { user, location } = await openSettings(managed, { deleteStatus: 400 })
    await user.click(screen.getByRole('button', { name: '게시판 삭제' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.change(within(dialog).getByLabelText('게시판 이름'), { target: { value: '개발 공지' } })
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    expect(await within(dialog).findByText('게시판 이름이 일치하지 않습니다')).toBeInTheDocument()
    expect(location()).toBe('/board/3/settings')
  })
})
