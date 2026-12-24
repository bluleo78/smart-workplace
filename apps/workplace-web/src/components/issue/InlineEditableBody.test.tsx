// InlineEditableBody 컴포넌트 테스트(WP-1656) — 화면 테스트로 만들기 어려운 상태만 본다:
// 편집 중 권한이 없어졌을 때(disabled) 편집칸의 비활성 모양, 바깥 모달이 막은 Esc 가 업로드 중엔 편집을 닫지 않는 것,
// 입력칸 접근성 상태(5만 자 초과·비활성), 업로드 중 초안 자동 저장, \r\n 원문 저장.
// 저장·취소·초안·업로드 흐름 자체는 이슈 상세 페이지 테스트(issueDetailEdit·issueBodyImages)가 본다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { toast } from 'sonner'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { appLinksApi } from '@/api/appLinks'
import { MarkdownMessage } from '@/components/ai/MarkdownMessage'
import { clearIssueBodyDrafts, readIssueBodyDraftEntries } from '@/lib/issueBodyDraft'
import { ISSUE_BODY_MAX_LENGTH } from '@/lib/validations/issue'
import { editorOf } from '@/test/kits/richEditor'
import { renderWithProviders } from '@/test/renderWithProviders'

import { bodySaveBlock } from './bodySaveBlock'
import { InlineEditableBody, type InlineEditableBodyHandle } from './InlineEditableBody'

// 멤버 조회는 끊는다(멘션 후보 없음). 업로드는 기본으로 끝나지 않게 두어 「업로드 중」 상태를 만든다 — 끝내야 하는 테스트는 upload.next 를 바꾼다.
vi.mock('@/hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: [] }) }))
// 다 올린 이미지의 인증 요청은 끊고 고정 blob 주소를 준다.
vi.mock('@/hooks/queries/useApiBlobUrl', () => ({
  useApiBlobUrl: (path: string | null | undefined) => ({ url: path ? 'blob:fixed' : null, isError: false, blob: null }),
}))
const upload = vi.hoisted(() => ({
  next: (): Promise<{ url: string; name: string }> => new Promise(() => {}),
}))
vi.mock('@/api/issueImages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/issueImages')>()),
  uploadIssueImage: () => upload.next(),
}))

type Props = Parameters<typeof InlineEditableBody>[0]

/** 본문 「원본 본문」 의 편집기를 띄운다. */
function renderBody(props: Partial<Props> = {}) {
  const base: Props = {
    body: '원본 본문',
    onSave: vi.fn(async () => true),
    disabled: false,
    projectKey: 'WP',
    issueNumber: 1,
    ...props,
  }
  const view = renderWithProviders(<InlineEditableBody {...base} />)
  return { ...view, base }
}

/** 이 이슈(WP-1)의 로컬 초안 전부(저장 순서) — 키의 사용자·워크스페이스 부분은 테스트 인증에 따르므로 끝(프로젝트·번호)으로 찾는다. */
function storedEntries() {
  const key = Object.keys(localStorage).find((k) => k.endsWith(':WP:1'))
  return key ? readIssueBodyDraftEntries(key) : []
}

/** 맨 앞 초안의 글 — 없으면 null. */
function storedDraft(): string | null {
  return storedEntries()[0]?.text ?? null
}

/** 편집칸 본문 끝에 글자를 넣는다. */
function typeAtEnd(text: string) {
  act(() => {
    const editor = editorOf(screen.getByTestId('issue-body-textarea'))
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, text)
  })
}

/** 초안 자동 저장(600ms 디바운스)이 지날 만큼 기다린다. */
async function passDraftDebounce() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 700))
  })
}

/** 문서 캡처 단계에서 Esc 를 막는다 — 개인 작업 상세 모달(Radix onEscapeKeyDown 의 preventDefault)과 같은 자리. */
function blockEscapeAtDocument() {
  const block = (e: KeyboardEvent) => {
    if (e.key === 'Escape') e.preventDefault()
  }
  document.addEventListener('keydown', block, true)
  onTestFinished(() => document.removeEventListener('keydown', block, true))
}

// WP-2269: 이슈 본문 보기·편집 모두 본문 글자 크기 설정(body-text)을 따른다.
describe('InlineEditableBody 본문 글자 크기', () => {
  it('보기 마크다운과 편집칸에 body-text 가 붙고 고정 text-sm 은 없다', async () => {
    renderBody()
    const md = screen.getByTestId('markdown-content')
    expect(md).toHaveClass('body-text')
    expect(md).not.toHaveClass('text-sm')
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const editor = screen.getByTestId('issue-body-textarea')
    expect(editor).toHaveClass('body-text')
    expect(editor).not.toHaveClass('text-sm')
  })
})

describe('InlineEditableBody 편집칸', () => {
  it('편집 중 disabled 가 되면 편집칸이 흐려지고 입력이 막힌다(inert), 풀리면 원래 모양', async () => {
    const { base, rerender } = renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const frame = screen.getByTestId('issue-body-editor-frame')
    expect(frame).not.toHaveClass('opacity-50')
    expect(frame).not.toHaveAttribute('inert')

    rerender(<InlineEditableBody {...base} disabled />)
    expect(frame).toHaveClass('opacity-50', 'cursor-not-allowed')
    expect(frame).toHaveAttribute('inert')
    expect(frame).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('issue-body-save')).toBeDisabled()

    rerender(<InlineEditableBody {...base} />)
    expect(frame).not.toHaveClass('opacity-50')
  })

  it('편집 중 disabled 가 되면 입력칸 자체에 aria-disabled 가 달리고, 풀리면 빠진다', async () => {
    const { base, rerender } = renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const textbox = screen.getByTestId('issue-body-textarea')
    expect(textbox).not.toHaveAttribute('aria-disabled')
    rerender(<InlineEditableBody {...base} disabled />)
    expect(textbox).toHaveAttribute('aria-disabled', 'true')
    rerender(<InlineEditableBody {...base} />)
    expect(textbox).not.toHaveAttribute('aria-disabled')
  })

  it('5만 자를 넘으면 입력칸이 aria-invalid 이고 안내 문구를 가리킨다, 줄이면 빠진다', async () => {
    renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const textbox = screen.getByTestId('issue-body-textarea')
    expect(textbox).not.toHaveAttribute('aria-invalid')
    expect(textbox).not.toHaveAttribute('aria-describedby')
    act(() => {
      editorOf(textbox).commands.insertContentAt(1, 'a'.repeat(50_000))
    })
    expect(textbox).toHaveAttribute('aria-invalid', 'true')
    expect(textbox).toHaveAttribute('aria-describedby', 'issue-body-limit-error')
    expect(document.getElementById('issue-body-limit-error')).toBeInTheDocument()
    act(() => {
      editorOf(textbox).commands.deleteRange({ from: 1, to: 50_001 })
    })
    expect(textbox).not.toHaveAttribute('aria-invalid')
    expect(textbox).not.toHaveAttribute('aria-describedby')
  })

  it('최소 높이는 본문 모드 하나(min-h-40)만, 데스크톱 최대 높이는 70vh·모바일은 상한 없음', async () => {
    const { unmount } = renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const desktop = screen.getByTestId('issue-body-textarea')
    expect(desktop).toHaveClass('min-h-40', 'max-h-[70vh]')
    expect(desktop.className).not.toContain('min-h-[160px]')
    unmount()
    renderBody({ mobile: true })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const mobile = screen.getByTestId('issue-body-textarea')
    expect(mobile).toHaveClass('min-h-40')
    expect(mobile.className).not.toMatch(/max-h-|min-h-\[160px\]/)
  })

  it('바깥이 막은 Esc — 업로드 중엔 편집을 닫지 않는다', async () => {
    blockEscapeAtDocument()
    renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const editor = screen.getByTestId('issue-body-textarea')
    await userEvent.upload(screen.getByTestId('issue-body-image-input'), new File(['x'], 'a.png', { type: 'image/png' }))
    expect(await screen.findByText('업로드 중…')).toBeInTheDocument()
    act(() => {
      fireEvent.keyDown(editor, { key: 'Escape' })
    })
    expect(screen.getByTestId('issue-body-textarea')).toBeInTheDocument()
  })

  it('바깥이 막은 Esc — 업로드가 없으면 편집을 취소한다', async () => {
    blockEscapeAtDocument()
    renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      fireEvent.keyDown(screen.getByTestId('issue-body-textarea'), { key: 'Escape' })
    })
    expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument()
  })

  it('업로드 중엔 이미지가 빠진 원문으로 초안을 덮어쓰지 않고, 업로드가 끝나면 이미지가 든 원문으로 쓴다', async () => {
    let finish: (v: { url: string; name: string }) => void = () => {}
    upload.next = () => new Promise((resolve) => (finish = resolve))
    onTestFinished(() => {
      upload.next = () => new Promise(() => {})
    })
    renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const editor = editorOf(screen.getByTestId('issue-body-textarea'))
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 수정')
    })
    await passDraftDebounce()
    expect(storedDraft()).toBe('원본 본문 수정')

    await userEvent.upload(screen.getByTestId('issue-body-image-input'), new File(['x'], 'a.png', { type: 'image/png' }))
    expect(await screen.findByText('업로드 중…')).toBeInTheDocument()
    await passDraftDebounce()
    expect(storedDraft()).toBe('원본 본문 수정')

    await act(async () => finish({ url: '/api/v1/projects/WP/issue-images/9', name: 'a.png' }))
    await passDraftDebounce()
    expect(storedDraft()).toBe('원본 본문 수정\n![a.png](/api/v1/projects/WP/issue-images/9)\n')
  })

  // PR #1413 리뷰: 불러오기는 편집칸을 새로 만들어 올리던 이미지가 안내 없이 사라진다 — 저장·취소처럼 업로드 중엔 막는다.
  it('업로드 중엔 초안 배너의 「불러오기」가 막히고 올리던 이미지가 그대로 남는다', async () => {
    // 먼저 초안을 남겨 둔다(편집 → 고침 → 자동 저장 → 화면을 닫음).
    const first = renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const firstEditor = editorOf(screen.getByTestId('issue-body-textarea'))
    act(() => {
      firstEditor.commands.insertContentAt(firstEditor.state.doc.content.size - 1, ' 초안')
    })
    await passDraftDebounce()
    expect(storedDraft()).toBe('원본 본문 초안')
    first.unmount()

    renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const restore = screen.getByTestId('issue-body-draft-restore')
    expect(restore).toBeEnabled()
    await userEvent.upload(screen.getByTestId('issue-body-image-input'), new File(['x'], 'a.png', { type: 'image/png' }))
    expect(await screen.findByText('업로드 중…')).toBeInTheDocument()
    expect(restore).toBeDisabled()
    act(() => {
      fireEvent.click(restore)
    })
    expect(screen.getByText('업로드 중…')).toBeInTheDocument()
    expect(screen.getByTestId('issue-body-draft-banner')).toBeInTheDocument()
  })

  it('저장이 실패하면 고친 원문 그대로 편집칸이 다시 열린다', async () => {
    const { base } = renderBody({ onSave: vi.fn(async () => false) })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const editor = editorOf(screen.getByTestId('issue-body-textarea'))
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 수정')
    })
    await userEvent.click(screen.getByTestId('issue-body-save'))
    expect(base.onSave).toHaveBeenCalledWith('원본 본문 수정')
    const reopened = await screen.findByTestId('issue-body-textarea')
    expect(editorOf(reopened).state.doc.textContent).toBe('원본 본문 수정')
  })

  it('\\r\\n 원문을 열고 그대로 저장하면(버튼·Ctrl+Enter) 저장 요청이 없다', async () => {
    const { base } = renderBody({ body: '첫 줄\r\n둘째' })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      fireEvent.keyDown(screen.getByTestId('issue-body-textarea'), { key: 'Enter', ctrlKey: true })
    })
    expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    await userEvent.click(screen.getByTestId('issue-body-save'))
    expect(base.onSave).not.toHaveBeenCalled()
  })

  it('\\r\\n 원문의 한 글자를 고쳐 저장하면 \\n 줄 + 그 글자다(공백이 끼지 않는다)', async () => {
    const { base } = renderBody({ body: '첫 줄\r\n둘째' })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    const textbox = screen.getByTestId('issue-body-textarea')
    act(() => {
      editorOf(textbox).commands.insertContentAt(4, '!') // 「첫 줄」 끝
    })
    await userEvent.click(screen.getByTestId('issue-body-save'))
    expect(base.onSave).toHaveBeenCalledWith('첫 줄!\n둘째')
  })
})

describe('InlineEditableBody 충돌 안내(WP-2095)', () => {
  const conflict = { latest: '남의 최신 본문', latestVersion: 9 }

  it('conflict 가 있으면 안내가 보이고 [최신 본문으로 다시 쓰기] 뒤 편집칸이 최신 값이며 내 글이 초안 저장소에 남는다', async () => {
    const onTakeLatest = vi.fn(() => '남의 최신 본문')
    renderBody({ conflict, onTakeLatest })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    expect(screen.getByTestId('issue-edit-conflict-body')).toBeInTheDocument()
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 내 글')
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    expect(onTakeLatest).toHaveBeenCalledTimes(1)
    const reopened = await screen.findByTestId('issue-body-textarea')
    expect(editorOf(reopened).state.doc.textContent).toBe('남의 최신 본문')
    expect(storedDraft()).toBe('원본 본문 내 글')
    // 600ms 디바운스가 지나도 최신 값이 내 글 초안을 덮어쓰지 않는다.
    await passDraftDebounce()
    expect(storedDraft()).toBe('원본 본문 내 글')
    expect(screen.getByTestId('issue-body-draft-banner')).toBeInTheDocument()
  })

  it('최신 본문으로 다시 쓴 뒤 글자를 고쳐도 디바운스가 지나면 내 글 초안이 그대로 남는다', async () => {
    const onTakeLatest = vi.fn(() => '남의 최신 본문')
    renderBody({ conflict, onTakeLatest })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 내 글')
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    // 최신 본문에 내 글을 붙여 넣는 흐름 — 한 글자라도 고치면 draft 가 최신 값과 달라진다.
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 보탠 글')
    })
    await passDraftDebounce()
    // 배너가 떠 있는 동안은 자동 저장이 멈춰 [불러오기] 가 처음 내 글을 되살린다.
    expect(storedDraft()).toBe('원본 본문 내 글')
    await userEvent.click(screen.getByTestId('issue-body-draft-restore'))
    expect(editorOf(await screen.findByTestId('issue-body-textarea')).state.doc.textContent).toBe('원본 본문 내 글')
  })

  // 코드 리뷰 지적 2 — 다시 쓰기 뒤 바뀐 것 없이 저장·취소하면 배너가 되살리겠다던 내 글 초안을 지우던 문제.
  // 서버 본문이 이미 최신으로 바뀐 상황(body prop = 최신 값)이라 다시 쓴 편집칸 그대로 저장하면 「바뀐 것 없음」 분기로 간다.
  it('최신 본문으로 다시 쓴 뒤 바꾸지 않고 저장해도 내 글 초안이 남는다', async () => {
    const { base, rerender } = renderBody({ conflict, onTakeLatest: vi.fn(() => '원본 본문') })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 내 글')
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    expect(screen.getByTestId('issue-body-draft-banner')).toBeInTheDocument()
    // 실제 화면은 다시 쓰기로 충돌이 지워진다 — 그 상태에서 저장한다.
    rerender(<InlineEditableBody {...base} conflict={null} />)
    await userEvent.click(screen.getByTestId('issue-body-save'))
    expect(base.onSave).not.toHaveBeenCalled()
    expect(storedDraft()).toBe('원본 본문 내 글')
    // 다시 들어가면 초안 배너로 내 글을 되살릴 수 있다.
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    await userEvent.click(screen.getByTestId('issue-body-draft-restore'))
    expect(editorOf(await screen.findByTestId('issue-body-textarea')).state.doc.textContent).toBe('원본 본문 내 글')
  })

  it('최신 본문으로 다시 쓴 뒤 취소해도 내 글 초안이 남는다', async () => {
    renderBody({ conflict, onTakeLatest: vi.fn(() => '남의 최신 본문') })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 내 글')
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    await userEvent.click(screen.getByTestId('issue-body-cancel'))
    expect(storedDraft()).toBe('원본 본문 내 글')
  })

  it('최신 본문으로 다시 쓴 편집칸을 고쳐 저장해도 내 글 초안을 덮어쓰거나 지우지 않는다', async () => {
    const { base, rerender } = renderBody({ conflict, onTakeLatest: vi.fn(() => '남의 최신 본문') })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 내 글')
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    rerender(<InlineEditableBody {...base} conflict={null} />)
    await userEvent.click(screen.getByTestId('issue-body-save'))
    expect(base.onSave).toHaveBeenCalledWith('남의 최신 본문')
    expect(storedDraft()).toBe('원본 본문 내 글')
  })

  it('초안 배너를 [버리기] 한 뒤 취소하면 초안이 남지 않는다(평소 취소와 같다)', async () => {
    renderBody({ conflict, onTakeLatest: vi.fn(() => '남의 최신 본문') })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 내 글')
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    await userEvent.click(screen.getByTestId('issue-body-draft-discard'))
    await userEvent.click(screen.getByTestId('issue-body-cancel'))
    expect(storedDraft()).toBeNull()
  })

  it('onTakeLatest 가 null 을 돌려주면 편집칸과 초안을 그대로 둔다', async () => {
    renderBody({ conflict, onTakeLatest: vi.fn(() => null) })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 내 글')
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    expect(editorOf(screen.getByTestId('issue-body-textarea')).state.doc.textContent).toBe('원본 본문 내 글')
    expect(screen.queryByTestId('issue-body-draft-banner')).not.toBeInTheDocument()
  })

  it('덮어쓰기 확인 → onOverwrite 뒤 onSave(내 글) 를 부른다', async () => {
    const calls: string[] = []
    const onOverwrite = vi.fn(() => calls.push('overwrite'))
    const onSave = vi.fn(async () => {
      calls.push('save')
      return true
    })
    renderBody({ conflict, onOverwrite, onSave })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' 내 글')
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-overwrite'))
    expect(onSave).not.toHaveBeenCalled()
    await userEvent.click(await screen.findByRole('button', { name: '덮어쓰기' }))
    expect(onSave).toHaveBeenCalledWith('원본 본문 내 글')
    expect(calls).toEqual(['overwrite', 'save'])
  })

  it('덮어쓰기 확인 뒤 길이 초과면 onOverwrite·onSave 를 부르지 않고 충돌 안내가 남는다', async () => {
    const onOverwrite = vi.fn()
    const onSave = vi.fn(async () => true)
    renderBody({ conflict, onOverwrite, onSave })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      const editor = editorOf(screen.getByTestId('issue-body-textarea'))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, 'x'.repeat(ISSUE_BODY_MAX_LENGTH + 1))
    })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-overwrite'))
    await userEvent.click(await screen.findByRole('button', { name: '덮어쓰기' }))
    expect(onOverwrite).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-edit-conflict-body')).toBeInTheDocument()
  })

  it('bodySaveBlock 판정 표', () => {
    const body = '원본'
    expect(bodySaveBlock('새 글', { uploading: true, body })).toBe('uploading')
    expect(bodySaveBlock('x'.repeat(ISSUE_BODY_MAX_LENGTH + 1), { uploading: false, body })).toBe('too-long')
    expect(bodySaveBlock('![업로드 중… #1](x)', { uploading: false, body })).toBe('pending-token')
    expect(bodySaveBlock('원본', { uploading: false, body })).toBe('unchanged')
    expect(bodySaveBlock('새 글', { uploading: false, body })).toBeNull()
    expect(bodySaveBlock('', { uploading: false, body: null })).toBe('unchanged')
  })

  it('편집 중 그사이 바뀜은 최신 값 보기만 있는 안내를 띄운다', async () => {
    renderBody({ changedWhileEditing: { latest: '남의 새 본문' } })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    expect(screen.getByTestId('issue-edit-stale-body')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-edit-conflict-body')).not.toBeInTheDocument()
  })

  it('취소·저장 성공은 onEditEnd 를 부르고, 저장 실패는 부르지 않는다', async () => {
    const onEditEnd = vi.fn()
    const onSave = vi.fn(async () => false)
    renderBody({ onEditEnd, onSave })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    act(() => {
      editorOf(screen.getByTestId('issue-body-textarea')).commands.insertContentAt(editorOf(screen.getByTestId('issue-body-textarea')).state.doc.content.size - 1, '!')
    })
    await userEvent.click(screen.getByTestId('issue-body-save'))
    await screen.findByTestId('issue-body-textarea')
    expect(onEditEnd).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('issue-body-cancel'))
    expect(onEditEnd).toHaveBeenCalledTimes(1)
  })
})

describe('InlineEditableBody 초안 기준 version(WP-2095)', () => {
  const edit = () => userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
  const restore = async () => userEvent.click(await screen.findByTestId('issue-body-draft-restore'))

  /** 기준 version 으로 초안을 남기고(자동 저장) 편집칸을 닫지 않은 채 화면을 내린다. */
  async function leaveDraft(base: number) {
    const view = renderBody({ draftBaseVersion: () => base, currentVersion: base })
    await edit()
    typeAtEnd(' 내 글')
    await passDraftDebounce()
    view.unmount()
  }

  it('(a) 초안 기준 version 과 지금 version 이 같으면 되살려도 충돌을 다시 열지 않는다', async () => {
    await leaveDraft(7)
    const onRestoreMine = vi.fn()
    renderBody({ currentVersion: 7, onRestoreMine })
    await edit()
    await restore()
    expect(onRestoreMine).not.toHaveBeenCalled()
  })

  it('(f) 상태 등 다른 필드만 바뀌어 version 만 오르고 본문은 그대로면 되살려도 충돌을 열지 않는다', async () => {
    await leaveDraft(5)
    const onRestoreMine = vi.fn()
    renderBody({ currentVersion: 7, onRestoreMine })
    await edit()
    await restore()
    expect(onRestoreMine).not.toHaveBeenCalled()
  })

  it('(b) 초안 기준 version 이 지금보다 낮고 글이 본문과 다르면 지금 본문으로 한 번 불린다', async () => {
    await leaveDraft(5)
    const onRestoreMine = vi.fn()
    renderBody({ body: '남이 바꾼 본문', currentVersion: 7, onRestoreMine })
    await edit()
    await restore()
    expect(onRestoreMine).toHaveBeenCalledTimes(1)
    expect(onRestoreMine).toHaveBeenCalledWith('남이 바꾼 본문')
  })

  /** 충돌 → [최신 본문으로 다시 쓰기](기준이 5→9 로 옮겨짐) 까지 — 내 글 초안은 옮기기 전 기준 5 로 남아야 한다. */
  async function takeLatestFrom5(onRestoreMine: () => void) {
    let v = 5
    const props: Partial<Props> = {
      conflict: { latest: '남의 최신 본문', latestVersion: 9 },
      draftBaseVersion: () => v,
      onTakeLatest: () => {
        v = 9
        return '남의 최신 본문'
      },
      onRestoreMine,
    }
    const view = renderBody({ ...props, currentVersion: 5 })
    await edit()
    typeAtEnd(' 내 글')
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    await screen.findByTestId('issue-body-draft-banner')
    return { view, props }
  }

  it('(c) 다시 쓰기 → 취소 → 다시 편집 → [불러오기] 하면 충돌을 다시 연다(기준 5 로 저장됨)', async () => {
    const onRestoreMine = vi.fn()
    const { view, props } = await takeLatestFrom5(onRestoreMine)
    await userEvent.click(screen.getByTestId('issue-body-cancel'))
    view.rerender(<InlineEditableBody {...view.base} {...props} conflict={null} currentVersion={9} body="남의 최신 본문" />)
    await edit()
    await restore()
    expect(onRestoreMine).toHaveBeenCalledTimes(1)
    expect(onRestoreMine).toHaveBeenCalledWith('남의 최신 본문')
  })

  it('(d) 다시 쓴 최신 본문을 저장 성공한 뒤 다시 편집해 [불러오기] 해도 충돌을 다시 연다', async () => {
    const onRestoreMine = vi.fn()
    const { view, props } = await takeLatestFrom5(onRestoreMine)
    view.rerender(<InlineEditableBody {...view.base} {...props} conflict={null} currentVersion={9} body="남의 최신 본문" />)
    typeAtEnd('!')
    await userEvent.click(screen.getByTestId('issue-body-save'))
    await screen.findByRole('button', { name: '본문 편집' })
    view.rerender(<InlineEditableBody {...view.base} {...props} conflict={null} currentVersion={10} body="남의 최신 본문!" />)
    await edit()
    await restore()
    expect(onRestoreMine).toHaveBeenCalledTimes(1)
  })

  it('(e) 되살려 충돌이 다시 열린 동안 자동 저장해도 초안 기준은 올라가지 않아 떠났다 돌아와 불러오면 또 충돌이 열린다', async () => {
    await leaveDraft(5)
    const first = vi.fn()
    // 지금 version 7 — 훅의 기준도 편집 진입 때 7 로 고정돼 있다.
    const view = renderBody({ body: '남이 바꾼 본문', currentVersion: 7, draftBaseVersion: () => 7, onRestoreMine: first })
    await edit()
    await restore()
    expect(first).toHaveBeenCalledTimes(1)
    // 충돌을 풀지 않은 채 자동 저장이 돈다.
    await passDraftDebounce()
    view.unmount()
    const second = vi.fn()
    renderBody({ body: '남이 바꾼 본문', currentVersion: 7, draftBaseVersion: () => 7, onRestoreMine: second })
    await edit()
    await restore()
    expect(second).toHaveBeenCalledTimes(1)
  })
})

describe('InlineEditableBody 되살린 내 글 저장(WP-2095)', () => {
  const conflict = { latest: '남의 최신 본문', latestVersion: 9 }
  /** 내 글을 쓰고 [최신으로 다시 쓰기] 로 초안을 남긴 상태까지. */
  async function takeLatest(props: Partial<Props>) {
    const view = renderBody({ conflict, onTakeLatest: () => '남의 최신 본문', ...props })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    typeAtEnd(' 내 글')
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    // 훅은 다시 쓰기와 함께 충돌을 지운다.
    view.rerender(<InlineEditableBody {...view.base} conflict={null} />)
    await screen.findByTestId('issue-body-draft-banner')
    return view
  }

  it('초안 [불러오기] 로 최신 값과 다른 내 글을 되살리면 onRestoreMine 이 받은 최신 값으로 불린다', async () => {
    const onRestoreMine = vi.fn()
    await takeLatest({ onRestoreMine })
    await userEvent.click(screen.getByTestId('issue-body-draft-restore'))
    expect(onRestoreMine).toHaveBeenCalledTimes(1)
    expect(onRestoreMine).toHaveBeenCalledWith('남의 최신 본문')
  })

  it('되살린 내 글이 최신 값과 같으면 충돌을 열지 않는다', async () => {
    const onRestoreMine = vi.fn()
    // 최신 값과 같은 옛 초안을 남긴다(편집 → 고침 → 내려감).
    const first = renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    typeAtEnd(' 최신')
    first.unmount()

    const view = renderBody({ conflict, onTakeLatest: () => '원본 본문 최신', onRestoreMine })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    typeAtEnd(' 내 글')
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    view.rerender(<InlineEditableBody {...view.base} conflict={null} />)
    // 첫 [불러오기]는 방금 내 글 — 최신 값과 다르니 충돌을 다시 연다. 둘째는 최신 값과 같은 옛 초안이라 열지 않는다.
    await userEvent.click(await screen.findByTestId('issue-body-draft-restore'))
    expect(onRestoreMine).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByTestId('issue-body-draft-restore'))
    expect(screen.getByTestId('issue-body-textarea')).toHaveTextContent(/^원본 본문 최신$/)
    // 다시 열지 않고, 첫 [불러오기] 가 연 충돌을 닫는다.
    expect(onRestoreMine.mock.calls).toEqual([['원본 본문 최신'], [null]])
  })

  it('conflict 가 있는 동안 저장 단추·Cmd+Enter 는 onSave 를 부르지 않고 토스트를 띄우며 편집을 유지한다, 취소는 된다', async () => {
    const onSave = vi.fn(async () => true)
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => '')
    onTestFinished(() => toastError.mockRestore())
    renderBody({ conflict, onSave })
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    typeAtEnd(' 내 글')
    await userEvent.click(screen.getByTestId('issue-body-save'))
    expect(toastError).toHaveBeenCalledWith('다른 사람이 먼저 저장한 본문이 있습니다. 덮어쓰려면 [내 글로 덮어쓰기…]를 눌러 주세요')
    fireEvent.keyDown(screen.getByTestId('issue-body-textarea'), { key: 'Enter', ctrlKey: true, metaKey: true })
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-body-textarea')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('issue-body-cancel'))
    expect(screen.queryByTestId('issue-body-textarea')).not.toBeInTheDocument()
  })
})

// WP-3174: 본문의 주소 그대로인 앱 링크는 제목 칩 — 저장된 글은 바뀌지 않고 화면에서만 바뀐다.
describe('InlineEditableBody 앱 링크 칩', () => {
  const URL_TEXT = `${window.location.origin}/projects/DEMO/issues/1`

  /** 카드 조회를 고정 답으로 바꾼다. */
  function mockCard() {
    const spy = vi.spyOn(appLinksApi, 'card').mockResolvedValue({ kind: 'ISSUE', title: '대상 제목', issueKey: 'DEMO-1' })
    onTestFinished(() => spy.mockRestore())
    return spy
  }

  it('주소만 적은 이슈 링크는 제목 칩이고 밑줄·글자색이 섞이지 않는다', async () => {
    mockCard()
    renderBody({ body: `참고 ${URL_TEXT}` })
    const chip = await screen.findByTestId('app-link-chip')
    expect(chip).toHaveTextContent('대상 제목')
    expect(chip).toHaveAttribute('href', URL_TEXT)
    expect(chip).not.toHaveClass('underline')
    expect(chip.closest('a.underline')).toBeNull()
  })

  it('한글 쿼리가 든 주소(href 는 퍼센트 인코딩)도 칩이다', async () => {
    mockCard()
    renderBody({ body: `${URL_TEXT}?q=한글` })
    expect(await screen.findByTestId('app-link-chip')).toHaveAttribute('href', `${URL_TEXT}?q=${encodeURIComponent('한글')}`)
  })

  it.each([
    ['조각의 한글', '#회의', `#${encodeURIComponent('회의')}`],
    ['둘째 쿼리 값의 한글', '?tab=a&q=메모', `?tab=a&q=${encodeURIComponent('메모')}`],
  ])('%s은 주소의 일부라 자르지 않는다', (_name, tail, encoded) => {
    mockCard()
    renderBody({ body: `${URL_TEXT}${tail}` })
    expect(screen.getByRole('link')).toHaveAttribute('href', `${URL_TEXT}${encoded}`)
  })

  it.each([
    ['(확인)', `${URL_TEXT}(확인)`],
    ['낫표', `「${URL_TEXT}」에서`],
    ['낫표만', `「${URL_TEXT}」`],
    ['빗금 뒤 조사', `${URL_TEXT}/에서`],
  ])('주소 뒤 %s 은 떼고 칩이 된다', async (_name, body) => {
    mockCard()
    renderBody({ body })
    expect(await screen.findByTestId('app-link-chip')).toHaveAttribute('href', expect.stringMatching(/issues\/1\/?$/))
    const rest = body.slice(body.indexOf(URL_TEXT) + URL_TEXT.length).replace(/^\//, '')
    expect(screen.getByTestId('markdown-content')).toHaveTextContent(rest)
  })

  it.each([
    ['물음표 뒤 말', URL_TEXT, '?확인해주세요'],
    ['조각 뒤 괄호', `${URL_TEXT}#회의`, '(확인필요)'],
    ['경로 뒤 낫표', URL_TEXT, '「WP-12」'],
    ['전각 괄호', URL_TEXT, '（OK）'],
    ['대문자 스킴의 조사', URL_TEXT.replace('http', 'Http'), '에서'],
  ])('%s 은 글자로 남고 칩이 된다', async (_name, url, rest) => {
    mockCard()
    renderBody({ body: `${url}${rest}` })
    expect(await screen.findByTestId('app-link-chip')).toBeVisible()
    expect(screen.getByTestId('markdown-content')).toHaveTextContent(rest)
  })

  it('한글 값 뒤에 붙인 둘째 앱 주소도 따로 칩이 된다', async () => {
    mockCard()
    renderBody({ body: `${URL_TEXT}?q=메모,${URL_TEXT}` })
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(2))
  })

  it.each(['https://한글도메인.kr', 'https://ko.wikipedia.org/wiki/한국'])('앱 링크 뒤에 붙은 바깥 주소 %s 는 자르지 않는다', async (other) => {
    mockCard()
    renderBody({ body: `${URL_TEXT}에서${other}` })
    await screen.findByTestId('app-link-chip')
    expect(screen.getByRole('link', { name: other })).toHaveAttribute('href', other)
  })

  it('바깥 주소 뒤에 이어 붙인 앱 주소도 칩이 된다', async () => {
    mockCard()
    renderBody({ body: `${URL_TEXT}와https://example.org/a와${URL_TEXT}` })
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(2))
    expect(screen.getByRole('link', { name: /example\.org/ })).not.toHaveAttribute('href', expect.stringContaining('projects'))
  })

  it('글자를 따로 붙인 링크는 그 글자 그대로다', () => {
    const spy = mockCard()
    renderBody({ body: `[라벨](${URL_TEXT})` })
    expect(screen.getByRole('link', { name: '라벨' })).toHaveAttribute('href', URL_TEXT)
    expect(screen.queryByTestId('app-link-chip')).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })

  it('칩을 눌러도 편집에 들어가지 않고, 편집에 들어가면 원문 주소다', async () => {
    mockCard()
    renderBody({ body: `참고 ${URL_TEXT}` })
    const chip = await screen.findByTestId('app-link-chip')
    // 테스트 DOM 이 링크를 실제로 따라가지 않게 막는다.
    chip.addEventListener('click', (e) => e.preventDefault())
    await userEvent.click(chip)
    expect(screen.queryByTestId('issue-body-textarea')).toBeNull()
    fireEvent.keyDown(chip, { key: 'Enter' })
    expect(screen.queryByTestId('issue-body-textarea')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    expect(screen.getByTestId('issue-body-textarea')).toHaveTextContent(`참고 ${URL_TEXT}`)
  })

  it('칩이 그려져도 본문 이미지는 다시 마운트되지 않는다', async () => {
    mockCard()
    renderBody({ body: `![그림](https://example.org/a.png)\n\n${URL_TEXT}` })
    const image = screen.getByRole('img', { name: '그림' })
    await screen.findByTestId('app-link-chip')
    expect(screen.getByRole('img', { name: '그림' })).toBe(image)
  })

  it('appLinkChips 를 주지 않은 마크다운은 주소 글자 그대로이고 카드를 묻지 않는다', () => {
    const spy = mockCard()
    renderWithProviders(<MarkdownMessage>{URL_TEXT}</MarkdownMessage>)
    expect(screen.getByRole('link', { name: URL_TEXT })).toHaveClass('underline')
    expect(screen.queryByTestId('app-link-chip')).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })
})

// WP-3455 리뷰 후속: 디바운스 600ms 안에 화면이 내려가도(다른 이슈로 이동) 방금 쓴 글이 초안에 남는다.
describe('InlineEditableBody 내려갈 때 남은 초안 저장', () => {
  /** 편집에 들어가 글자를 더한다 — 디바운스는 기다리지 않는다. */
  async function typeMore(props: Partial<Props> = {}) {
    const view = renderBody(props)
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    await userEvent.type(screen.getByTestId('issue-body-textarea'), ' 추가')
    return view
  }

  it('디바운스 전에 내려가면 쓴 글을 초안에 저장한다', async () => {
    const { unmount } = await typeMore()
    expect(storedDraft()).toBeNull()
    unmount()
    expect(storedDraft()).toContain('추가')
  })

  it('취소한 뒤 내려가면 초안이 되살아나지 않는다', async () => {
    const { unmount } = await typeMore()
    await userEvent.click(screen.getByTestId('issue-body-cancel'))
    unmount()
    expect(storedDraft()).toBeNull()
  })

  it('「버리고 닫기」(discardDraft) 로 내려가면 초안이 되살아나지 않는다', async () => {
    const ref = createRef<InlineEditableBodyHandle>()
    const { unmount } = await typeMore({ ref })
    act(() => ref.current?.discardDraft())
    // 바로 내려가지 않아도 걸려 있던 타이머가 되살리지 않는다.
    await passDraftDebounce()
    expect(storedDraft()).toBeNull()
    unmount()
    expect(storedDraft()).toBeNull()
  })

  it('로그아웃이 초안을 모두 지운 뒤 내려가면 다시 쓰지 않는다', async () => {
    const { unmount } = await typeMore()
    clearIssueBodyDrafts()
    unmount()
    expect(storedDraft()).toBeNull()
  })

  /** 편집칸에 이미지를 붙여넣고(업로드는 끝나지 않는다) 업로드 중 상태가 화면에 반영될 때까지 기다린다. */
  async function pasteImage() {
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    fireEvent.paste(screen.getByTestId('issue-body-textarea'), {
      clipboardData: { files: [file], items: [], types: ['Files'], getData: () => '' },
    })
    await waitFor(() => expect(screen.getByTestId('issue-body-save')).toBeDisabled())
  }

  // WP-3480: 업로드 시작이 디바운스를 기다리던 쓰기를 버려, 방금 쓴 글이 어디에도 남지 않았다.
  it('디바운스 전에 이미지를 붙여 업로드 중에 내려가면 업로드 전 글이 초안에 남는다', async () => {
    const { unmount } = await typeMore()
    expect(storedDraft()).toBeNull()
    await pasteImage()
    // 내려가기를 기다리지 않고 업로드가 시작되는 자리에서 쓴다(탭이 죽어도 남게).
    expect(storedDraft()).toBe('원본 본문 추가')
    unmount()
    expect(storedDraft()).toBe('원본 본문 추가')
  })

  it('고른 글자를 이미지로 바꿔 붙이는 중에 내려가면 바꾸기 전 글이 초안에 남는다', async () => {
    const { unmount } = await typeMore()
    const editor = editorOf(screen.getByTestId('issue-body-textarea'))
    // 「본문 추가」를 고른다(문단 시작이 1).
    act(() => {
      editor.commands.setTextSelection({ from: 4, to: editor.state.doc.content.size - 1 })
    })
    await pasteImage()
    expect(screen.getByTestId('issue-body-textarea')).not.toHaveTextContent('본문')
    unmount()
    expect(storedDraft()).toBe('원본 본문 추가')
  })

  it('업로드 중에 더 친 글은 초안을 바꾸지 않는다 — 불러온 초안의 앞 이미지가 남는다', async () => {
    const image = '![a.png](/api/v1/projects/WP/issue-images/9)'
    let finish: (v: { url: string; name: string }) => void = () => {}
    upload.next = () => new Promise((resolve) => (finish = resolve))
    onTestFinished(() => {
      upload.next = () => new Promise(() => {})
    })
    // 이미지가 든 초안을 실제 흐름(붙여넣기 → 업로드 완료 → 내려감)으로 남긴다.
    const first = await typeMore()
    await pasteImage()
    await act(async () => finish({ url: '/api/v1/projects/WP/issue-images/9', name: 'a.png' }))
    first.unmount()
    expect(storedDraft()).toContain(image)
    upload.next = () => new Promise(() => {})

    const { unmount } = renderBody()
    await userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
    await userEvent.click(screen.getByTestId('issue-body-draft-restore'))
    const restored = storedDraft()
    expect(restored).toContain(image)
    await pasteImage()
    await userEvent.type(screen.getByTestId('issue-body-textarea'), ' 더')
    await passDraftDebounce()
    expect(storedDraft()).toBe(restored)
    unmount()
    expect(storedDraft()).toBe(restored)
  })

  it('로그아웃이 초안을 지운 뒤 업로드가 시작돼도 되살아나지 않는다', async () => {
    const { unmount } = await typeMore()
    clearIssueBodyDrafts()
    await pasteImage()
    expect(storedDraft()).toBeNull()
    unmount()
    expect(storedDraft()).toBeNull()
  })
})

// WP-3480: 배너에 답하지 않고 글자를 쳐도 옛 초안과 새 글이 모두 남는다.
describe('InlineEditableBody 답하지 않은 초안과 새로 친 글(WP-3480)', () => {
  const textbox = () => screen.getByTestId('issue-body-textarea')
  const edit = () => userEvent.click(screen.getByRole('button', { name: '본문 편집' }))
  const restore = () => userEvent.click(screen.getByTestId('issue-body-draft-restore'))
  const discard = () => userEvent.click(screen.getByTestId('issue-body-draft-discard'))
  const banner = () => screen.queryByTestId('issue-body-draft-banner')
  /** 저장소에 있는 글 전부(저장 순서). */
  const storedTexts = () => storedEntries().map((e) => e.text)

  /** 옛 초안 「원본 본문 옛」을 실제 흐름(편집 → 고침 → 내려감)으로 남긴다. */
  async function leaveOldDraft(props: Partial<Props> = {}) {
    const view = renderBody(props)
    await edit()
    typeAtEnd(' 옛')
    view.unmount()
  }

  /** 옛 초안을 남긴 뒤 다시 편집에 들어가, 배너에 답하지 않고 「 새」를 친다. */
  async function typeOverBanner(props: Partial<Props> = {}) {
    await leaveOldDraft()
    const view = renderBody(props)
    await edit()
    typeAtEnd(' 새')
    return view
  }

  it('디바운스가 지나도 [불러오기]는 옛 글을 열고, 다시 누르면 새 글이 돌아온다', async () => {
    await typeOverBanner()
    await passDraftDebounce()
    expect(storedTexts()).toEqual(['원본 본문 옛', '원본 본문 새'])
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
    // 남은 배너가 가리키는 것은 불러온 옛 초안이 아니라 방금 쓰던 글이다.
    expect(banner()).toHaveTextContent('쓰던 글을 따로 남겨 두었습니다')
    // 누르자마자 저장소도 맞는다(디바운스를 기다리지 않는다).
    expect(storedTexts()).toEqual(['원본 본문 새', '원본 본문 옛'])
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 새$/)
    expect(banner()).toHaveTextContent('쓰던 글을 따로 남겨 두었습니다')
    expect(storedTexts()).toEqual(['원본 본문 옛', '원본 본문 새'])
  })

  it('디바운스 전에 내려갔다 다시 들어오면 2개라고 알리고 옛 글, 새 글 순으로 불러온다', async () => {
    const view = await typeOverBanner()
    view.unmount()
    renderBody()
    await edit()
    expect(banner()).toHaveTextContent('작성 중이던 내용이 2개 있습니다')
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
    expect(banner()).toHaveTextContent('작성 중이던 내용이 있습니다')
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 새$/)
  })

  it('아무것도 치지 않고 [불러오기]하면 배너가 사라진다', async () => {
    await leaveOldDraft()
    renderBody()
    await edit()
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
    expect(banner()).toBeNull()
    expect(storedTexts()).toEqual(['원본 본문 옛'])
  })

  it.each([
    ['저장 성공', 'issue-body-save'],
    ['취소', 'issue-body-cancel'],
  ])('새 글을 %s 하면 옛 초안만 남아 다음 편집 때 다시 권한다', async (_name, button) => {
    await typeOverBanner()
    await passDraftDebounce()
    await userEvent.click(screen.getByTestId(button))
    await screen.findByRole('button', { name: '본문 편집' })
    await waitFor(() => expect(storedTexts()).toEqual(['원본 본문 옛']))
    await edit()
    expect(banner()).toHaveTextContent('작성 중이던 내용이 있습니다')
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
  })

  it('바꾼 것 없이 저장하면 옛 초안은 그대로다', async () => {
    await leaveOldDraft()
    const { base } = renderBody()
    await edit()
    await userEvent.click(screen.getByTestId('issue-body-save'))
    expect(base.onSave).not.toHaveBeenCalled()
    expect(storedTexts()).toEqual(['원본 본문 옛'])
  })

  it('저장이 실패하면 새 글로 편집칸이 다시 열리고 배너도 남는다', async () => {
    await typeOverBanner({ onSave: vi.fn(async () => false) })
    await userEvent.click(screen.getByTestId('issue-body-save'))
    expect(await screen.findByTestId('issue-body-textarea')).toHaveTextContent(/^원본 본문 새$/)
    expect(banner()).toHaveTextContent('작성 중이던 내용이 있습니다')
    expect(storedTexts()).toEqual(['원본 본문 옛', '원본 본문 새'])
  })

  it('[버리기]는 맨 앞 초안만 버리고 새로 친 글은 저장소에 남는다', async () => {
    const view = await typeOverBanner()
    await discard()
    expect(banner()).toBeNull()
    expect(textbox()).toHaveTextContent(/^원본 본문 새$/)
    expect(storedTexts()).toEqual(['원본 본문 새'])
    view.unmount()
    expect(storedTexts()).toEqual(['원본 본문 새'])
  })

  it('둘이 기다리던 중 [버리기]하면 하나 문구로 바뀐다', async () => {
    const view = await typeOverBanner()
    view.unmount()
    renderBody()
    await edit()
    await discard()
    expect(banner()).toHaveTextContent('작성 중이던 내용이 있습니다')
    expect(storedTexts()).toEqual(['원본 본문 새'])
  })

  it('업로드 중에 [버리기]해도 저장해 둔 새 글은 그대로다', async () => {
    await typeOverBanner()
    await passDraftDebounce()
    await userEvent.upload(screen.getByTestId('issue-body-image-input'), new File(['x'], 'a.png', { type: 'image/png' }))
    expect(await screen.findByText('업로드 중…')).toBeInTheDocument()
    await discard()
    expect(storedTexts()).toEqual(['원본 본문 새'])
  })

  it('편집칸의 글이 기다리는 초안과 같으면 더하지 않는다', async () => {
    const view = await typeOverBanner()
    view.unmount()
    renderBody()
    await edit()
    typeAtEnd(' 새')
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
    expect(storedTexts()).toEqual(['원본 본문 새', '원본 본문 옛'])
  })

  it('기준 본문이 바뀐 옛 초안은 충돌을 다시 열고, 새 글로 되돌아오면 충돌을 닫고 새 글의 기준으로 저장한다', async () => {
    await leaveOldDraft()
    const onRestoreMine = vi.fn()
    renderBody({ body: '남이 바꾼 본문', currentVersion: 7, draftBaseVersion: () => 7, onRestoreMine })
    await edit()
    typeAtEnd(' 새')
    await restore()
    expect(onRestoreMine).toHaveBeenCalledExactlyOnceWith('남이 바꾼 본문')
    await restore()
    expect(textbox()).toHaveTextContent(/^남이 바꾼 본문 새$/)
    // 새 글은 바뀐 본문 위에 쓴 것이라, 옛 초안이 연 충돌을 닫아야 저장할 수 있다.
    expect(onRestoreMine.mock.calls).toEqual([['남이 바꾼 본문'], [null]])
    typeAtEnd('!')
    await passDraftDebounce()
    expect(onRestoreMine).toHaveBeenCalledTimes(2)
    expect(storedEntries()).toEqual([
      { text: '원본 본문 옛', baseBody: '원본 본문' },
      { text: '남이 바꾼 본문 새!', baseVersion: 7, baseBody: '남이 바꾼 본문' },
    ])
  })

  it.each([
    ['버리기', 'issue-body-draft-discard', /^원본 본문$/, ['원본 본문 새']],
    ['불러오기', 'issue-body-draft-restore', /^원본 본문 옛$/, ['원본 본문 새', '원본 본문 옛']],
  ])('[%s]를 더블클릭해도 맨 앞 초안 하나만 처리한다', async (_name, button, text, stored) => {
    const view = await typeOverBanner()
    view.unmount()
    renderBody()
    await edit()
    await userEvent.dblClick(screen.getByTestId(button))
    expect(textbox()).toHaveTextContent(text)
    expect(storedTexts()).toEqual(stored)
    expect(banner()).toHaveTextContent('작성 중이던 내용이 있습니다')
  })

  it('저장 응답을 기다리는 사이 떠났다 돌아와 바꾼 초안은, 늦게 온 응답이 되돌리지 않는다', async () => {
    let finish: (ok: boolean) => void = () => {}
    const view = await typeOverBanner({ onSave: () => new Promise<boolean>((resolve) => (finish = resolve)) })
    await userEvent.click(screen.getByTestId('issue-body-save'))
    view.unmount()
    const back = renderBody()
    await edit()
    // 맨 앞의 옛 초안을 버리고 새로 쓴다.
    await discard()
    typeAtEnd(' 돌아와 씀')
    await passDraftDebounce()
    expect(storedTexts()).toEqual(['원본 본문 새', '원본 본문 돌아와 씀'])
    await act(async () => finish(true))
    expect(storedTexts()).toEqual(['원본 본문 돌아와 씀'])
    // 저장된 본문을 다시 받으면 배너에서도 빠지고, 이어 쳐도 저장소에 되살아나지 않는다.
    back.rerender(<InlineEditableBody {...back.base} body="원본 본문 새" />)
    expect(banner()).toBeNull()
    typeAtEnd('!')
    await passDraftDebounce()
    expect(storedTexts()).toEqual(['원본 본문 돌아와 씀!'])
  })

  it('저장 공간이 모자라 마지막 글을 초안에 못 썼어도, 저장에 성공하면 앞서 자동 저장한 글이 남지 않는다', async () => {
    await typeOverBanner()
    await passDraftDebounce()
    typeAtEnd(' 더 긴 글')
    const real = window.localStorage
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => real.getItem(key),
      removeItem: (key: string) => real.removeItem(key),
      setItem: () => {
        throw new DOMException('가득 참', 'QuotaExceededError')
      },
    })
    try {
      fireEvent.click(screen.getByTestId('issue-body-save'))
    } finally {
      vi.unstubAllGlobals()
    }
    await waitFor(() => expect(storedTexts()).toEqual(['원본 본문 옛']))
  })

  it('[버리기]에서 Enter 를 누르고 있어도 되풀이 누름은 처리하지 않는다', async () => {
    await typeOverBanner()
    const button = screen.getByTestId('issue-body-draft-discard')
    // 브라우저는 keydown 이 막히면 click 을 만들지 않는다 — fireEvent 는 막혔으면 false 다.
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false)
  })

  it('덮어쓰기가 실패한 뒤 불러온 초안은 덮어쓰려던 최신 본문과 견주어 충돌을 연다', async () => {
    await leaveOldDraft()
    const onRestoreMine = vi.fn()
    // 옛 초안은 지금 body(원본 본문) 위에 쓴 글이라, 최신 값을 모르면 충돌이 없다고 본다.
    const view = renderBody({ conflict: { latest: '남의 최신 본문', latestVersion: 9 }, onOverwrite: vi.fn(), onSave: async () => false, onRestoreMine })
    await edit()
    typeAtEnd(' 새')
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-overwrite'))
    await userEvent.click(await screen.findByRole('button', { name: '덮어쓰기' }))
    view.rerender(<InlineEditableBody {...view.base} conflict={null} />)
    await userEvent.click(await screen.findByTestId('issue-body-draft-restore'))
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
    expect(onRestoreMine).toHaveBeenCalledExactlyOnceWith('남의 최신 본문')
  })

  it('고치지 않은 채 [최신 본문으로 다시 쓰기]하면 옛 본문을 초안에 넣지 않는다', async () => {
    await leaveOldDraft()
    const view = renderBody({ conflict: { latest: '남의 최신 본문', latestVersion: 9 }, onTakeLatest: () => '남의 최신 본문' })
    await edit()
    // 편집 중 상세를 다시 받아 body 가 바뀐 뒤다 — 편집칸에는 편집을 시작한 옛 본문이 있다.
    view.rerender(<InlineEditableBody {...view.base} body="남의 최신 본문" />)
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    expect(storedTexts()).toEqual(['원본 본문 옛'])
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
  })

  it('저장이 만난 충돌이 떠 있으면 [불러오기]가 안내의 최신 본문을 바꾸지 않고, 초안의 기준도 지킨다', async () => {
    await leaveOldDraft({ draftBaseVersion: () => 5 })
    const onRestoreMine = vi.fn()
    // body 는 충돌이 알려 준 값보다 옛것이다.
    renderBody({
      body: '중간 본문',
      currentVersion: 7,
      draftBaseVersion: () => 7,
      conflict: { latest: '남의 최신 본문', latestVersion: 9 },
      onRestoreMine,
    })
    await edit()
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
    expect(onRestoreMine).not.toHaveBeenCalled()
    expect(storedEntries()).toEqual([{ text: '원본 본문 옛', baseVersion: 5, baseBody: '원본 본문' }])
  })

  it('저장이 만난 충돌은 충돌 없는 글을 불러와도 닫지 않는다', async () => {
    await leaveOldDraft()
    const onRestoreMine = vi.fn()
    renderBody({ conflict: { latest: '남의 최신 본문', latestVersion: 9 }, onRestoreMine })
    await edit()
    typeAtEnd(' 새')
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
    expect(onRestoreMine).not.toHaveBeenCalled()
  })

  it('[최신 본문으로 다시 쓰기] 뒤 최신 본문 위에 쓴 글은 다시 불러와도 충돌을 열지 않는다', async () => {
    const onRestoreMine = vi.fn()
    const conflict = { latest: '남의 최신 본문', latestVersion: 9 }
    const view = renderBody({ conflict, onTakeLatest: () => '남의 최신 본문', onRestoreMine })
    await edit()
    typeAtEnd(' 내 글')
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    view.rerender(<InlineEditableBody {...view.base} conflict={null} />)
    typeAtEnd(' 이어 씀')
    await restore()
    expect(onRestoreMine.mock.calls).toEqual([['남의 최신 본문']])
    view.rerender(<InlineEditableBody {...view.base} conflict={conflict} />)
    await restore()
    expect(textbox()).toHaveTextContent(/^남의 최신 본문 이어 씀$/)
    expect(onRestoreMine.mock.calls).toEqual([['남의 최신 본문'], [null]])
  })

  it('치지 않은 채 남이 저장해 본문이 바뀌어도, 편집을 시작한 옛 본문을 내 글로 남기지 않는다', async () => {
    await leaveOldDraft()
    const view = renderBody()
    await edit()
    view.rerender(<InlineEditableBody {...view.base} body="남이 바꾼 본문" />)
    await passDraftDebounce()
    expect(storedTexts()).toEqual(['원본 본문 옛'])
    await restore()
    expect(banner()).toBeNull()
    expect(storedTexts()).toEqual(['원본 본문 옛'])
  })

  it('바뀐 본문과 같아진 옛 초안을 불러와 고치면, 다시 들어와도 충돌을 열지 않는다', async () => {
    await leaveOldDraft()
    const conflict = { latest: '원본 본문 옛', latestVersion: 9 }
    const first = renderBody({ conflict, onTakeLatest: () => '원본 본문 옛' })
    await edit()
    typeAtEnd(' 새')
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    // 맨 앞은 방금 내 글, 그다음이 최신 값과 같은 옛 초안이다.
    await restore()
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 옛$/)
    typeAtEnd('!')
    await passDraftDebounce()
    expect(storedEntries()).toContainEqual({ text: '원본 본문 옛!', baseBody: '원본 본문 옛' })
    first.unmount()
  })

  it('[최신 본문으로 다시 쓰기]는 내 글을 기다리는 초안의 맨 앞에 넣는다', async () => {
    await typeOverBanner({ conflict: { latest: '남의 최신 본문', latestVersion: 9 }, onTakeLatest: () => '남의 최신 본문' })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-body-take-latest'))
    expect(banner()).toHaveTextContent('작성 중이던 내용이 2개 있습니다')
    expect(storedTexts()).toEqual(['원본 본문 새', '원본 본문 옛'])
    await restore()
    expect(textbox()).toHaveTextContent(/^원본 본문 새$/)
  })

  it('discardDraft() 는 옛 초안을 남기고 새 글만 버린다', async () => {
    const ref = createRef<InlineEditableBodyHandle>()
    const view = await typeOverBanner({ ref })
    act(() => ref.current?.discardDraft())
    await passDraftDebounce()
    expect(storedTexts()).toEqual(['원본 본문 옛'])
    view.unmount()
    expect(storedTexts()).toEqual(['원본 본문 옛'])
  })

  it('discardDraft({ all: true }) 는 모두 지운다', async () => {
    const ref = createRef<InlineEditableBodyHandle>()
    const view = await typeOverBanner({ ref })
    act(() => ref.current?.discardDraft({ all: true }))
    expect(banner()).toBeNull()
    await passDraftDebounce()
    view.unmount()
    expect(storedTexts()).toEqual([])
  })

  it('저장 응답을 기다리는 중 모두 지우면 응답이 온 뒤에도 되살아나지 않는다', async () => {
    let finish: (ok: boolean) => void = () => {}
    const ref = createRef<InlineEditableBodyHandle>()
    await typeOverBanner({ ref, onSave: () => new Promise((resolve) => (finish = resolve)) })
    await userEvent.click(screen.getByTestId('issue-body-save'))
    act(() => ref.current?.discardDraft({ all: true }))
    await act(async () => finish(true))
    expect(storedTexts()).toEqual([])
  })

  it('편집 중이 아닐 때 discardDraft() 는 기다리는 초안을 두고, all 이면 지운다', async () => {
    await leaveOldDraft()
    const ref = createRef<InlineEditableBodyHandle>()
    renderBody({ ref })
    act(() => ref.current?.discardDraft())
    expect(storedTexts()).toEqual(['원본 본문 옛'])
    act(() => ref.current?.discardDraft({ all: true }))
    expect(storedTexts()).toEqual([])
  })

  it.each([
    ['[불러오기]', 'issue-body-draft-restore'],
    ['[버리기]', 'issue-body-draft-discard'],
    ['취소', 'issue-body-cancel'],
  ])('로그아웃이 초안을 모두 지운 뒤 %s 해도 되살리지 않는다', async (_name, button) => {
    const view = await typeOverBanner()
    clearIssueBodyDrafts()
    await userEvent.click(screen.getByTestId(button))
    await passDraftDebounce()
    view.unmount()
    expect(storedTexts()).toEqual([])
  })
})
