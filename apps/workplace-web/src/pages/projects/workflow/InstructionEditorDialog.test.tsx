// InstructionEditorDialog(WP-2177) — 노드 지시 편집 창: 「<노드 이름> 지시」 머리, 서식 편집칸, 취소·저장 바닥, 버릴지 확인, 충돌 알림.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { InstructionEditorDialog } from './InstructionEditorDialog'

// AI 패널 상태를 테스트가 바꿀 수 있게 — null 이면 패널 없음(modal), { mode: 'side' } 면 옆 패널이 열린 것(non-modal)
const assistant = vi.hoisted(() => ({ value: null as null | { mode: 'side'; close: () => void } }))
vi.mock('@/components/ai/AIAssistantContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ai/AIAssistantContext')>()),
  useOptionalAssistant: () => assistant.value,
}))

const TAG_TEXT = 'Reply with <answer> tags\n\n<instructions>x</instructions>\n\n<!-- note -->\n\n<노드 이름> 을 쓴다'

const TEXT = '## 목표\n\n본문 문단\n\n| 항목 | 내용 |\n| --- | --- |\n| a | b |\n'

/** 창을 띄운다 — 열린 사이 부모가 text·readOnly 를 바꾸는 경우(AI·YAML 탭, 노드 사라짐)를 rerender 로 흉내 낸다. */
function setup(over: Partial<{ text: string; readOnly: boolean; notice: string | null }> = {}) {
  const onApply = vi.fn()
  const onOpenChange = vi.fn()
  let currentText = over.text ?? TEXT
  let currentReadOnly = over.readOnly ?? false
  // 다시 그릴 때마다 새 요소로 — 같은 요소를 넘기면 React 가 다시 그리지 않아 AI 패널 상태를 다시 읽지 않는다
  const ui = () => (
    <InstructionEditorDialog
      open
      onOpenChange={onOpenChange}
      nodeName="분석"
      text={currentText}
      readOnly={currentReadOnly}
      notice={over.notice}
      onApply={onApply}
    />
  )
  const { rerender } = render(ui())
  return {
    onApply,
    onOpenChange,
    user: userEvent.setup(),
    rerender: (nextText?: string, nextReadOnly?: boolean) => {
      if (nextText !== undefined) currentText = nextText
      if (nextReadOnly !== undefined) currentReadOnly = nextReadOnly
      rerender(ui())
    },
  }
}

/** 서식 편집칸 — 고칠 수 있으면 role=textbox, 읽기 전용이면 document. */
function box(role: 'textbox' | 'document' = 'textbox'): HTMLElement & { editor: Editor } {
  return screen.getByRole(role, { name: '지시' }) as HTMLElement & { editor: Editor }
}

/** 편집칸 글을 마크다운으로 통째로 바꾼다 — jsdom 은 contenteditable 입력을 흉내 내지 못해 편집기 명령으로 넣는다(사용자 입력과 같은 onUpdate 를 탄다). */
function typeMarkdown(md: string) {
  act(() => {
    box().editor.commands.setContent(md, true)
  })
}

describe('InstructionEditorDialog', () => {
  afterEach(() => {
    assistant.value = null
  })

  it('머리는_노드_이름_지시_한_줄이고_편집칸에_서식으로_그려진다', () => {
    setup()
    const dialog = screen.getByRole('dialog', { name: '분석 지시' })
    expect(within(dialog).getByRole('heading', { name: '분석 지시' })).toBeInTheDocument()
    // 옛 머리의 ✦·노드 키·글자 수가 없다
    expect(dialog.textContent).not.toContain('✦')
    expect(dialog.textContent).not.toMatch(/\d+자/)
    expect(within(box()).getByRole('heading', { level: 2, name: '목표' })).toBeInTheDocument()
    expect(within(box()).getByRole('table')).toBeInTheDocument()
  })

  it('옛_목차·블록_추가·공통_지시·모드_토글·바닥_안내가_없다', () => {
    setup()
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByRole('navigation', { name: '목차' })).toBeNull()
    expect(within(dialog).queryByText('+ 블록 추가')).toBeNull()
    expect(within(dialog).queryByText('함께 받는 공통 지시')).toBeNull()
    expect(within(dialog).queryByRole('button', { name: '서식 편집' })).toBeNull()
    expect(within(dialog).queryByRole('group', { name: '편집 방식' })).toBeNull()
    expect(within(dialog).queryByText(/게시해야 AI에게 갑니다/)).toBeNull()
    expect(within(dialog).queryByRole('button', { name: '창 닫기' })).toBeNull()
    // 「마크다운 원문」은 편집칸 도구 줄의 원문 보기 하나뿐이다
    expect(within(dialog).getAllByRole('button', { name: '마크다운 원문' })).toHaveLength(1)
  })

  it('바닥에_취소·저장이_있고_읽기_전용이면_닫기만_있다', () => {
    setup()
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('button', { name: '취소' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: '닫기' })).toBeNull()
  })

  it('읽기_전용이면_닫기만_있고_편집칸이_잠긴다', () => {
    setup({ readOnly: true })
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('button', { name: '닫기' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: '저장' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: '취소' })).toBeNull()
    expect(box('document')).toHaveAttribute('contenteditable', 'false')
  })

  it('안_고치고_저장하면_onApply_없이_닫힌다', async () => {
    const { onApply, onOpenChange, user } = setup()
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(onApply).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('표기만_바뀐_글은_고친_것으로_보지_않는다', async () => {
    const { onApply, onOpenChange, user } = setup({ text: '* 하나\n* 둘' })
    // 편집기가 목록 기호를 - 로 바꿔 내놓아도 뜻은 같다
    typeMarkdown('- 하나\n- 둘')
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(onApply).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('고치고_저장하면_마크다운으로_onApply가_불린다', async () => {
    const { onApply, onOpenChange, user } = setup()
    typeMarkdown('## 새 목표\n\n고친 문단')
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply.mock.calls[0][0]).toBe('## 새 목표\n\n고친 문단')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('전부_지우고_저장하면_onApply_null', async () => {
    const { onApply, user } = setup()
    typeMarkdown('')
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(onApply).toHaveBeenCalledWith(null)
  })

  it('Ctrl·Cmd+Enter로_저장한다', () => {
    const { onApply, onOpenChange } = setup()
    typeMarkdown('고친 글')
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    expect(onApply).toHaveBeenCalledWith('고친 글')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('Cmd+Enter도_저장하고_한글_조합_중엔_저장하지_않는다', () => {
    const { onApply } = setup()
    typeMarkdown('고친 글')
    fireEvent.keyDown(box(), { key: 'Enter', metaKey: true, isComposing: true })
    expect(onApply).not.toHaveBeenCalled()
    fireEvent.keyDown(box(), { key: 'Enter', metaKey: true })
    expect(onApply).toHaveBeenCalledWith('고친 글')
  })

  it('안_고쳤으면_Esc·취소로_바로_닫힌다', async () => {
    const { onOpenChange, user } = setup()
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    onOpenChange.mockClear()
    await user.click(screen.getByRole('button', { name: '취소' }))
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('고친_뒤_Esc면_버릴지_묻고_계속_편집하면_글이_남는다', async () => {
    const { onOpenChange, user } = setup()
    typeMarkdown('고친 글')
    fireEvent.keyDown(box(), { key: 'Escape' })
    const confirm = await screen.findByRole('alertdialog', { name: '저장하지 않은 변경을 버릴까요?' })
    expect(onOpenChange).not.toHaveBeenCalled()
    await user.click(within(confirm).getByRole('button', { name: '계속 편집' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(box().textContent).toBe('고친 글')
  })

  it('한글_조합_중_Esc는_닫지도_묻지도_않는다', () => {
    const { onOpenChange } = setup()
    typeMarkdown('고친 글')
    fireEvent.keyDown(box(), { key: 'Escape', isComposing: true })
    fireEvent.keyDown(box(), { key: 'Escape', keyCode: 229 })
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('고친_뒤_취소하면_버릴지_묻고_버리기로_onApply_없이_닫힌다', async () => {
    const { onApply, onOpenChange, user } = setup()
    typeMarkdown('고친 글')
    await user.click(screen.getByRole('button', { name: '취소' }))
    const confirm = await screen.findByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: '버리기' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onApply).not.toHaveBeenCalled()
  })

  it('바깥을_눌러도_닫히지_않는다', () => {
    const { onOpenChange } = setup()
    fireEvent.pointerDown(document.body)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('notice가_있으면_보인다', () => {
    setup({ readOnly: true, notice: '이 노드가 사라져 저장할 수 없습니다' })
    expect(screen.getByRole('status')).toHaveTextContent('이 노드가 사라져 저장할 수 없습니다')
  })

  it('열린_뒤_text가_바뀌고_고친_글을_저장하면_충돌을_알리고_그래도_저장할_수_있다', async () => {
    const { onApply, onOpenChange, user, rerender } = setup()
    typeMarkdown('내가 고친 글')
    rerender('AI 가 바꾼 글')
    await user.click(screen.getByRole('button', { name: '저장' }))
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('창을 연 뒤 다른 곳에서 이 지시가 바뀌었습니다.')
    expect(onApply).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    await user.click(within(alert).getByRole('button', { name: '그래도 저장' }))
    expect(onApply).toHaveBeenCalledWith('내가 고친 글')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('충돌_알림에서_새_글_불러오기를_누르면_편집칸이_새_글로_바뀐다', async () => {
    const { onApply, user, rerender } = setup()
    typeMarkdown('내가 고친 글')
    rerender('AI 가 바꾼 글')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: '새 글 불러오기' }))
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(box().textContent).toBe('AI 가 바꾼 글'))
    // 새 글이 기준이 되었으니 그대로 저장하면 바뀐 것이 없다
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(onApply).not.toHaveBeenCalled()
  })

  it('알림_뒤_text가_또_바뀌면_그래도_저장은_적용하지_않고_다시_알린다', async () => {
    const { onApply, user, rerender } = setup()
    typeMarkdown('내가 고친 글')
    rerender('AI 가 바꾼 글')
    await user.click(screen.getByRole('button', { name: '저장' }))
    rerender('AI 가 또 바꾼 글')
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: '그래도 저장' }))
    expect(onApply).not.toHaveBeenCalled()
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: '그래도 저장' }))
    expect(onApply).toHaveBeenCalledWith('내가 고친 글')
  })

  it('열린_뒤_text가_바뀌었어도_안_고쳤으면_저장은_닫기만_한다', async () => {
    const { onApply, onOpenChange, user, rerender } = setup()
    rerender('AI 가 바꾼 글')
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onApply).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('AI_옆_패널을_열어_창이_다시_마운트돼도_고친_글이_남는다', async () => {
    const { onApply, user, rerender } = setup()
    typeMarkdown('고친 글')
    assistant.value = { mode: 'side', close: () => {} }
    rerender()
    // non-modal 로 바뀌면 Radix 가 Content 를 다시 마운트한다 — 새 편집칸도 고친 글로 시작한다
    await waitFor(() => expect(box().textContent).toBe('고친 글'))
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(onApply).toHaveBeenCalledWith('고친 글')
  })

  it('열린_뒤_읽기_전용이_되면_편집칸이_잠기고_닫기만_남는다', () => {
    const { rerender } = setup()
    typeMarkdown('고친 글')
    rerender(undefined, true)
    expect(box('document')).toHaveAttribute('contenteditable', 'false')
    expect(box('document').textContent).toBe('고친 글')
    expect(screen.getByRole('button', { name: '닫기' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull()
  })

  // 꺾쇠 태그·주석이 든 지시(WP-2177 리뷰) — 안 고치면 저장이 변경이 아니고, 한 글자 고쳐 저장해도 태그가 지워지거나 &lt; 로 바뀌지 않는다.
  it('꺾쇠_태그가_든_지시를_안_고치고_저장하면_onApply_없이_닫힌다', async () => {
    const { onApply, onOpenChange, user } = setup({ text: TAG_TEXT })
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(onApply).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('꺾쇠_태그가_든_지시를_한_글자_고쳐_저장해도_태그·주석·자리_표시가_남는다', async () => {
    const { onApply, user } = setup({ text: TAG_TEXT })
    act(() => {
      box().editor.chain().focus('end').insertContent('!').run()
    })
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(onApply).toHaveBeenCalledWith(`${TAG_TEXT}!`)
  })

  it('읽기_전용에서_고친_글을_두고_닫으면_저장이_아니라_복사_안내로_묻는다', async () => {
    const { rerender, onOpenChange, user } = setup()
    typeMarkdown('고친 글')
    rerender(undefined, true)
    await user.click(screen.getByRole('button', { name: '닫기' }))
    const confirm = await screen.findByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })
    // 저장 단추가 없는 창이라 「저장하지 않은 변경」 대신 원문을 복사해 두라고 안내한다
    expect(confirm.textContent).toContain('마크다운 원문')
    expect(confirm.textContent).not.toContain('저장하지 않은')
    await user.click(within(confirm).getByRole('button', { name: '버리기' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // 잠길 때의 키보드 초점(WP-3331) — 초점을 갖던 단추가 사라지거나 꺼지면 본문으로, 남아 있는 자리의 초점은 그대로.
  it.each(['굵게', '저장'])('서식_단추나_저장에_초점이_있는_채_잠기면_초점이_본문으로_간다(%s)', (name) => {
    const { rerender } = setup()
    const button = screen.getByRole('button', { name })
    act(() => button.focus())
    expect(button).toHaveFocus()
    rerender(undefined, true)
    expect(box('document')).toHaveFocus()
  })

  it('그래도_저장에_초점이_있는_채_잠기면_초점이_본문으로_간다', async () => {
    const { user, rerender } = setup()
    typeMarkdown('내가 고친 글')
    rerender('AI 가 바꾼 글')
    await user.click(screen.getByRole('button', { name: '저장' }))
    act(() => screen.getByRole('button', { name: '그래도 저장' }).focus())
    rerender(undefined, true)
    expect(box('document')).toHaveFocus()
  })

  it('취소에_초점이_있는_채_잠기면_같은_자리의_닫기에_남는다', () => {
    const { rerender } = setup()
    const cancel = screen.getByRole('button', { name: '취소' })
    act(() => cancel.focus())
    rerender(undefined, true)
    const close = screen.getByRole('button', { name: '닫기' })
    expect(close).toBe(cancel)
    expect(close).toHaveFocus()
  })

  it('버릴지_묻는_사이_잠겨도_계속_편집하면_닫기로_돌아온다', async () => {
    const { user, rerender } = setup()
    typeMarkdown('고친 글')
    await user.click(screen.getByRole('button', { name: '취소' }))
    const confirm = await screen.findByRole('alertdialog')
    rerender(undefined, true)
    await user.click(within(confirm).getByRole('button', { name: '계속 편집' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '닫기' })).toHaveFocus())
  })

  it('저장에서_Esc로_띄운_버릴지_묻기가_열린_사이_잠기면_계속_편집은_본문으로_간다', async () => {
    const { user, rerender } = setup()
    typeMarkdown('고친 글')
    const save = screen.getByRole('button', { name: '저장' })
    act(() => save.focus())
    fireEvent.keyDown(save, { key: 'Escape' })
    const confirm = await screen.findByRole('alertdialog')
    rerender(undefined, true)
    await user.click(within(confirm).getByRole('button', { name: '계속 편집' }))
    await waitFor(() => expect(box('document')).toHaveFocus())
  })

  it('본문_밖의_남아_있는_자리에_초점이_있으면_옮기지_않는다(마크다운 원문)', () => {
    const { rerender } = setup()
    const source = screen.getByRole('button', { name: '마크다운 원문' })
    act(() => source.focus())
    rerender(undefined, true)
    expect(source).toHaveFocus()
  })

  it('본문_밖의_남아_있는_자리에_초점이_있으면_옮기지_않는다(창 밖)', () => {
    assistant.value = { mode: 'side', close: vi.fn() }
    const { rerender } = setup()
    const outside = document.body.appendChild(document.createElement('button'))
    // 잠기며 사라질 「저장」을 거쳐 창 밖으로 나간다 — 창이 기억한 요소가 사라져도 밖의 초점은 빼앗지 않아야 한다
    act(() => screen.getByRole('button', { name: '저장' }).focus())
    act(() => outside.focus())
    rerender(undefined, true)
    expect(outside).toHaveFocus()
    outside.remove()
  })

  it('읽기_전용으로_열면_본문에_초점을_주지_않는다', () => {
    setup({ readOnly: true })
    expect(box('document')).not.toHaveFocus()
  })
})
