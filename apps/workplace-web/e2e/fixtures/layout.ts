// 데스크톱 헤더-본문 정렬 단언 헬퍼 — 페이지 레이아웃 통합(Page) 회귀 방지.
// 무엇을: 헤더 내용과 본문의 시작 x 일치, 헤더 하단선 y(=56px, 사이드바 헤더와 한 선), 보조 칸이 헤더 아래인지.
import { expect, type Locator, type Page } from '@playwright/test'

import { measureBox, stableBox } from './wait'

/** 데스크톱 헤더 높이 — 사이드바 헤더(sidebarTitleClass h-14)·레일 마크 헤더와 같은 선. */
export const HEADER_BOTTOM = 56

/** 정렬 테스트를 돌릴 화면 폭 — 1440(일반), 2560(container max-width 1536 을 넘는 넓은 화면). */
export const DESKTOP_WIDTHS = [1440, 2560] as const

/** 보일 때까지 기다린 뒤 boundingBox 를 null 이 아닐 때까지 다시 잰다(리마운트 찰나의 null 을 넘김 — stableBox). */
export async function boxOf(l: Locator) {
  await expect(l).toBeVisible()
  return stableBox(l)
}

/** inner 가 outer 안에 든다(네 변 모두, tol px 허용) — 카드 안 요소가 밖으로 넘치지 않는지 본다. */
export async function expectInside(inner: Locator, outer: Locator, tol = 1) {
  const [bi, bo] = await Promise.all([boxOf(inner), boxOf(outer)])
  expect(bi.x, '왼쪽 변').toBeGreaterThanOrEqual(bo.x - tol)
  expect(bi.x + bi.width, '오른쪽 변').toBeLessThanOrEqual(bo.x + bo.width + tol)
  expect(bi.y, '위쪽 변').toBeGreaterThanOrEqual(bo.y - tol)
  expect(bi.y + bi.height, '아래쪽 변').toBeLessThanOrEqual(bo.y + bo.height + tol)
}

/** 두 요소의 시작 x 가 tol(px) 이내로 같다. */
export async function expectStartAligned(a: Locator, b: Locator, tol = 1) {
  const [ba, bb] = await Promise.all([boxOf(a), boxOf(b)])
  expect(Math.abs(ba.x - bb.x), `x 차이: ${ba.x} vs ${bb.x}`).toBeLessThanOrEqual(tol)
}

/** 두 요소의 끝 x(오른쪽 끝)가 tol(px) 이내로 같다 — 표의 같은 열에 선 버튼 등(WP-1130). */
export async function expectEndAligned(a: Locator, b: Locator, tol = 1) {
  const [ba, bb] = await Promise.all([boxOf(a), boxOf(b)])
  const ea = ba.x + ba.width
  const eb = bb.x + bb.width
  expect(Math.abs(ea - eb), `끝 x 차이: ${ea} vs ${eb}`).toBeLessThanOrEqual(tol)
}

// 「AI 에게 맡기기」 상자(TaskRecurrenceField, WP-2829) 안쪽 끝 여백 — 상태 줄 px-2.5(10px) + 상자 테두리 1px.
// 「지금 실행」 오른쪽 끝이 상자 오른쪽 끝에서 정확히 이만큼 안에 있어야 한다(ml-auto 가 빠지면 잡힌다).
export const RECURRENCE_BOX_INNER_INSET = 11

/** inner 의 오른쪽 끝이 outer 의 오른쪽 끝에서 inset 만큼 안쪽인지(±tol) — 상자 안쪽 여백을 지킨 오른쪽 끝 맞춤. */
export async function expectEndInset(inner: Locator, outer: Locator, inset: number, tol = 1) {
  const [bi, bo] = await Promise.all([boxOf(inner), boxOf(outer)])
  const gap = bo.x + bo.width - (bi.x + bi.width)
  expect(Math.abs(gap - inset), `오른쪽 끝 안쪽 여백: ${gap} (기대 ${inset})`).toBeLessThanOrEqual(tol)
}

/** 칼럼과 그것을 담은 영역의 좌우 여백·칼럼 폭 — 가운데 정렬(좌≈우)·폭 상한 단언용(노트 본문, WP-793). */
export async function columnGaps(column: Locator, container: Locator) {
  const [c, o] = await Promise.all([boxOf(column), boxOf(container)])
  return { width: c.width, left: c.x - o.x, right: o.x + o.width - (c.x + c.width) }
}

/** 헤더 하단선이 56px — 사이드바 헤더 하단선과 이어진다. */
export async function expectHeaderBottomAt56(header: Locator) {
  const b = await boxOf(header)
  expect(Math.round(b.y + b.height)).toBe(HEADER_BOTTOM)
}

/** 보조 칸이 페이지 헤더 아래에서 시작(헤더 옆으로 올라가지 않음). */
export async function expectBelowHeader(l: Locator) {
  const b = await boxOf(l)
  expect(b.y).toBeGreaterThanOrEqual(HEADER_BOTTOM)
}

/** 설정 주석 섹션 — 제목(h2) 텍스트로 찾는다. */
export function settingsSection(page: Page, title: string): Locator {
  return page.locator('[data-slot="settings-section"]').filter({
    has: page.getByRole('heading', { level: 2, name: title, exact: true }),
  })
}

/**
 * 섹션의 제목 열·입력 열 박스를 즉시 잰다 — expect(...).toPass() 안에서만 쓴다.
 * 두 박스를 한꺼번에 요청해도 같은 순간에 재는 것은 아니라서, 위쪽 내용(멤버·라벨 목록 등)이 늦게 그려지면
 * 두 열이 어긋난 값(y 10px)을 볼 수 있다(WP-2197 — 전체 스위트처럼 부하가 큰 때만 드러난다).
 * 그 어긋남은 바깥 toPass 재시도가 조건이 맞을 때까지 다시 재서 흡수한다.
 */
async function measureColumns(section: Locator) {
  const heading = section.locator('[data-slot="settings-section-heading"]')
  const content = section.locator('[data-slot="settings-section-content"]')
  return Promise.all([measureBox(heading), measureBox(content)])
}

/** 2단: 입력 열이 제목 열 오른쪽에 있고 같은 줄에서 시작한다. 조건이 맞을 때까지 다시 잰다. */
export async function expectSideBySide(section: Locator) {
  await expect(section).toBeVisible()
  await expect(async () => {
    const [h, c] = await measureColumns(section)
    expect(c.x, '입력 열이 제목 열 오른쪽').toBeGreaterThanOrEqual(h.x + h.width)
    expect(Math.abs(c.y - h.y), '같은 줄에서 시작').toBeLessThanOrEqual(2)
  }).toPass()
}

/** 세로 스택: 입력 열이 제목 열 아래에서 시작하고 시작 x 가 같다. 조건이 맞을 때까지 다시 잰다. */
export async function expectStacked(section: Locator) {
  await expect(section).toBeVisible()
  await expect(async () => {
    const [h, c] = await measureColumns(section)
    expect(c.y, '입력 열이 제목 아래').toBeGreaterThanOrEqual(h.y + h.height - 1)
    expect(Math.abs(c.x - h.x), '시작 x 같음').toBeLessThanOrEqual(1)
  }).toPass()
}

/** 헤더·본문 공용 좌우 여백(pageGutterClass px-4). */
const PAGE_GUTTER = 16

/**
 * settings 폭: 본문 내용이 1024px 이하이고, 첫 섹션 제목이 헤더 여백 기준선(헤더 x + 16)에서 시작한다.
 * h1 과 직접 비교하지 않는다 — 헤더 icon 슬롯(뒤로가기 버튼)이 있는 화면은 h1 이 아이콘 폭만큼 오른쪽에 있다.
 */
export async function expectSettingsBodyCapped(page: Page) {
  const body = page.getByTestId('page-body-content')
  const [b, header, heading] = await Promise.all([
    boxOf(body),
    boxOf(page.getByTestId('page-header')),
    boxOf(body.locator('[data-slot="settings-section-heading"]').first()),
  ])
  expect(b.width).toBeLessThanOrEqual(1024)
  expect(Math.abs(heading.x - (header.x + PAGE_GUTTER)), `섹션 x ${heading.x} vs 헤더 기준선 ${header.x + PAGE_GUTTER}`).toBeLessThanOrEqual(1)
}

/**
 * 「AI 에게 맡기기」 실행 일정 칩 줄 판정(WP-2291) — 칩 이름 차례, 칩마다 글자 한 줄·칩 밖으로 넘치지 않음, 줄마다 칩 수(rows),
 * 마지막 칩(「몇 시간마다」)이 두 칸을 차지해 마지막 줄을 오른쪽 끝까지 채우는지를 본다. 글자 줄 수·넘침은 jsdom 이 잴 수 없다.
 */
export async function expectScheduleChipGrid(group: Locator, names: string[], rows: number[]) {
  const chips = group.getByRole('button')
  await expect(chips).toHaveText(names)
  const [lines, groupBox] = await Promise.all([
    chips.evaluateAll((els) =>
      els.map((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const r = el.getBoundingClientRect()
        return {
          name: el.textContent,
          lines: new Set([...range.getClientRects()].map((c) => Math.round(c.top))).size,
          fits: el.scrollWidth <= el.clientWidth,
          top: Math.round(r.top),
          right: r.right,
          width: r.width,
        }
      }),
    ),
    boxOf(group),
  ])
  for (const l of lines) {
    expect(l.lines, `${l.name} 글자 줄 수`).toBe(1)
    expect(l.fits, `${l.name} 글자가 칩 안에 들어간다`).toBe(true)
  }
  // 줄마다 윗변이 같은 칩 수 — 줄 차례대로 rows 와 같다.
  const tops = [...new Set(lines.map((l) => l.top))].sort((a, b) => a - b)
  expect(tops.map((t) => lines.filter((l) => l.top === t).length)).toEqual(rows)
  // 마지막 칩은 두 칸(앞 칩의 두 배 안팎)이고 줄 오른쪽 끝까지 채운다(빈칸 없음).
  const last = lines[lines.length - 1]
  expect(last.width).toBeGreaterThan(lines[0].width * 1.8)
  expect(Math.abs(last.right - (groupBox.x + groupBox.width))).toBeLessThanOrEqual(1)
}

/** 요소 안 글자 마디마다 — 각 어절이 차지한 줄 수와 마디 전체의 줄 수를 잰다(Range 의 줄 상자 top 을 센다). locator.evaluate 에 넘긴다. */
export function measureWords(root: Element) {
  const lineCount = (r: Range) => new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const texts: { text: string, lines: number, words: { word: string, lines: number }[] }[] = []
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const text = node.textContent ?? ''
    if (!text.trim()) continue
    const all = document.createRange()
    all.selectNodeContents(node)
    const words: { word: string, lines: number }[] = []
    let at = 0
    for (const word of text.split(' ')) {
      const r = document.createRange()
      r.setStart(node, at)
      r.setEnd(node, at + word.length)
      words.push({ word, lines: lineCount(r) })
      at += word.length + 1
    }
    texts.push({ text, lines: lineCount(all), words })
  }
  return texts
}
