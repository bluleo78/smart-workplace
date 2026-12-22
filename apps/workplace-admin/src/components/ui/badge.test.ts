// admin Badge 포커스 링 틈 회귀 테스트(WP-3228).
// vitest 설정에 '@/' 별칭이 없어 badge.tsx 를 import 하지 않고 소스 문자열로 검사한다.
import { describe, expect, it } from 'vitest'
import source from './badge.tsx?raw'

/** 변형 정의 한 줄(`name:` 부터 다음 쉼표 줄까지)의 문자열 토큰을 돌려준다. */
const variantTokens = (name: string) => {
  const m = source.match(new RegExp(`\\n\\s+${name}:\\s*\\n?\\s*"([^"]*)"`))
  if (!m) throw new Error(`${name} 변형을 찾지 못함`)
  return m[1].split(/\s+/)
}
const baseTokens = () => source.match(/cva\(\s*"([^"]*)"/)![1].split(/\s+/)

describe('admin Badge 포커스 링 틈(WP-3228)', () => {
  it('destructive 변형은 링과 채움 사이에 틈을 두고 링 색은 그대로다', () => {
    const t = variantTokens('destructive')
    expect(t).toContain('focus-visible:ring-offset-2')
    expect(t).toContain('ring-offset-background')
    expect(t).toContain('focus-visible:ring-destructive')
    // 리뷰 후속: 하위 드롭다운(팝오버 색) 안에서도 틈이 표면 색을 따른다(admin 에는 select·hover-card·command 가 없다).
    expect(t).toContain('in-data-[slot=dropdown-menu-sub-content]:ring-offset-popover')
  })

  it.each(['default', 'secondary', 'outline'])('%s 변형에는 틈이 없다', (name) => {
    expect(variantTokens(name)).not.toContain('focus-visible:ring-offset-2')
  })

  it('공통 기본 클래스에는 틈이 없고 링 색은 ring 이다', () => {
    expect(baseTokens()).not.toContain('focus-visible:ring-offset-2')
    expect(baseTokens()).toContain('focus-visible:ring-ring')
  })
})
