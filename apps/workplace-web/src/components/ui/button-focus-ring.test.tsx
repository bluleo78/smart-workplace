import { describe, expect, it } from "vitest"
import type { VariantProps } from "class-variance-authority"
import { buttonVariants } from "./button"

/** 변형의 클래스 문자열을 토큰 목록으로 쪼갠다(부분 문자열 비교가 공백·접두에 기대지 않게). */
type Variant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>
const tokens = (variant: Variant) =>
  buttonVariants({ variant }).split(/\s+/)

/**
 * 공용 Button 의 키보드 초점 링 회귀 테스트(WP-2759).
 * 테두리 없는 변형은 링 하나만 초점 표시가 되므로 알파를 낮춘 링(흰 배경 대비 3:1 미달)이 아니라
 * 불투명한 링 색을 써야 하고, 링 색이 채움색과 같은 변형(default·destructive)은
 * 링과 채움 사이에 틈(ring-offset)이 있어야 초점이 단추 크기 변화로만 보이지 않는다.
 */
describe("Button 초점 링 대비", () => {
  const variants = ["default", "ghost", "secondary", "outline", "destructive"] as const

  it.each(variants)("%s 변형의 초점 링은 알파를 낮추지 않는다", (variant) => {
    // 초점 때 쓰는 링 색 클래스 중 알파 접미사(/NN)가 붙은 것이 없어야 한다
    const focusRingColors = tokens(variant).filter((c) => /(^|:)focus-visible:ring-(?!\[|offset)/.test(c))
    expect(focusRingColors.length).toBeGreaterThan(0)
    for (const c of focusRingColors) {
      expect(c).not.toMatch(/\/\d+$/)
    }
  })

  it.each(variants)("%s 변형은 오류 상태의 링도 알파를 낮추지 않는다(WP-3227)", (variant) => {
    // 오류(aria-invalid) 링 색은 초점 링 색을 덮으므로 여기에 알파가 있으면 초점 표시가 흐려진다
    const invalidRings = tokens(variant).filter((c) => /aria-invalid:ring-/.test(c))
    expect(invalidRings).toEqual(["aria-invalid:ring-destructive"])
  })

  it("destructive 변형은 초점 링을 destructive 불투명 색으로 한 번만 지정한다", () => {
    const t = tokens("destructive")
    expect(t.filter((c) => c === "focus-visible:ring-destructive")).toHaveLength(1)
    expect(t.some((c) => /^focus-visible:ring-destructive\//.test(c))).toBe(false)
  })

  it.each(["default", "destructive"] as const)(
    "%s 변형은 링과 채움 사이에 틈(ring-offset)을 둔다",
    (variant) => {
      const t = tokens(variant)
      expect(t).toContain("focus-visible:ring-offset-2")
      expect(t).toContain("ring-offset-background")
    },
  )
})
