import { render, screen } from "@testing-library/react"
import { FOCUS_RING_GAP, RING_OFFSET_SURFACE } from "@/lib/focusRing"
import { describe, expect, it } from "vitest"
import { Badge, badgeVariants } from "./badge"
import { Calendar } from "./calendar"
import { Checkbox } from "./checkbox"
import { Switch } from "./switch"

/** className 을 토큰 목록으로 쪼갠다(부분 문자열 비교가 접두에 기대지 않게). */
const tok = (cls: string) => cls.split(/\s+/)

/**
 * 채움색이 링과 같은 계열인 컨트롤의 포커스 틈 회귀 테스트(WP-3228).
 * 링이 채움에 붙으면 단추가 커진 것처럼만 보이므로 배경색 틈(ring-offset-2)을 둔다.
 * 링 색·두께는 그대로이고, 꺼진 Switch·체크 안 된 Checkbox 도 같은 틈을 갖는다(상태 조건 없음).
 */
describe("채움 컨트롤 포커스 링 틈", () => {
  it("Checkbox 는 포커스 때 링과 채움 사이에 틈을 둔다", () => {
    render(<Checkbox />)
    const t = tok(screen.getByRole("checkbox").className)
    expect(t).toContain("focus-visible:ring-offset-2")
    expect(t).toContain("ring-offset-background")
    expect(t).toContain("focus-visible:ring-ring")
    expect(t.some((c) => /^data-\[state=checked\]:.*ring-offset/.test(c))).toBe(false)
  })

  it("Switch 는 포커스 때 링과 채움 사이에 틈을 둔다", () => {
    render(<Switch />)
    const t = tok(screen.getByRole("switch").className)
    expect(t).toContain("focus-visible:ring-offset-2")
    expect(t).toContain("ring-offset-background")
    expect(t).toContain("focus-visible:ring-ring")
    expect(t.some((c) => /^data-\[state=.*ring-offset/.test(c))).toBe(false)
  })

  it("Calendar 날짜 버튼은 포커스(group-data focused) 때만 틈을 둔다", () => {
    const { container } = render(<Calendar mode="single" />)
    const btn = container.querySelector("button[data-day]")!
    const t = tok(btn.className)
    expect(t).toContain("group-data-[focused=true]/day:ring-offset-2")
    expect(t).toContain("ring-offset-background")
    expect(t).toContain("group-data-[focused=true]/day:ring-ring")
    // 포커스 없는 평소 모양에는 오프셋이 새지 않는다
    expect(t).not.toContain("ring-offset-2")
    // group-data-[focused=true]/day: 변형이 붙은 토큰 외에는 ring-offset-2 로 끝나는 토큰이 없다
    expect(
      t.filter((c) => /ring-offset-2$/.test(c) && c !== "group-data-[focused=true]/day:ring-offset-2")
    ).toEqual([])
  })

  it("Badge 는 destructive 변형에만 틈을 두고 링 색은 그대로다", () => {
    const d = tok(badgeVariants({ variant: "destructive" }))
    expect(d).toContain("focus-visible:ring-offset-2")
    expect(d).toContain("ring-offset-background")
    expect(d).toContain("focus-visible:ring-destructive")
    for (const variant of ["default", "secondary", "outline"] as const) {
      const t = tok(badgeVariants({ variant }))
      expect(t).not.toContain("focus-visible:ring-offset-2")
      expect(t).toContain("focus-visible:ring-ring")
    }
    // 실제 렌더된 요소에도 같은 틈이 실린다
    render(<Badge variant="destructive">x</Badge>)
    const el = screen.getByText("x")
    expect(el.className).toContain("focus-visible:ring-offset-2")
    expect(el.className).toContain("ring-offset-background")
  })
})

// WP-3228: 틈 색은 놓인 표면을 따른다 — 카드·팝오버·드롭다운 안에서는 그 표면 색으로 바뀌어 바탕과 다른 띠가 보이지 않는다.
describe("포커스 틈 색은 표면을 따른다", () => {
  it("공용 틈 색 클래스가 바탕·카드·팝오버 계열·사이드바 표면을 모두 다룬다", () => {
    const t = RING_OFFSET_SURFACE.split(/\s+/)
    expect(t).toEqual(
      expect.arrayContaining([
        "ring-offset-background",
        "in-data-[slot=card]:ring-offset-card",
        "in-data-[slot=popover-content]:ring-offset-popover",
        "in-data-[slot=dropdown-menu-content]:ring-offset-popover",
        // 리뷰 후속: 하위 드롭다운·선택 목록·호버 카드(팝오버 색)와 앱 레일(사이드바 색)
        "in-data-[slot=dropdown-menu-sub-content]:ring-offset-popover",
        "in-data-[slot=select-content]:ring-offset-popover",
        "in-data-[slot=hover-card-content]:ring-offset-popover",
        "in-data-[slot=command]:ring-offset-popover",
        "in-data-[surface=sidebar]:ring-offset-sidebar",
      ]),
    )
  })

  it("채움 컨트롤 틈은 포커스 때 2px 과 표면 색을 함께 준다", () => {
    expect(FOCUS_RING_GAP.split(/\s+/)).toEqual(["focus-visible:ring-offset-2", ...RING_OFFSET_SURFACE.split(/\s+/)])
  })
})
