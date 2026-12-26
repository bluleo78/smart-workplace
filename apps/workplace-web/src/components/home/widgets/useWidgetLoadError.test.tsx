// 홈 위젯 공용 실패·끊김 판정(WP-3604) — 조회 여러 개를 묶었을 때의 전이를 순수 객체 쿼리로 본다.
import { renderHook } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'

import type { ListQueryWithLoading } from '@/hooks/useListUnavailable'

import { useWidgetLoadError } from './useWidgetLoadError'

/** 조회 상태 하나 — 기본은 「데이터를 받았고 쉬는 중」. 볼 필드만 바꿔 쓴다. */
function query(over: Partial<ListQueryWithLoading> = {}): ListQueryWithLoading {
  return {
    data: [],
    errorUpdateCount: 0,
    isPlaceholderData: false,
    fetchStatus: 'idle',
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: vi.fn(),
    ...over,
  }
}

const done = () => query()
/** 첫 데이터를 받기 전에 끊겨 멈춤. */
const paused = () => query({ data: undefined, fetchStatus: 'paused' })
/** 데이터 없이 받는 중. */
const fetching = () => query({ data: undefined, fetchStatus: 'fetching', isFetching: true, isLoading: true })
const failed = (over: Partial<ListQueryWithLoading> = {}) => query({ data: undefined, isError: true, errorUpdateCount: 1, ...over })
/** 앞 조회를 기다려 꺼져 있는 조회. */
const disabled = () => query({ data: undefined })

type Props = { queries: ListQueryWithLoading[]; key?: unknown }

function run(queries: ListQueryWithLoading[], key?: unknown) {
  const initialProps: Props = { queries, key }
  return renderHook((props: Props) => useWidgetLoadError(props.queries, props.key), { initialProps })
}

describe('useWidgetLoadError', () => {
  test('실패도 끊김도 아니면 null', () => {
    expect(run([done(), fetching()]).result.current).toBeNull()
  })

  test('빈 배열이면 null', () => {
    expect(run([]).result.current).toBeNull()
  })

  test('하나만 데이터 없이 멈춰도 interrupted·paused 가 참', () => {
    expect(run([done(), paused()]).result.current).toMatchObject({ interrupted: true, paused: true })
  })

  test('멈춘 뒤 받는 중이면 interrupted 는 참, paused 는 거짓, retrying 은 참', () => {
    const view = run([done(), paused()])
    view.rerender({ queries: [done(), fetching()] })
    expect(view.result.current).toMatchObject({ interrupted: true, paused: false, retrying: true })
  })

  test('멈춘 뒤 데이터를 받았어도 isLoading 이 남으면 retrying 은 참 — 단추를 잠근다', () => {
    const view = run([paused()])
    view.rerender({ queries: [query({ isLoading: true })] })
    expect(view.result.current).toMatchObject({ interrupted: true, paused: false, retrying: true })
  })

  test('실제로 멈춰 있으면 isLoading 이어도 받는 중으로 세지 않는다', () => {
    expect(run([query({ data: undefined, fetchStatus: 'paused', isLoading: true })]).result.current).toMatchObject({ paused: true, retrying: false })
  })

  test('받는 중인 것이 남지 않으면(모두 데이터) null', () => {
    const view = run([paused(), paused()])
    view.rerender({ queries: [done(), done()] })
    expect(view.result.current).toBeNull()
  })

  test('멈춘 뒤 앞 조회가 실패하고 뒤 조회가 꺼진 채(idle)면 interrupted 거짓 — 실패 안내', () => {
    const view = run([paused(), disabled()])
    view.rerender({ queries: [failed(), disabled()] })
    expect(view.result.current).toMatchObject({ interrupted: false, paused: false })
  })

  test('data 가 있어도 isLoading 이면 끊김을 잇는다', () => {
    const view = run([paused()])
    view.rerender({ queries: [query({ isLoading: true })] })
    expect(view.result.current).toMatchObject({ interrupted: true })
  })

  test('key 가 바뀌면 앞 끊김을 잇지 않는다', () => {
    const view = run([paused()], 'a')
    view.rerender({ queries: [fetching()], key: 'b' })
    expect(view.result.current).toBeNull()
  })

  test('실패만 있으면 onRetry 가 실패한 조회만 다시 부른다', () => {
    const ok = done()
    const bad = failed()
    run([ok, bad]).result.current?.onRetry()
    expect(bad.refetch).toHaveBeenCalledTimes(1)
    expect(ok.refetch).not.toHaveBeenCalled()
  })
})
