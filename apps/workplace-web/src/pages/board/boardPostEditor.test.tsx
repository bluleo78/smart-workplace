// 게시글 쓰기·고치기 — 저장 payload, 검증, 미리보기, 업로드 중 차단, 403·409, 나가기 확인, 멘션 후보(WP-3158).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, type HttpHandler,HttpResponse } from 'msw'
import { useState } from 'react'
import { Link, Route, Routes, useNavigate } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import type { AuthContextValue } from '@/hooks/auth-context-value'
import { BoardPostEditorPage } from '@/pages/board/BoardPostEditorPage'
import { setBadInput } from '@/test/dateInput'
import { goBack, settleHistory } from '@/test/history'
import { editorOf } from '@/test/kits/richEditor'
import { server } from '@/test/msw/server'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { BoardPostDetail } from '@/types/board'
import type { MemberSummary } from '@/types/member'

import { createMember } from '../../../e2e/factories/auth.factory'
import { createBoardDetail, createBoardPostDetail, createPersonRef } from '../../test/kits/board/factories'

/** 편집기 밖에서 코드로 옮기는 단추(알림 클릭·검색 결과와 같은 길). */
function Outside() {
  const navigate = useNavigate()
  return (
    <>
      <button type="button" onClick={() => navigate('/elsewhere?from=code')}>
        코드 이동
      </button>
      <button type="button" onClick={() => navigate({ search: '?preview=1', hash: '#a' })}>
        주소 꼬리만 바꾸기
      </button>
    </>
  )
}

/** 편집기를 떼어 낼 수 있는 틀 — 떼어진 뒤 확인 장치가 남지 않는지 본다. */
function Removable() {
  const [shown, setShown] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>
        편집기 없애기
      </button>
      {shown && <BoardPostEditorPage />}
    </>
  )
}

const ui = (
  <>
    <Outside />
    <Link to="/elsewhere">바깥 링크</Link>
    <Link to="/board/1/write">쓰기 화면 링크</Link>
    <Routes>
      <Route path="/board/:boardId/write" element={<Removable />} />
      <Route path="/board/posts/:postId/edit" element={<BoardPostEditorPage />} />
      <Route path="*" element={<p>다른 화면</p>} />
    </Routes>
  </>
)

const candidates = [{ userId: 2, username: 'kim', name: '김경영', kind: 'HUMAN' }]

const writable = [
  http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail())),
  http.get('/api/v1/boards/1/mention-candidates', () => HttpResponse.json(candidates)),
]

/** 새 글 화면. 저장 요청 본문은 sent 에 모인다. */
async function openWrite(
  respond: () => Response = () => HttpResponse.json(createBoardPostDetail({ id: 200 }), { status: 201 }),
  extra: HttpHandler[] = [],
  auth?: Partial<AuthContextValue>,
) {
  const sent: unknown[] = []
  const view = renderScreen(ui, {
    path: '/board/1/write',
    auth,
    handlers: [
      ...extra,
      ...writable,
      http.post('/api/v1/boards/1/posts', async ({ request }) => {
        sent.push(await request.json())
        return respond()
      }),
    ],
  })
  await screen.findByRole('textbox', { name: '본문' })
  return { ...view, sent }
}

const editing = createBoardPostDetail({
  canEdit: true,
  title: '원래 제목',
  body: '원래 본문',
  attachments: [
    { fileId: 31, name: '가.pdf', mimeType: 'application/pdf', sizeBytes: 10 },
    { fileId: 32, name: '나.pdf', mimeType: 'application/pdf', sizeBytes: 20 },
  ],
})

/** 고치기 화면. */
async function openEdit(
  respond: () => Response,
  post: BoardPostDetail = editing,
  extra: HttpHandler[] = [],
  auth?: Partial<AuthContextValue>,
) {
  const sent: unknown[] = []
  const view = renderScreen(ui, {
    path: '/board/posts/101/edit',
    auth,
    handlers: [
      ...extra,
      ...writable,
      http.get('/api/v1/board-posts/101', () => HttpResponse.json(post)),
      http.put('/api/v1/board-posts/101', async ({ request }) => {
        sent.push(await request.json())
        return respond()
      }),
    ],
  })
  await screen.findByRole('textbox', { name: '본문' })
  return { ...view, sent }
}

const titleInput = () => screen.getByRole('textbox', { name: '제목' })
const bodyBox = () => screen.getByRole('textbox', { name: '본문' })
const setTitle = (value: string) => fireEvent.change(titleInput(), { target: { value } })
/** 본문 편집칸 끝에 글자를 넣고 멘션 자동완성(비동기 시작)이 자리 잡을 때까지 기다린다. */
async function typeBody(text: string) {
  await act(async () => {
    editorOf(bodyBox()).commands.focus('end')
    editorOf(bodyBox()).commands.insertContent(text)
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
}
const fileInput = () => screen.getByTestId('board-post-attachment-input')
/** 클립보드의 그림 한 장을 본문에 붙여넣는다. */
const pasteImage = () =>
  fireEvent.paste(bodyBox(), {
    clipboardData: { files: [new File(['x'], '표.png', { type: 'image/png' })], items: [], types: ['Files'], getData: () => '' },
  })
const pdf = (name: string) => new File(['x'], name, { type: 'application/pdf' })

/** 첨부 업로드 응답 — 부른 순서대로 fileId 를 준다. */
function attachmentUpload() {
  let next = 40
  return http.post('/api/v1/boards/1/attachments', () => {
    next += 1
    return HttpResponse.json({ fileId: next, name: `새${next}.pdf`, mimeType: 'application/pdf', sizeBytes: 1 }, { status: 201 })
  })
}

describe('게시글 쓰기', () => {
  test('posts title body attachmentFileIds then opens post', async () => {
    const { user, sent, location } = await openWrite(undefined, [attachmentUpload()])
    setTitle('  새 공지 ')
    await typeBody('본문입니다')
    await user.upload(fileInput(), [pdf('a.pdf'), pdf('b.pdf')])
    await screen.findByText('새42.pdf')
    await user.click(screen.getByRole('button', { name: '등록' }))
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '새 공지', body: '본문입니다', attachmentFileIds: [41, 42] }])
    expect(location()).toBe('/board/posts/200')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    // 저장 뒤 뒤로 가기는 쓰던 폼이 아니라 그 앞 화면이다 — 확인 없이.
    expect(window.history.state?.usr?.boardPostEditor).toBeUndefined()
  })

  test('title required', async () => {
    const { user, sent } = await openWrite()
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('제목을 입력해 주세요')).toBeInTheDocument()
    expect(titleInput()).toHaveAttribute('aria-invalid', 'true')
    expect(titleInput()).toHaveAccessibleDescription('제목을 입력해 주세요')
    expect(titleInput()).toHaveFocus()
    setTitle('가'.repeat(201))
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('제목은 200자까지 입력할 수 있습니다')).toBeInTheDocument()
    expect(sent).toEqual([])
  })

  test('preview renders markdown', async () => {
    const { user } = await openWrite()
    expect(screen.getByText('마크다운으로 서식을 넣을 수 있습니다')).toBeInTheDocument()
    await typeBody('## 큰 제목')
    await user.click(screen.getByRole('tab', { name: '미리보기' }))
    expect(screen.getByRole('heading', { name: '큰 제목' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: '쓰기' }))
    expect(editorOf(bodyBox()).getText()).toBe('## 큰 제목')
    expect(screen.queryByRole('heading', { name: '큰 제목' })).not.toBeInTheDocument()
  })

  test('submit blocked while uploading', async () => {
    let finish = () => {}
    const gate = new Promise<void>((resolve) => (finish = resolve))
    const { user, sent } = await openWrite(undefined, [
      http.post('/api/v1/boards/1/attachments', async () => {
        await gate
        return HttpResponse.json({ fileId: 41, name: '느린.pdf', mimeType: 'application/pdf', sizeBytes: 1 })
      }),
    ])
    setTitle('제목')
    await user.upload(fileInput(), pdf('느린.pdf'))
    const submit = screen.getByRole('button', { name: '등록' })
    expect(submit).toBeDisabled()
    expect(screen.getByText(/파일을 올리는 중/)).toHaveAttribute('role', 'status')
    // 단축키도 막는다. 미리보기를 다녀와도 업로드 상태는 남는다.
    fireEvent.keyDown(bodyBox(), { key: 'Enter', ctrlKey: true })
    await user.click(screen.getByRole('tab', { name: '미리보기' }))
    await user.click(screen.getByRole('tab', { name: '쓰기' }))
    expect(submit).toBeDisabled()
    expect(sent).toEqual([])
    await act(async () => finish())
    await screen.findByText('느린.pdf')
    expect(submit).toBeEnabled()
  })

  test('본문 그림이 올라가는 동안에도 막고, 게시판 그림 주소로 올린다', async () => {
    let finish = () => {}
    const gate = new Promise<void>((resolve) => (finish = resolve))
    const { user, sent } = await openWrite(undefined, [
      http.post('/api/v1/boards/1/images', async () => {
        await gate
        return HttpResponse.json({ fileId: 7, url: '/api/v1/boards/1/images/7', name: '표.png' }, { status: 201 })
      }),
      http.get('/api/v1/boards/1/images/7', () => new HttpResponse(new Blob(['x'], { type: 'image/png' }))),
    ])
    setTitle('제목')
    await user.upload(screen.getByTestId('board-post-image-input'), new File(['x'], '표.png', { type: 'image/png' }))
    expect(screen.getByRole('button', { name: '등록' })).toBeDisabled()
    await act(async () => finish())
    await waitFor(() => expect(screen.getByRole('button', { name: '등록' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '등록' }))
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '제목', body: '![표.png](/api/v1/boards/1/images/7)\n', attachmentFileIds: [] }])
  })

  test('keeps draft on 403', async () => {
    const { user, location } = await openWrite(() => HttpResponse.json({ message: '게시판에 글을 쓸 권한이 없습니다' }, { status: 403 }))
    setTitle('남길 제목')
    await typeBody('남길 본문')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('게시판에 글을 쓸 권한이 없습니다')
    expect(titleInput()).toHaveValue('남길 제목')
    expect(editorOf(bodyBox()).getText()).toBe('남길 본문')
    expect(location()).toBe('/board/1/write')
  })

  test('leaving with unsaved changes confirms', async () => {
    const { user, location } = await openWrite()
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(unload()).toBe(false)
    setTitle('쓰는 중')
    expect(unload()).toBe(true)

    await user.click(screen.getByRole('link', { name: '바깥 링크' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('저장하지 않은 내용을 버릴까요?')
    await user.click(within(dialog).getByRole('button', { name: '계속 쓰기' }))
    expect(location()).toBe('/board/1/write')
    expect(titleInput()).toHaveValue('쓰는 중')

    // 뒤로 가기도 같은 확인.
    await goBack()
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '계속 쓰기' }))
    expect(titleInput()).toHaveValue('쓰는 중')

    await user.click(screen.getByRole('link', { name: '바깥 링크' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 나가기' }))
    await screen.findByText('다른 화면')
    expect(location()).toBe('/elsewhere')
  })

  test('조합 중이던 글자까지 단축키 저장에 실린다', async () => {
    const { sent } = await openWrite()
    setTitle('제목')
    // 한 act 안 — 본문 state 가 다시 그려지기 전에 단축키가 온다(IME 조합 확정과 같은 순서).
    await act(async () => {
      editorOf(bodyBox()).commands.focus('end')
      editorOf(bodyBox()).commands.insertContent('가')
      fireEvent.keyDown(bodyBox(), { key: 'Enter', ctrlKey: true })
    })
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '제목', body: '가', attachmentFileIds: [] }])
  })

  test('뒤로 가기에서 버리면 앞 화면으로 간다', async () => {
    const { user, location } = renderScreen(ui, { path: '/elsewhere', handlers: writable })
    await user.click(screen.getByRole('link', { name: '쓰기 화면 링크' }))
    await screen.findByRole('textbox', { name: '본문' })
    setTitle('버릴 글')
    await goBack()
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 나가기' }))
    await screen.findByText('다른 화면')
    expect(location()).toBe('/elsewhere')
  })

  test('첫 화면에서 연 폼도 뒤로 가기에서 버리면 게시판으로 나간다', async () => {
    // 새 탭·바로 연 주소 — 앱 안에 앞 항목이 없다.
    window.history.replaceState(null, '')
    const { user, location } = await openWrite()
    setTitle('버릴 글')
    await goBack()
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 나가기' }))
    await screen.findByText('다른 화면')
    expect(location()).toBe('/board/1')
  })

  test('코드가 부르는 이동도 묻는다 — 계속 쓰기면 그대로, 버리면 가려던 곳으로', async () => {
    const { user, location } = await openWrite()
    setTitle('쓰는 중')
    await user.click(screen.getByRole('button', { name: '코드 이동' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '계속 쓰기' }))
    expect(location()).toBe('/board/1/write')
    expect(titleInput()).toHaveValue('쓰는 중')
    await user.click(screen.getByRole('button', { name: '코드 이동' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 나가기' }))
    await screen.findByText('다른 화면')
    expect(location()).toBe('/elsewhere?from=code')
    expect(window.history.state?.usr?.boardPostEditor).toBeUndefined()
  })

  test('바꾼 것이 없으면 코드 이동도 묻지 않는다', async () => {
    const { user, location } = await openWrite()
    await user.click(screen.getByRole('button', { name: '코드 이동' }))
    await screen.findByText('다른 화면')
    expect(location()).toBe('/elsewhere?from=code')
  })

  test('같은 화면의 쿼리·해시 변화는 묻지 않는다', async () => {
    const { user, location } = await openWrite()
    setTitle('쓰는 중')
    await user.click(screen.getByRole('button', { name: '주소 꼬리만 바꾸기' }))
    await waitFor(() => expect(location()).toContain('?preview=1'))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(titleInput()).toHaveValue('쓰는 중')
  })

  test('편집기가 떼어지면 확인 장치도 걷힌다', async () => {
    const { user, location } = await openWrite()
    setTitle('쓰는 중')
    await user.click(screen.getByRole('button', { name: '편집기 없애기' }))
    await settleHistory()
    await user.click(screen.getByRole('button', { name: '코드 이동' }))
    await screen.findByText('다른 화면')
    expect(location()).toBe('/elsewhere?from=code')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  test('제목에서 Enter 는 등록하지 않고 본문으로 간다', async () => {
    const { user, sent } = await openWrite()
    await user.type(titleInput(), '제목{Enter}')
    await waitFor(() => expect(bodyBox()).toHaveFocus())
    expect(sent).toEqual([])
    await user.click(screen.getByRole('tab', { name: '미리보기' }))
    await user.type(titleInput(), '{Enter}')
    expect(titleInput()).toHaveFocus()
    expect(sent).toEqual([])
  })

  test('제목에서 조합을 확정하는 Enter 는 아무것도 하지 않는다', async () => {
    const { sent } = await openWrite()
    setTitle('제목')
    titleInput().focus()
    // 기본 동작(암묵 제출)까지 막는다 — Safari 는 조합 끝 Enter 가 keyCode 229 로 온다.
    expect(fireEvent.keyDown(titleInput(), { key: 'Enter', isComposing: true })).toBe(false)
    expect(fireEvent.keyDown(titleInput(), { key: 'Enter', keyCode: 229 })).toBe(false)
    expect(titleInput()).toHaveFocus()
    expect(sent).toEqual([])
  })

  test('바꾼 것이 없으면 묻지 않는다', async () => {
    const { user, location } = await openWrite()
    await user.click(screen.getByRole('link', { name: '바깥 링크' }))
    await screen.findByText('다른 화면')
    expect(location()).toBe('/elsewhere')
  })

  test('저장 실패 안내는 스크롤 본문 밖에 있다 — 긴 글 끝에서 저장해도 가려지지 않는다', async () => {
    const { user } = await openWrite(() => HttpResponse.json({ message: '저장 거절' }, { status: 403 }))
    setTitle('제목')
    await user.click(screen.getByRole('button', { name: '등록' }))
    const alert = await screen.findByRole('alert')
    expect(screen.getByTestId('page-body')).not.toContainElement(alert)
  })

  test('저장 중에는 입력을 막고, 실패하면 있던 자리로 초점을 돌린다', async () => {
    let finish = () => {}
    const gate = new Promise<void>((resolve) => (finish = resolve))
    const sent: unknown[] = []
    renderScreen(ui, {
      path: '/board/1/write',
      handlers: [
        ...writable,
        http.post('/api/v1/boards/1/posts', async () => {
          sent.push(1)
          await gate
          return HttpResponse.json({ message: '저장 거절' }, { status: 500 })
        }),
      ],
    })
    await screen.findByRole('textbox', { name: '본문' })
    setTitle('제목')
    await typeBody('본문')
    const form = screen.getByTestId('board-post-form')
    expect(form).not.toHaveAttribute('inert')
    // 알림 영역은 저장 전부터 비어 있고, 막히는 영역 밖에 있다.
    const live = screen.getByTestId('board-post-saving')
    expect(live).toHaveAttribute('role', 'status')
    expect(live).toBeEmptyDOMElement()
    expect(form).not.toContainElement(live)
    act(() => bodyBox().focus())
    fireEvent.keyDown(bodyBox(), { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(form).toHaveAttribute('inert'))
    expect(live).toHaveTextContent('저장하는 중')
    // 브라우저의 inert 처럼 초점이 빠진 상태를 흉내 낸다(jsdom 은 inert 를 적용하지 않는다).
    act(() => bodyBox().blur())
    await act(async () => finish())
    await screen.findByRole('alert')
    expect(form).not.toHaveAttribute('inert')
    expect(live).toBeEmptyDOMElement()
    await waitFor(() => expect(bodyBox()).toHaveFocus())
    expect(sent).toHaveLength(1)
  })

  test('본문이 1,000,000자를 넘으면 보내지 않고 알린다', async () => {
    const { user, sent } = await openEdit(() => HttpResponse.json(editing), { ...editing, body: 'a'.repeat(1_000_001) })
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('글 본문은 1,000,000자까지 입력할 수 있습니다')
    expect(sent).toEqual([])
  })

  test('본문이 꼭 1,000,000자면 보낸다', async () => {
    const { user, sent } = await openEdit(() => HttpResponse.json(editing), { ...editing, body: 'a'.repeat(1_000_000) })
    await user.click(screen.getByRole('button', { name: '저장' }))
    await screen.findByText('다른 화면')
    expect(sent).toHaveLength(1)
  })

  test('글쓰기 권한이 없어 그림을 붙여넣지 못하면 한 번 알린다', async () => {
    const { queryClient } = await openEdit(() => HttpResponse.json(editing), editing, [
      http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail({ canWrite: false }))),
    ])
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    pasteImage()
    pasteImage()
    expect(await screen.findByText('게시판 글쓰기 권한이 없어 그림을 넣을 수 없습니다')).toBeInTheDocument()
    expect(screen.getAllByText(/그림을 넣을 수 없습니다/)).toHaveLength(1)
    expect(editorOf(bodyBox()).getText()).toBe('원래 본문')
  })

  test('글쓰기 권한이 없어 떨어뜨린 그림을 넣지 못해도 알린다', async () => {
    const { queryClient } = await openEdit(() => HttpResponse.json(editing), editing, [
      http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail({ canWrite: false }))),
    ])
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    // jsdom 은 배치를 계산하지 않아 DOM drop 이 편집기 처리기까지 가지 못한다 — ProseMirror 가 부르는 처리기를 바로 부른다.
    const { view } = editorOf(bodyBox())
    const file = new File(['x'], '표.png', { type: 'image/png' })
    const event = { dataTransfer: { types: ['Files'], files: [file] }, clientX: 0, clientY: 0 } as unknown as DragEvent
    vi.spyOn(view, 'posAtCoords').mockReturnValue(null)
    let handled: boolean | void = false
    act(() => {
      handled = view.someProp('handleDrop', (handle) => handle(view, event, view.state.selection.content(), false))
    })
    expect(handled).toBe(true)
    expect(await screen.findByText('게시판 글쓰기 권한이 없어 그림을 넣을 수 없습니다')).toBeInTheDocument()
    expect(editorOf(bodyBox()).getText()).toBe('원래 본문')
  })

  test('게시판을 받는 중에 그림을 붙여넣으면 권한 탓을 하지 않는다', async () => {
    await openEdit(() => HttpResponse.json(editing), editing, [
      http.get('/api/v1/boards/1', () => new Promise<never>(() => {})),
    ])
    pasteImage()
    expect(await screen.findByText('게시판 정보를 불러오는 중입니다. 잠시 뒤 다시 넣어 주세요')).toBeInTheDocument()
    expect(screen.queryByText(/권한이 없어/)).not.toBeInTheDocument()
  })

  test('mention candidates come from the board', async () => {
    const { queryClient } = await openWrite()
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    await typeBody('@')
    expect(await screen.findByRole('option', { name: /김경영/ })).toBeInTheDocument()
  })

  test('쓸 수 없는 게시판이면 폼을 열지 않는다', async () => {
    renderScreen(ui, {
      path: '/board/1/write',
      handlers: [http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail({ canWrite: false })))],
    })
    expect(await screen.findByText('글을 쓸 권한이 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument()
  })
})

describe('게시글 고치기', () => {
  test('남길 첨부와 새 첨부 전체를 순서대로, 연 때의 version 으로 보낸다', async () => {
    const { user, sent, location } = await openEdit(() => HttpResponse.json(editing))
    server.use(attachmentUpload())
    expect(titleInput()).toHaveValue('원래 제목')
    await user.click(screen.getByRole('button', { name: '가.pdf 첨부 빼기' }))
    await user.upload(fileInput(), pdf('c.pdf'))
    await screen.findByText('새41.pdf')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '원래 제목', body: '원래 본문', attachmentFileIds: [32, 41], version: 3 }])
    expect(location()).toBe('/board/posts/101')
  })

  test('첨부는 있던 것까지 글당 20개이고, 실패한 파일만 빠진다', async () => {
    const full = Array.from({ length: 19 }, (_, i) => ({ fileId: i + 1, name: `${i + 1}.pdf`, mimeType: 'application/pdf', sizeBytes: 1 }))
    const { user } = await openEdit(() => HttpResponse.json(editing), { ...editing, attachments: full })
    server.use(attachmentUpload())
    await user.upload(fileInput(), [pdf('a.pdf'), pdf('b.pdf')])
    expect(await screen.findByText('첨부는 글당 최대 20개예요 — 1개 더 붙일 수 있어요')).toBeInTheDocument()
    expect(screen.queryByText('새41.pdf')).not.toBeInTheDocument()
    let calls = 0
    server.use(
      http.post('/api/v1/boards/1/attachments', () =>
        ++calls === 1
          ? HttpResponse.json({ message: '저장 공간이 부족합니다' }, { status: 409 })
          : HttpResponse.json({ fileId: 90, name: '성공.pdf', mimeType: 'application/pdf', sizeBytes: 1 }),
      ),
    )
    await user.click(screen.getByRole('button', { name: '1.pdf 첨부 빼기' }))
    await user.upload(fileInput(), [pdf('실패.pdf'), pdf('성공.pdf')])
    expect(await screen.findByText('성공.pdf')).toBeInTheDocument()
    expect(screen.getByText('「실패.pdf」 저장 공간이 부족합니다')).toBeInTheDocument()
    expect(screen.queryByText('실패.pdf')).not.toBeInTheDocument()
  })

  test('409 keeps draft and offers 새로 불러오기', async () => {
    const { user, sent, queryClient } = await openEdit(() =>
      HttpResponse.json({ message: '충돌', errors: { code: 'BOARD_POST_CONFLICT' } }, { status: 409 }),
    )
    setTitle('내 제목')
    // 백그라운드 재조회가 새 version 을 받아도 입력과 보낼 version 은 그대로다.
    server.use(
      http.get('/api/v1/board-posts/101', () =>
        HttpResponse.json({ ...editing, title: '남의 제목', body: '남의 본문', version: 4, attachments: [] }),
      ),
    )
    await act(() => queryClient.refetchQueries())
    expect(titleInput()).toHaveValue('내 제목')
    await user.click(screen.getByRole('button', { name: '저장' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('다른 사람이 먼저 고쳤습니다')
    expect(sent).toEqual([{ title: '내 제목', body: '원래 본문', attachmentFileIds: [31, 32], version: 3 }])
    expect(titleInput()).toHaveValue('내 제목')

    await user.click(within(alert).getByRole('button', { name: '새로 불러오기' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '계속 쓰기' }))
    expect(titleInput()).toHaveValue('내 제목')
    await waitFor(() => expect(within(alert).getByRole('button', { name: '새로 불러오기' })).toHaveFocus())
    await user.click(within(alert).getByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    await waitFor(() => expect(titleInput()).toHaveValue('남의 제목'))
    expect(editorOf(bodyBox()).getText()).toBe('남의 본문')
    expect(screen.queryByText('가.pdf')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('새로 불러오기가 실패하면 쓰던 내용을 둔다', async () => {
    const { user } = await openEdit(() =>
      HttpResponse.json({ message: '충돌', errors: { code: 'BOARD_POST_CONFLICT' } }, { status: 409 }),
    )
    setTitle('내 제목')
    await user.click(screen.getByRole('button', { name: '저장' }))
    server.use(http.get('/api/v1/board-posts/101', () => HttpResponse.json({ message: '오류' }, { status: 500 })))
    await user.click(await screen.findByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    expect(await screen.findByText('오류')).toBeInTheDocument()
    expect(titleInput()).toHaveValue('내 제목')
  })

  test('새로 불러오는 중에는 저장하지 않는다', async () => {
    const { user, sent } = await openEdit(() =>
      HttpResponse.json({ message: '충돌', errors: { code: 'BOARD_POST_CONFLICT' } }, { status: 409 }),
    )
    setTitle('내 제목')
    await user.click(screen.getByRole('button', { name: '저장' }))
    let finish = () => {}
    const gate = new Promise<void>((resolve) => (finish = resolve))
    server.use(
      http.get('/api/v1/board-posts/101', async () => {
        await gate
        return HttpResponse.json({ ...editing, version: 4 })
      }),
    )
    await user.click(await screen.findByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
    fireEvent.keyDown(bodyBox(), { key: 'Enter', ctrlKey: true })
    expect(sent).toHaveLength(1)
    await act(async () => finish())
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled())
  })

  test('쓰기 권한을 잃은 글쓴이는 글을 고치되 새 그림·멘션 후보가 없다', async () => {
    let asked = 0
    let uploads = 0
    const { user, sent } = await openEdit(
      () => HttpResponse.json(editing),
      editing,
      [
        http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail({ canWrite: false }))),
        http.get('/api/v1/boards/1/mention-candidates', () => {
          asked += 1
          return HttpResponse.json({ message: '권한 없음' }, { status: 403 })
        }),
        http.post('/api/v1/boards/1/images', () => {
          uploads += 1
          return HttpResponse.json({ message: '권한 없음' }, { status: 403 })
        }),
      ],
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    expect(screen.queryByTestId('board-post-image-input')).not.toBeInTheDocument()
    expect(screen.queryByText('멘션 후보를 불러오지 못했습니다')).not.toBeInTheDocument()
    const image = new File(['x'], '표.png', { type: 'image/png' })
    fireEvent.paste(bodyBox(), {
      clipboardData: { files: [image], items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }], types: ['Files'], getData: () => '' },
    })
    expect(asked).toBe(0)
    expect(uploads).toBe(0)
    expect(editorOf(bodyBox()).getText()).toBe('원래 본문')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await screen.findByText('다른 화면')
    expect(sent).toHaveLength(1)
  })

  test('고칠 권한이 없으면 폼을 열지 않는다', async () => {
    renderScreen(ui, {
      path: '/board/posts/101/edit',
      handlers: [http.get('/api/v1/board-posts/101', () => HttpResponse.json(createBoardPostDetail()))],
    })
    expect(await screen.findByText('글을 고칠 권한이 없습니다')).toBeInTheDocument()
  })
})

describe('작성자·작성일(WP-3446)', () => {
  const admin = { isAdmin: true }
  const NEW_HELP =
    '관리자만 바꿀 수 있습니다. 작성일을 비워 두면 등록하는 시각이 들어가고, 작성일을 넣으면 새 글 알림을 보내지 않습니다.'

  const member = (over: Partial<MemberSummary>) => createMember({ userId: 7, username: 'lee', name: '이퇴직', ...over })

  /** 구성원 검색 응답. 받은 쿼리는 queries 에 모인다. */
  function memberSearch(queries: URLSearchParams[] = []) {
    const content = [member({}), member({ userId: 8, username: 'park', name: '박정지', membershipStatus: 'SUSPENDED' }), member({ userId: 10, username: 'choi', name: '최비활', active: false })]
    return http.get('/api/v1/members', ({ request }) => {
      queries.push(new URL(request.url).searchParams)
      return HttpResponse.json({ content, page: 0, size: 20, totalElements: 2, totalPages: 1 })
    })
  }

  const authorBox = () => screen.getByRole('combobox', { name: '작성자' })
  const createdInput = () => screen.getByLabelText('작성일')
  const setCreated = (value: string) => fireEvent.change(createdInput(), { target: { value } })
  /** 덜 넣은 날짜 — jsdom 은 badInput 을 만들지 못해 흉내 낸다. */
  const makeIncomplete = () => setBadInput(createdInput(), true)
  const pickAuthor = async (user: ScreenUser, name: RegExp) => {
    await user.click(authorBox())
    await user.click(await screen.findByRole('option', { name }))
  }
  const clickSubmit = (user: ScreenUser, name: '등록' | '저장' = '등록') => user.click(screen.getByRole('button', { name }))

  const openAdminWrite = (respond?: () => Response, extra: HttpHandler[] = [memberSearch()]) => openWrite(respond, extra, admin)
  const openAdminEdit = (post: BoardPostDetail = editing, respond = () => HttpResponse.json(editing), extra: HttpHandler[] = [memberSearch()]) =>
    openEdit(respond, post, extra, admin)

  test('ADMIN 새 글은 두 칸과 안내를 보이고, 건드리지 않으면 두 값을 보내지 않는다', async () => {
    const { user, sent } = await openAdminWrite()
    expect(authorBox()).toHaveTextContent('Tester (나)')
    expect(authorBox()).toHaveAccessibleDescription(NEW_HELP)
    expect(createdInput()).toHaveValue('')
    expect(createdInput()).toHaveAccessibleDescription(NEW_HELP)
    setTitle('제목')
    await clickSubmit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '제목', body: '', attachmentFileIds: [] }])
  })

  test('게시판 관리자라도 ADMIN 이 아니면 두 칸이 없다', async () => {
    await openWrite(undefined, [
      http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail({ canManage: true }))),
    ])
    expect(screen.queryByRole('combobox', { name: '작성자' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('작성일')).not.toBeInTheDocument()
    expect(screen.queryByText(/관리자만 바꿀 수 있습니다/)).not.toBeInTheDocument()
  })

  test('사람을 정지된 구성원까지 서버에서 검색하고, 고르면 authorId 만 보낸다', async () => {
    const queries: URLSearchParams[] = []
    const { user, sent } = await openAdminWrite(undefined, [memberSearch(queries)])
    // 열기 전에는 구성원을 받지 않는다.
    expect(queries).toHaveLength(0)
    await user.click(authorBox())
    expect(await screen.findByRole('option', { name: /박정지/ })).toHaveTextContent('정지됨')
    expect(screen.getByRole('option', { name: /최비활/ })).toHaveTextContent('정지됨')
    expect(screen.getByRole('option', { name: /이퇴직/ })).not.toHaveTextContent('정지됨')
    expect(screen.getByRole('option', { name: /이퇴직/ })).toHaveTextContent('@lee')
    await user.type(screen.getByPlaceholderText('구성원 검색'), '박')
    await waitFor(() => expect(queries.at(-1)?.get('search')).toBe('박'))
    expect(queries.at(-1)?.get('kind')).toBe('HUMAN')
    expect(queries.at(-1)?.get('includeInactive')).toBe('true')
    await user.click(screen.getByRole('option', { name: /박정지/ }))
    expect(authorBox()).toHaveTextContent('박정지')
    setTitle('제목')
    await clickSubmit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '제목', body: '', attachmentFileIds: [], authorId: 8 }])
  })

  test('검색어를 치자마자 Enter 를 눌러도 앞 검색 결과의 사람을 고르지 않는다', async () => {
    const { user } = await openAdminWrite()
    await user.click(authorBox())
    await screen.findByRole('option', { name: /이퇴직/ })
    await user.type(screen.getByPlaceholderText('구성원 검색'), '박정지{Enter}')
    expect(authorBox()).toHaveTextContent('Tester (나)')
    // 새 결과가 오면 고를 수 있다.
    await user.click(await screen.findByRole('option', { name: /박정지/ }))
    expect(authorBox()).toHaveTextContent('박정지')
  })

  test('작성자를 바꿨다가 나로 되돌리면 보내지 않는다', async () => {
    const { user, sent } = await openAdminWrite(undefined, [
      http.get('/api/v1/members', () =>
        HttpResponse.json({
          content: [member({}), member({ userId: 1, username: 'tester', name: 'Tester' })],
          page: 0,
          size: 20,
          totalElements: 2,
          totalPages: 1,
        }),
      ),
    ])
    await pickAuthor(user, /이퇴직/)
    await pickAuthor(user, /Tester/)
    expect(authorBox()).toHaveTextContent('Tester (나)')
    setTitle('제목')
    await clickSubmit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '제목', body: '', attachmentFileIds: [] }])
  })

  test('작성일을 넣으면 KST 로 createdAt 만 보낸다', async () => {
    const { user, sent } = await openAdminWrite()
    setTitle('제목')
    setCreated('2024-03-04T09:30')
    await clickSubmit(user)
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '제목', body: '', attachmentFileIds: [], createdAt: '2024-03-04T09:30:00+09:00' }])
  })

  test('미래·덜 넣은 작성일은 오류를 보이고 저장하지 않으며 칸으로 초점을 옮긴다', async () => {
    const { user, sent } = await openAdminWrite()
    setTitle('제목')
    setCreated('2999-01-01T00:00')
    await clickSubmit(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('작성일은 지금보다 앞이어야 합니다')
    expect(createdInput()).toHaveAttribute('aria-invalid', 'true')
    expect(createdInput()).toHaveFocus()
    setCreated('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    makeIncomplete()
    await clickSubmit(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('날짜를 끝까지 입력하거나 칸을 비워 주세요.')
    expect(createdInput()).toHaveFocus()
    expect(sent).toEqual([])
  })

  test('수정은 작성일을 비울 수 없고, 덜 넣어도 저장하지 않는다', async () => {
    const { user, sent } = await openAdminEdit()
    setCreated('')
    await clickSubmit(user, '저장')
    expect(await screen.findByRole('alert')).toHaveTextContent('작성일을 입력해 주세요')
    expect(createdInput()).toHaveFocus()
    makeIncomplete()
    await clickSubmit(user, '저장')
    expect(await screen.findByRole('alert')).toHaveTextContent('작성일을 끝까지 입력해 주세요')
    expect(sent).toEqual([])
  })

  test('수정은 저장된 값을 채우고, 제목만 바꾸면 두 값을 보내지 않는다(초 유지)', async () => {
    const { user, sent } = await openAdminEdit({ ...editing, createdAt: '2026-12-22T03:00:45Z' })
    expect(authorBox()).toHaveTextContent('김경영')
    expect(authorBox()).not.toHaveTextContent('(나)')
    expect(createdInput()).toHaveValue('2026-12-22T12:00')
    expect(createdInput()).toHaveAccessibleDescription('관리자만 바꿀 수 있습니다.')
    setTitle('새 제목')
    await clickSubmit(user, '저장')
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '새 제목', body: '원래 본문', attachmentFileIds: [31, 32], version: 3 }])
  })

  test('삭제된 작성자의 글도 제목만 고쳐 저장한다', async () => {
    const gone = createPersonRef({ userId: null, name: '알 수 없음', kind: null })
    const { user, sent } = await openAdminEdit({ ...editing, author: gone })
    expect(authorBox()).toHaveTextContent('알 수 없음')
    setTitle('새 제목')
    await clickSubmit(user, '저장')
    await screen.findByText('다른 화면')
    expect(sent).toEqual([{ title: '새 제목', body: '원래 본문', attachmentFileIds: [31, 32], version: 3 }])
  })

  test('두 칸만 바꾸고 나가면 작성자·작성일 변경을 버릴지 묻는다', async () => {
    const { user } = await openAdminEdit()
    setCreated('2024-03-04T09:30')
    await user.click(screen.getByRole('link', { name: '바깥 링크' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('저장하지 않은 제목·본문·첨부·필독·상단 고정·작성자·작성일 변경이 사라집니다.')
    await user.click(within(dialog).getByRole('button', { name: '계속 쓰기' }))
    setCreated('2026-12-22T12:00')
    await pickAuthor(user, /이퇴직/)
    await user.click(screen.getByRole('link', { name: '바깥 링크' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
  })

  test('409 뒤 새로 불러오면 두 칸이 최신 값이 된다', async () => {
    const { user } = await openAdminEdit(editing, () =>
      HttpResponse.json({ message: '충돌', errors: { code: 'BOARD_POST_CONFLICT' } }, { status: 409 }),
    )
    await pickAuthor(user, /이퇴직/)
    setCreated('2999-01-01T00:00')
    await clickSubmit(user, '저장')
    expect(await screen.findByText('작성일은 지금보다 앞이어야 합니다')).toBeInTheDocument()
    setCreated('2024-03-04T09:30')
    await clickSubmit(user, '저장')
    const latest = { ...editing, version: 4, author: createPersonRef({ userId: 9, name: '최작성' }), createdAt: '2025-01-02T00:00:00Z' }
    server.use(http.get('/api/v1/board-posts/101', () => HttpResponse.json(latest)))
    await user.click(await screen.findByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    await waitFor(() => expect(createdInput()).toHaveValue('2025-01-02T09:00'))
    expect(authorBox()).toHaveTextContent('최작성')
  })

  test('403 이면 고른 값이 남는다', async () => {
    const { user } = await openAdminWrite(() => HttpResponse.json({ message: '작성자와 작성일은 관리자만 바꿀 수 있습니다' }, { status: 403 }))
    setTitle('제목')
    await pickAuthor(user, /이퇴직/)
    setCreated('2024-03-04T09:30')
    await clickSubmit(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('작성자와 작성일은 관리자만 바꿀 수 있습니다')
    expect(authorBox()).toHaveTextContent('이퇴직')
    expect(createdInput()).toHaveValue('2024-03-04T09:30')
  })
})
