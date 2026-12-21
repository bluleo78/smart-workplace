// ui/tabs 기본 TabsList 패딩·TabsTrigger 높이 회귀 테스트(WP-3124).
// 왜: 기본값은 h-9(36px) 목록에 p-[3px](3px) + 트리거 calc(100%-1px) 를 넣어 29px 높이가 돼
// 프로젝트 최소 클릭 타겟 32×32(WP-1925·WP-3115 계열)을 못 넘겼다.
// 바깥 h-9(36px) 는 앱 전체 탭 줄 배치 기준이라 그대로 두고, 안쪽만 32px 로 만들어야 한다.
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { Tabs, TabsList, TabsTrigger } from "./tabs"

/** 기본(override 없음) 렌더 — 사용처가 덮어 쓰는 곳은 이 테스트 범위 밖이다. */
function Fixture() {
  return (
    <Tabs defaultValue="a">
      <TabsList aria-label="화면 탭">
        <TabsTrigger value="a">A</TabsTrigger>
        <TabsTrigger value="b">B</TabsTrigger>
      </TabsList>
    </Tabs>
  )
}

describe("ui/tabs 32px 최소 클릭 타겟 (WP-3124)", () => {
  it("기본 TabsList 안쪽 패딩은 p-0.5 로 32px 트리거 여유를 만든다 (WP-3124)", () => {
    render(<Fixture />)
    const list = screen.getByRole("tablist")
    // 36px 목록에서 상하 2px(p-0.5)씩 빼면 안쪽 높이 32px — 기존 p-[3px] 는 30px 로 부족했다
    expect(list).toHaveClass("p-0.5")
    expect(list).not.toHaveClass("p-[3px]")
  })

  it("기본 TabsTrigger 는 h-full 로 목록 높이를 꽉 채워 32px 가 된다 (WP-3124)", () => {
    render(<Fixture />)
    const trigger = screen.getByRole("tab", { name: "A" })
    // 목록 안쪽 높이(32px)를 그대로 채운다 — 기존 h-[calc(100%-1px)] 는 1px 을 빼 29px 로 미달했다
    expect(trigger).toHaveClass("h-full")
    expect(trigger).not.toHaveClass("h-[calc(100%-1px)]")
  })

  it("활성 밑줄 기본 위치는 상자 안에 붙는 bottom-[-3px] 이다 (WP-3124)", () => {
    render(<Fixture />)
    const trigger = screen.getByRole("tab", { name: "A" })
    // [-5px] 로 되돌리면 밑줄(2px)이 트리거 하단 기준 36..38 로 목록 상자(0..36) 밖에 걸려,
    // overflow-x-auto 를 TabsList 자체에 건 사용처(HelpMetricsPage·ReactorsPanel)에서 완전히 잘린다
    expect(trigger).toHaveClass("group-data-[orientation=horizontal]/tabs:after:bottom-[-3px]")
    expect(trigger).not.toHaveClass("group-data-[orientation=horizontal]/tabs:after:bottom-[-5px]")
  })
})
