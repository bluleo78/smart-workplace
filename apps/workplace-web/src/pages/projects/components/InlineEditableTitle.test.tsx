// InlineEditableTitle 컴포넌트 테스트 — 모바일(textarea) 경로의 200자 제한과 저장 실패 뒤 재포커스(WP-459).
// 한글 IME 합성 이벤트(조합 Enter·꼬리 Enter·Safari 229·조합 중 Esc)는 맨 아래 describe — E2E 에서 옮김 — e2e/pages/projects/issue-title-body-edit.spec.ts
// (실제 IME 가 아니라 E2E 도 합성 이벤트였다). 데스크톱(Input) 경로 Esc·저장 실패는 issueDetailEdit.test.tsx 가 지킨다.
// 표시 제목 폭 → 편집 입력 minWidth 는 「제목 편집 폭 (WP-2774)」 describe.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { describe, expect, it, vi } from 'vitest'

import { fireAtTimeStamp, fireEnterAfterImeWindow, fireImeTrailingEnter } from '@/test/imeEvents'
import { renderWithProviders } from '@/test/renderWithProviders'

import { InlineEditableTitle } from './InlineEditableTitle'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

describe('InlineEditableTitle 모바일(commitOnBlur=false)', () => {
  it('heading 을 넘기면 편집 중 textarea 도 heading 안에 있다(편집 중 h1 이 사라지지 않는다)', () => {
    renderWithProviders(
      <InlineEditableTitle title="원본" onSave={vi.fn(async () => true)} disabled={false} commitOnBlur={false} heading={(c) => <h1 aria-label="원본">{c}</h1>} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    expect(screen.getByRole('heading', { level: 1 })).toContainElement(screen.getByRole('textbox', { name: '이슈 제목' }))
  })


  it('컨테이너 밖으로 포커스가 나가도 onSave 를 부르지 않는다', async () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(
      <div>
        <InlineEditableTitle title="원본" onSave={onSave} disabled={false} commitOnBlur={false} />
        <button type="button">바깥</button>
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByRole('textbox', { name: '이슈 제목' }), { target: { value: '내 제목' } })
    await userEvent.click(screen.getByRole('button', { name: '바깥' }))
    expect(onSave).not.toHaveBeenCalled()
  })

  it('입력은 200자로 제한되고, 저장 중 비활성이 풀리면 다시 포커스된다', async () => {
    const { rerender } = renderWithProviders(
      <InlineEditableTitle title="원본" onSave={() => {}} disabled={false} commitOnBlur={false} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const textarea = screen.getByRole('textbox', { name: '이슈 제목' })
    expect(textarea).toHaveAttribute('maxLength', '200')

    // 저장 중(disabled) 다시 열린 상황 — 포커스가 빠져 있다가 비활성이 풀리면 돌아와야 한다.
    textarea.blur()
    rerender(<InlineEditableTitle title="원본" onSave={() => {}} disabled commitOnBlur={false} />)
    expect(textarea).not.toHaveFocus()
    await act(async () => {
      rerender(<InlineEditableTitle title="원본" onSave={() => {}} disabled={false} commitOnBlur={false} />)
    })
    expect(textarea).toHaveFocus()
  })
})

describe('InlineEditableTitle 충돌 안내(WP-2095)', () => {
  const conflict = { latest: '남의 제목', latestVersion: 9 }

  it('충돌 중 안내 단추를 누르면 입력칸이 blur 돼도 저장을 부르지 않는다', async () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} onTakeLatest={() => '남의 제목'} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '내 제목' } })
    expect(screen.getByTestId('issue-edit-conflict-title')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '최신 제목 보기' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-title-input')).toBeInTheDocument()
  })

  it('충돌 중 Enter·blur 는 onSave 를 부르지 않는다', () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} onOverwrite={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '내 제목' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-title-input')).toBeInTheDocument()
  })

  it('그사이 바뀜 안내 중 [최신 제목 보기] 를 눌러 입력칸이 blur 돼도 저장하지 않고 안내를 펼친다', async () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} changedWhileEditing={{ latest: '남의 새 제목' }} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '내 제목' } })
    await userEvent.click(screen.getByRole('button', { name: '최신 제목 보기' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-title-input')).toBeInTheDocument()
    expect(screen.getByTestId('issue-edit-latest-title')).toHaveTextContent('남의 새 제목')
  })

  // 코드 리뷰 지적 3 — 그사이 바뀜 안내 중 다른 곳을 눌러 떠나면 입력한 제목이 말없이 사라지던 문제.
  it('그사이 바뀜 안내 중 입력칸 밖을 눌러 blur 되면 평소처럼 저장한다', () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} changedWhileEditing={{ latest: '남의 새 제목' }} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '내 제목' } })
    fireEvent.blur(input)
    expect(onSave).toHaveBeenCalledWith('내 제목')
  })

  // 코드 리뷰 지적 2 — 키보드(Tab)로 안내 단추로 옮겨 가도 blur 저장이 나가면 안 된다.
  it('포커스가 안내 안으로 옮겨 가는 blur 는 저장하지 않는다', () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} changedWhileEditing={{ latest: '남의 새 제목' }} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '내 제목' } })
    fireEvent.blur(input, { relatedTarget: screen.getByRole('button', { name: '최신 제목 보기' }) })
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-title-input')).toBeInTheDocument()
  })

  // 2차 리뷰 지적 2 — 충돌 중 blur 에서 입력칸이 포커스를 되찾으면 확인 창·다른 컨트롤과 포커스가 서로 당긴다.
  it('충돌 중 바깥 단추로 포커스를 옮기면 입력칸이 포커스를 되찾지 않고 저장도 없다', async () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(
      <div>
        <InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} />
        <button type="button">바깥</button>
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '내 제목' } })
    await userEvent.click(screen.getByRole('button', { name: '바깥' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '바깥' })).toHaveFocus()
  })

  // 2차 리뷰 지적 3 — 안내로 Tab 한 뒤 안내 밖으로 나가면 편집이 열린 채 남던 문제.
  it('그사이 바뀜 안내로 Tab 한 뒤 안내 밖으로 포커스가 나가면 입력한 제목을 저장한다', async () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(
      <div>
        <button type="button">바깥</button>
        <InlineEditableTitle title="원본" onSave={onSave} disabled={false} changedWhileEditing={{ latest: '남의 새 제목' }} />
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '내 제목' } })
    // 안내는 입력칸 앞 형제라 Shift+Tab 으로 들어가고, 한 번 더 Shift+Tab 으로 안내 밖(앞 단추)으로 나간다.
    await userEvent.tab({ shift: true })
    expect(screen.getByRole('button', { name: '최신 제목 보기' })).toHaveFocus()
    expect(onSave).not.toHaveBeenCalled()
    await userEvent.tab({ shift: true })
    expect(screen.getByRole('button', { name: '바깥' })).toHaveFocus()
    expect(onSave).toHaveBeenCalledWith('내 제목')
  })

  // Esc 는 입력칸 blur 가 컨테이너 focusout 으로 들어와도 저장 없이 끝나야 한다(skipCommitRef).
  it('Esc 는 저장 없이 편집을 닫는다', () => {
    const onSave = vi.fn(async () => true)
    const onEditEnd = vi.fn()
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} onEditEnd={onEditEnd} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    input.focus()
    fireEvent.change(input, { target: { value: '내 제목' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onSave).not.toHaveBeenCalled()
    expect(onEditEnd).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument()
  })

  // 2차 리뷰 지적 4 — 덮어쓰기 확인 때 입력이 비었거나 최신 제목과 같으면 아무 일 없이 창만 닫히던 문제.
  it('덮어쓰기 확인 때 입력이 비면 토스트로 알리고 충돌 안내를 남긴다', async () => {
    const onOverwrite = vi.fn()
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} onOverwrite={onOverwrite} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '  ' } })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-title-overwrite'))
    await userEvent.click(screen.getByRole('button', { name: '덮어쓰기' }))
    expect(toast.error).toHaveBeenCalledWith('제목을 비울 수 없습니다')
    expect(onOverwrite).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-edit-conflict-title')).toBeInTheDocument()
  })

  it('덮어쓰기 확인 때 입력이 최신 제목과 같으면 최신으로 받고 편집을 닫는다', async () => {
    const onTakeLatest = vi.fn(() => '남의 제목')
    const onOverwrite = vi.fn()
    const onEditEnd = vi.fn()
    const onSave = vi.fn(async () => true)
    renderWithProviders(
      <InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} onTakeLatest={onTakeLatest} onOverwrite={onOverwrite} onEditEnd={onEditEnd} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '남의 제목' } })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-title-overwrite'))
    await userEvent.click(screen.getByRole('button', { name: '덮어쓰기' }))
    expect(onTakeLatest).toHaveBeenCalled()
    expect(onOverwrite).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
    expect(onEditEnd).toHaveBeenCalled()
    expect(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument()
  })

  // 2차 리뷰 지적 6 — 안내(role=alert·단추)가 h1 접근 이름에 가려지지 않게 heading 감싸개 밖에 놓인다.
  it('heading 을 넘기면 안내가 heading 이 감싼 요소 밖에 있다', () => {
    renderWithProviders(
      <InlineEditableTitle
        title="원본"
        onSave={vi.fn(async () => true)}
        disabled={false}
        conflict={conflict}
        heading={(content) => <h1 aria-label="원본">{content}</h1>}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1).toContainElement(screen.getByTestId('issue-title-input'))
    expect(h1).not.toContainElement(screen.getByRole('alert'))
  })

  // 코드 리뷰 지적 4 — 비었거나 그대로인 입력으로 덮어쓰면 충돌만 풀리고 저장은 없던 문제.
  // 1차 리뷰 지적 4 회귀 방지 — 입력이 원래 제목 그대로면 저장할 것이 없어 충돌을 풀지 않고 요청도 없다.
  it('덮어쓰기 확인 때 입력이 원래 제목 그대로면 충돌을 풀지 않고 요청도 보내지 않는다', async () => {
    const onOverwrite = vi.fn()
    const onEditEnd = vi.fn()
    const onSave = vi.fn(async () => true)
    renderWithProviders(
      <InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} onOverwrite={onOverwrite} onEditEnd={onEditEnd} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '원본' } })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-title-overwrite'))
    await userEvent.click(screen.getByRole('button', { name: '덮어쓰기' }))
    expect(onOverwrite).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
    expect(onEditEnd).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-edit-conflict-title')).toBeInTheDocument()
  })

  it('충돌 안내 중 입력칸 밖으로 blur 되면 저장하지 않는다(안내가 다음 행동을 이끈다)', () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '내 제목' } })
    fireEvent.blur(input)
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-title-input')).toBeInTheDocument()
  })

  it('안내 단추에 포커스가 있을 때 Esc 는 편집을 취소한다(저장 없이)', () => {
    const onSave = vi.fn(async () => true)
    const onEditEnd = vi.fn()
    renderWithProviders(
      <InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} onTakeLatest={() => '남의 제목'} onEditEnd={onEditEnd} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '내 제목' } })
    const takeLatest = screen.getByTestId('issue-edit-conflict-title-take-latest')
    takeLatest.focus()
    fireEvent.keyDown(takeLatest, { key: 'Escape' })
    expect(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
    expect(onEditEnd).toHaveBeenCalledTimes(1)
  })

  it('안내 단추를 눌러도 입력칸 포커스가 그대로다(mousedown 이 포커스를 가져가지 않는다)', async () => {
    renderWithProviders(<InlineEditableTitle title="원본" onSave={vi.fn(async () => true)} disabled={false} changedWhileEditing={{ latest: '남의 새 제목' }} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    input.focus()
    await userEvent.click(screen.getByRole('button', { name: '최신 제목 보기' }))
    expect(input).toHaveFocus()
  })

  // 코드 리뷰 지적 5 — 충돌이 없어 최신 값이 null 이면 입력칸을 비우지 않는다.
  it('onTakeLatest 가 null 을 돌려주면 입력칸을 그대로 둔다', async () => {
    renderWithProviders(<InlineEditableTitle title="원본" onSave={vi.fn(async () => true)} disabled={false} conflict={conflict} onTakeLatest={() => null} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '내 제목' } })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-title-take-latest'))
    expect(screen.getByTestId('issue-title-input')).toHaveValue('내 제목')
  })

  it('충돌이 없으면 blur 저장은 그대로다', () => {
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '내 제목' } })
    fireEvent.blur(input)
    expect(onSave).toHaveBeenCalledWith('내 제목')
  })

  it('[최신 제목으로 다시 쓰기] 는 입력칸을 최신 값으로, 덮어쓰기 확인은 onOverwrite 뒤 내 입력으로 저장한다', async () => {
    const calls: string[] = []
    const onSave = vi.fn(async () => {
      calls.push('save')
      return true
    })
    const onOverwrite = vi.fn(() => calls.push('overwrite'))
    renderWithProviders(
      <InlineEditableTitle title="원본" onSave={onSave} disabled={false} conflict={conflict} onTakeLatest={() => '남의 제목'} onOverwrite={onOverwrite} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '내 제목' } })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-title-take-latest'))
    expect(screen.getByTestId('issue-title-input')).toHaveValue('남의 제목')
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '내 제목' } })
    await userEvent.click(screen.getByTestId('issue-edit-conflict-title-overwrite'))
    await userEvent.click(await screen.findByRole('button', { name: '덮어쓰기' }))
    expect(onSave).toHaveBeenCalledWith('내 제목')
    expect(calls).toEqual(['overwrite', 'save'])
  })

  it('저장 성공·취소는 onEditEnd, 실패는 부르지 않고 편집을 다시 연다', async () => {
    const onEditEnd = vi.fn()
    const onSave = vi.fn(async () => false)
    renderWithProviders(<InlineEditableTitle title="원본" onSave={onSave} disabled={false} onEditEnd={onEditEnd} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '내 제목' } })
    fireEvent.blur(input)
    await screen.findByTestId('issue-title-input')
    expect(onEditEnd).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByTestId('issue-title-input'), { key: 'Escape' })
    expect(onEditEnd).toHaveBeenCalledTimes(1)
  })
})

// 한글 IME(WP-331) — 데스크톱 Input 경로. 이벤트 순서·timeStamp 를 직접 넣는다(꼬리 Enter 무시 창이 event.timeStamp 기준).
describe('InlineEditableTitle 한글 IME (WP-331)', () => {
  /** 제목 편집을 열고 입력을 '수정된 제목' 으로 바꾼 입력칸과 onSave 를 돌려준다. */
  function openEditing() {
    const onSave = vi.fn(async () => true)
    renderWithProviders(<InlineEditableTitle title="원본 제목" onSave={onSave} disabled={false} />)
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
    const input = screen.getByTestId('issue-title-input')
    fireEvent.change(input, { target: { value: '수정된 제목' } })
    return { input, onSave }
  }
  const enterKey = (keyCode: number, extra: KeyboardEventInit = {}) =>
    new KeyboardEvent('keydown', { key: 'Enter', keyCode, bubbles: true, cancelable: true, ...extra })

  it('macOS Chrome — 조합 Enter 와 확정 직후 꼬리 Enter 로는 저장하지 않고, 무시 창 뒤 Enter 에 저장한다', () => {
    const { input, onSave } = openEditing()
    fireImeTrailingEnter(input, '목')
    // 마지막 글자 확정만 — 편집이 그대로 열려 있고 저장도 없다.
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-title-input')).toBe(input)
    fireEnterAfterImeWindow(input)
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith('수정된 제목')
  })

  it('Safari — compositionend 뒤 조합 Enter(229)는 무시하고, 이어 누른 Enter 는 바로 저장한다', () => {
    const { input, onSave } = openEditing()
    fireAtTimeStamp(input, new CompositionEvent('compositionend', { data: '목', bubbles: true }), 1000)
    fireAtTimeStamp(input, enterKey(229), 1010)
    expect(onSave).not.toHaveBeenCalled()
    fireAtTimeStamp(input, enterKey(13), 1020)
    expect(onSave).toHaveBeenCalledWith('수정된 제목')
  })

  it('조합 중 Esc 는 조합 글자만 버리고 편집은 취소하지 않는다', () => {
    const { input, onSave } = openEditing()
    fireAtTimeStamp(input, new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }), 1000)
    expect(screen.getByTestId('issue-title-input')).toBe(input)
    expect(input).toHaveFocus()
    expect(input).toHaveValue('수정된 제목')
    fireEnterAfterImeWindow(input)
    expect(onSave).toHaveBeenCalledWith('수정된 제목')
  })
})

// 제목 편집 입력 칸 폭(WP-2774) — 표시 모드의 텍스트 span 이 차지하던 폭을 편집 진입 때 재어 입력 minWidth 로 쓴다.
// 잰 폭은 min(잰 폭, 100%) 로 준다 — 고정 px 만 주면 편집 중 컨테이너가 좁아지면 열 밖으로 넘긴다(WP-2774 리뷰 1).
// 측정은 offsetWidth(레이아웃 폭)다 — getBoundingClientRect 는 변환(zoom 애니메이션)을 반영해 좁게 잡혔다(WP-2774 리뷰 1).
// jsdom 은 레이아웃이 없어(측정 0) 폭을 mock 으로 준다.
describe('InlineEditableTitle 제목 편집 폭 (WP-2774)', () => {
  /** 입력 칸에 들어가는 최소 폭 — 컨테이너 폭(100%)을 넘지 않게 min() 로 묶는다(WP-2774 리뷰 1). */
  const minWidthOf = (width: number) => `min(${width}px, 100%)`

  /** 표시 제목 텍스트 span 의 레이아웃 폭을 mock 으로 준다 — 표시 모드가 다시 마운트되면(Esc 취소 후 재진입) 새로 불러야 한다(요소 단위 mock 은 재마운트로 사라진다). */
  const mockDisplayWidth = (width: number) => {
    Object.defineProperty(screen.getByText('긴 제목 반복...'), 'offsetWidth', { configurable: true, value: width })
  }

  /**
   * 레이아웃 폭 mock — 표시 span 과 「넣는 글」 프브가 `read` 한 폭을 돌려준다(jsdom 은 레이아웃이 없어 늘 0).
   * 컴포넌트는 입력 칸의 offsetWidth 를 읽지 않고(글자 칸은 getComputedStyle 로 재므로) 다른 요소도 폭으로 보지 않아
   * 프로토타입 전체에 걸어도 되고, 요소 단위 목(재마운트로 사라진다) 대신 재마운트 뒤에도 유지된다.
   */
  const mockLayoutWidth = (read: (el: HTMLElement) => number) =>
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return read(this)
    })

  it('표시 제목이 차지하던 폭을 편집 입력 칸의 최소 폭으로 쓴다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<InlineEditableTitle title="긴 제목 반복..." onSave={vi.fn()} disabled={false} />)
    mockDisplayWidth(768)
    await user.click(screen.getByTestId('issue-title-edit'))
    expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))
  })

  // 짧은 제목 회귀(Review Focus 1) — 측정 0이면 minWidth 를 주지 않아 기존 max-w-md 입력 칸이 그대로다.
  it('표시 폭을 잴 수 없으면(0) 기존 입력 칸 폭(max-w-md)을 그대로 둔다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<InlineEditableTitle title="짧은 제목" onSave={vi.fn()} disabled={false} />)
    await user.click(screen.getByTestId('issue-title-edit'))
    expect(screen.getByTestId('issue-title-input').style.minWidth).toBe('')
  })

  // 편집 재진입(Review Focus 4) — Esc 로 끝낸 뒤 다시 편집하면 그때 표시 폭을 새로 잰다(제목이 바뀌었을 수 있으므로).
  it('Esc 취소 후 다시 편집하면 그때 표시 폭을 다시 잰다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<InlineEditableTitle title="긴 제목 반복..." onSave={vi.fn(async () => true)} disabled={false} />)
    mockDisplayWidth(768)
    await user.click(screen.getByTestId('issue-title-edit'))
    expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))

    // Esc 로 취소하면 표시 모드가 다시 마운트된다 — 두 번째 폭을 새로 준 뒤 재진입해 폭이 따라 갔는지 본다.
    fireEvent.keyDown(screen.getByTestId('issue-title-input'), { key: 'Escape' })
    mockDisplayWidth(640)
    await user.click(screen.getByTestId('issue-title-edit'))
    expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(640))
  })

  // 입력 칸 좌우 padding·border(WP-2774 리뷰 2) — border-box 라 min-width 안에 함께 들어간다.
  // 표시 폭만 넣으면 글자 칸이 그만큼 좁아 표시보다 뒷부분이 더 잘린다 — padding·border 를 더해 글자 칸이 표시 폭과 같게 한다.
  it('입력 칸의 좌우 padding·border 를 더해 글자 칸이 표시 폭과 같게 한다', async () => {
    const user = userEvent.setup()
    // px-3(12×2) + border(1×2) = 26px — 본문 448 에 합치면 border-box 474.
    const realGetComputedStyle = window.getComputedStyle.bind(window)
    const computed = vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element, pseudo?: string | null) =>
        el.tagName === 'INPUT'
          ? ({
              paddingLeft: '12px',
              paddingRight: '12px',
              borderLeftWidth: '1px',
              borderRightWidth: '1px',
            } as unknown as CSSStyleDeclaration)
          : realGetComputedStyle(el, pseudo),
    )
    try {
      renderWithProviders(<InlineEditableTitle title="긴 제목 반복..." onSave={vi.fn()} disabled={false} />)
      mockDisplayWidth(768)
      await user.click(screen.getByTestId('issue-title-edit'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768 + 26))
    } finally {
      computed.mockRestore()
    }
  })

  // 409 뒤 「최신 제목으로 다시 쓰기」(WP-2774 리뷰 3) — 긴 최신 제목을 넣어도 앞서 잰(짧은 옛 제목) 폭에겐 잘렸다.
  // 편집 모드에선 표시 span 이 그려지지 않으므로, 넣는 글을 편집 칸 글꼴로 재어 최소 폭을 넓힌다.
  it('최신 제목으로 다시 쓰기로 긴 글을 넣으면 칸을 그 글 폭에 맞게 넓힌다', async () => {
    const user = userEvent.setup()
    const LATEST = '다른 사람이 먼저 저장해 두고 간 아주 긴 최신 제목입니다 잘리면 안 되므로 칸을 넓혀야 한다'
    const offset = mockLayoutWidth(() => 300) // 표시 제목(짧은 옛 제목)이 차지하던 폭
    try {
      renderWithProviders(
        <InlineEditableTitle
          title="짧은 옛 제목"
          onSave={vi.fn()}
          disabled={false}
          conflict={{ latest: LATEST, latestVersion: 2 }}
          onTakeLatest={() => LATEST}
        />,
      )
      await user.click(screen.getByTestId('issue-title-edit'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(300))

      // 넣는 글의 폭(1200)을 프브(span)에서 재므로 mockLayoutWidth 의 read 로 함께 준다.
      offset.mockImplementation(function (this: HTMLElement) {
        return this.hasAttribute('data-title-width-probe') ? 1200 : 300
      })
      await user.click(screen.getByTestId('issue-edit-conflict-title-take-latest'))
      expect(screen.getByTestId('issue-title-input')).toHaveValue(LATEST)
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(1200))
    } finally {
      offset.mockRestore()
    }
  })

  // 같은 takeLatest 의 반대 방향 — 좁은 최신 제목을 넣어도 앞서 잰 폭은 유지한다(입력 칸이 갑자기 줄지 않게).
  // max(앞 값, 새 폭) 중 앞 값을 지우면 이 회귀가 드러나지 않는다.
  it('최신 제목이 더 짧아도 앞서 잰 폭을 줄이지 않는다', async () => {
    const user = userEvent.setup()
    const LATEST = '짧은 최신 제목'
    const offset = mockLayoutWidth((el) => (el.hasAttribute('data-title-width-probe') ? 80 : 768))
    try {
      renderWithProviders(
        <InlineEditableTitle
          title="긴 제목 반복..."
          onSave={vi.fn()}
          disabled={false}
          conflict={{ latest: LATEST, latestVersion: 2 }}
          onTakeLatest={() => LATEST}
        />,
      )
      await user.click(screen.getByTestId('issue-title-edit'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))

      await user.click(screen.getByTestId('issue-edit-conflict-title-take-latest'))
      expect(screen.getByTestId('issue-title-input')).toHaveValue(LATEST)
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))
    } finally {
      offset.mockRestore()
    }
  })

  // 저장 실패 재개(WP-2774 리뷰 2) — 재측정이 앞 값보다 작아도 앞서 잰 폭을 잃지 않는다.
  // 409 로 다시 열면 짧은 옛 제목을 다시 잰다 — 그대로 두면 사용자가 쓴 긴 초안이 잘린다.
  it('저장 실패로 다시 열면 재측정이 좁아져도 앞서 잰 폭을 유지한다', async () => {
    const user = userEvent.setup()
    let width = 768
    const offset = mockLayoutWidth(() => width)
    try {
      const onSave = vi.fn(async () => false)
      renderWithProviders(<InlineEditableTitle title="긴 제목 반복..." onSave={onSave} disabled={false} />)
      await user.click(screen.getByTestId('issue-title-edit'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))

      width = 640 // 저장 실패로 다시 열리는 시점에 잡힌 표시 폭(짧은 옛 제목) — 앞 값보다 작다
      fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '수정된 제목' } })
      fireEvent.blur(screen.getByTestId('issue-title-input'))
      await waitFor(() => expect(onSave).toHaveBeenCalledWith('수정된 제목'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))
    } finally {
      offset.mockRestore()
    }
  })

  // 저장 실패 재개(WP-2774 리뷰 2) — 표시 모드가 커밋되기 전이라 표시 span 이 아직 없으면 측정이 0이다.
  // 0 으로 덮어쓰면 minWidth 스타일이 통째로 사라져 폭이 다시 max-w-md(448px)로 줄어든다.
  it('저장 실패로 다시 열 때 측정이 0이어도 앞서 잰 폭을 지우지 않는다', async () => {
    const user = userEvent.setup()
    let width = 768
    const offset = mockLayoutWidth(() => width)
    try {
      const onSave = vi.fn(async () => false)
      renderWithProviders(<InlineEditableTitle title="긴 제목 반복..." onSave={onSave} disabled={false} />)
      await user.click(screen.getByTestId('issue-title-edit'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))

      width = 0 // 표시 모드가 아직 그려지지 않아 잴 요소가 없는 때
      fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '수정된 제목' } })
      fireEvent.blur(screen.getByTestId('issue-title-input'))
      await waitFor(() => expect(onSave).toHaveBeenCalledWith('수정된 제목'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))
    } finally {
      offset.mockRestore()
    }
  })

  // 저장 실패 재개(WP-2774 리뷰 2) — 첫 측정이 0(측정 실패)이었다가 재개 때 잡히면 새로 잰 폭을 쓴다(max(0, m) = m).
  it('앞 측정이 0이었다면 저장 실패 재개 때 새로 잰 폭을 반영한다', async () => {
    const user = userEvent.setup()
    let width = 0 // 진입 시엔 표시 span 을 못 잰 때
    const offset = mockLayoutWidth(() => width)
    try {
      const onSave = vi.fn(async () => false)
      renderWithProviders(<InlineEditableTitle title="긴 제목 반복..." onSave={onSave} disabled={false} />)
      await user.click(screen.getByTestId('issue-title-edit'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe('')

      width = 768 // 재개 시점에 표시 모드가 그려져 제대로 잡힌 폭
      fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '수정된 제목' } })
      fireEvent.blur(screen.getByTestId('issue-title-input'))
      await waitFor(() => expect(onSave).toHaveBeenCalledWith('수정된 제목'))
      expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))
    } finally {
      offset.mockRestore()
    }
  })

  // 다른 호출부(Review Focus 3) — 이슈 상세는 heading·wrap 으로 감싼 제목도 측정 대상은 같은 텍스트 span.
  it('heading·wrap 으로 감싼 제목에서도 텍스트 span 을 재서 입력 칸 폭으로 쓴다', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <InlineEditableTitle title="긴 제목 반복..." onSave={vi.fn()} disabled={false} wrap heading={(c) => <h1>{c}</h1>} />,
    )
    mockDisplayWidth(768)
    await user.click(screen.getByTestId('issue-title-edit'))
    expect(screen.getByTestId('issue-title-input').style.minWidth).toBe(minWidthOf(768))
  })
})

const LONG = '작업 상세 창 머리에 들어가는 아주 긴 제목입니다 말줄임으로 잘려도 호버하면 전체 제목을 볼 수 있어야 합니다 그래서 title 속성이 필요합니다 끝'

describe('InlineEditableTitle 말줄임 툴팁(WP-2728)', () => {
  it('데스크톱 한 줄 말줄임 제목은 title 로 전체 제목을 보인다', () => {
    renderWithProviders(<InlineEditableTitle title={LONG} onSave={vi.fn()} disabled={false} />)
    const el = screen.getByText(LONG)
    expect(el).toHaveAttribute('title', LONG)
    expect(el).toHaveClass('truncate')
  })

  it('제목이 바뀌면 title 도 새 제목이다', () => {
    const { rerender } = renderWithProviders(<InlineEditableTitle title={LONG} onSave={vi.fn()} disabled={false} />)
    rerender(<InlineEditableTitle title="새 제목" onSave={vi.fn()} disabled={false} />)
    expect(screen.getByText('새 제목')).toHaveAttribute('title', '새 제목')
  })

  it('wrap·모바일 표시에는 title 을 달지 않는다', () => {
    const { unmount } = renderWithProviders(<InlineEditableTitle title={LONG} onSave={vi.fn()} disabled={false} wrap />)
    expect(screen.getByText(LONG)).not.toHaveAttribute('title')
    unmount()
    renderWithProviders(<InlineEditableTitle title={LONG} onSave={vi.fn()} disabled={false} commitOnBlur={false} />)
    expect(screen.getByText(LONG)).not.toHaveAttribute('title')
  })
})

// WP-3083 — heading 콜백은 두 번째 인자로 편집 여부를 받는다(편집 중 제목 감싸개가 접근 이름을 바꾸는 근거).
describe('InlineEditableTitle heading 콜백 편집 상태 (WP-3083)', () => {
  // 데스크톱(입력칸)·모바일(textarea, commitOnBlur=false) 두 편집 경로 모두
  it.each([{ commitOnBlur: true }, { commitOnBlur: false }])(
    'heading 콜백은 보기 모드에서 editing=false, 편집 모드에서 editing=true 를 받는다 (commitOnBlur=$commitOnBlur)',
    ({ commitOnBlur }) => {
      const heading = vi.fn((c: ReactNode) => <h1>{c}</h1>)
      renderWithProviders(
        <InlineEditableTitle title="원본" onSave={vi.fn(async () => true)} disabled={false} commitOnBlur={commitOnBlur} heading={heading} />,
      )
      expect(heading).toHaveBeenLastCalledWith(expect.anything(), { editing: false })
      fireEvent.click(screen.getByRole('button', { name: '제목 편집' }))
      expect(heading).toHaveBeenLastCalledWith(expect.anything(), { editing: true })
    },
  )
})
