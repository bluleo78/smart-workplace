// InstructionRichEditor(WP-2177) — 노드 지시 서식 편집칸: 초기 마크다운이 서식으로 그려지고, 도구 줄·단축키·읽기 전용·원문 보기가 동작한다.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Editor } from '@tiptap/core'
import { describe, expect, it, vi } from 'vitest'

import { InstructionRichEditor } from './InstructionRichEditor'

const TEXT = '## 목표\n\n본문 문단'

/** 편집기를 띄우고 편집칸(읽기 전용이면 role=document, 아니면 textbox)을 돌려준다. */
async function setup(over: Partial<{ value: string; readOnly: boolean; onSubmitShortcut: () => void; onEscape: () => void }> = {}) {
  const onChange = vi.fn()
  render(
    <InstructionRichEditor
      value={over.value ?? TEXT}
      onChange={onChange}
      readOnly={over.readOnly ?? false}
      onSubmitShortcut={over.onSubmitShortcut}
      onEscape={over.onEscape}
      ariaLabel="지시"
      sourceTitle="분석 지시"
    />,
  )
  const box = await screen.findByRole(over.readOnly ? 'document' : 'textbox', { name: '지시' })
  return { onChange, box, user: userEvent.setup() }
}

/** 고칠 수 있게 연 뒤 연 채로 잠그고 푸는 테스트용 — 같은 편집기를 다시 그리며 readOnly 만 바꾼다. */
async function setupToggle(value: string) {
  const onChange = vi.fn()
  const ui = (readOnly: boolean) => <InstructionRichEditor value={value} onChange={onChange} readOnly={readOnly} ariaLabel="지시" sourceTitle="t" />
  const { rerender } = render(ui(false))
  const box = (await screen.findByRole('textbox', { name: '지시' })) as HTMLElement & { editor: Editor }
  return { box, onChange, setReadOnly: (readOnly: boolean) => rerender(ui(readOnly)) }
}

/** 편집칸 전체를 고른다 — Ctrl+A(jsdom 은 mac 이 아니라 Mod=Ctrl). */
function selectAll(box: HTMLElement) {
  fireEvent.keyDown(box, { key: 'a', ctrlKey: true })
}

describe('InstructionRichEditor', () => {
  it('열면_편집칸이_있고_초기_마크다운이_서식으로_그려진다', async () => {
    const { box } = await setup()
    expect(box).toHaveAttribute('contenteditable', 'true')
    expect(within(box).getByRole('heading', { level: 2, name: '목표' })).toBeInTheDocument()
    expect(within(box).getByText('본문 문단').tagName).toBe('P')
  })

  it('도구_줄은_좁은_폭에서_가로로_잘리지_않게_줄바꿈한다', async () => {
    await setup()
    // 모바일 폭에서 코드·링크·마크다운 원문 단추가 가려지던 결함(WP-2177) — 스크롤이 아니라 줄바꿈으로 모두 보이게
    const bar = screen.getByRole('toolbar', { name: '서식' })
    expect(bar.className).toContain('flex-wrap')
    expect(bar.className).not.toContain('overflow-x-auto')
  })

  it('도구_단추는_정해진_순서로_aria-label과_단축키_title을_가진다', async () => {
    await setup()
    const bar = screen.getByRole('toolbar', { name: '서식' })
    const labels = within(bar)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'))
    expect(labels).toEqual(['굵게', '기울임', '제목', '글머리 목록', '번호 목록', '표', '코드 블록', '링크', '마크다운 원문'])
    // 단축키가 있는 단추는 title 에 단축키를 함께 보인다(노트 서식 막대와 같은 표기).
    expect(within(bar).getByRole('button', { name: '굵게' }).getAttribute('title')).toMatch(/^굵게 \((⌘|Ctrl\+)B\)$/)
    expect(within(bar).getByRole('button', { name: '기울임' }).getAttribute('title')).toMatch(/^기울임 \((⌘|Ctrl\+)I\)$/)
    expect(within(bar).getByRole('button', { name: '제목' }).getAttribute('title')).toMatch(/^제목 \(.+3\)$/)
    expect(within(bar).getByRole('button', { name: '표' })).toHaveAttribute('title', '표')
    // 글자 단추가 아니라 아이콘 단추다(마크다운 원문만 글자를 함께 보인다).
    for (const name of ['굵게', '기울임', '제목', '글머리 목록', '번호 목록', '표', '코드 블록', '링크']) {
      const b = within(bar).getByRole('button', { name })
      expect(b.textContent).toBe('')
      expect(b.querySelector('svg')).not.toBeNull()
    }
  })

  it('굵게_단추를_누르면_굵게_마크다운으로_onChange가_불린다', async () => {
    const { box, onChange, user } = await setup({ value: '안녕' })
    selectAll(box)
    await user.click(screen.getByRole('button', { name: '굵게' }))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('**안녕**'))
  })

  it('제목·표·글머리_단추가_마크다운을_만든다', async () => {
    const { box, onChange, user } = await setup({ value: '안녕' })
    selectAll(box)
    await user.click(screen.getByRole('button', { name: '제목' }))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('### 안녕'))
    await user.click(screen.getByRole('button', { name: '글머리 목록' }))
    await waitFor(() => expect(onChange.mock.lastCall?.[0]).toMatch(/^- /))
    await user.click(screen.getByRole('button', { name: '표' }))
    // 3×3, 머리행 포함 — 머리 구분줄과 행 3개(머리 1 + 본문 2).
    await waitFor(() => expect(onChange.mock.lastCall?.[0]).toContain('| --- | --- | --- |'))
    expect(within(box).getAllByRole('row')).toHaveLength(3)
    expect(within(box).getAllByRole('columnheader')).toHaveLength(3)
  })

  it('읽기_전용이면_편집할_수_없고_서식_단추가_비활성이다', async () => {
    const { box } = await setup({ readOnly: true })
    expect(box).toHaveAttribute('contenteditable', 'false')
    const bar = screen.getByRole('toolbar', { name: '서식' })
    for (const name of ['굵게', '기울임', '제목', '글머리 목록', '번호 목록', '표', '코드 블록', '링크']) {
      expect(within(bar).getByRole('button', { name })).toBeDisabled()
    }
    // 원문 보기는 읽기만 하므로 읽기 전용에서도 쓸 수 있다.
    expect(within(bar).getByRole('button', { name: '마크다운 원문' })).toBeEnabled()
  })

  // tiptap 은 편집할 수 있을 때만 tabindex 를 달아, 잠긴 본문이 Tab 으로 닿지 않고 키보드로 스크롤되지 않던 결함(WP-3297).
  it('읽기_전용이어도_본문이_Tab_순서에_들어간다', async () => {
    const { box, user } = await setup({ readOnly: true })
    expect(box).toHaveAttribute('tabindex', '0')
    screen.getByRole('button', { name: '마크다운 원문' }).focus()
    await user.tab()
    expect(box).toHaveFocus()
  })

  // 잠길 때 tabindex 가 한순간이라도 빠지면 브라우저가 본문의 초점을 거둔다(WP-3297).
  it('잠기고_풀리는_동안_tabindex가_한_번도_빠지지_않는다', async () => {
    const { box, setReadOnly } = await setupToggle('처음')
    expect(box).toHaveAttribute('tabindex', '0')
    const set = vi.spyOn(box, 'setAttribute')
    const remove = vi.spyOn(box, 'removeAttribute')
    for (const readOnly of [true, false]) {
      setReadOnly(readOnly)
      await waitFor(() => expect(box).toHaveAttribute('contenteditable', String(!readOnly)))
      expect(box).toHaveAttribute('tabindex', '0')
    }
    expect(remove).not.toHaveBeenCalledWith('tabindex')
    for (const [name, v] of set.mock.calls) if (name === 'tabindex') expect(v).toBe('0')
  })

  // 다 지운 채 잠길 때 본문을 숨기면 초점이 창 밖(body)으로 떨어진다(WP-3297).
  it('글을_다_지운_채_잠겨도_본문이_숨지_않는다', async () => {
    const { box, setReadOnly } = await setupToggle('')
    setReadOnly(true)
    expect(screen.getByTestId('instruction-empty')).toBeInTheDocument()
    expect(box.closest('.wiki-editor')).not.toHaveClass('hidden')
  })

  it('읽기_전용으로_열면_문서로_알리고_입력란이_아니다', async () => {
    const { box } = await setup({ readOnly: true })
    expect(box).toHaveAttribute('role', 'document')
    expect(box).not.toHaveAttribute('aria-multiline')
    expect(screen.queryByRole('textbox', { name: '지시' })).toBeNull()
  })

  it('연_채_읽기_전용이_바뀌면_역할도_따라_바뀌고_고친_글은_남는다', async () => {
    const ui = (readOnly: boolean) => <InstructionRichEditor value="처음" onChange={vi.fn()} readOnly={readOnly} ariaLabel="지시" sourceTitle="t" />
    const { rerender } = render(ui(false))
    const box = (await screen.findByRole('textbox', { name: '지시' })) as HTMLElement & { editor: Editor }
    act(() => {
      box.editor.chain().focus('end').insertContent('!').run()
    })
    rerender(ui(true))
    const doc = await screen.findByRole('document', { name: '지시' })
    expect(doc).toBe(box)
    expect(doc).not.toHaveAttribute('aria-multiline')
    expect(doc).toHaveTextContent('처음!')
    rerender(ui(false))
    expect(await screen.findByRole('textbox', { name: '지시' })).toBe(box)
    expect(box).toHaveAttribute('aria-multiline', 'true')
    expect(box).toHaveTextContent('처음!')
  })

  it('마크다운_원문_단추가_지금_글의_원문_대화상자를_연다', async () => {
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: '마크다운 원문' }))
    const dialog = await screen.findByTestId('wiki-source-dialog')
    expect(within(dialog).getByTestId('wiki-source-pre').textContent).toBe('## 목표\n\n본문 문단')
  })

  it('Ctrl+Enter가_onSubmitShortcut을_부르고_한글_조합_중엔_부르지_않는다', async () => {
    const onSubmitShortcut = vi.fn()
    const { box } = await setup({ onSubmitShortcut })
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true, isComposing: true })
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true, keyCode: 229 })
    expect(onSubmitShortcut).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    expect(onSubmitShortcut).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    expect(onSubmitShortcut).toHaveBeenCalledTimes(2)
  })

  it('Esc가_onEscape를_부르고_조합_중엔_부르지_않는다', async () => {
    const onEscape = vi.fn()
    const { box } = await setup({ onEscape })
    fireEvent.keyDown(box, { key: 'Escape', isComposing: true })
    expect(onEscape).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalledTimes(1)
  })

  // 지시는 AI 가 원문 그대로 읽는다 — 코드 밖 꺾쇠 태그·HTML 주석·꺾쇠 자리 표시·문단 안 줄바꿈이 글자로 보이고, 한 글자만 고쳐도 그대로 남는다(WP-2177 리뷰).
  it('꺾쇠_태그·주석·자리_표시·줄바꿈이_글자로_보이고_한_글자_고쳐도_남는다', async () => {
    const value = 'Reply with <answer> tags\n\n<instructions>x</instructions>\n\n<!-- note -->\n\n<노드 이름> 을 쓴다\n\n첫 줄\n둘째 줄'
    const { box, onChange } = await setup({ value })
    for (const s of ['<answer>', '<instructions>x</instructions>', '<!-- note -->', '<노드 이름>']) expect(box.textContent).toContain(s)
    const editor = (box as HTMLElement & { editor: Editor }).editor
    act(() => {
      editor.chain().focus('end').insertContent('!').run()
    })
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`${value}!`))
  })

  it('링크_주소_입력을_연_채_읽기_전용이_되면_팝오버가_닫힌다', async () => {
    const ui = (readOnly: boolean) => <InstructionRichEditor value="안녕" onChange={vi.fn()} readOnly={readOnly} ariaLabel="지시" sourceTitle="t" />
    const { rerender } = render(ui(false))
    await screen.findByRole('textbox', { name: '지시' })
    await userEvent.setup().click(screen.getByRole('button', { name: '링크' }))
    expect(await screen.findByTestId('instruction-format-link-popover')).toBeInTheDocument()
    rerender(ui(true))
    await waitFor(() => expect(screen.queryByTestId('instruction-format-link-popover')).toBeNull())
    expect(screen.getByRole('button', { name: '링크' })).toBeDisabled()
    // 다시 쓸 수 있게 돼도 저절로 다시 열리지 않는다
    rerender(ui(false))
    expect(screen.queryByTestId('instruction-format-link-popover')).toBeNull()
  })

  // 입력기가 확정하며 글자를 바꿔 쓰면(하→한) 그 DOM 변경은 잠긴 뒤에 읽혀 버려졌다(WP-3331).
  it('조합하던_글자가_확정되며_바뀌어도_잠글_때_문서에_들어간다', async () => {
    const { box, onChange, setReadOnly } = await setupToggle('가나')
    box.focus()
    fireEvent.compositionStart(box)
    // 입력기가 확정하는 순서 — 초점을 떼는 순간 글자를 바꿔 쓰고 compositionend 를 보낸다.
    box.addEventListener(
      'blur',
      () => {
        ;(box.querySelector('p')!.firstChild as Text).appendData('다')
        fireEvent.compositionEnd(box)
      },
      { once: true },
    )
    setReadOnly(true)
    await waitFor(() => expect(box).toHaveAttribute('contenteditable', 'false'))
    expect(box.editor.getText()).toBe('가나다')
    expect(onChange).toHaveBeenLastCalledWith('가나다')
  })

  // 잠긴 편집기에서는 tiptap 의 focus 명령이 동작하지 않아 초점이 body 로 떨어졌다(WP-3331).
  it('링크_주소_입력_중에_잠기면_초점이_본문으로_간다', async () => {
    const { setReadOnly } = await setupToggle('안녕')
    await userEvent.setup().click(screen.getByRole('button', { name: '링크' }))
    expect(await screen.findByTestId('instruction-format-link-popover')).toBeInTheDocument()
    setReadOnly(true)
    await waitFor(() => expect(screen.getByRole('document', { name: '지시' })).toHaveFocus())
  })

  // 읽기 전용 전환은 글을 바꾸지 않는다 — update 이벤트로 onChange 가 불려 부모 초안을 덮지 않게 한다(WP-2177 리뷰).
  it('읽기_전용_전환은_onChange를_부르지_않는다', async () => {
    const onChange = vi.fn()
    const ui = (readOnly: boolean) => <InstructionRichEditor value="처음" onChange={onChange} readOnly={readOnly} ariaLabel="지시" sourceTitle="t" />
    const { rerender } = render(ui(false))
    const box = await screen.findByRole('textbox', { name: '지시' })
    rerender(ui(true))
    await waitFor(() => expect(box).toHaveAttribute('contenteditable', 'false'))
    rerender(ui(false))
    await waitFor(() => expect(box).toHaveAttribute('contenteditable', 'true'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('value가_바뀌어도_마운트_뒤엔_다시_쓰지_않는다', async () => {
    const onChange = vi.fn()
    const { rerender } = render(<InstructionRichEditor value="처음" onChange={onChange} readOnly={false} ariaLabel="지시" sourceTitle="t" />)
    const box = await screen.findByRole('textbox', { name: '지시' })
    rerender(<InstructionRichEditor value="바뀐 글" onChange={onChange} readOnly={false} ariaLabel="지시" sourceTitle="t" />)
    expect(box.textContent).toBe('처음')
    expect(onChange).not.toHaveBeenCalled()
  })

  // 리뷰 재반려(WP-2177) — 편집기 안 복사(html 에 data-pm-slice)는 기본 처리로, 바깥 서식 HTML 은 글자로만 붙인다.
  const pasteInto = (box: HTMLElement, html: string) =>
    fireEvent.paste(box, {
      clipboardData: { types: ['text/plain', 'text/html'], getData: (t: string) => (t === 'text/html' ? html : t === 'text/plain' ? '평문' : '') },
    })

  // 복사 이벤트 — ProseMirror 가 쓴 html 이 이미 담긴 클립보드를 흉내 낸다(빈 선택이라 ProseMirror 는 건드리지 않고, 표지 덧붙임만 본다).
  const copyFrom = (box: HTMLElement, html: string) => {
    let stored = html
    fireEvent.copy(box, {
      clipboardData: { getData: (t: string) => (t === 'text/html' ? stored : ''), setData: (_t: string, v: string) => { stored = v } },
    })
    return stored
  }

  it('편집기 안에서 복사한 html 에는 출처 표지가 붙고, 붙여넣으면 기본 처리로 구조를 유지한다', async () => {
    const { box } = await setup()
    const marked = copyFrom(box, '<p data-pm-slice="1 1 []">가나다</p>')
    expect(marked).toContain('data-wp-instruction-clip')
    pasteInto(box, marked)
    expect(box.textContent).toContain('가나다')
    expect(box.textContent).not.toContain('평문')
  })

  it('실제 선택을 잘라내도(ProseMirror 가 선택을 지워 target 이 떨어져도) 표지가 붙는다', async () => {
    const { box } = await setup({ value: '# 제목\n\n본문' })
    // 전체 선택(Ctrl+A)으로 ProseMirror 상태에 실제 선택을 만든 뒤 잘라내, ProseMirror 가 클립보드를 직접 쓰게 한다.
    box.focus()
    fireEvent.keyDown(box, { key: 'a', ctrlKey: true })
    const h = box.querySelector('h1')!
    const data: Record<string, string> = {}
    fireEvent.cut(h, {
      clipboardData: {
        getData: (t: string) => data[t] ?? '',
        setData: (t: string, v: string) => { data[t] = v },
        clearData: () => { for (const k of Object.keys(data)) delete data[k] },
        types: [],
      },
    })
    expect(h.isConnected).toBe(false)
    expect(data['text/html'] ?? '').toContain('data-wp-instruction-clip')
  })

  it('편집기를 닫았다 새로 띄운 창(다른 노드 지시)에 붙여도 표지로 구조를 유지한다', async () => {
    const first = await setup()
    const marked = copyFrom(first.box, '<p data-pm-slice="1 1 []">노드A표</p>')
    cleanup()
    const second = await setup()
    pasteInto(second.box, marked)
    expect(second.box.textContent).toContain('노드A표')
    expect(second.box.textContent).not.toContain('평문')
  })

  it('바깥 서식 html 은 글자로만 붙인다(기본 처리를 막는다)', async () => {
    const { box } = await setup()
    pasteInto(box, '<span style="color:red">x</span>')
    expect(box.textContent).toContain('평문')
  })

  it('노트 등 다른 편집기에서 복사한(data-pm-slice 가 붙은) html 은 표지가 없어 글자로만 붙인다', async () => {
    const { box } = await setup()
    pasteInto(box, '<p data-pm-slice="1 1 []" style="text-align:center"><span style="color:red">노트</span></p>')
    expect(box.textContent).toContain('평문')
    expect(box.textContent).not.toContain('노트')
  })

  it('읽기 전용인데 지시가 비어 있으면 빈 상태 글을 보이고 본문 설명으로 잇는다', async () => {
    const { box } = await setup({ value: '', readOnly: true })
    expect(screen.getByTestId('instruction-empty')).toBeTruthy()
    expect(box).toHaveAccessibleDescription('지시 없음')
  })

  it('고칠 수 있을 때는 비어 있어도 빈 상태 글이 없고 본문 설명도 없다', async () => {
    const { box } = await setup({ value: '' })
    expect(screen.queryByTestId('instruction-empty')).toBeNull()
    expect(box).not.toHaveAttribute('aria-describedby')
  })

  it('읽기 전용이어도 지시가 있으면 본문 설명이 없다', async () => {
    const { box } = await setup({ readOnly: true })
    expect(box).not.toHaveAttribute('aria-describedby')
  })

  it('연 채 잠겼다 풀리면 빈 지시의 본문 설명도 붙었다 떨어진다', async () => {
    const { box, setReadOnly } = await setupToggle('')
    setReadOnly(true)
    await waitFor(() => expect(box).toHaveAccessibleDescription('지시 없음'))
    setReadOnly(false)
    await waitFor(() => expect(box).not.toHaveAttribute('aria-describedby'))
  })

  it('value·onChange가_바뀌는_리렌더에서는_setOptions를_부르지_않고_ariaLabel이_바뀔_때만_부른다', async () => {
    const setOptionsSpy = vi.spyOn(Editor.prototype, 'setOptions')
    try {
      const { rerender } = render(
        <InstructionRichEditor value="초기" onChange={vi.fn()} readOnly={false} ariaLabel="지시" sourceTitle="지시" />,
      )
      await screen.findByRole('textbox', { name: '지시' })
      setOptionsSpy.mockClear()

      rerender(<InstructionRichEditor value="변경된 값" onChange={vi.fn()} readOnly={false} ariaLabel="지시" sourceTitle="지시" />)
      expect(setOptionsSpy).not.toHaveBeenCalled()

      rerender(<InstructionRichEditor value="변경된 값" onChange={vi.fn()} readOnly={false} ariaLabel="새 지시" sourceTitle="지시" />)
      expect(setOptionsSpy).toHaveBeenCalled()
      expect(await screen.findByRole('textbox', { name: '새 지시' })).toBeInTheDocument()
    } finally {
      setOptionsSpy.mockRestore()
    }
  })
})
