// @vitest-environment jsdom
// 도움말 화면 컨트롤 찾기 — 상단 가운데 틀([data-ai-chip])이 페이지 영역 안에 들어와도(WP-2925) 같은 단추를 두 번 돌려주지 않는다.
import { afterEach, describe, expect, it } from 'vitest'

import { findScreenControls, screenControlNames } from './helpScreenControls'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('helpScreenControls 찾기 범위', () => {
  it('findScreenControls 는 페이지 영역 안에 든 틀의 단추를 한 번만 돌려준다', () => {
    document.body.innerHTML = `
      <div data-ai-page-root><div data-ai-chip><button aria-label="도움말">?</button></div></div>`
    expect(findScreenControls('도움말')).toHaveLength(1)
    expect(screenControlNames().has('도움말')).toBe(true)
  })

  it('틀이 페이지 영역 밖(body 직속)이어도 찾는다', () => {
    document.body.innerHTML = `
      <div data-ai-page-root></div><div data-ai-chip><button aria-label="도움말">?</button></div>`
    expect(findScreenControls('도움말')).toHaveLength(1)
  })
})
