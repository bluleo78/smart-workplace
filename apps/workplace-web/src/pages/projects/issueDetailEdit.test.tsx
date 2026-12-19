// 이슈 상세 제목·본문 인라인 수정·삭제 확인·저장 뒤 목록 갱신 — 페이지 테스트(WP-971).
// 편집 → PATCH payload·취소·빈 값 차단·길이 상한 안내, 본문 초안 정리·사용자별 초안 키, 삭제 확인창 문구와 DELETE,
// 상태 변경 뒤 목록 검색 캐시 무효화는 브라우저 없이 판정되므로
// e2e/pages/projects/{issue-title-body-edit,issue-delete,issue-update-cache-invalidation}.spec.ts 에서 옮겼다.
// 편집을 끝낸 뒤 포커스가 편집을 연 컨트롤로 돌아오는 것(WP-813)도 jsdom 포커스로 판정돼 여기서 지킨다(WP-2431).
// 저장 실패 뒤 포커스·Esc 와 SPA 이탈 뒤 뒤로가기 초안 복구도 여기서 지킨다(WP-2419, E2E 에서 옮김 — e2e/pages/projects/issue-title-body-edit.spec.ts). 한글 IME 는 InlineEditableTitle.test.tsx.
// E2E 에 남는 것: 실제 마우스 드래그 선택(WP-1412)·편집 진입 직후 선택 교체(@input, e2e/pages/projects/issue-title-body-edit.spec.ts),
// 긴 제목 줄바꿈·편집 버튼 계산 opacity·본문 입력칸 높이(@layout)·삭제 확인 버튼 글자 대비(@layout, issue-delete.spec.ts).
// 화면 테스트(WP-1002) — 이슈 상세 판정은 상세 화면만 renderIssueDetailScreen 으로 띄운다(App·인증 부팅·앱 셸 없이).
// 목록 → 상세 → 목록을 넘나드는 캐시 무효화(#175) 한 건만 여러 화면이라 renderPage 로 남는다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, test } from 'vitest'

import { issueBodyDraftKey, readIssueBodyDraftEntry } from '@/lib/issueBodyDraft'
import { richEditorOf, setRichBody } from '@/test/kits/projects/issueDetailRef'
import { renderIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { issueDetailSubHandlers } from '@/test/kits/projects/issueDetailStubs'
import { API, projectScreen } from '@/test/kits/projects/projectScreens'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import type { IssueResponse } from '@/types/issue'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { makeEpicType } from '../../../e2e/factories/issueType.factory'
import { statusFieldsOf } from '../../../e2e/factories/projectStatus.factory'


const KEY = 'WP'
const ISSUE = `${API}/projects/${KEY}/issues/1`
// 본문 초안 localStorage 키 — 로그인한 사용자(id 1) 몫, 테넌트 클레임 없음(#824, WP-699).
const DRAFT_KEY = issueBodyDraftKey({ userId: 1, tenantId: null }, KEY, 1)

/** 「일어나지 않음」 확인용 짧은 대기 — 요청이 나갔다면 이 사이에 핸들러에 닿는다. */
const settle = (ms = 300) => act(() => new Promise((r) => setTimeout(r, ms)))

/** 제목·본문이 가변인 이슈 1 상세 — PATCH 를 받아 반영하고 본문을 patches 에 쌓는다. */
async function openEditable({ patchStatus = 200, body = '원본 본문' }: { patchStatus?: number; body?: string } = {}) {
  const state = { title: '원본 제목', body }
  const patches: Record<string, unknown>[] = []
  const view = renderIssueDetailScreen(`/projects/${KEY}/issues/1`, {
    handlers: [
      http.patch(ISSUE, async ({ request }) => {
        const p = (await request.json()) as Record<string, unknown>
        patches.push(p)
        if (patchStatus !== 200) return HttpResponse.json({ message: '저장 실패' }, { status: patchStatus })
        if (typeof p.title === 'string') state.title = p.title
        if (typeof p.body === 'string') state.body = p.body
        return HttpResponse.json(createIssue({ id: 1, number: 1, title: state.title }))
      }),
      ...issueDetailSubHandlers({ key: KEY, number: 1, detail: () => createIssueDetail({ summary: createIssue({ id: 1, number: 1, title: state.title }), body: state.body }) }),
      ...projectScreen(KEY).handlers,
    ],
  })
  await within(await screen.findByTestId('issue-title-heading', {}, { timeout: PAGE_LOAD_TIMEOUT })).findByText('원본 제목')
  return { ...view, patches, state }
}

/** 제목 편집을 열고 입력 값을 바꾼다. */
async function editTitle(user: ReturnType<typeof renderIssueDetailScreen>['user'], value: string) {
  await user.click(screen.getByRole('button', { name: '제목 편집' }))
  const input = await screen.findByTestId('issue-title-input')
  fireEvent.change(input, { target: { value } })
  return input
}

/** 본문 편집을 열고 값을 바꾼다 — 편집칸(본문 모드 RichInput, WP-1656)은 원문 줄 단위로 채운다(setRichBody). */
async function editBody(user: ReturnType<typeof renderIssueDetailScreen>['user'], value: string) {
  await user.click(await screen.findByRole('button', { name: '본문 편집' }))
  const editor = await screen.findByTestId('issue-body-textarea')
  setRichBody(editor, value)
  return editor
}

/** 저장 단축키(Ctrl+Enter) — ProseMirror 가 편집칸의 keydown 으로 받는다. */
const saveShortcut = (el: HTMLElement) => fireEvent.keyDown(el, { key: 'Enter', ctrlKey: true })

/** 본문 글자('원본 본문')의 [start, end) 를 고른다(WP-1412) — 「본문 인라인 수정」 afterEach 가 지운다. */
async function selectBody(start: number, end: number) {
  const textNode = (await screen.findByText('원본 본문')).firstChild as Text
  const range = document.createRange()
  range.setStart(textNode, start)
  range.setEnd(textNode, end)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

/**
 * 본문을 누르고 → 드래그가 만드는 선택([start, end))을 건 뒤 → 놓은 click(WP-1412).
 * click 은 브라우저 포인터 누름처럼 detail 1 — init 으로 detail 0·shiftKey 를 바꾼다.
 */
async function drag(area: HTMLElement, [start, end]: [number, number], init: MouseEventInit = {}) {
  fireEvent.pointerDown(area)
  await selectBody(start, end)
  fireEvent.click(area, { detail: 1, ...init })
}

describe('제목 인라인 수정 (#117)', () => {
  // #791 — h1 접근 이름에 편집 버튼 라벨(「제목 편집」)이 섞이지 않는다.
  test('제목 heading 의 접근 이름은 제목 글자만이다', async () => {
    await openEditable()
    expect(screen.getByRole('heading', { level: 1, name: '원본 제목' })).toBeInTheDocument()
  })

  test('제목을 고치는 동안 heading 의 접근 이름은 입력 중인 값이고, 취소하면 저장된 제목으로 돌아온다 (WP-3083)', async () => {
    const { user } = await openEditable()
    const input = await editTitle(user, '고치는 중')
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1).not.toHaveAttribute('aria-label')
    expect(h1).toHaveAccessibleName('고치는 중')
    await user.type(input, '{Escape}')
    await waitFor(() => expect(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { level: 1, name: '원본 제목' })).toBeInTheDocument()
  })

  test('저장 실패 뒤 다시 열린 제목 편집에서도 heading 에 aria-label 이 없다 (WP-3083)', async () => {
    const { user } = await openEditable({ patchStatus: 500 })
    const input = await editTitle(user, '실패할 제목')
    await user.type(input, '{Enter}')
    expect(await screen.findByText('저장 실패')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이슈 제목' })).toHaveValue('실패할 제목'))
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveAttribute('aria-label')
  })

  test('제목을 고쳐 Enter 하면 PATCH {title} 이 나가고 새 제목이 보인다', async () => {
    const { user, patches } = await openEditable()
    const input = await editTitle(user, '수정된 제목')
    await user.type(input, '{Enter}')
    await waitFor(() => expect(patches).toEqual([{ title: '수정된 제목' }]))
    expect(await within(screen.getByTestId('issue-title-heading')).findByText('수정된 제목')).toBeInTheDocument()
  })

  // WP-459: 입력 단계에서 200자로 막는다(maxLength), 저장이 실패하면 오류 토스트와 입력이 다시 열린다.
  test('제목 입력은 200자 상한이고, 저장이 실패하면 오류 토스트 뒤 입력이 고친 값으로 남는다', async () => {
    const { user } = await openEditable({ patchStatus: 500 })
    await user.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '이슈 제목' })
    expect(input.maxLength).toBe(200)
    fireEvent.change(input, { target: { value: '실패할 제목' } })
    await user.type(input, '{Enter}')
    expect(await screen.findByText('저장 실패')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이슈 제목' })).toHaveValue('실패할 제목'))
    // 다시 열린 입력에 포커스가 돌아와 있어, Esc 는 편집만 취소하고 상세에 머문다(E2E 에서 옮김 — e2e/pages/projects/issue-title-body-edit.spec.ts).
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이슈 제목' })).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument())
    expect(within(screen.getByTestId('issue-title-heading')).getByText('원본 제목')).toBeInTheDocument()
  })

  test('제목을 공백으로 비우면 PATCH 없이 원래 제목으로 돌아간다', async () => {
    const { user, patches } = await openEditable()
    const input = await editTitle(user, '   ')
    await user.type(input, '{Enter}')
    await settle()
    expect(patches).toEqual([])
    expect(within(screen.getByTestId('issue-title-heading')).getByText('원본 제목')).toBeInTheDocument()
  })

  // ESC 는 편집만 취소하고(PATCH 없음) 상세에 머문다 — 상세 ESC(목록 복귀)와 충돌하지 않는다.
  test('제목 편집 중 Escape 는 편집만 취소하고 상세에 머문다', async () => {
    const { user, patches, location } = await openEditable()
    const input = await editTitle(user, '버려질 제목')
    await user.type(input, '{Escape}')
    await waitFor(() => expect(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument())
    await settle()
    expect(patches).toEqual([])
    expect(within(screen.getByTestId('issue-title-heading')).getByText('원본 제목')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/issues/1`)
  })
})

// WP-813: 인라인 편집을 끝내면 포커스가 body 로 빠지지 않고 편집을 시작한 컨트롤로 돌아온다 — 다음 Tab 이 화면 처음부터 시작하지 않게.
describe('제목·본문 편집을 끝낸 뒤 포커스 복원 (WP-813)', () => {
  test('제목 편집을 Esc 로 취소하면 포커스가 「제목 편집」 버튼으로 돌아온다', async () => {
    const { user } = await openEditable()
    screen.getByTestId('issue-title-edit').focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('issue-title-input')).toHaveFocus()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument())
    expect(screen.getByTestId('issue-title-edit')).toHaveFocus()
  })

  test('제목을 Enter 로 저장해도 포커스가 「제목 편집」 버튼으로 돌아온다', async () => {
    const { user, patches } = await openEditable()
    screen.getByTestId('issue-title-edit').focus()
    await user.keyboard('{Enter}')
    const input = await screen.findByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '새 제목' } })
    await user.keyboard('{Enter}')
    await waitFor(() => expect(patches).toEqual([{ title: '새 제목' }]))
    await waitFor(() => expect(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument())
    expect(screen.getByTestId('issue-title-edit')).toHaveFocus()
  })

  test('본문 편집을 Esc 로 취소하면 포커스가 본문 영역으로 돌아오고 상세에 머문다', async () => {
    const { user, location } = await openEditable()
    const view = await screen.findByRole('button', { name: '본문 편집' })
    view.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('button', { name: '본문 편집' })).not.toBeInTheDocument())
    // 편집칸(RichInput)의 자동 포커스는 마운트 뒤 비동기로 온다 — 포커스가 오기 전 Esc 는 편집칸이 받지 못한다(WP-1656).
    await waitFor(() => expect(screen.getByRole('textbox', { name: '본문' })).toHaveFocus())

    await user.keyboard('{Escape}')
    expect(await screen.findByRole('button', { name: '본문 편집' })).toHaveFocus()
    expect(location()).toBe(`/projects/${KEY}/issues/1`)
  })
})

describe('본문 인라인 수정 (#117)', () => {
  // 본문 글자 선택(WP-1412)이 다음 테스트로 넘어가지 않게 지운다.
  afterEach(() => window.getSelection()?.removeAllRanges())

  // 본문 영역 전체가 편집 버튼(호버 배경 클래스) — 누르면 편집기와 저장·취소가 보인다.
  test('본문 영역을 누르면 편집기와 저장·취소 버튼이 보인다', async () => {
    const { user } = await openEditable()
    const area = await screen.findByRole('button', { name: '본문 편집' })
    expect(area).toHaveClass('hover:bg-muted/50')
    await user.click(area)
    // 데스크톱 편집기는 본문 길이에 맞춰 늘다가 70vh 에서 멈춘다 — 아래 저장·취소가 화면 밖으로 밀려나지 않게(WP-1411).
    expect(await screen.findByTestId('issue-body-textarea')).toHaveClass('max-h-[70vh]')
    expect(screen.getByTestId('issue-body-save')).toBeInTheDocument()
    expect(screen.getByTestId('issue-body-cancel')).toBeInTheDocument()
  })

  // WP-1412: 드래그로 본문 글자를 고른 끝의 click 은 편집 진입이 아니다 — 선택이 남는다.
  test('본문 글자를 드래그로 고른 끝의 클릭은 편집기로 바뀌지 않는다', async () => {
    await openEditable()
    const area = await screen.findByRole('button', { name: '본문 편집' })
    await drag(area, [0, 2])
    expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument()
    expect(window.getSelection()!.toString()).toBe('원본')
  })

  // WP-1412: 이미 고른 글자 위를 그냥 누르면(선택 그대로) 편집에 들어간다.
  test('이미 고른 본문 글자 위를 그냥 누르면 편집기가 열린다', async () => {
    await openEditable()
    const area = await screen.findByRole('button', { name: '본문 편집' })
    await selectBody(0, 2)
    fireEvent.pointerDown(area)
    fireEvent.click(area, { detail: 1 })
    expect(await screen.findByTestId('issue-body-textarea')).toBeInTheDocument()
  })

  // WP-1412: 키보드·보조기기·프로그램 click(detail 0)은 선택이 바뀌었어도 편집에 들어간다 — 남은 누름 기록이 삼키지 않는다.
  test('detail 0 클릭은 누른 뒤 본문 선택이 바뀌었어도 편집기가 열린다', async () => {
    await openEditable()
    const area = await screen.findByRole('button', { name: '본문 편집' })
    await drag(area, [0, 2], { detail: 0 })
    expect(await screen.findByTestId('issue-body-textarea')).toBeInTheDocument()
  })

  // WP-1412: Shift+클릭으로 고른 범위를 넓히면 편집에 들어가지 않는다.
  test('Shift+클릭으로 본문 선택을 넓히면 편집기로 바뀌지 않는다', async () => {
    await openEditable()
    const area = await screen.findByRole('button', { name: '본문 편집' })
    await selectBody(0, 2)
    await drag(area, [0, 4], { shiftKey: true })
    expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument()
  })

  // WP-1412: 공백만 새로 고른 선택은 고른 글자가 없다 — 지금처럼 편집에 들어간다.
  test('드래그로 본문의 공백만 고르면 편집기가 열린다', async () => {
    await openEditable()
    const area = await screen.findByRole('button', { name: '본문 편집' })
    // '원본 본문' 의 가운데 공백 한 칸.
    await drag(area, [2, 3])
    expect(await screen.findByTestId('issue-body-textarea')).toBeInTheDocument()
  })

  test('본문을 고쳐 Ctrl+Enter 하면 PATCH {body} 가 나가고 새 본문이 보인다', async () => {
    const { user, patches } = await openEditable()
    const editor = await editBody(user, '수정된 본문')
    saveShortcut(editor)
    await waitFor(() => expect(patches).toEqual([{ body: '수정된 본문' }]))
    expect(await screen.findByText('수정된 본문')).toBeInTheDocument()
  })

  test('본문을 고쳐 「저장」을 누르면 PATCH {body} 가 나가고 새 본문이 보인다', async () => {
    const { user, patches } = await openEditable()
    await editBody(user, '버튼으로 저장한 본문')
    await user.click(screen.getByTestId('issue-body-save'))
    await waitFor(() => expect(patches).toEqual([{ body: '버튼으로 저장한 본문' }]))
    expect(await screen.findByText('버튼으로 저장한 본문')).toBeInTheDocument()
  })

  test('본문 편집 중 Escape·「취소」는 PATCH 없이 원본으로 돌아간다', async () => {
    const { user, patches } = await openEditable()
    const editor = await editBody(user, '버려질 본문')
    fireEvent.keyDown(editor, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument())
    expect(screen.getByText('원본 본문')).toBeInTheDocument()

    await editBody(user, '또 버려질 본문')
    await user.click(screen.getByTestId('issue-body-cancel'))
    await waitFor(() => expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument())
    await settle()
    expect(patches).toEqual([])
    expect(screen.getByText('원본 본문')).toBeInTheDocument()
  })

  // WP-1656: 편집칸은 원문을 한 바이트도 바꾸지 않는다 — 끝 줄바꿈·연속 빈 줄·앞 공백·탭·꺾쇠·표가 든 본문을 열고 그대로 저장하면 PATCH 가 없다.
  const RAW = '# 제목\n\n\n  앞 공백\t탭 <div>꺾쇠</div> a<b\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n\n- [ ] 할 일\n'
  test('끝 줄바꿈·빈 줄·꺾쇠·표가 든 본문을 열고 그대로 저장하면 PATCH 가 없다', async () => {
    const { user, patches } = await openEditable({ body: RAW })
    await user.click(await screen.findByRole('button', { name: '본문 편집' }))
    const editor = await screen.findByTestId('issue-body-textarea')
    // 원문 한 줄 = 문단 하나(빈 줄도) — 바뀌지 않은 채로 열렸다.
    expect(editor.querySelectorAll('p')).toHaveLength(RAW.split('\n').length)
    await user.click(screen.getByTestId('issue-body-save'))
    await waitFor(() => expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument())
    // 단축키 저장도 같다.
    await user.click(screen.getByRole('button', { name: '본문 편집' }))
    saveShortcut(await screen.findByTestId('issue-body-textarea'))
    await waitFor(() => expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument())
    await settle()
    expect(patches).toEqual([])
  })

  // WP-1656: 한 줄 끝에 글자 하나를 더하면 PATCH 본문은 원문에 그 글자만 더한 것이다 — 다른 줄의 공백·빈 줄·꺾쇠는 그대로.
  test('한 줄 끝에 글자 하나를 더해 저장하면 PATCH 본문은 원문 + 그 글자다', async () => {
    const { user, patches } = await openEditable({ body: RAW })
    await user.click(await screen.findByRole('button', { name: '본문 편집' }))
    const editor = richEditorOf(await screen.findByTestId('issue-body-textarea'))
    // 「앞 공백…」 줄(넷째 문단) 끝 — 사용자가 그 줄 끝에 커서를 두고 X 를 친 것과 같다.
    let lineEnd = -1
    editor.state.doc.forEach((node, offset, index) => {
      if (index === 3) lineEnd = offset + node.nodeSize - 1
    })
    act(() => {
      editor.commands.insertContentAt(lineEnd, 'X')
    })
    await user.click(screen.getByTestId('issue-body-save'))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toEqual({ body: RAW.replace('a<b\n', 'a<bX\n') })
  })

  // WP-885: 5만자 초과 — 서버 400 토스트 대신 입력창 아래 안내 + 저장(버튼·단축키) 막힘, 상한 이내로 줄이면 풀린다.
  test('본문이 5만자를 넘으면 안내를 보이고 저장을 막으며, 줄이면 저장할 수 있다', async () => {
    const { user, patches } = await openEditable()
    const editor = await editBody(user, '가'.repeat(50001))
    expect(await screen.findByTestId('issue-body-limit-error')).toHaveTextContent('50000자 이하')
    expect(screen.getByTestId('issue-body-save')).toBeDisabled()
    saveShortcut(editor)
    await settle()
    expect(patches).toEqual([])
    expect(screen.getByTestId('issue-body-textarea')).toBeInTheDocument()

    setRichBody(editor, '가'.repeat(50000))
    await waitFor(() => expect(screen.queryByTestId('issue-body-limit-error')).not.toBeInTheDocument())
    expect(screen.getByTestId('issue-body-save')).toBeEnabled()
  })

  // #824: 편집 중 초안은 localStorage 에 디바운스 저장되고, 정식 저장이 성공하면 정리돼 다시 열어도 복구 배너가 없다.
  test('저장에 성공하면 초안이 정리돼 다시 편집을 열어도 복구 배너가 없다', async () => {
    const { user, patches } = await openEditable()
    await editBody(user, '정상 저장된 본문')
    await waitFor(() => expect(readIssueBodyDraftEntry(DRAFT_KEY)?.text).toBe('정상 저장된 본문'), { timeout: 3000 })
    await user.click(screen.getByTestId('issue-body-save'))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(await screen.findByText('정상 저장된 본문')).toBeInTheDocument()
    await waitFor(() => expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull())
    await user.click(screen.getByRole('button', { name: '본문 편집' }))
    await screen.findByTestId('issue-body-textarea')
    expect(screen.queryByTestId('issue-body-draft-banner')).not.toBeInTheDocument()
  })

  // WP-699: 같은 기기의 다른 사용자 키·예전 형식 키에 남은 초안은 이 사용자에게 복구 배너로 뜨지 않는다.
  test('다른 사용자·예전 키의 초안은 복구 배너로 뜨지 않는다', async () => {
    window.localStorage.setItem(issueBodyDraftKey({ userId: 2, tenantId: null }, KEY, 1), '다른 사람의 저장 안 한 글')
    window.localStorage.setItem(`issue-body-draft:${KEY}:1`, '예전 키에 남은 글')
    const { user } = await openEditable()
    await user.click(screen.getByRole('button', { name: '본문 편집' }))
    expect(await screen.findByTestId('issue-body-textarea')).toHaveTextContent(/^원본 본문$/)
    expect(screen.queryByTestId('issue-body-draft-banner')).not.toBeInTheDocument()
  })

  // #824 짝: 이 사용자 키에 서버 본문과 다른 초안이 있으면 배너 → [불러오기] 로 편집기에 복원된다.
  // 편집칸은 불러온 초안 원문으로 새로 열리고(줄·끝 줄바꿈 그대로), 그대로 저장하면 그 원문이 PATCH 로 간다(WP-1656).
  test('내 초안이 서버 본문과 다르면 복구 배너가 뜨고 불러오면 편집기에 채워지며, 저장하면 그 원문이 간다', async () => {
    const DRAFT = '저장 안 하고 이탈할 초안\n\n  둘째 줄 <꺾쇠>\n'
    window.localStorage.setItem(DRAFT_KEY, DRAFT)
    const { user, patches } = await openEditable()
    await user.click(screen.getByRole('button', { name: '본문 편집' }))
    await user.click(await screen.findByTestId('issue-body-draft-restore'))
    const editor = screen.getByTestId('issue-body-textarea')
    expect(editor.querySelectorAll('p')).toHaveLength(4)
    expect(editor).toHaveTextContent('저장 안 하고 이탈할 초안 둘째 줄 <꺾쇠>')
    expect(screen.queryByTestId('issue-body-draft-banner')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('issue-body-save'))
    await waitFor(() => expect(patches).toEqual([{ body: DRAFT }]))
  })
})

describe('긴 본문 렌더 지연 (WP-2803)', () => {
  test('긴_본문_이슈도_결국_본문과_편집_단추가_나오고_스켈레톤은_남지_않는다', async () => {
    await openEditable({ body: `긴 본문 시작 ${'가'.repeat(2100)}` })
    expect(await screen.findByText(/긴 본문 시작/)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '본문 편집' })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '본문 불러오는 중' })).not.toBeInTheDocument()
  })

  test('짧은_본문은_지연_없이_본문이_바로_있다', async () => {
    await openEditable({ body: '짧은 본문 확인' })
    expect(screen.getByText('짧은 본문 확인')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '본문 편집' })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '본문 불러오는 중' })).not.toBeInTheDocument()
  })
})

describe('본문 초안 — SPA 이탈 뒤 뒤로 가기 재진입 (#824)', () => {
  // beforeunload 로 못 막는 SPA 내부 이동(브레드크럼 링크 이탈 → 뒤로 가기)에서도 자동 저장된 초안으로 작업을 복구한다.
  // E2E 에서 옮김 — e2e/pages/projects/issue-title-body-edit.spec.ts (jsdom 세션 히스토리가 실제 뒤로 가기를 재현한다).
  test('본문 편집 중 브레드크럼으로 이탈했다 뒤로 가기로 돌아오면 초안 복구 배너가 뜨고 불러오면 초안이 채워진다', async () => {
    const issue = createIssue({ id: 1, number: 1, title: '원본 제목' })
    const { user, location } = renderPage(`/projects/${KEY}/issues/1`, {
      handlers: [
        ...issueDetailSubHandlers({ key: KEY, number: 1, detail: () => createIssueDetail({ summary: issue, body: '원본 본문' }) }),
        ...projectScreen(KEY, { search: () => [issue] }).handlers,
      ],
    })
    await within(await screen.findByTestId('issue-title-heading', {}, { timeout: PAGE_LOAD_TIMEOUT })).findByText('원본 제목')
    await editBody(user, '저장 안 하고 이탈할 초안')
    // 디바운스 뒤 localStorage 에 초안이 기록된다.
    await waitFor(() => expect(readIssueBodyDraftEntry(DRAFT_KEY)?.text).toBe('저장 안 하고 이탈할 초안'))

    // 브레드크럼의 프로젝트 링크 → SPA 이동(목록), 이어 브라우저 뒤로 가기.
    await user.click(within(screen.getByRole('navigation', { name: '이슈 경로' })).getAllByRole('link')[0])
    await waitFor(() => expect(location()).toMatch(new RegExp(`^/projects/${KEY}(/|\\?|$)`)))
    await waitFor(() => expect(location()).not.toContain('/issues/1'))
    act(() => window.history.back())
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/issues/1`))
    expect(await screen.findByText('원본 본문')).toBeInTheDocument()

    // 다시 편집에 들어가면 서버 본문과 다른 로컬 초안이 있어 복구 배너 → [불러오기] 로 초안 원문이 채워진다.
    await user.click(await screen.findByRole('button', { name: '본문 편집' }))
    expect(await screen.findByTestId('issue-body-draft-banner')).toBeInTheDocument()
    await user.click(screen.getByTestId('issue-body-draft-restore'))
    expect(screen.getByTestId('issue-body-textarea')).toHaveTextContent('저장 안 하고 이탈할 초안')
    expect(screen.queryByTestId('issue-body-draft-banner')).not.toBeInTheDocument()
  })
})

describe('삭제 확인 AlertDialog (#161)', () => {
  /** 이슈 2 상세(삭제 대상) — DELETE 는 deletes 에 센다. */
  async function openDeletable(summary: Partial<IssueResponse> = {}) {
    let deletes = 0
    const view = renderIssueDetailScreen(`/projects/${KEY}/issues/2`, {
      handlers: [
        http.delete(`${API}/projects/${KEY}/issues/2`, () => {
          deletes++
          return new HttpResponse(null, { status: 204 })
        }),
        ...issueDetailSubHandlers({ key: KEY, number: 2, detail: () =>
          createIssueDetail({ summary: createIssue({ id: 2, number: 2, title: '삭제 대상 태스크', ...summary }) }) }),
        ...projectScreen(KEY).handlers,
      ],
    })
    await view.user.click(await screen.findByTestId('issue-delete', {}, { timeout: PAGE_LOAD_TIMEOUT }))
    const dialog = await screen.findByRole('alertdialog')
    return { ...view, dialog, deletes: () => deletes }
  }

  test('삭제 버튼은 확인창(이슈 삭제)을 열고, 취소하면 닫히며 DELETE 는 없다', async () => {
    const { user, dialog, deletes } = await openDeletable()
    expect(within(dialog).getByText('이슈 삭제')).toBeInTheDocument()
    expect(within(dialog).getByText(/이 이슈를 삭제하시겠습니까\?/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await settle()
    expect(deletes()).toBe(0)
  })

  test('확인창에서 「삭제」를 누르면 DELETE 가 한 번 나간다', async () => {
    const { user, dialog, deletes } = await openDeletable()
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(deletes()).toBe(1))
  })

  // WP-1478 — 기본 탭이 개요가 된 뒤에도 삭제 뒤에는 이슈 목록(이슈 탭)으로 돌아간다. 기억한 탭이 없는 첫 방문이라(projectTabs: {})
  // 조건 없는 /projects/WP 로 그냥 보내면 개요로 되돌려진다 — App 라우트 전체(탭 레이아웃·되돌리기)를 renderPage 로 띄워 본다.
  test('삭제가 끝나면 (기억한 탭이 없어도) 개요가 아니라 프로젝트 이슈 목록으로 간다', async () => {
    const remaining = createIssue({ id: 1, number: 1, title: '남은 태스크' })
    const { user, location } = renderPage(`/projects/${KEY}/issues/2`, {
      projectTabs: {},
      handlers: [
        http.delete(`${API}/projects/${KEY}/issues/2`, () => new HttpResponse(null, { status: 204 })),
        ...issueDetailSubHandlers({ key: KEY, number: 2, detail: () =>
          createIssueDetail({ summary: createIssue({ id: 2, number: 2, title: '삭제 대상 태스크' }) }) }),
        ...projectScreen(KEY, { search: () => [remaining] }).handlers,
      ],
    })
    await user.click(await screen.findByTestId('issue-delete', {}, { timeout: PAGE_LOAD_TIMEOUT }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/issues`))
    expect(await screen.findByRole('link', { name: '남은 태스크' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '이슈' })).toBeInTheDocument()
    expect(screen.queryByTestId('project-overview')).not.toBeInTheDocument()
  })

  test('없는 이슈에서 「프로젝트로 돌아가기」를 누르면 (기억한 탭이 없어도) 프로젝트 이슈 목록으로 간다', async () => {
    const remaining = createIssue({ id: 1, number: 1, title: '남은 태스크' })
    const { user, location } = renderPage(`/projects/${KEY}/issues/99`, {
      projectTabs: {},
      handlers: [
        // 상세·하위 조회(지켜보는 사람 등) 모두 404 — 지워졌거나 없는 이슈.
        http.get(`${API}/projects/${KEY}/issues/99*`, () => HttpResponse.json({ message: '이슈를 찾을 수 없습니다' }, { status: 404 })),
        ...projectScreen(KEY, { search: () => [remaining] }).handlers,
      ],
    })
    await user.click(await screen.findByRole('button', { name: '프로젝트로 돌아가기' }, { timeout: PAGE_LOAD_TIMEOUT }))
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/issues`))
    expect(await screen.findByRole('link', { name: '남은 태스크' })).toBeInTheDocument()
    expect(screen.queryByTestId('project-overview')).not.toBeInTheDocument()
  })

  test('하위가 있으면 하위 태스크 수와 함께 삭제된다는 경고를 보인다', async () => {
    const { dialog } = await openDeletable({ childCount: 3 })
    expect(within(dialog).getByText('이 이슈에는 하위 태스크가 3개 있습니다. 함께 삭제됩니다. 이 작업은 되돌릴 수 없습니다.')).toBeInTheDocument()
  })

  // WP-469: 에픽은 「에픽 삭제」로 알리고, WP-1038 부터 하위 이슈는 지우지 않고 에픽 연결만 푼다고 알린다.
  test('에픽 삭제 확인창은 에픽 문구와 하위 이슈 경고를 보인다', async () => {
    const { dialog } = await openDeletable({ childCount: 2, type: makeEpicType() })
    expect(within(dialog).getByRole('heading', { name: '에픽 삭제' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent('이 에픽에는 하위 이슈가 2개 있습니다. 하위 이슈는 지워지지 않고 에픽 연결만 풀립니다. 이 작업은 되돌릴 수 없습니다.')
  })
})

describe('저장 뒤 목록 검색 캐시 무효화 (#175)', () => {
  // 상세에서 상태를 바꾸고 목록으로 돌아오면 검색 API 를 다시 부른다(staleTime 안이라도 issueKeys.search 무효화).
  test('상세에서 상태를 바꾼 뒤 목록으로 돌아오면 검색 요청이 다시 나간다', async () => {
    let summary = createIssue({ id: 1, number: 1, title: '상태 변경 테스트 이슈', status: 'TODO' })
    const screenApi = projectScreen(KEY, { search: () => [summary] })
    const { user } = renderPage(`/projects/${KEY}`, {
      handlers: [
        http.patch(ISSUE, async ({ request }) => {
          const p = (await request.json()) as { statusId: number }
          summary = { ...summary, ...statusFieldsOf(p.statusId) }
          return HttpResponse.json(createIssueDetail({ summary }))
        }),
        ...issueDetailSubHandlers({ key: KEY, number: 1, detail: () => createIssueDetail({ summary }) }),
        ...screenApi.handlers,
      ],
    })
    await user.click(await screen.findByRole('link', { name: '상태 변경 테스트 이슈' }, { timeout: PAGE_LOAD_TIMEOUT }))
    await screen.findByTestId('issue-title-heading')
    const before = screenApi.searches.filter((u) => !u.searchParams.has('parent')).length

    await user.click(screen.getByRole('combobox', { name: '상태' }))
    await user.click(await screen.findByRole('option', { name: '진행 중' }))
    await screen.findByText('이슈 필드가 업데이트되었습니다')

    // 브레드크럼의 프로젝트 링크로 목록에 돌아간다(← 는 브라우저 history 위치를 써서 E2E 가 본다).
    await user.click(within(screen.getByRole('navigation', { name: '이슈 경로' })).getAllByRole('link')[0])
    await screen.findByRole('link', { name: '상태 변경 테스트 이슈' })
    await waitFor(() => expect(screenApi.searches.filter((u) => !u.searchParams.has('parent')).length).toBeGreaterThan(before))
  })
})
