// @vitest-environment jsdom
// 페이지 영역 inert(WP-54)와 오른쪽 도킹 칸(WP-1505) — 도킹 칸(data-ai-dock)은 AI 패널이 아직 없어도 통째로 inert 하지 않고
// 안의 AI 가 아닌 형제(도움말 패널)만 inert 한다. 옆 AI 패널은 열 때 불러와 뒤늦게 그려지므로(LazyAISidePanel),
// 칸을 통째로 inert 하면 다이얼로그가 열린 뒤 그 안에 그려진 AI 패널 입력까지 막힌다.
import { afterEach, describe, expect, it } from 'vitest'

import { inertPageArea, isKeptDockInteraction } from './aiPanelSurface'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('inertPageArea', () => {
  it('도킹 칸은 AI 패널이 아직 없어도 칸이 아니라 안의 도움말만 inert 하고, 나중에 그려진 AI 패널은 막지 않는다', () => {
    document.body.innerHTML = `
      <div data-ai-page-root>
        <main id="main"></main>
        <div id="dock" data-ai-dock><aside id="help"></aside></div>
      </div>`
    const release = inertPageArea()
    const dock = document.getElementById('dock') as HTMLElement
    expect((document.getElementById('main') as HTMLElement).inert).toBe(true)
    // jsdom 은 inert 를 속성으로 반영하지 않아 함수가 쓴 값만 본다 — 칸에는 쓰지 않았어야 한다.
    expect(dock.inert).not.toBe(true)
    expect((document.getElementById('help') as HTMLElement).inert).toBe(true)
    const ai = document.createElement('aside')
    ai.setAttribute('data-ai-panel', '')
    dock.appendChild(ai)
    expect(ai.inert).not.toBe(true)
    release()
    expect((document.getElementById('help') as HTMLElement).inert).toBe(false)
  })

  it('inertPageArea 는 페이지 영역 안 상단 가운데 틀([data-ai-chip])을 inert 하지 않는다', () => {
    // 틀이 앱 셸 안으로 들어와도(WP-2925) 칩·검색·「?」는 side 다이얼로그 동안 계속 쓸 수 있어야 한다.
    document.body.innerHTML = `
      <div data-ai-page-root>
        <nav id="rail"></nav>
        <div id="frame" data-ai-chip><button>검색</button></div>
        <main id="main"></main>
      </div>`
    const release = inertPageArea()
    expect((document.getElementById('rail') as HTMLElement).inert).toBe(true)
    expect((document.getElementById('main') as HTMLElement).inert).toBe(true)
    // jsdom 은 inert 를 속성으로 반영하지 않아 함수가 쓴 값만 본다 — 틀에는 쓰지 않았어야 한다.
    expect((document.getElementById('frame') as HTMLElement).inert).not.toBe(true)
    release()
    for (const id of ['rail', 'main']) expect((document.getElementById(id) as HTMLElement).inert).toBe(false)
  })
})

// keepDock(WP-3507) — 도움말 옆으로 비켜서는 창은 도킹 칸을 막지 않는다.
describe('inertPageArea keepDock', () => {
  const el = (id: string) => document.getElementById(id) as HTMLElement
  const mount = (main = '') => {
    document.body.innerHTML = `
      <div data-ai-page-root>
        <main id="main">${main}</main>
        <div id="dock" data-ai-dock><aside id="help" data-help-panel></aside><div id="split"></div></div>
      </div>`
  }

  it('keepDock 이면 도킹 칸(도움말·손잡이)은 두고 본문만 inert 한다', () => {
    mount()
    const release = inertPageArea({ keepDock: true })
    expect(el('main').inert).toBe(true)
    for (const id of ['dock', 'help', 'split']) expect(el(id).inert).not.toBe(true)
    release()
    expect(el('main').inert).toBe(false)
  })

  it('keepDock 이면 전체 화면 AI 를 품은 본문도 통째로 inert 한다', () => {
    mount('<div id="ai" data-ai-panel></div><div id="page"></div>')
    const release = inertPageArea({ keepDock: true })
    expect(el('main').inert).toBe(true)
    release()
    expect(el('main').inert).toBe(false)
  })

  it('보통 잠금이 먼저 막은 도움말은 keepDock 동안 풀리고 keepDock 해제 뒤 다시 막힌다', () => {
    mount()
    const releaseOuter = inertPageArea()
    expect(el('help').inert).toBe(true)
    const releaseKeep = inertPageArea({ keepDock: true })
    expect(el('help').inert).toBe(false)
    releaseKeep()
    expect(el('help').inert).toBe(true)
    // 두 번 불려도 다른 잠금을 건드리지 않는다.
    releaseKeep()
    expect(el('help').inert).toBe(true)
    releaseOuter()
    expect(el('help').inert).toBe(false)
    expect(el('main').inert).toBe(false)
  })

  it('keepDock 이 살아 있는 동안 건 보통 잠금은 도움말을 막지 않고 keepDock 해제 뒤에 막는다', () => {
    mount()
    const releaseKeep = inertPageArea({ keepDock: true })
    const releaseLater = inertPageArea()
    expect(el('help').inert).not.toBe(true)
    releaseKeep()
    expect(el('help').inert).toBe(true)
    releaseLater()
    expect(el('help').inert).toBe(false)
  })

  it.each(['보통→keepDock', 'keepDock→보통'])('해제 순서 %s — 모두 끝나면 도움말은 inert 가 아니다', (order) => {
    mount()
    const releaseNormal = inertPageArea()
    const releaseKeep = inertPageArea({ keepDock: true })
    const releases = order === '보통→keepDock' ? [releaseNormal, releaseKeep] : [releaseKeep, releaseNormal]
    releases.forEach((release) => release())
    expect(el('help').inert).toBe(false)
  })

  // 파일 창 위에 연 통합 검색(WP-3538) — 아래 창이 먼저 닫혀도 검색 창 뒤 페이지는 막혀 있어야 한다.
  it.each([true, false])('먼저 건 잠금(keepDock %s)이 먼저 풀려도 뒤에 건 잠금이 본문을 계속 막는다', (keepDock) => {
    mount()
    const releaseOuter = inertPageArea({ keepDock })
    const releaseInner = inertPageArea()
    releaseOuter()
    for (const id of ['main', 'help']) expect(el(id).inert).toBe(true)
    releaseInner()
    for (const id of ['main', 'help']) expect(el(id).inert).toBe(false)
  })

  it('원래 inert 였던 요소는 잠금이 겹쳐도 풀지 않는다', () => {
    mount()
    el('main').inert = true
    const releases = [inertPageArea({ keepDock: true }), inertPageArea()]
    releases.forEach((release) => release())
    expect(el('main').inert).toBe(true)
  })

  it('blockFloating 잠금이 하나라도 있으면 셸 밖 떠 있는 창을 막고, 마지막 잠금이 풀리면 푼다', () => {
    mount()
    document.body.insertAdjacentHTML('beforeend', '<div id="floating" data-shell-floating></div>')
    const releaseNormal = inertPageArea()
    expect(el('floating').inert).not.toBe(true)
    const releaseA = inertPageArea({ blockFloating: true })
    const releaseB = inertPageArea({ blockFloating: true })
    expect(el('floating').inert).toBe(true)
    releaseA()
    expect(el('floating').inert).toBe(true)
    releaseB()
    expect(el('floating').inert).toBe(false)
    releaseNormal()
  })

  it('isKeptDockInteraction 은 keepDock 잠금이 있을 때만 도킹 칸·「?」를 참으로 본다', () => {
    mount('<button id="page"></button><button id="trigger" data-help-trigger></button>')
    const hit = (id: string) => {
      let result = false
      el(id).addEventListener('x', (e) => (result = isKeptDockInteraction(e)), { once: true })
      el(id).dispatchEvent(new Event('x'))
      return result
    }
    const releaseNormal = inertPageArea()
    expect(hit('help')).toBe(false)
    const releaseKeep = inertPageArea({ keepDock: true })
    for (const id of ['help', 'split', 'trigger']) expect(hit(id)).toBe(true)
    expect(hit('page')).toBe(false)
    releaseKeep()
    expect(hit('help')).toBe(false)
    releaseNormal()
  })
})
