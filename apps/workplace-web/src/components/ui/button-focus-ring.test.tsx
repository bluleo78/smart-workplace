import { describe, expect, it } from "vitest"
import { buttonVariants } from "./button"

/**
 * 공용 Button 의 키보드 초점 링 회귀 테스트(WP-2759).
 * 테두리 없는 변형(default·ghost·secondary)은 링 하나만 초점 표시가 되므로
 * 50%·20% 알파 링(흰 배경 대비 3:1 미달)이 아니라 불투명한 링 색을 써야 한다.
 */
describe("Button 초점 링 대비", () => {
  const variants = ["default", "ghost", "secondary", "outline", "destructive"] as const

  it.each(variants)("%s 변형의 초점 링은 알파를 낮추지 않는다", (variant) => {
    const classes = buttonVariants({ variant }).split(/\s+/)
    // 초점 때 쓰는 링 색 클래스 중 알파 접미사(/NN)가 붙은 것이 없어야 한다
    const focusRingColors = classes.filter((c) => /(^|:)focus-visible:ring-(?!\[)/.test(c))
    expect(focusRingColors.length).toBeGreaterThan(0)
    for (const c of focusRingColors) {
      expect(c).not.toMatch(/\/\d+$/)
    }
  })

  it("destructive 변형은 초점 링을 destructive 불투명 색으로 쓴다", () => {
    const classes = buttonVariants({ variant: "destructive" })
    expect(classes).toContain("focus-visible:ring-destructive ")
    expect(classes).toContain("dark:focus-visible:ring-destructive")
    expect(classes).not.toContain("focus-visible:ring-destructive/")
  })
})
