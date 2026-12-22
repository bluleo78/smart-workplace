// 메일 앱 링크 칩 화면(WP-3173) — 카드에 따라 제목·자물쇠·주소 글자 중 무엇을 보이는지 본다.
import { screen, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { AxiosError, type AxiosResponse } from 'axios'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type AppLinkCard, appLinksApi } from '@/api/appLinks'
import { mailAppHosts, setPublicAppHost } from '@/lib/appLinks'
import { renderWithProviders } from '@/test/renderWithProviders'

import { MailAppLinkChip } from './mailAppLinkChip'

const HOST = window.location.origin
const ISSUE_URL = `${HOST}/projects/DEMO/issues/1`
const SHARE_URL = `${HOST}/s/sl_abc123`

let editor: Editor | null = null
afterEach(() => {
  act(() => editor?.destroy())
  editor = null
  vi.restoreAllMocks()
})

/** 저장된 칩 하나가 든 본문을 띄운다 — card 가 숫자면 그 HTTP 상태의 오류로 답한다. */
function show(url: string, card: AppLinkCard | number) {
  vi.spyOn(appLinksApi, 'card').mockImplementation(async () => {
    if (typeof card === 'number') throw new AxiosError('x', undefined, undefined, undefined, { status: card } as AxiosResponse)
    return card
  })
  editor = new Editor({
    extensions: [StarterKit, MailAppLinkChip.configure({ loadCard: async () => ({}), appHosts: mailAppHosts })],
    content: `<p><a href="${url}" data-app-link="X">${url}</a></p>`,
  })
  renderWithProviders(<EditorContent editor={editor} />)
  return editor
}

describe('MailAppLinkChipView', () => {
  it('이슈 카드는 키·제목·자물쇠를 보이고 문서에는 제목이 없다', async () => {
    const ed = show(ISSUE_URL, { kind: 'ISSUE', title: '비밀 제목', issueKey: 'DEMO-1', statusName: '진행 중' })
    const chip = await screen.findByTestId('mail-app-link-chip')
    expect(chip).toHaveTextContent(/^이슈\s*DEMO-1\s*비밀 제목$/)
    // 잘린 제목은 title 로 읽고, 종류는 화면 읽기용 글자로 알린다.
    expect(screen.getByTitle('이슈 DEMO-1 비밀 제목')).toBeInTheDocument()
    expect(screen.getByText('이슈')).toHaveClass('sr-only')
    expect(screen.getByRole('img', { name: '받는 사람에게는 「이슈 열기」로만 보냅니다' })).toBeInTheDocument()
    // 누름은 이동하지 않는다 — 링크 요소가 아니다.
    expect(chip.closest('a')).toBeNull()
    expect(chip.querySelector('a')).toBeNull()
    expect(ed.getHTML()).not.toContain('비밀 제목')
  })

  it('누구나 열 수 있는 공유 링크는 자물쇠가 없다', async () => {
    show(SHARE_URL, { kind: 'SHARE', title: '안내.pdf', shareState: 'OPEN', shareTarget: 'FILE', publicShare: true })
    expect(await screen.findByTestId('mail-app-link-chip')).toHaveTextContent('안내.pdf')
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByTitle('파일 안내.pdf')).toBeInTheDocument()
  })

  it('사내 폴더 공유는 「폴더 열기」 자물쇠를 보인다', async () => {
    show(SHARE_URL, { kind: 'SHARE', title: '설계', shareState: 'OPEN', shareTarget: 'FOLDER', publicShare: false })
    const chip = await screen.findByTestId('mail-app-link-chip')
    expect(screen.getByRole('img', { name: '받는 사람에게는 「폴더 열기」로만 보냅니다' })).toBeInTheDocument()
    expect(chip.querySelector('.lucide-folder')).not.toBeNull()
  })

  it('볼 수 없는 대상(404)은 주소 글자다', async () => {
    show(ISSUE_URL, 404)
    await waitFor(() => expect(appLinksApi.card).toHaveBeenCalled())
    expect(await screen.findByText(ISSUE_URL)).toHaveClass('text-primary')
    expect(screen.queryByTestId('mail-app-link-chip')).toBeNull()
  })

  it('공개 호스트가 설정되면 지금 호스트 주소의 칩은 주소 글자다', async () => {
    show(ISSUE_URL, { kind: 'ISSUE', title: '제목', issueKey: 'DEMO-1' })
    await screen.findByTestId('mail-app-link-chip')
    act(() => setPublicAppHost('public.example.org'))
    try {
      await waitFor(() => expect(screen.queryByTestId('mail-app-link-chip')).toBeNull())
      expect(screen.getByText(ISSUE_URL)).toBeInTheDocument()
    } finally {
      act(() => setPublicAppHost(undefined))
    }
  })

  it('고르면 테두리를 보인다', async () => {
    const ed = show(ISSUE_URL, { kind: 'ISSUE', title: '제목', issueKey: 'DEMO-1' })
    const chip = await screen.findByTestId('mail-app-link-chip')
    act(() => {
      ed.commands.setNodeSelection(1)
    })
    await waitFor(() => expect(chip).toHaveClass('ring-2', 'ring-ring'))
  })
})
