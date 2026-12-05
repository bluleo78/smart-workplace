// WikiLinkInput 컴포넌트 테스트(WP-2429) — 링크 주소 입력 폼의 오류 표시·제출 버튼 라벨·Esc 닫기.
// 에디터·선택은 필요 없다: 폼은 ui.input(열린 대상)·applyInput(적용 성공 여부)·closeInput 만 읽으므로 최소 ui 를 만들어 넘긴다.
// (E2E wiki-link-ui 에서 옮김 — 실제 선택·문서 저장은 그쪽이, 폼의 입력→표시 규칙은 여기서 지킨다.)
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import type { WikiLinkUi } from './useWikiLinkUi'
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
