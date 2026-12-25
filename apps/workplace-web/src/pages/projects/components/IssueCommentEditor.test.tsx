// IssueCommentEditor — 고치던 코멘트를 보관했다가 안내 줄로 되살리는 초안(WP-3472).
import { act, fireEvent, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clearCommentDrafts,
  editCommentDraftKey,
  readCommentDrafts,
  writeCommentDrafts,
} from '@/lib/issueCommentDraft'
import { editorOf } from '@/test/kits/richEditor'
import { renderWithProviders } from '@/test/renderWithProviders'

import { createComment } from '../../../../e2e/factories/issue.factory'
import { IssueCommentEditor } from './IssueCommentEditor'

// 업로드는 끝나지 않게 둔다 — 「업로드 중」 상태를 본다.
vi.mock('../../../api/issueImages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/issueImages')>()),
  uploadIssueImage: () => new Promise(() => {}),
}))
vi.mock('@/hooks/queries/useApiBlobUrl', () => ({
  useApiBlobUrl: (path: string | null | undefined) => ({ url: path ? 'blob:fixed' : null, isError: false, blob: null }),
}))

const KEY = editCommentDraftKey({ userId: 1, tenantId: 1 }, 'WP', 1, 5)
const stored = () => readCommentDrafts(KEY).map((e) => e.text)
const seedDrafts = (...texts: string[]) => writeCommentDrafts(KEY, texts.map((text) => ({ text, mentions: [] })))

const onSave = vi.fn<(body: string) => Promise<void>>()
const onCancel = vi.fn()

beforeEach(() => {
  localStorage.clear()
  onSave.mockReset().mockResolvedValue(undefined)
  onCancel.mockReset()
})

function open(body = '등록 글', options?: Parameters<typeof renderWithProviders>[1]) {
  return renderWithProviders(
    <IssueCommentEditor
      comment={createComment({ id: 5, body })}
      projectKey="WP"
      issueNumber={1}
      mentionUsers={[]}
      mentionCandidates={[]}
      onSave={onSave}
      onCancel={onCancel}
    />,
    options,
  )
}

const input = () => screen.getByTestId('issue-comment-edit-input')
const banner = () => screen.queryByTestId('issue-comment-draft-banner')
const restore = () => screen.getByTestId('issue-comment-draft-restore')
const discard = () => screen.getByTestId('issue-comment-draft-discard')
const save = () => act(async () => void fireEvent.click(screen.getByTestId('issue-comment-edit-save')))

/** 편집칸 글 전체를 바꾼다. */
function write(text: string) {
  act(() => {
    editorOf(input()).chain().focus().selectAll().insertContent(text).run()
  })
}

describe('IssueCommentEditor 초안 안내', () => {
  it('고치다 떠났다 다시 열면 등록 글과 안내 줄이 보인다', () => {
    const first = open()
    write('고치던 글')
    expect(stored()).toEqual(['고치던 글'])
    first.unmount()

    open()
    expect(input().textContent).toBe('등록 글')
    expect(banner()).toHaveTextContent('작성 중이던 내용이 있습니다')
    expect(stored()).toEqual(['고치던 글'])
  })

  it('불러오면 글이 들어오고 안내 줄이 사라지며, 고치지 않고 바로 저장해도 그 글로 저장된다', async () => {
    seedDrafts('고치던 글')
    open()
    fireEvent.click(restore())
    expect(input().textContent).toBe('고치던 글')
    expect(banner()).toBeNull()
    expect(stored()).toEqual(['고치던 글'])
    await save()
    expect(onSave).toHaveBeenCalledWith('고치던 글')
    expect(onCancel).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
  })

  it('불러온 글을 등록 글로 되돌려 저장하면 취소로 처리한다', async () => {
    seedDrafts('고치던 글')
    open()
    fireEvent.click(restore())
    write('등록 글')
    await save()
    expect(onSave).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalled()
    expect(stored()).toEqual([])
  })

  it('버리면 다시 뜨지 않는다', () => {
    seedDrafts('옛 글')
    const first = open()
    fireEvent.click(discard())
    expect(banner()).toBeNull()
    first.unmount()
    open()
    expect(banner()).toBeNull()
  })

  it('답하지 않고 입력해도 옛 초안이 남고, 버리기는 편집 글을 남긴다', () => {
    seedDrafts('옛 글')
    open()
    write('새 글')
    expect(stored()).toEqual(['옛 글', '새 글'])
    fireEvent.click(discard())
    expect(stored()).toEqual(['새 글'])
  })

  it('고친 글이 있는 채 불러오면 안내 줄이 남고, 다시 불러오면 내 글이 돌아온다', () => {
    seedDrafts('옛 글')
    open()
    write('새 글')
    fireEvent.click(restore())
    expect(input().textContent).toBe('옛 글')
    expect(banner()).toBeInTheDocument()
    expect(stored()).toEqual(['새 글', '옛 글'])
    fireEvent.click(restore())
    expect(input().textContent).toBe('새 글')
  })

  it('등록 글과 같은 초안·중복은 걸러 낸다', () => {
    seedDrafts('  등록 글\n', '옛 글', '옛 글 ')
    open()
    expect(stored()).toEqual(['옛 글'])
    fireEvent.click(discard())
    expect(banner()).toBeNull()
  })

  it.each([
    ['빈 줄', '첫 줄\n\n\n둘째 줄\n'],
    ['앞 공백', '  들여 쓴 글'],
    ['외부 이미지', '보기 ![그림](https://example.com/a.png) 끝'],
    // 편집칸을 거치면 <@7> 로 모양이 바뀐다 — 직렬화한 원문과도 견줘야 「안 고친 글」로 본다.
    ['앞 0 멘션', '<@007> 확인'],
  ])('%s 코멘트를 고쳤다 되돌리면 초안이 없다', (_name, body) => {
    open(body)
    act(() => {
      editorOf(input()).chain().focus('end').insertContent('x').run()
    })
    expect(stored()).toHaveLength(1)
    // 덧붙인 글자를 지워 되돌린다.
    act(() => {
      const end = editorOf(input()).state.doc.content.size - 1
      editorOf(input()).commands.deleteRange({ from: end - 1, to: end })
    })
    expect(stored()).toEqual([])
  })

  it('줄바꿈 모양(\r\n)만 다른 초안은 권하지 않는다', () => {
    seedDrafts('첫 줄\n둘째 줄')
    open('첫 줄\r\n둘째 줄')
    expect(banner()).toBeNull()
    expect(stored()).toEqual([])
  })

  it('불러온 초안의 멘션은 멤버가 아니어도 이름으로 보인다', () => {
    writeCommentDrafts(KEY, [{ text: '<@77> 확인', mentions: [{ id: 77, name: '떠난 사람', kind: 'HUMAN' }] }])
    open()
    fireEvent.click(restore())
    expect(input().textContent).toContain('떠난 사람')
  })

  it('업로드 중에는 불러오기를 막는다', () => {
    seedDrafts('옛 글')
    open()
    fireEvent.change(screen.getByTestId('issue-comment-edit-input-image-input'), {
      target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] },
    })
    expect(restore()).toBeDisabled()
  })
})

describe('IssueCommentEditor 초안 정리', () => {
  it.each([
    ['취소', () => fireEvent.click(screen.getByTestId('issue-comment-edit-cancel'))],
    ['Esc', () => fireEvent.keyDown(input(), { key: 'Escape' })],
  ])('%s 하면 편집 글은 버리고 답하지 않은 초안은 남긴다', (_name, act_) => {
    seedDrafts('옛 글')
    open()
    write('새 글')
    act_()
    expect(onCancel).toHaveBeenCalled()
    expect(stored()).toEqual(['옛 글'])
  })

  it('저장하면 앞뒤 공백이 있는 글도 남지 않고 답하지 않은 초안은 남는다', async () => {
    seedDrafts('옛 글')
    open()
    write('  고친 글  ')
    await save()
    expect(onSave).toHaveBeenCalledWith('고친 글')
    expect(stored()).toEqual(['옛 글'])
  })

  it('저장 응답 전에 내려가도 성공하면 남지 않고, 응답을 기다리는 동안 불러오기를 막는다', async () => {
    let resolve = () => {}
    onSave.mockImplementation(() => new Promise<void>((r) => void (resolve = r)))
    seedDrafts('옛 글')
    const view = open()
    write('고친 글')
    await save()
    expect(restore()).toBeDisabled()
    view.unmount()
    expect(stored()).toEqual(['옛 글', '고친 글'])
    await act(async () => resolve())
    expect(stored()).toEqual(['옛 글'])
  })

  it('저장에 성공한 뒤 늦게 온 변경은 초안을 다시 만들지 않는다', async () => {
    open()
    write('고친 글')
    await save()
    write('늦게 확정된 글')
    expect(stored()).toEqual([])
  })

  it('저장에 실패하면 초안이 남는다', async () => {
    onSave.mockRejectedValue(new Error('fail'))
    open()
    write('고친 글')
    await save()
    expect(stored()).toEqual(['고친 글'])
  })

  it('로그아웃 정리 뒤에는 다시 쓰지 않는다', () => {
    open()
    write('고친 글')
    act(() => clearCommentDrafts())
    write('더 쓴 글')
    expect(stored()).toEqual([])
  })

  it('로그인 정보가 없으면 저장하지 않는다', () => {
    open('등록 글', { user: null })
    write('고친 글')
    expect(localStorage.length).toBe(0)
  })
})
