// 여러 줄 입력 칸(Textarea)의 초점 링 회귀 테스트(WP-3227).
// 왜: Textarea 만 2px 링 + 배경 틈(ring-offset) 모양이어서 한 줄 입력 칸(Input)과 초점 표시가 달랐다.
// 두 입력 칸은 같은 링(테두리 border-ring + 알파 없는 링 3px)을 써야 한다.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { Input } from './input'
import { Textarea } from './textarea'

/** 접근 이름으로 입력 칸을 찾아 클래스를 토큰 목록으로 쪼갠다(부분 문자열 비교를 피한다). */
const tokens = (name: string) => screen.getByRole('textbox', { name }).className.split(/\s+/)

/** 초점 링(굵기·색) 토큰만 골라 정렬한다. */
const focusRings = (list: string[]) => list.filter((c) => c.startsWith('focus-visible:ring-')).sort()

describe('Textarea 초점 링(WP-3227)', () => {
  afterEach(cleanup)

  it('Input 과 같은 테두리·링을 쓴다', () => {
    render(
      <>
        <Textarea aria-label="메모" />
        <Input aria-label="이름" />
      </>,
    )
    const textarea = tokens('메모')
    expect(textarea).toContain('focus-visible:border-ring')
    expect(textarea).toContain('focus-visible:ring-ring')
    expect(textarea).toContain('focus-visible:ring-[3px]')
    expect(focusRings(textarea)).toEqual(focusRings(tokens('이름')))
  })

  it('링과 칸 사이에 틈(ring-offset)이 없다', () => {
    render(<Textarea aria-label="메모" />)
    expect(tokens('메모').filter((c) => c.includes('ring-offset'))).toEqual([])
  })

  it('오류(aria-invalid) 상태는 알파 없는 위험 색 테두리·링을 쓴다(WP-3237)', () => {
    render(<Textarea aria-label="메모" aria-invalid />)
    const textarea = tokens('메모')
    expect(textarea).toContain('aria-invalid:border-destructive')
    expect(textarea).toContain('aria-invalid:ring-destructive')
    // dark:aria-invalid:… 같은 접두 변형·사이 변형·임의 값 알파(/[0.2]·/(--a))도 잡는다(WP-3237 리뷰 후속).
    expect(textarea.filter((c) => /(?:^|:)aria-invalid:(?:[\w-]+:)*ring-.+\/(?:\d|\[|\()/.test(c))).toEqual([])
  })

  it('호출부의 링 굵기 지정이 기본 굵기를 대신한다', () => {
    render(<Textarea aria-label="메모" className="focus-visible:ring-1" />)
    const textarea = tokens('메모')
    expect(textarea).not.toContain('focus-visible:ring-[3px]')
    expect(textarea).toContain('focus-visible:ring-1')
  })
})
