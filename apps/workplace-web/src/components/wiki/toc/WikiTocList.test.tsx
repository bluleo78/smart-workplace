// WP-3209 — 목차 목록: 들여쓰기·지금 항목 표시·「제목 없음」·클릭·키보드 이동.
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TocItem } from './wikiToc'
import { WikiTocList } from './WikiTocList'

const ITEMS: TocItem[] = [
  { pos: 0, level: 1, text: '하나' },
  { pos: 5, level: 2, text: '둘' },
  { pos: 9, level: 3, text: '셋' },
]

describe('WikiTocList', () => {
  afterEach(() => vi.restoreAllMocks())

  it('지금 항목 따라가기는 목록의 scrollTop 만 맞추고 scrollIntoView 는 쓰지 않는다', () => {
    // setup.ts 의 빈 구현을 지우지 않도록 spyOn — afterEach 의 restoreAllMocks 가 원래대로 돌린다.
    const into = vi.spyOn(Element.prototype, 'scrollIntoView')
    const rect = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) })
    const { container, rerender } = render(<WikiTocList items={ITEMS} activeIndex={0} onSelect={() => {}} />)
    const list = container.querySelector('ul') as HTMLElement
    list.getBoundingClientRect = rect(100, 200)
    list.scrollTop = 50
    // 지금 항목이 목록 아래로 30px 벗어남 → 그만큼 내린다.
    const last = screen.getByRole('button', { name: '셋' })
    last.getBoundingClientRect = rect(180, 230)
    rerender(<WikiTocList items={ITEMS} activeIndex={2} onSelect={() => {}} />)
    expect(list.scrollTop).toBe(80)
    expect(into).not.toHaveBeenCalled()
    // 위로 20px 벗어남 → 그만큼 올린다.
    const first = screen.getByRole('button', { name: '하나' })
    first.getBoundingClientRect = rect(80, 110)
    rerender(<WikiTocList items={ITEMS} activeIndex={0} onSelect={() => {}} />)
    expect(list.scrollTop).toBe(60)
  })

  it('단계별 들여쓰기 클래스', () => {
    render(<WikiTocList items={ITEMS} activeIndex={-1} onSelect={() => {}} />)
    expect(screen.getByRole('navigation', { name: '목차' })).toBeInTheDocument()
    expect(screen.getByText('하나').closest('li')).not.toHaveClass('pl-3', 'pl-6')
    expect(screen.getByText('둘').closest('li')).toHaveClass('pl-3')
    expect(screen.getByText('셋').closest('li')).toHaveClass('pl-6')
  })

  it('지금 항목은 aria-current·굵게·왼쪽 막대', () => {
    render(<WikiTocList items={ITEMS} activeIndex={1} onSelect={() => {}} />)
    const active = screen.getByRole('button', { name: '둘' })
    expect(active).toHaveAttribute('aria-current', 'location')
    expect(active).toHaveClass('font-semibold', 'border-primary')
    expect(screen.getByRole('button', { name: '하나' })).not.toHaveAttribute('aria-current')
  })

  it('title 이면 「목차」 제목을 보인다', () => {
    render(<WikiTocList items={ITEMS} activeIndex={0} onSelect={() => {}} title />)
    expect(screen.getByRole('heading', { name: '목차' })).toBeInTheDocument()
  })

  it('제목이 하나도 없으면 「제목 없음」 한 줄만 보인다(완료 기준 9)', () => {
    render(<WikiTocList items={[]} activeIndex={-1} onSelect={() => {}} />)
    expect(screen.getByText('제목 없음')).toBeInTheDocument()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  it('roving tabindex — 지금 항목(없으면 첫 항목)만 Tab 정지이고 화살표로 옮긴 항목이 이어받는다', () => {
    const { rerender } = render(<WikiTocList items={ITEMS} activeIndex={-1} onSelect={() => {}} />)
    const tabs = () => screen.getAllByRole('button').map((b) => b.getAttribute('tabindex'))
    expect(tabs()).toEqual(['0', '-1', '-1'])
    rerender(<WikiTocList items={ITEMS} activeIndex={1} onSelect={() => {}} />)
    expect(tabs()).toEqual(['-1', '0', '-1'])
    const [a] = screen.getAllByRole('button')
    a.focus()
    fireEvent.keyDown(a, { key: 'End' })
    expect(tabs()).toEqual(['-1', '-1', '0'])
  })

  it('클릭하면 onSelect', () => {
    const onSelect = vi.fn()
    render(<WikiTocList items={ITEMS} activeIndex={0} onSelect={onSelect} />)
    fireEvent.click(screen.getByRole('button', { name: '셋' }))
    expect(onSelect).toHaveBeenCalledWith(ITEMS[2])
  })

  it('화살표·Home·End 로 포커스를 옮기고 Enter 로 고른다', async () => {
    const onSelect = vi.fn()
    render(<WikiTocList items={ITEMS} activeIndex={0} onSelect={onSelect} />)
    const [a, b, c] = screen.getAllByRole('button')
    a.focus()
    fireEvent.keyDown(a, { key: 'ArrowDown' })
    expect(b).toHaveFocus()
    fireEvent.keyDown(b, { key: 'End' })
    expect(c).toHaveFocus()
    fireEvent.keyDown(c, { key: 'ArrowUp' })
    expect(b).toHaveFocus()
    fireEvent.keyDown(b, { key: 'Home' })
    expect(a).toHaveFocus()
    // 포커스가 있는 항목에서 키보드 Enter — button 기본 동작으로 고른다.
    await userEvent.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledWith(ITEMS[0])
  })
})
