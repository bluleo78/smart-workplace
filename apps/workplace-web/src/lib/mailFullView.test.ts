import { describe, expect, it } from 'vitest'

import { isMailFullView, withMailFullView } from './mailFullView'

describe('isMailFullView', () => {
  const on = { isMobile: false, hasMessage: true }
  it('view=full + 데스크톱 + 메일 열림이면 true', () => {
    expect(isMailFullView(new URLSearchParams('view=full&messageId=3'), on)).toBe(true)
  })
  it('모바일이면 false', () => {
    expect(isMailFullView(new URLSearchParams('view=full&messageId=3'), { ...on, isMobile: true })).toBe(false)
  })
  it('메일이 없으면 false', () => {
    expect(isMailFullView(new URLSearchParams('view=full'), { ...on, hasMessage: false })).toBe(false)
  })
  it('view 값이 full 이 아니면 false', () => {
    expect(isMailFullView(new URLSearchParams('view=other&messageId=3'), on)).toBe(false)
  })
})

describe('withMailFullView', () => {
  it('켜면 view=full 을 넣고 다른 키를 보존한다', () => {
    const next = withMailFullView(new URLSearchParams('messageId=3&folder=x'), true)
    expect(next.get('view')).toBe('full')
    expect(next.get('messageId')).toBe('3')
    expect(next.get('folder')).toBe('x')
  })
  it('끄면 view 키만 지운다', () => {
    const next = withMailFullView(new URLSearchParams('view=full&messageId=3'), false)
    expect(next.has('view')).toBe(false)
    expect(next.get('messageId')).toBe('3')
  })
  it('입력 객체를 바꾸지 않는다', () => {
    const src = new URLSearchParams('messageId=3')
    withMailFullView(src, true)
    expect(src.has('view')).toBe(false)
  })
})
