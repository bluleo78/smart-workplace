// useMenuFocusReturn — 메뉴를 닫은 뒤 아무도 초점을 가져가지 않았으면 연 요소로 돌려준다(WP-1778).
import { act, render } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { useMenuFocusReturn } from './useMenuFocusReturn'

/** 훅 결과를 테스트 밖으로 꺼내기 위한 핸들. */
interface Handle {
  onCloseAutoFocus: (e: Event) => void
}

/** 메뉴 흉내 — open 일 때만 input 을 그리고, 훅의 핸들러를 handle 에 노출한다. */
function Harness({
  open,
  showButton = true,
  handleRef,
  origin,
}: {
  open: boolean
  showButton?: boolean
  origin?: HTMLElement | null
  handleRef: { current: Handle | null }
}) {
  const result = useMenuFocusReturn(open, origin)
  // 렌더 중이 아니라 effect 에서 핸들을 내보낸다.
  useEffect(() => {
    handleRef.current = result
  })
  return (
    <div>
      {showButton && <button data-testid="btn">열기</button>}
      <input data-testid="input2" />
      {open && <input data-testid="menu-input" />}
    </div>
  )
}

/** 다음 애니메이션 프레임까지 기다린다. */
async function nextFrame() {
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
}

function q(testid: string) {
  return document.querySelector(`[data-testid="${testid}"]`) as HTMLElement
}

/** 행(row) 안에 ⋯ 단추와 일반 단추가 있는 DOM 을 문서에 붙인다. */
function makeRow() {
  const row = document.createElement('div')
  const inner = document.createElement('button')
  const more = document.createElement('button')
  more.setAttribute('aria-haspopup', 'menu')
  row.append(inner, more)
  document.body.appendChild(row)
  return { row, inner, more }
}

describe('useMenuFocusReturn', () => {
  it('닫힌 뒤 초점이 body 면 연 요소로 돌려준다', async () => {
    const handleRef = { current: null as Handle | null }
    const { rerender } = render(<Harness open={false} handleRef={handleRef} />)
    q('btn').focus()
    rerender(<Harness open handleRef={handleRef} />)
    q('menu-input').focus()
    rerender(<Harness open={false} handleRef={handleRef} />) // input 제거 → 초점 body
    expect(document.activeElement).toBe(document.body)
    const e = new Event('x', { cancelable: true })
    handleRef.current!.onCloseAutoFocus(e)
    expect(e.defaultPrevented).toBe(true)
    await nextFrame()
    expect(document.activeElement).toBe(q('btn'))
  })

  it('다음 프레임에 다른 요소가 초점을 가지면 그대로 둔다', async () => {
    const handleRef = { current: null as Handle | null }
    const { rerender } = render(<Harness open={false} handleRef={handleRef} />)
    q('btn').focus()
    rerender(<Harness open handleRef={handleRef} />)
    rerender(<Harness open={false} handleRef={handleRef} />)
    handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
    q('input2').focus()
    await nextFrame()
    expect(document.activeElement).toBe(q('input2'))
  })

  it('열 때 초점이 body 였으면 아무것도 하지 않는다', async () => {
    const handleRef = { current: null as Handle | null }
    const { rerender } = render(<Harness open={false} handleRef={handleRef} />)
    ;(document.activeElement as HTMLElement | null)?.blur()
    rerender(<Harness open handleRef={handleRef} />)
    rerender(<Harness open={false} handleRef={handleRef} />)
    handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
    await nextFrame()
    expect(document.activeElement).toBe(document.body)
  })

  it('기억한 요소가 문서에서 빠졌으면 돌려주지 않는다', async () => {
    const handleRef = { current: null as Handle | null }
    const { rerender } = render(<Harness open={false} handleRef={handleRef} />)
    q('btn').focus()
    rerender(<Harness open handleRef={handleRef} />)
    rerender(<Harness open showButton={false} handleRef={handleRef} />)
    rerender(<Harness open={false} showButton={false} handleRef={handleRef} />)
    handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
    await nextFrame()
    expect(document.activeElement).toBe(document.body)
  })

  it('열린 동안 다시 렌더돼도 처음 기억한 요소를 유지한다', async () => {
    const handleRef = { current: null as Handle | null }
    const { rerender } = render(<Harness open={false} handleRef={handleRef} />)
    q('btn').focus()
    rerender(<Harness open handleRef={handleRef} />)
    q('menu-input').focus()
    rerender(<Harness open handleRef={handleRef} />) // open 그대로 재렌더
    rerender(<Harness open={false} handleRef={handleRef} />)
    handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
    await nextFrame()
    expect(document.activeElement).toBe(q('btn'))
  })

  it('처음부터 열린 채 마운트돼도 그때의 초점 요소를 기억한다', async () => {
    const handleRef = { current: null as Handle | null }
    const host = document.createElement('button')
    document.body.appendChild(host)
    host.focus()
    const { rerender } = render(<Harness open handleRef={handleRef} />)
    rerender(<Harness open={false} handleRef={handleRef} />)
    ;(document.activeElement as HTMLElement | null)?.blur()
    handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
    await nextFrame()
    expect(document.activeElement).toBe(host)
    host.remove()
  })

  describe('origin(메뉴를 연 요소)이 주어졌을 때', () => {
    it('우클릭처럼 초점이 origin 밖(무관한 입력 칸)이면 행의 ⋯ 단추로 돌려준다', async () => {
      const handleRef = { current: null as Handle | null }
      const { row, more } = makeRow()
      const { rerender } = render(<Harness open={false} handleRef={handleRef} origin={row} />)
      q('input2').focus()
      rerender(<Harness open handleRef={handleRef} origin={row} />)
      rerender(<Harness open={false} handleRef={handleRef} origin={row} />)
      ;(document.activeElement as HTMLElement | null)?.blur()
      handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
      await nextFrame()
      expect(document.activeElement).toBe(more)
      expect(document.activeElement).not.toBe(q('input2'))
      row.remove()
    })

    it('기억한 요소가 origin 안이면 그 요소로 돌려준다', async () => {
      const handleRef = { current: null as Handle | null }
      const { row, inner } = makeRow()
      const { rerender } = render(<Harness open={false} handleRef={handleRef} origin={row} />)
      inner.focus()
      rerender(<Harness open handleRef={handleRef} origin={row} />)
      rerender(<Harness open={false} handleRef={handleRef} origin={row} />)
      ;(document.activeElement as HTMLElement | null)?.blur()
      handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
      await nextFrame()
      expect(document.activeElement).toBe(inner)
      row.remove()
    })

    it('⋯ 단추가 없으면 origin 자체로 돌려준다', async () => {
      const handleRef = { current: null as Handle | null }
      const row = document.createElement('div')
      row.tabIndex = -1
      document.body.appendChild(row)
      const { rerender } = render(<Harness open={false} handleRef={handleRef} origin={row} />)
      q('input2').focus()
      rerender(<Harness open handleRef={handleRef} origin={row} />)
      rerender(<Harness open={false} handleRef={handleRef} origin={row} />)
      ;(document.activeElement as HTMLElement | null)?.blur()
      handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
      await nextFrame()
      expect(document.activeElement).toBe(row)
      row.remove()
    })

    it('닫힐 때 origin 이 사라져도(IssueRowMenu 처럼) 열 때 기억한 origin 의 ⋯ 단추로 돌려준다', async () => {
      const handleRef = { current: null as Handle | null }
      const { row, more } = makeRow()
      const { rerender } = render(<Harness open={false} handleRef={handleRef} />)
      q('input2').focus()
      rerender(<Harness open handleRef={handleRef} origin={row} />)
      // 닫힘 재렌더에서는 호출부 상태가 비어 origin 이 undefined 가 된다.
      rerender(<Harness open={false} handleRef={handleRef} />)
      ;(document.activeElement as HTMLElement | null)?.blur()
      handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
      await nextFrame()
      expect(document.activeElement).toBe(more)
      row.remove()
    })

    it('초점을 못 받는 origin(div, tabIndex 없음)이면 안의 초점 가능한 자식으로 돌려준다', async () => {
      const handleRef = { current: null as Handle | null }
      const row = document.createElement('div')
      const link = document.createElement('a')
      link.href = '#x'
      row.appendChild(link)
      document.body.appendChild(row)
      const { rerender } = render(<Harness open={false} handleRef={handleRef} origin={row} />)
      q('input2').focus()
      rerender(<Harness open handleRef={handleRef} origin={row} />)
      rerender(<Harness open={false} handleRef={handleRef} origin={row} />)
      ;(document.activeElement as HTMLElement | null)?.blur()
      handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
      await nextFrame()
      expect(document.activeElement).toBe(link)
      row.remove()
    })

    it('초점을 받을 곳이 origin 에 전혀 없으면 기억한 요소로 돌려준다', async () => {
      const handleRef = { current: null as Handle | null }
      const row = document.createElement('div')
      document.body.appendChild(row)
      const { rerender } = render(<Harness open={false} handleRef={handleRef} origin={row} />)
      q('input2').focus()
      rerender(<Harness open handleRef={handleRef} origin={row} />)
      rerender(<Harness open={false} handleRef={handleRef} origin={row} />)
      ;(document.activeElement as HTMLElement | null)?.blur()
      handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
      await nextFrame()
      expect(document.activeElement).toBe(q('input2'))
      row.remove()
    })
  })

  describe('origin 이 리마운트되면(WP-2844)', () => {
    /** 키가 붙은 origin(⋯ 단추 포함)을 만든다. */
    function makeKeyed(key: string, testid: string) {
      const origin = document.createElement('div')
      origin.setAttribute('data-menu-origin', key)
      const more = document.createElement('button')
      more.setAttribute('aria-haspopup', 'menu')
      more.setAttribute('data-testid', testid)
      origin.appendChild(more)
      return { origin, more }
    }

    /** 메뉴를 연 뒤(초점은 more 에 둔다) 닫을 준비까지 하고 핸들러를 부른다. 호출 전에 DOM 을 바꾸는 쪽은 테스트다. */
    function openThenClose(handleRef: { current: Handle | null }, origin: HTMLElement, focusEl: HTMLElement, rerender: (ui: React.ReactElement) => void) {
      focusEl.focus()
      rerender(<Harness open handleRef={handleRef} origin={origin} />)
      rerender(<Harness open={false} handleRef={handleRef} />)
    }

    // 테스트가 문서에 붙인 상자 — 단언이 실패해도 다음 테스트의 다시 찾기(문서 전체 조회)에 남지 않게 afterEach 에서 지운다.
    const hosts: HTMLElement[] = []
    afterEach(() => {
      for (const h of hosts.splice(0)) h.remove()
    })

    function scenario(opts: { key: string; originIsMore?: boolean; attachAfterFirstFrame?: boolean; attach?: boolean; focusOtherAfterFirstTry?: boolean; rememberOutside?: boolean }) {
      const handleRef = { current: null as Handle | null }
      const host1 = document.createElement('section')
      const host2 = document.createElement('section')
      document.body.append(host1, host2)
      hosts.push(host1, host2)
      const { origin, more } = makeKeyed(opts.key, 'more-old')
      host1.appendChild(origin)
      const { rerender } = render(<Harness open={false} handleRef={handleRef} />)
      // rememberOutside: 우클릭처럼 열 때 초점이 카드 밖(검색 칸 등)에 있던 경우.
      openThenClose(handleRef, opts.originIsMore ? more : origin, opts.rememberOutside ? q('input2') : more, rerender)
      // 메뉴가 초점을 가져갔다 닫힌 상황을 흉내 낸다 — 카드 밖 칸에 초점이 남아 있지 않게 비운다.
      if (opts.rememberOutside) q('input2').blur()
      // 닫기 직전: 카드가 다른 컬럼으로 리마운트 — 옛 origin 은 끊기고 같은 키의 새 요소가 다른 부모에 붙는다.
      origin.remove()
      const fresh = makeKeyed(opts.key, 'more-new')
      const attachNew = () => host2.appendChild(fresh.origin)
      if (opts.attach !== false && !opts.attachAfterFirstFrame) attachNew()
      handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
      // 첫 프레임(훅의 첫 시도) 뒤에 새 요소가 붙는 상황 — 훅의 rAF 보다 늦게 등록한 rAF 라 그 뒤에 돈다.
      // focusOtherAfterFirstTry 면 같은 시점에 다른 요소가 초점을 가져가, 둘째 시도의 focusLost 재확인을 지키게 한다.
      if (opts.attachAfterFirstFrame) requestAnimationFrame(() => { attachNew(); if (opts.focusOtherAfterFirstTry) q('input2').focus() })
      return { handleRef, host1, host2, attachNew, cleanup: () => { host1.remove(); host2.remove() } }
    }

    it('열 때의 ⋯ 단추와 origin 이 모두 끊겨도 같은 data-menu-origin 의 새 요소 ⋯ 단추로 돌려준다', async () => {
      const s = await scenario({ key: 'P1-3' })
      await nextFrame()
      expect(document.activeElement).toBe(q('more-new'))
      s.cleanup()
    })

    it('열 때 초점이 카드 밖(우클릭)이었어도 카드 밖 요소보다 같은 키의 새 카드 ⋯ 단추로 먼저 돌려준다', async () => {
      scenario({ key: 'P1-3', rememberOutside: true })
      await nextFrame()
      expect(document.activeElement).toBe(q('more-new'))
    })

    it('origin 이 ⋯ 단추 자체여도 closest 로 키를 얻는다', async () => {
      const s = await scenario({ key: 'P1-3', originIsMore: true })
      await nextFrame()
      expect(document.activeElement).toBe(q('more-new'))
      s.cleanup()
    })

    it('첫 프레임에 새 요소가 아직 없으면 다음 프레임에 찾는다', async () => {
      const s = await scenario({ key: 'P1-3', attachAfterFirstFrame: true })
      await nextFrame()
      await nextFrame()
      expect(document.activeElement).toBe(q('more-new'))
      s.cleanup()
    })

    it('같은 키 요소가 없으면 아무것도 하지 않고 재시도도 멈춘다', async () => {
      const s = await scenario({ key: 'P1-3', attach: false })
      await nextFrame()
      await nextFrame()
      await nextFrame() // 재시도(둘째 시도)까지 끝나도록 한 프레임 더 둔다
      expect(document.activeElement).toBe(document.body)
      s.attachNew() // 재시도가 끝난 뒤에 붙으면 찾지 않는다
      await nextFrame()
      expect(document.activeElement).toBe(document.body)
      s.cleanup()
    })

    it('키에 따옴표가 있어도 찾는다', async () => {
      const s = await scenario({ key: 'a"b-1' })
      await nextFrame()
      expect(document.activeElement).toBe(q('more-new'))
      s.cleanup()
    })

    it('다음 프레임에 다른 요소가 초점을 가지면 다시 찾지 않는다', async () => {
      const s = await scenario({ key: 'P1-3', attachAfterFirstFrame: true, focusOtherAfterFirstTry: true })
      await nextFrame()
      await nextFrame()
      await nextFrame() // 둘째 시도까지 끝나도록
      expect(document.activeElement).toBe(q('input2'))
      s.cleanup()
    })
  })
})

describe('메뉴가 연 창이 메뉴의 복귀보다 먼저 닫히면(WP-3475)', () => {
  // 단언이 실패해도 행이 문서에 남지 않게 afterEach 에서 뗀다.
  const rows: HTMLElement[] = []
  afterEach(() => {
    for (const r of rows.splice(0)) r.remove()
  })

  /**
   * 우클릭으로 메뉴(훅 A)를 열고 그 메뉴가 창(훅 B)을 연 뒤 둘 다 닫은 상태를 만든다.
   * A 는 우클릭이 초점을 준 요소(행, onLink 면 행 안의 링크)에 초점이 있을 때, B 는 초점이 body 일 때 열린다. 호출 순서는 테스트가 정한다.
   */
  function openMenuAndDialog({ withMore = true, withDialog = true, onLink = false }: { withMore?: boolean; withDialog?: boolean; onLink?: boolean } = {}) {
    const { row, inner, more } = makeRow()
    rows.push(row)
    row.tabIndex = 0
    if (!withMore) more.remove()
    const link = document.createElement('a')
    link.href = '#x'
    row.prepend(link)
    const clicked = onLink ? link : row
    const menuRef = { current: null as Handle | null }
    const dialogRef = { current: null as Handle | null }
    const ui = (menuOpen: boolean, dialogOpen: boolean) => (
      <>
        <Harness open={menuOpen} showButton={false} handleRef={menuRef} origin={row} />
        <Harness open={dialogOpen} showButton={false} handleRef={dialogRef} origin={row} />
      </>
    )
    const { rerender } = render(ui(false, false))
    clicked.focus()
    rerender(ui(true, false))
    clicked.blur()
    if (withDialog) rerender(ui(true, true))
    rerender(ui(false, false))
    const close = (handleRef: { current: Handle | null }) => handleRef.current!.onCloseAutoFocus(new Event('x', { cancelable: true }))
    return { row, link, inner, more, closeMenu: () => close(menuRef), closeDialog: () => close(dialogRef) }
  }

  it('메뉴 훅이 먼저 행에 돌려줬어도 창 훅이 ⋯ 로 돌려준다', async () => {
    const s = openMenuAndDialog()
    s.closeMenu()
    s.closeDialog()
    await nextFrame()
    expect(document.activeElement).toBe(s.more)
  })

  it('메뉴 하나만 우클릭으로 열고 닫으면 행에 남는다', async () => {
    const s = openMenuAndDialog({ withDialog: false })
    s.closeMenu()
    await nextFrame()
    expect(document.activeElement).toBe(s.row)
  })

  it('행 안의 다른 요소가 초점을 가져갔으면 빼앗지 않는다', async () => {
    const s = openMenuAndDialog()
    s.closeDialog()
    s.inner.focus()
    await nextFrame()
    expect(document.activeElement).toBe(s.inner)
  })

  it('창 훅이 먼저 ⋯ 로 돌려줬으면 메뉴 훅은 그대로 둔다', async () => {
    const s = openMenuAndDialog()
    s.closeDialog()
    s.closeMenu()
    await nextFrame()
    expect(document.activeElement).toBe(s.more)
  })

  it('행 안의 링크를 우클릭했으면 메뉴 훅이 링크에 돌려줬어도 창 훅이 ⋯ 로 돌려준다', async () => {
    const s = openMenuAndDialog({ onLink: true })
    s.closeMenu()
    s.closeDialog()
    await nextFrame()
    expect(document.activeElement).toBe(s.more)
  })

  it('링크를 우클릭해 메뉴만 열고 닫으면 링크에 남는다', async () => {
    const s = openMenuAndDialog({ onLink: true, withDialog: false })
    s.closeMenu()
    await nextFrame()
    expect(document.activeElement).toBe(s.link)
  })

  it('링크를 우클릭했어도 창 훅이 먼저 ⋯ 로 돌려줬으면 메뉴 훅은 그대로 둔다', async () => {
    const s = openMenuAndDialog({ onLink: true })
    s.closeDialog()
    s.closeMenu()
    await nextFrame()
    expect(document.activeElement).toBe(s.more)
  })

  it.each([
    ['행', false],
    ['링크', true],
  ])('사용자가 직접 %s에 초점을 뒀으면 빼앗지 않는다', async (_name, onLink) => {
    const s = openMenuAndDialog({ onLink })
    s.closeDialog()
    const target = onLink ? s.link : s.row
    target.focus()
    await nextFrame()
    expect(document.activeElement).toBe(target)
  })

  it('훅이 링크에 돌려준 뒤 사용자가 떠났다가 링크로 돌아왔으면 빼앗지 않는다', async () => {
    const s = openMenuAndDialog({ onLink: true })
    s.closeMenu()
    await nextFrame()
    expect(document.activeElement).toBe(s.link)
    s.inner.focus()
    s.link.focus()
    s.closeDialog()
    await nextFrame()
    expect(document.activeElement).toBe(s.link)
  })

  it('행에 ⋯ 단추가 없으면 행에 남는다', async () => {
    const s = openMenuAndDialog({ withMore: false })
    s.closeMenu()
    s.closeDialog()
    await nextFrame()
    expect(document.activeElement).toBe(s.row)
  })
})
