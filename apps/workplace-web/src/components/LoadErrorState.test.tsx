// 불러오기 실패 상태(WP-865) — 세 배치 모두 안내를 alert 로 알리고, 다시 시도는 다시 부르는 동안 잠긴다(초점은 남김, WP-881).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { LoadErrorState } from './LoadErrorState'

describe('LoadErrorState', () => {
  it.each(['block', 'inline', 'banner'] as const)('%s — 제목을 alert 로 보이고 다시 시도가 onRetry 를 부른다', (variant) => {
    const onRetry = vi.fn()
    render(<LoadErrorState variant={variant} title="공간 목록을 불러오지 못했습니다" onRetry={onRetry} testId="x" />)
    expect(screen.getByRole('alert')).toHaveTextContent('공간 목록을 불러오지 못했습니다')
    fireEvent.click(screen.getByTestId('x-retry'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('다시 부르는 중이면 누름을 무시하되 disabled 로 끄지 않는다 — 초점이 남게(WP-881)', () => {
    const onRetry = vi.fn()
    render(<LoadErrorState title="t" onRetry={onRetry} retrying testId="x" />)
    const button = screen.getByTestId('x-retry')
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(onRetry).not.toHaveBeenCalled()
  })

  // 요소를 통째로 흐리면 초점 링까지 옅어진다 — 글자·테두리 색만 옅게 하고, 끝나면 평소 모양으로(WP-3328).
  it('다시 부르는 중인 단추는 opacity 없이 색만 옅고, 끝나면 돌아온다', () => {
    const { rerender } = render(<LoadErrorState title="t" onRetry={() => {}} retrying testId="x" />)
    const button = screen.getByTestId('x-retry')
    expect(button).toHaveClass('text-foreground/50', 'cursor-progress', 'hover:bg-background', 'dark:hover:bg-input/30')
    expect(button).not.toHaveClass('opacity-50')
    rerender(<LoadErrorState title="t" onRetry={() => {}} retrying={false} testId="x" />)
    expect(button).not.toHaveClass('text-foreground/50')
  })

  // 전체 화면 실패 안내는 대표 제목(h1)이 필요하다 — 기본은 p(WP-3049)
  it('titleAs=h1 이면 block 제목이 h1 이고 기본은 제목 태그가 아니다', () => {
    const { rerender } = render(<LoadErrorState title="t" onRetry={() => {}} testId="x" />)
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    rerender(<LoadErrorState title="t" titleAs="h1" onRetry={() => {}} testId="x" />)
    expect(screen.getByRole('heading', { level: 1, name: 't' })).toBeInTheDocument()
  })

  it('보조 설명은 block 에만 보인다', () => {
    const { rerender } = render(<LoadErrorState title="t" description="잠시 뒤 다시" onRetry={() => {}} testId="x" />)
    expect(screen.getByText('잠시 뒤 다시')).toBeInTheDocument()
    rerender(<LoadErrorState variant="inline" title="t" description="잠시 뒤 다시" onRetry={() => {}} testId="x" />)
    expect(screen.queryByText('잠시 뒤 다시')).toBeNull()
  })

  // 표 행 안의 안내처럼 안내가 놓인 자리째 사라져도 부르는 쪽이 고른 요소로 초점이 간다(WP-2573)
  function DetachHarness({ failed, retrying }: { failed: boolean; retrying: boolean }) {
    return (
      <div>
        <button type="button">목표</button>
        {failed && (
          <div>
            <LoadErrorState variant="inline" title="실패" onRetry={() => {}} retrying={retrying} testId="err"
              focusAfterRetry={() => screen.getByRole('button', { name: '목표' })} />
          </div>
        )}
      </div>
    )
  }

  it('다시 부르던 중에 안내가 놓인 자리째 사라지면 focusAfterRetry 가 고른 요소로 초점을 옮긴다', async () => {
    const { rerender } = render(<DetachHarness failed retrying={false} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<DetachHarness failed retrying />)
    rerender(<DetachHarness failed={false} retrying={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '목표' })))
  })

  it('다시 부르던 중이 아닌데 자리째 사라지면(경로 이동 등) 초점을 옮기지 않는다', async () => {
    const { rerender } = render(<DetachHarness failed retrying={false} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<DetachHarness failed={false} retrying={false} />)
    // 옮긴다면 다음 프레임이다 — 두 프레임을 기다린 뒤 부재를 본다
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(document.body)
  })

  it('다시 부르던 중이어도 그사이 주소가 바뀌어 자리째 사라지면(뒤로 가기 등) 초점을 옮기지 않는다', async () => {
    const { rerender } = render(<DetachHarness failed retrying={false} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<DetachHarness failed retrying />)
    window.history.pushState({}, '', '/elsewhere-wp2573')
    rerender(<DetachHarness failed={false} retrying={false} />)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(document.body)
  })

  // 안내가 놓인 자리(부모)는 남고 안내만 사라지는 모양 — 안내가 먼저, 첫 조작 버튼이 뒤(WP-2580)
  function KeepAreaHarness({ failed, retrying, pick }: { failed: boolean; retrying: boolean; pick?: () => HTMLElement | null }) {
    return (
      <div data-testid="area">
        {failed && <LoadErrorState variant="inline" title="실패" retrying={retrying} onRetry={() => {}} testId="err" focusAfterRetry={pick} />}
        <button type="button">첫 조작</button>
      </div>
    )
  }
  const pickFirst = () => screen.getByRole('button', { name: '첫 조작' })

  it('다시 부르던 중이 아닌데 안내만 사라지면(자리는 남음) 초점을 옮기지 않는다(WP-2580)', async () => {
    const pick = vi.fn(pickFirst)
    const { rerender } = render(<KeepAreaHarness failed retrying={false} pick={pick} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<KeepAreaHarness failed={false} retrying={false} pick={pick} />)
    // 옮긴다면 다음 프레임이다 — 두 프레임을 기다린 뒤 부재를 본다
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(document.body)
    expect(pick).not.toHaveBeenCalled()
  })

  it('다시 시도 성공으로 안내만 사라지면(자리는 남음) 첫 조작 요소로 옮긴다(WP-2580)', async () => {
    const { rerender } = render(<KeepAreaHarness failed retrying={false} pick={pickFirst} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<KeepAreaHarness failed retrying pick={pickFirst} />)
    rerender(<KeepAreaHarness failed={false} retrying={false} pick={pickFirst} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 조작' })))
  })

  it('pick 없이도 다시 시도 성공으로 안내만 사라지면 기본 순서(안내 뒤 첫 조작 요소)로 옮긴다(WP-2580)', async () => {
    const { rerender } = render(<KeepAreaHarness failed retrying={false} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<KeepAreaHarness failed retrying />)
    rerender(<KeepAreaHarness failed={false} retrying={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 조작' })))
  })

  // 데이터 없이 실패한 호출처는 다시 부르는 순간 안내를 떼므로(TanStack status 가 pending 으로 되돌아감) retrying 렌더 없이 사라진다 —
  // 다시 시도를 눌렀다는 사실로 「성공으로 사라짐」을 가려야 한다(WP-2580)
  it('다시 시도를 누르자마자 안내가 떼어지면(retrying 렌더 없이, 자리는 남음) 첫 조작 요소로 옮긴다(WP-2580)', async () => {
    const { rerender } = render(<KeepAreaHarness failed retrying={false} pick={pickFirst} />)
    const retry = screen.getByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    rerender(<KeepAreaHarness failed={false} retrying={false} pick={pickFirst} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 조작' })))
  })

  it('다시 시도를 눌렀지만 다시 실패해(안내 유지) 그 뒤 안내만 사라지면 옮기지 않는다(WP-2580)', async () => {
    const pick = vi.fn(pickFirst)
    const { rerender } = render(<KeepAreaHarness failed retrying={false} pick={pick} />)
    const retry = screen.getByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    rerender(<KeepAreaHarness failed retrying pick={pick} />)
    rerender(<KeepAreaHarness failed retrying={false} pick={pick} />)
    rerender(<KeepAreaHarness failed={false} retrying={false} pick={pick} />)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(document.body)
    expect(pick).not.toHaveBeenCalled()
  })

  it('누른 뒤 retrying 렌더 없이 다음 렌더가 와(오프라인으로 멈춤 등) 안내가 남았다가 사라지면 옮기지 않는다(WP-2580 후속)', async () => {
    const pick = vi.fn(pickFirst)
    const { rerender } = render(<KeepAreaHarness failed retrying={false} pick={pick} />)
    const retry = screen.getByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    // 다시 부르기가 멈춰 retrying 이 한 번도 true 가 되지 않은 채 다음 렌더가 온다 — 누름 기억이 내려가야 한다
    rerender(<KeepAreaHarness failed retrying={false} pick={pick} />)
    rerender(<KeepAreaHarness failed={false} retrying={false} pick={pick} />)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(document.body)
    expect(pick).not.toHaveBeenCalled()
  })

  // 같은 자리에 다른 실패 안내가 남는 모양 — 다시 시도와 상관없이 사라져도 초점이 body 로 빠지지 않고 남은 안내의 다시 시도로 간다(WP-2580 후속)
  function TwoNoticesHarness({ first, extra = false }: { first: boolean; extra?: boolean }) {
    return (
      <div data-testid="area">
        {first && <LoadErrorState variant="inline" title="첫째 실패" onRetry={() => {}} testId="err-a" />}
        <LoadErrorState variant="inline" title="둘째 실패" onRetry={() => {}} testId="err-b" />
        <input aria-label="전환 대상" />
        {extra && <button type="button">새 버튼</button>}
      </div>
    )
  }

  it('다시 시도 없이 안내가 사라져도 같은 자리에 남은 다른 안내의 다시 시도로 초점을 옮긴다(WP-2580 후속)', async () => {
    const { rerender } = render(<TwoNoticesHarness first />)
    screen.getByTestId('err-a-retry').focus()
    rerender(<TwoNoticesHarness first={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('err-b-retry')))
  })

  it('다시 시도 없이 안내가 사라진 사이 화면 전환이 초점을 가져갔으면 남은 안내로 빼앗아 옮기지 않는다(WP-2580 후속)', async () => {
    const { rerender } = render(<TwoNoticesHarness first />)
    screen.getByTestId('err-a-retry').focus()
    rerender(<TwoNoticesHarness first={false} />)
    // 다음 프레임 전에 전환 쪽이 초점을 가져간다
    screen.getByLabelText('전환 대상').focus()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(screen.getByLabelText('전환 대상'))
  })

  it('다시 부르던 중이어도 그사이 주소가 바뀌면(뒤로 가기 등) 안내만 사라져도 옮기지 않는다(WP-2580)', async () => {
    const pick = vi.fn(pickFirst)
    const { rerender } = render(<KeepAreaHarness failed retrying={false} pick={pick} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<KeepAreaHarness failed retrying pick={pick} />)
    // 주소를 바꾸고 끝나면 되돌린다 — 뒤 테스트가 이 주소에서 시작하지 않게
    const before = window.location.href
    window.history.pushState({}, '', '/elsewhere-wp2580')
    try {
      rerender(<KeepAreaHarness failed={false} retrying={false} pick={pick} />)
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      expect(document.activeElement).toBe(document.body)
      expect(pick).not.toHaveBeenCalled()
    } finally {
      window.history.replaceState({}, '', before)
    }
  })

  // 누르자마자 안내가 떼어져 스켈레톤이 되는 호출처(데이터 없이 실패한 화면) — 머리말 단추로 먼저 옮기면 새 안내가 떠도 거기 남는다(WP-2587).
  // 부모 area 안에 [머리말 단추, 본문]. 본문은 failed(안내) → pending(조작 요소 없는 스켈레톤) → failed2(새 안내) 또는 loaded(첫 항목).
  // footer: 본문 뒤에 늘 있는 바닥 링크(「더 보기」 등) / pick: 호출처가 안내에 넘기는 focusAfterRetry
  function PendingHarness({
    phase,
    footer = false,
    pick,
    headerKey = 'h',
    top,
  }: {
    phase: 'failed' | 'pending' | 'empty' | 'failed2' | 'loaded' | 'text'
    footer?: boolean
    pick?: () => HTMLElement | null
    /** 바꾸면 머리말 단추가 새 DOM 으로 다시 그려진다(앞쪽 요소가 다시 만들어지는 경우) */
    headerKey?: string
    /** 안내 자리 앞(머리말 앞)에 더해지는 요소 — 자리 앞 다른 위젯의 실패 안내·새 단추 */
    top?: 'notice' | 'button'
  }) {
    return (
      <div>
        <input aria-label="바깥 입력" />
        <div data-testid="pending-area">
          {top === 'notice' && <LoadErrorState variant="inline" title="위 위젯 실패" onRetry={() => {}} retrying={false} testId="err-top" />}
          {top === 'button' && <button type="button">위 새 단추</button>}
          <button type="button" key={headerKey}>머리말</button>
          {phase === 'failed' && <LoadErrorState variant="inline" title="실패" onRetry={() => {}} retrying={false} testId="err" focusAfterRetry={pick} />}
          {phase === 'pending' && <div data-testid="skeleton" />}
          {/* empty: 불러오는 동안 아무것도 그리지 않는 호출처({isError && !isFetching && <Err/>}) */}
          {phase === 'failed2' && <LoadErrorState variant="inline" title="또 실패" onRetry={() => {}} retrying={false} testId="err" />}
          {phase === 'loaded' && <button type="button">첫 항목</button>}
          {phase === 'text' && <p>조작 요소 없는 글자 행</p>}
          {footer && <a href="#more">바닥 링크</a>}
        </div>
      </div>
    )
  }
  const twoFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  /** 누르기만 하고 안내를 떼지는 않은 채 시작한다(호출처가 곧바로 떼는 것은 rerender 로 흉내). */
  const press = (extra: Omit<React.ComponentProps<typeof PendingHarness>, 'phase'> = {}) => {
    const view = render(<PendingHarness phase="failed" {...extra} />)
    const retry = screen.getByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    return view
  }
  const retryFocused = () => expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }))

  // 다시 부르는 렌더(retrying)가 있었어도 내용이 비긴급 렌더(useDeferredValue)로 한 박자 늦게 그려지는 호출처(드라이브 목록, WP-2792) — WP-2870.
  // area 안에 [전체 선택(안내가 사라지는 렌더에 즉시 그려지는 머리 체크박스), 머리말, 안내 또는 첫 항목].
  function DeferredHarness({ phase }: { phase: 'failed' | 'retrying' | 'empty' | 'loaded' }) {
    return (
      <div data-testid="deferred-area">
        {(phase === 'empty' || phase === 'loaded') && <button type="button">전체 선택</button>}
        <button type="button">머리말</button>
        {(phase === 'failed' || phase === 'retrying') && (
          <LoadErrorState variant="inline" title="실패" onRetry={() => {}} retrying={phase === 'retrying'} testId="err" />
        )}
        {phase === 'loaded' && <button type="button">첫 항목</button>}
      </div>
    )
  }

  it('다시 부르는 렌더 뒤 안내가 사라졌는데 내용이 한 박자 늦게 그려지면(미뤄 그리는 목록) 그려진 뒤 첫 항목으로 옮긴다(WP-2870)', async () => {
    const view = render(<DeferredHarness phase="failed" />)
    const retry = screen.getByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    view.rerender(<DeferredHarness phase="retrying" />)
    view.rerender(<DeferredHarness phase="empty" />)
    await twoFrames()
    // 아직 내용이 없어도 초점은 body 로 빠지지 않는다
    expect(document.activeElement).not.toBe(document.body)
    view.rerender(<DeferredHarness phase="loaded" />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 항목' })))
  })

  // 누른 직후 안내가 떼어지면 기다리지 않고 곧바로 한 곳에 초점을 둔다(body 로 빠지지 않게) — 그 뒤 새 안내·새 내용이 오면 거기로 옮긴다(WP-2587 2차 수정 요청).
  it('누른 직후 스켈레톤이 되어도 초점이 body 로 빠지지 않고, 새 안내가 뜨면 그 다시 시도로 옮긴다(WP-2587)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="pending" />)
    await twoFrames()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '머리말' }))
    view.rerender(<PendingHarness phase="failed2" />)
    await waitFor(retryFocused)
  })

  it('누른 직후 스켈레톤이 되었다가 내용이 그려지면 안내 자리 뒤 첫 조작 요소(첫 항목)로 옮긴다(WP-2587)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="pending" />)
    await twoFrames()
    view.rerender(<PendingHarness phase="loaded" />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 항목' })))
  })

  // 리뷰 후속 — 안내 뒤에 이미 있던 바닥 링크에 두었어도 다시 실패해 새 안내가 뜨면 거기 남지 않는다.
  it('안내 뒤 바닥 링크에 초점을 두었어도 다시 실패해 새 안내가 뜨면 그 다시 시도로 옮긴다(WP-2587 리뷰 후속)', async () => {
    const view = press({ footer: true })
    view.rerender(<PendingHarness phase="pending" footer />)
    await twoFrames()
    expect(document.activeElement).toBe(screen.getByRole('link', { name: '바닥 링크' }))
    view.rerender(<PendingHarness phase="failed2" footer />)
    await waitFor(retryFocused)
  })

  it('기다리는 동안 머리말 단추가 다시 만들어져도 초점이 body 에 남지 않고, 새 안내가 뜨면 그 다시 시도로 옮긴다(WP-2587 리뷰 후속)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="pending" />)
    await twoFrames()
    view.rerender(<PendingHarness phase="pending" headerKey="h2" />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '머리말' })))
    view.rerender(<PendingHarness phase="failed2" headerKey="h2" />)
    await waitFor(retryFocused)
  })

  // 불러온 내용에 조작 요소가 없으면 새로 옮길 곳이 없다 — 이미 둔 곳(바닥 링크)에 그대로 남는다(10초 기다리지 않는다).
  it('불러온 내용에 조작 요소가 없으면 두었던 바닥 링크에 그대로 둔다(WP-2587 리뷰 후속)', async () => {
    const view = press({ footer: true })
    view.rerender(<PendingHarness phase="pending" footer />)
    await twoFrames()
    view.rerender(<PendingHarness phase="text" footer />)
    await twoFrames()
    expect(document.activeElement).toBe(screen.getByRole('link', { name: '바닥 링크' }))
  })

  // 2차 수정 요청 1~4 — 불러오는 동안 아무것도 안 그리는 호출처(자리표시 없음)
  it('불러오는 동안 아무것도 안 그려도 초점이 body 에 남지 않고, 다시 실패해 새 안내가 뜨면 그 다시 시도로 옮긴다(WP-2587 2차 수정 요청)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="empty" />)
    await twoFrames()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '머리말' }))
    view.rerender(<PendingHarness phase="failed2" />)
    await waitFor(retryFocused)
  })

  it('불러오는 동안 아무것도 안 그리다가 내용이 그려지면 안내 자리 뒤 첫 조작 요소(첫 항목)로 옮긴다(WP-2587 2차 수정 요청)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="empty" />)
    await twoFrames()
    view.rerender(<PendingHarness phase="loaded" />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 항목' })))
  })

  it('아무것도 안 그리고 바닥 링크만 남아 있어도 다시 실패해 새 안내가 뜨면 그 다시 시도로 옮긴다(WP-2587 2차 수정 요청)', async () => {
    const view = press({ footer: true })
    view.rerender(<PendingHarness phase="empty" footer />)
    await twoFrames()
    view.rerender(<PendingHarness phase="failed2" footer />)
    await waitFor(retryFocused)
  })

  // 3차 수정 요청 — 안내 자리 뒤 기존 내용에 두었으면 재조회로 행이 더해져도 맨 아래 새 행으로 튀지 않는다(#2480 은 처음 둔 곳에 남았다).
  it('안내 자리 뒤 기존 내용(바닥 링크)에 두었으면 새 행이 더해져도 거기 남는다(WP-2587 3차 수정 요청)', async () => {
    const view = press({ footer: true })
    view.rerender(<PendingHarness phase="empty" footer />)
    await twoFrames()
    const footer = screen.getByRole('link', { name: '바닥 링크' })
    expect(document.activeElement).toBe(footer)
    view.rerender(<PendingHarness phase="loaded" footer />)
    await twoFrames()
    expect(document.activeElement).toBe(footer)
  })

  it('안내 자리 앞 다른 위젯이 그사이 실패해 새 안내가 떠도 초점을 끌어가지 않는다(WP-2587 3차 수정 요청)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="pending" />)
    await twoFrames()
    const header = screen.getByRole('button', { name: '머리말' })
    expect(document.activeElement).toBe(header)
    view.rerender(<PendingHarness phase="pending" top="notice" />)
    await twoFrames()
    expect(document.activeElement).toBe(header)
  })

  it('focusAfterRetry 가 안내 자리 앞 새 요소를 돌려줘도 지켜보는 중에는 따르지 않는다(WP-2587 3차 수정 요청)', async () => {
    const pick = () => screen.queryByRole('button', { name: '위 새 단추' })
    const view = press({ pick })
    view.rerender(<PendingHarness phase="pending" pick={pick} />)
    await twoFrames()
    const header = screen.getByRole('button', { name: '머리말' })
    expect(document.activeElement).toBe(header)
    view.rerender(<PendingHarness phase="pending" pick={pick} top="button" />)
    await twoFrames()
    expect(document.activeElement).toBe(header)
  })

  it('낡은 focusAfterRetry 가 옛 요소에 두었어도 다시 실패해 새 안내가 뜨면 그 다시 시도로 옮긴다(WP-2587 2차 수정 요청)', async () => {
    const pick = () => document.querySelector<HTMLElement>('a[href="#more"]')
    const view = press({ footer: true, pick })
    view.rerender(<PendingHarness phase="empty" footer pick={pick} />)
    await twoFrames()
    expect(document.activeElement).toBe(screen.getByRole('link', { name: '바닥 링크' }))
    view.rerender(<PendingHarness phase="failed2" footer />)
    await waitFor(retryFocused)
  })

  // 2차 수정 요청 1 — 내용이 이미 그려진 채 안내만 사라지고 같은 데이터가 와 새 노드가 없어도 10초를 기다리지 않는다.
  it('내용이 이미 있는 채 안내만 사라져도(새 노드 없음, pick 없음) 곧바로 안내 자리 뒤 첫 조작 요소로 옮긴다(WP-2587 2차 수정 요청)', async () => {
    const { rerender } = render(<KeepAreaHarness failed retrying={false} />)
    const retry = screen.getByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    rerender(<KeepAreaHarness failed={false} retrying={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 조작' })), { timeout: 1000 })
  })

  // 2차 수정 요청 2 — 같은 area 에 다른 실패 안내가 남아 있으면 그 안내로 곧바로(10초 뒤가 아니다)
  it('누른 안내가 떼어졌는데 같은 area 에 다른 실패 안내가 남아 있으면 곧바로 그 다시 시도로 옮긴다(WP-2587 2차 수정 요청)', async () => {
    const { rerender } = render(<TwoNoticesHarness first />)
    const retryA = screen.getByTestId('err-a-retry')
    retryA.focus()
    fireEvent.click(retryA)
    rerender(<TwoNoticesHarness first={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('err-b-retry')), { timeout: 1000 })
  })

  it('기다리는 동안 사용자가 초점을 옮겼으면(입력 칸 focus) 내용이 그려져도 건드리지 않는다(WP-2587)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="pending" />)
    await twoFrames()
    const input = screen.getByLabelText('바깥 입력')
    input.focus()
    view.rerender(<PendingHarness phase="loaded" />)
    await twoFrames()
    expect(document.activeElement).toBe(input)
  })

  // 코드 리뷰: 처음 둔 뒤 우연히 더해진 노드에 초점을 빼앗기지 않게 — 사용자가 만지기 시작하면 지켜보기를 끝낸다.
  it('지켜보는 중 사용자가 키를 누르기 시작하면 그 뒤 내용이 그려져도 초점을 옮기지 않는다(WP-2587 리뷰)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="pending" />)
    await twoFrames()
    const header = screen.getByRole('button', { name: '머리말' })
    expect(document.activeElement).toBe(header)
    // 보조 키만 눌린 것은 무시한다 — 그 뒤에도 지켜보기는 계속된다
    fireEvent.keyDown(header, { key: 'Shift' })
    fireEvent.keyDown(header, { key: 'ArrowDown' })
    view.rerender(<PendingHarness phase="loaded" />)
    await twoFrames()
    expect(document.activeElement).toBe(header)
  })

  it('보조 키(Shift)만 눌렀을 때는 지켜보기를 끝내지 않아 내용이 그려지면 첫 항목으로 옮긴다(WP-2587 리뷰)', async () => {
    const view = press()
    view.rerender(<PendingHarness phase="pending" />)
    await twoFrames()
    fireEvent.keyDown(screen.getByRole('button', { name: '머리말' }), { key: 'Shift' })
    view.rerender(<PendingHarness phase="loaded" />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 항목' })))
  })

  // 코드 리뷰: 같은 area 의 다른 실패 안내 단추에 두었으면 그 안내가 이어받는다 — 이쪽이 계속 지켜보다 초점을 빼앗지 않는다.
  it('같은 area 의 다른 안내 다시 시도에 초점을 두었으면 그 뒤 새 노드가 더해져도 옮기지 않는다(WP-2587 리뷰)', async () => {
    const { rerender } = render(<TwoNoticesHarness first />)
    const retryA = screen.getByTestId('err-a-retry')
    retryA.focus()
    fireEvent.click(retryA)
    rerender(<TwoNoticesHarness first={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('err-b-retry')))
    rerender(<TwoNoticesHarness first={false} extra />)
    await twoFrames()
    expect(document.activeElement).toBe(screen.getByTestId('err-b-retry'))
  })

  // 코드 리뷰: 지켜보는 중에는 area 밖 요소(포털·사이드바)를 focusAfterRetry 가 돌려줘도 받지 않는다.
  it('focusAfterRetry 가 area 밖 요소를 돌려줘도 지켜보는 중에는 따르지 않고 새 내용(첫 항목)으로 옮긴다(WP-2587 리뷰)', async () => {
    const pick = () => screen.queryByLabelText('바깥 입력')
    const view = press({ pick })
    view.rerender(<PendingHarness phase="pending" pick={pick} />)
    await twoFrames()
    view.rerender(<PendingHarness phase="loaded" pick={pick} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '첫 항목' })))
  })

  it('기다리는 동안 area 가 사라지면(언마운트) 상한이 지나도 아무 일도 없다(WP-2587)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const view = press()
      view.rerender(<PendingHarness phase="pending" />)
      await twoFrames()
      view.unmount()
      vi.advanceTimersByTime(10_000)
      expect(document.activeElement).toBe(document.body)
    } finally {
      vi.useRealTimers()
    }
  })

  it('10초가 지나면 지켜보기를 끝내 그 뒤 더해진 내용으로는 초점을 옮기지 않는다(WP-2587)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const view = press()
      view.rerender(<PendingHarness phase="pending" />)
      await twoFrames()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '머리말' }))
      vi.advanceTimersByTime(10_000)
      view.rerender(<PendingHarness phase="loaded" />)
      await twoFrames()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '머리말' }))
    } finally {
      vi.useRealTimers()
    }
  })

  // axios 오류 모양 — userFacingServerMessage 가 읽는 최소 형태.
  const serverError = (status: number, message: string) =>
    Object.assign(new Error('x'), { isAxiosError: true, response: { status, data: { message } } })
  const CRED = '메일 계정 비밀번호를 읽지 못했습니다 — 메일 계정 설정에서 비밀번호를 다시 입력해 주세요'

  it('서버 문구가 있으면 block 설명을 그 문구로 바꾼다', () => {
    render(<LoadErrorState title="t" error={serverError(502, CRED)} onRetry={() => {}} testId="x" />)
    expect(screen.getByText(CRED)).toBeInTheDocument()
    expect(screen.queryByText(/일시적인 문제일 수 있습니다/)).toBeNull()
  })

  it('5xx 내부 영문 문구면 기본 설명', () => {
    render(<LoadErrorState title="t" error={serverError(500, 'Internal Server Error')} onRetry={() => {}} testId="x" />)
    expect(screen.getByText(/일시적인 문제일 수 있습니다/)).toBeInTheDocument()
  })

  it('4xx 라도 한글 없는 프레임워크 문구면 기본 설명', () => {
    render(<LoadErrorState title="t" error={serverError(403, 'Access Denied')} onRetry={() => {}} testId="x" />)
    expect(screen.getByText(/일시적인 문제일 수 있습니다/)).toBeInTheDocument()
    expect(screen.queryByText('Access Denied')).toBeNull()
  })

  it('error 가 없으면 기본 설명', () => {
    render(<LoadErrorState title="t" onRetry={() => {}} testId="x" />)
    expect(screen.getByText(/일시적인 문제일 수 있습니다/)).toBeInTheDocument()
  })

  it.each(['banner', 'inline'] as const)('%s 도 서버 문구를 보인다', (variant) => {
    render(<LoadErrorState variant={variant} title="t" error={serverError(502, CRED)} onRetry={() => {}} testId="x" />)
    expect(screen.getByTestId('x')).toHaveTextContent(CRED)
  })

  it.each(['block', 'inline', 'banner'] as const)('%s — action 을 다시 시도 앞에 둔다', (variant) => {
    render(<LoadErrorState variant={variant} title="t" action={<a href="/settings/mail">메일 계정 설정</a>} onRetry={() => {}} testId="x" />)
    const link = screen.getByRole('link', { name: '메일 계정 설정' })
    const retry = screen.getByTestId('x-retry')
    expect(link.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  // WP-2578 리뷰 후속: 좁은 폭에서 단추 묶음이 다음 줄로 내려가게 — 해결 단추가 있는 배너만 줄바꿈을 허용하고 해결 단추·다시 시도를 한 묶음으로 둔다
  // (jsdom 은 배치를 재지 않으므로 줄바꿈 클래스와 묶음 구조를 본다. 실제 폭은 라이브 캡처로 확인).
  it('해결 단추가 있는 banner 는 줄바꿈을 허용하고 해결 단추와 다시 시도를 한 묶음으로 둔다', () => {
    render(<LoadErrorState variant="banner" title="t" action={<a href="/settings/mail">메일 계정 설정</a>} onRetry={() => {}} testId="x" />)
    expect(screen.getByTestId('x')).toHaveClass('flex-wrap')
    const actions = screen.getByTestId('x-actions')
    expect(within(actions).getByRole('link', { name: '메일 계정 설정' })).toBeInTheDocument()
    expect(within(actions).getByTestId('x-retry')).toBeInTheDocument()
  })

  // 해결 단추가 없는 배너(내 할 일·사이클 등)는 한 줄 배치 그대로 — 줄바꿈·단추 묶음을 만들지 않는다(WP-2076 한 줄 높이 유지).
  it('해결 단추가 없는 banner 는 줄바꿈 없이 한 줄 배치를 지킨다', () => {
    render(<LoadErrorState variant="banner" title="t" onRetry={() => {}} testId="x" />)
    expect(screen.getByTestId('x')).not.toHaveClass('flex-wrap')
    expect(screen.queryByTestId('x-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId('x-retry')).toBeInTheDocument()
  })

  // WP-3401 — 다시 부르기가 연결 끊김으로 멈춘 상태. 오류처럼 보이지 않고, 같은 단추가 남되 눌러도 아무 일이 없다.
  it('inline — paused 면 흐린 제목·aria-disabled 단추이고 누름을 무시하며 스피너가 없다(WP-3401)', () => {
    const onRetry = vi.fn()
    const view = render(<LoadErrorState variant="inline" title="끊김" onRetry={onRetry} testId="x" />)
    const button = screen.getByRole('button', { name: '다시 시도' })
    expect(screen.getByText('끊김')).toHaveClass('text-destructive')

    view.rerender(<LoadErrorState variant="inline" title="끊김" onRetry={onRetry} testId="x" paused />)
    expect(screen.getByRole('button', { name: '다시 시도' })).toBe(button)
    expect(screen.getByText('끊김')).toHaveClass('text-muted-foreground')
    expect(screen.getByText('끊김')).not.toHaveClass('text-destructive')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toHaveAttribute('aria-busy')
    expect(button.querySelector('.animate-spin')).toBeNull()
    fireEvent.click(button)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('block 이 paused 면 alert 로 읽지 않고 단추를 잠근다(WP-3473)', () => {
    const onRetry = vi.fn()
    render(<LoadErrorState title="끊김" onRetry={onRetry} testId="x" paused />)
    expect(screen.getByTestId('x')).not.toHaveAttribute('role')
    expect(screen.getByTestId('x').querySelector('svg')).toHaveClass('text-muted-foreground')
    const button = screen.getByRole('button', { name: '다시 시도' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(button)
    expect(onRetry).not.toHaveBeenCalled()
  })

  // 다시 연결돼 받는 동안(paused 아님)에도 끊김 문구가 남는다 — 그 순간 오류색·alert 로 바뀌지 않는다(WP-3473).
  it.each(['block', 'inline'] as const)('%s — muted 면 받는 중에도 오류색이 아니다(WP-3473)', (variant) => {
    render(<LoadErrorState variant={variant} title="끊김" onRetry={() => {}} retrying muted testId="x" />)
    const root = screen.getByTestId('x')
    expect(root.querySelector('.text-destructive')).toBeNull()
    if (variant === 'block') expect(root).not.toHaveAttribute('role')
    else expect(root).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-busy', 'true')
  })
})
