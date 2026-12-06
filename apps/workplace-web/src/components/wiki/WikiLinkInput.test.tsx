// WikiLinkInput 컴포넌트 테스트(WP-2429) — 링크 주소 입력 폼의 오류 표시·제출 버튼 라벨·Esc 닫기.
// 에디터·선택은 필요 없다: 폼은 ui.input(열린 대상)·applyInput(적용 성공 여부)·closeInput 만 읽으므로 최소 ui 를 만들어 넘긴다.
// (E2E wiki-link-ui 에서 옮김 — 실제 선택·문서 저장은 그쪽이, 폼의 입력→표시 규칙은 여기서 지킨다.)
// 같은 파일에 터치 편집의 링크 시트 「링크 해제」(mobile/wiki-link-ui 에서 옮김)도 둔다 — 글자는 남기고 링크만 풀고, 파괴적 작업이라 destructive 색을 쓴다.
// 시트 렌더(색·콜백)와 시트 → 에디터 명령(useWikiLinkUi.unlinkFromSheet)을 진짜 에디터로 잇는다. 실제 탭·새 탭은 E2E 에 남는다.
import { wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { act, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { useWikiLinkUi, type WikiLinkUi } from './useWikiLinkUi'
import { WikiLinkActionSheet } from './WikiLinkActionSheet'
import { WikiLinkInput } from './WikiLinkInput'

/** 열린 입력 대상(initialHref 가 비면 새로 넣기, 있으면 고치기)만 채운 최소 ui. */
function makeUi(initialHref: string, applyInput: (raw: string) => boolean = () => true) {
  const closeInput = vi.fn()
  const ui = {
    input: { initialHref, seq: 1, mode: initialHref ? 'link' : 'insert' },
    applyInput,
    closeInput,
    inputRect: () => new DOMRect(100, 100, 40, 20),
  } as unknown as WikiLinkUi
  return { ui, closeInput }
}

describe('WikiLinkInput', () => {
  it('넣을 수 없는 주소를 제출하면 오류와 aria-invalid 를 보이고, 고쳐 치면 오류가 사라진다', async () => {
    // 위험 주소 판정은 applyInput(normalizeLinkInput) 몫 — 여기서는 false 를 돌려주는 것으로 대신한다.
    const apply = vi.fn(() => false)
    const { ui } = makeUi('', apply)
    const { user } = renderScreen(<WikiLinkInput ui={ui} touch={false} />)
    const input = await screen.findByTestId('wiki-link-input')
    expect(input).not.toHaveAttribute('aria-invalid')

    await user.type(input, 'javascript:alert(1){Enter}')
    expect(apply).toHaveBeenCalledWith('javascript:alert(1)')
    expect(screen.getByTestId('wiki-link-input-error')).toHaveTextContent('올바른 링크 주소를 입력하세요')
    expect(input).toHaveAttribute('aria-invalid', 'true')

    await user.type(input, 'x')
    expect(screen.queryByTestId('wiki-link-input-error')).not.toBeInTheDocument()
    expect(input).not.toHaveAttribute('aria-invalid')
  })

  it('적용에 성공하면 오류를 보이지 않는다', async () => {
    const apply = vi.fn(() => true)
    const { ui } = makeUi('', apply)
    const { user } = renderScreen(<WikiLinkInput ui={ui} touch={false} />)
    await user.type(await screen.findByTestId('wiki-link-input'), 'example.com{Enter}')
    expect(apply).toHaveBeenCalledWith('example.com')
    expect(screen.queryByTestId('wiki-link-input-error')).not.toBeInTheDocument()
  })

  it('Esc 는 본문 포커스를 되돌리며(closeInput(true)) 입력을 닫는다', async () => {
    const { ui, closeInput } = makeUi('')
    const { user } = renderScreen(<WikiLinkInput ui={ui} touch={false} />)
    await user.type(await screen.findByTestId('wiki-link-input'), '{Escape}')
    expect(closeInput).toHaveBeenCalledWith(true)
  })

  it('제출 버튼은 기존 링크 고치기면 "고치기", 새로 넣기면 "넣기"이고 고치기엔 지금 주소가 채워진다', async () => {
    const edit = renderScreen(<WikiLinkInput ui={makeUi('https://example.com/spec').ui} touch={false} />)
    expect(await screen.findByTestId('wiki-link-apply')).toHaveTextContent('고치기')
    expect(screen.getByTestId('wiki-link-input')).toHaveValue('https://example.com/spec')
    edit.unmount()

    renderScreen(<WikiLinkInput ui={makeUi('').ui} touch={false} />)
    expect(await screen.findByTestId('wiki-link-apply')).toHaveTextContent('넣기')
    expect(screen.getByTestId('wiki-link-input')).toHaveValue('')
  })
})

const URL_ = 'https://example.com/doc'

describe('링크 시트 — 링크 해제', () => {
  it('「링크 해제」는 destructive 글자색이고, 누르면 시트를 닫은 뒤 onUnlink 를 부른다', async () => {
    const calls: string[] = []
    render(<WikiLinkActionSheet open href={URL_} canModify onClose={() => calls.push('close')} onEdit={() => calls.push('edit')} onUnlink={() => calls.push('unlink')} />)
    const unlink = await screen.findByTestId('wiki-link-sheet-unlink')
    expect(unlink).toHaveClass('text-destructive')
    await userEvent.click(unlink)
    expect(calls).toEqual(['close', 'unlink'])
  })

  it('보기 전용(canModify=false)이면 해제 단추가 없다', async () => {
    render(<WikiLinkActionSheet open href={URL_} canModify={false} onClose={vi.fn()} onEdit={vi.fn()} onUnlink={vi.fn()} />)
    await screen.findByTestId('wiki-link-sheet')
    expect(screen.queryByTestId('wiki-link-sheet-unlink')).not.toBeInTheDocument()
  })
})

describe('시트의 링크 해제 → 에디터', () => {
  let editor: Editor | null = null
  afterEach(() => {
    editor?.destroy()
    editor = null
    document.body.innerHTML = ''
  })

  it('눌러 연 시트에서 해제하면 글자는 남고 그 링크만 풀린다', () => {
    const el = document.createElement('div')
    document.body.append(el)
    editor = new Editor({
      element: el,
      extensions: wikiSchemaExtensions(),
      content: `<p>앞 <a href="${URL_}">설계 문서</a> 뒤 <a href="https://other.test">남는 링크</a></p>`,
    })
    const ref = { current: editor }
    const { result } = renderHook(() => useWikiLinkUi(ref))
    act(() => result.current.openSheetFromAnchor(el.querySelector(`a[href="${URL_}"]`)!))
    expect(result.current.sheet?.href).toBe(URL_)

    act(() => result.current.unlinkFromSheet())

    expect(result.current.sheet).toBeNull()
    expect(editor.getText()).toBe('앞 설계 문서 뒤 남는 링크')
    const hrefs = [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(hrefs).toEqual(['https://other.test'])
  })
})
