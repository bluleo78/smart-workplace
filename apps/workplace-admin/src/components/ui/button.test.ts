// src/components/ui/button.test.ts
// 위험 버튼 글자색 회귀 테스트(WP-3186).
// 왜: admin index.css 에는 --destructive-foreground 토큰이 없어 text-destructive-foreground 를 쓰면 글자색이 사라진다.
// 초점 링만 web 과 맞추고 글자색(text-white)은 원래대로 둔다.
// vitest 설정에 '@/' 별칭이 없어 button.tsx 를 import 하지 않고 소스 문자열로 검사한다.
import { describe, expect, it } from 'vitest'
import source from './button.tsx?raw'

describe('buttonVariants destructive(WP-3186)', () => {
  it('글자색은 text-white 이고 admin 에 없는 토큰을 쓰지 않는다', () => {
    expect(source).toContain('bg-destructive text-white')
    expect(source).not.toContain('destructive-foreground')
  })

  it('오류 상태의 링도 알파를 낮추지 않는다(WP-3227)', () => {
    // 오류 링 색은 초점 링 색을 덮으므로 알파가 있으면 초점 표시가 흐려진다
    expect(source).toContain('aria-invalid:ring-destructive ')
    expect(source).not.toMatch(/aria-invalid:ring-destructive\//)
  })
})
