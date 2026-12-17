import { describe, expect, it } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"

/**
 * 공용 Command(cmdk) 의 aria-activedescendant 회귀 테스트(WP-2964).
 * cmdk 1.1.1 원본은 selectedItemId(→ 입력·목록의 aria-activedescendant)를 내부 setState('value') 의
 * 예약 콜백에서만 채워서, 통제형 value 의 첫 상태·후보 1건·항목이 붙고 떨어지는 경우에 속성이 비거나
 * 사라진 id 를 가리켰다. patches/cmdk@1.1.1.patch 가 이를 고쳤는지 확인한다.
 * 보정은 루트 다시 그리기 뒤 layout effect 에서 일어나므로 단언을 waitFor 로 감싼다.
 */

/**
 * 검색 없는(shouldFilter=false) 커맨드 — 사용처와 같은 구조.
 * value 를 주면 통제형(바꾸기는 무시), 주지 않으면 비통제형이다. 항목 글자는 value 와 같다.
 */
function Fixture({ items, value }: { items: string[]; value?: string }) {
  const controlled = value === undefined ? {} : { value, onValueChange: () => {} }
  return (
    <Command shouldFilter={false} {...controlled}>
      <CommandInput placeholder="검색" />
      <CommandList>
        {items.map((v) => (
          <CommandItem key={v} value={v}>
            {v}
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  )
}

/** 입력·목록 둘 다 지금 aria-selected=true 인 옵션(그 value 는 expectedValue)의 id 를 가리키는지 확인한다. */
async function expectBothPointAtSelected(expectedValue: string) {
  const input = screen.getByRole("combobox")
  const list = screen.getByRole("listbox")
  await waitFor(() => {
    const selected = document.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]')
    expect(selected).toHaveAttribute("data-value", expectedValue)
    expect(selected!.id).toBeTruthy()
    expect(input).toHaveAttribute("aria-activedescendant", selected!.id)
    expect(list).toHaveAttribute("aria-activedescendant", selected!.id)
  })
}

/** 입력에 aria-activedescendant 가 없는지(빈 문자열도 아닌지) 확인한다. */
async function expectNoActiveDescendant() {
  const input = screen.getByRole("combobox")
  await waitFor(() => {
    expect(input).not.toHaveAttribute("aria-activedescendant")
  })
}

describe("Command aria-activedescendant (WP-2964)", () => {
  it("통제형 value: 첫 상태에서 입력·목록이 선택 옵션 id 를 가리킨다", async () => {
    render(<Fixture items={["a", "b"]} value="b" />)
    await expectBothPointAtSelected("b")
  })

  it("통제형 value: 후보가 1건이면 화살표를 눌러도 그 옵션 id 를 가리킨다", async () => {
    render(<Fixture items={["only"]} value="only" />)
    await expectBothPointAtSelected("only")
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" })
    await expectBothPointAtSelected("only")
  })

  it("통제형 value prop 이 바뀌면 새 선택 옵션 id 를 가리킨다", async () => {
    const { rerender } = render(<Fixture items={["a", "b"]} value="a" />)
    await expectBothPointAtSelected("a")
    rerender(<Fixture items={["a", "b"]} value="b" />)
    await expectBothPointAtSelected("b")
  })

  it("통제형 value 가 어느 항목과도 맞지 않으면 속성이 없고, 따옴표가 든 값도 맞으면 그 옵션 id 를 가리킨다", async () => {
    const items = ["a", 'q"x']
    const { rerender } = render(<Fixture items={items} value="a" />)
    await expectBothPointAtSelected("a")
    // 맞는 항목이 없으면 이전 a 의 id 를 남기지 않는다
    rerender(<Fixture items={items} value="zzz" />)
    await expectNoActiveDescendant()
    // CSS 선택자로 찾지 않으므로 따옴표가 든 값도 맞춘다
    rerender(<Fixture items={items} value={'q"x'} />)
    await expectBothPointAtSelected('q"x')
  })

  it("비통제형: 처음 비었다가 비동기로 항목이 붙으면 첫 항목 id 를 가리킨다", async () => {
    const { rerender } = render(<Fixture items={[]} />)
    rerender(<Fixture items={["x", "y"]} />)
    await expectBothPointAtSelected("x")
  })

  it("비통제형: 선택된 항목이 사라지면 남은 선택 옵션 id 를 가리킨다", async () => {
    const { rerender } = render(<Fixture items={["a", "b"]} />)
    await expectBothPointAtSelected("a")
    rerender(<Fixture items={["b"]} />)
    await expectBothPointAtSelected("b")
  })

  it("통제형: 항목이 그대로 붙은 채 value 만 바뀌어 선택 값과 맞게 되면 그 옵션 id 를 가리킨다", async () => {
    // 같은 key 로 항목 value 만 바꾼다(목록을 index 로 key 하는 경우) — 항목이 다시 붙지 않는다.
    const ui = (second: string) => (
      <Command shouldFilter={false} value="target" onValueChange={() => {}}>
        <CommandInput placeholder="검색" />
        <CommandList>
          <CommandItem key="0" value="a">
            a
          </CommandItem>
          <CommandItem key="1" value={second}>
            {second}
          </CommandItem>
        </CommandList>
      </Command>
    )
    const { rerender } = render(ui("b"))
    await expectNoActiveDescendant()
    rerender(ui("target"))
    await expectBothPointAtSelected("target")
  })

  it("항목이 없으면 aria-activedescendant 속성이 없다", async () => {
    render(<Fixture items={[]} />)
    await expectNoActiveDescendant()
  })
})
