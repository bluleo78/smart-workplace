import { describe, expect, it } from 'vitest'

import { holdEditorMount, isConfirmedLoad, trackConfirmedLoad, trackGoneError, trackNetworkArrival, wikiPageViewMode } from './wikiPageViewMode'

// 노트 본문 자리 분기 — 특히 이 화면에서 불러온 노트가 재조회에서 실패(삭제 SSE 뒤 404 등)해도 에디터를 갈아치우지 않는다(WP-296).
describe('wikiPageViewMode', () => {
  const base = { pageId: 7, isLoading: false, isError: false, dataId: 7 as number | undefined, loadedInThisView: true }

  it('선택한 노트가 없으면 빈 상태', () =>
    expect(wikiPageViewMode({ ...base, pageId: null, dataId: undefined, loadedInThisView: false })).toBe('empty'))
  it('처음 불러오는 중이면 skeleton', () =>
    expect(wikiPageViewMode({ ...base, isLoading: true, dataId: undefined, loadedInThisView: false })).toBe('loading'))
  it('처음부터 못 불러오면 오류 화면', () =>
    expect(wikiPageViewMode({ ...base, isError: true, dataId: undefined, loadedInThisView: false })).toBe('error'))
  it('불러왔는데 데이터가 없으면 오류 화면', () =>
    expect(wikiPageViewMode({ ...base, dataId: undefined, loadedInThisView: false })).toBe('error'))
  it('불러온 노트는 에디터', () => expect(wikiPageViewMode(base)).toBe('editor'))
  // 노트를 바꾼 직후 예전 노트의 데이터가 남아 있어도 그것으로 에디터를 그리지 않는다.
  it('다른 노트의 데이터면 에디터가 아니다', () => {
    expect(wikiPageViewMode({ ...base, dataId: 8, isLoading: true })).toBe('loading')
    expect(wikiPageViewMode({ ...base, dataId: 8, isError: true })).toBe('error')
  })
  // 에디터를 오류 화면으로 바꾸면 화면의 내용·동기화 안내(삭제됨·권한 없음)가 함께 사라진다 — 에디터가 그 상태를 직접 알린다.
  it('이 화면에서 불러온 노트가 재조회에서 실패해도 에디터를 유지한다', () =>
    expect(wikiPageViewMode({ ...base, isError: true })).toBe('editor'))
  // 캐시는 다시 열 때 바로 그려 빠르게 보이되(재조회 진행 중), 확인 전이므로 실패하면 오류 화면이다.
  it('캐시로 다시 연 노트는 재조회 중에도 바로 에디터', () =>
    expect(wikiPageViewMode({ ...base, loadedInThisView: false })).toBe('editor'))
  // 다른 노트에 갔다 돌아오는 사이 지워진 노트 — 캐시만 있고 이 화면에서 확인한 적이 없으므로 #788 오류 화면으로 간다.
  it('캐시로 다시 연 노트가 재조회에서 실패하면 오류 화면', () =>
    expect(wikiPageViewMode({ ...base, isError: true, loadedInThisView: false })).toBe('error'))
  // WP-3050: 404·403 이 아닌 실패는 다시 시도가 있는 실패 안내 — 다시 부르는 중(pending → loading)에도 그대로.
  it('404·403 이 아닌 첫 조회 실패는 load-error', () =>
    expect(wikiPageViewMode({ ...base, isError: true, dataId: undefined, loadedInThisView: false, failureIsGone: false })).toBe('load-error'))
  it('실패 뒤 다시 부르는 중에도 load-error', () =>
    expect(wikiPageViewMode({ ...base, isLoading: true, dataId: undefined, loadedInThisView: false, failureIsGone: false })).toBe('load-error'))
  it('404·403 실패는 그대로 오류 화면', () =>
    expect(wikiPageViewMode({ ...base, isError: true, dataId: undefined, loadedInThisView: false, failureIsGone: true })).toBe('error'))
  it('이 화면에서 불러온 노트는 5xx 재조회 실패에도 에디터 유지(WP-296)', () =>
    expect(wikiPageViewMode({ ...base, isError: true, failureIsGone: false })).toBe('editor'))
})

// 이 화면에서 "불러온 것으로 확인"하는 시점 — 캐시가 아니라 이번 조회가 성공으로 끝났을 때만.
describe('isConfirmedLoad', () => {
  const ok = { pageId: 7, dataId: 7, isSuccess: true, isFetching: false }
  it('조회가 성공으로 끝나고 같은 노트면 확인', () => expect(isConfirmedLoad(ok)).toBe(true))
  it('캐시를 보여 주며 재조회 중이면 아직 아님', () => expect(isConfirmedLoad({ ...ok, isFetching: true })).toBe(false))
  it('실패했으면 아님', () => expect(isConfirmedLoad({ ...ok, isSuccess: false })).toBe(false))
  it('다른 노트의 데이터면 아님', () => expect(isConfirmedLoad({ ...ok, dataId: 8 })).toBe(false))
  it('노트 미선택이면 아님', () => expect(isConfirmedLoad({ ...ok, pageId: null })).toBe(false))
})

// 방문 단위 확인 — 같은 화면 인스턴스가 다른 노트(또는 노트 없음)를 거쳐 돌아오면 확인을 처음부터 다시 받아야 한다(WP-296).
describe('trackConfirmedLoad', () => {
  const ok = { pageId: 19, dataId: 19, isSuccess: true, isFetching: false }
  const fetching = { ...ok, isFetching: true }
  const initial = { pageId: null, confirmed: false }

  it('조회가 끝나면 이 방문을 확인한다', () =>
    expect(trackConfirmedLoad({ pageId: 19, confirmed: false }, ok)).toEqual({ pageId: 19, confirmed: true }))
  it('바뀐 게 없으면 같은 객체(렌더 중 갱신 루프 방지)', () => {
    const s = { pageId: 19, confirmed: true }
    expect(trackConfirmedLoad(s, ok)).toBe(s)
  })
  it('노트가 바뀌면 확인을 버린다', () =>
    expect(trackConfirmedLoad({ pageId: 19, confirmed: true }, { ...fetching, pageId: 20, dataId: undefined })).toEqual({
      pageId: 20,
      confirmed: false,
    }))
  // 19 확인 → 스페이스 첫 화면(노트 없음) → 다시 19(캐시로 재조회 중) — 예전 확인을 되살리지 않는다.
  it('노트 없음을 거쳐 같은 노트로 돌아와도 다시 확인 전이다', () => {
    let s = trackConfirmedLoad(initial, ok)
    s = trackConfirmedLoad(s, { pageId: null, dataId: undefined, isSuccess: false, isFetching: false })
    s = trackConfirmedLoad(s, fetching)
    expect(s).toEqual({ pageId: 19, confirmed: false })
  })
  it('확인 뒤 재조회가 실패해도 확인은 유지한다', () => {
    const s = { pageId: 19, confirmed: true }
    expect(trackConfirmedLoad(s, { ...ok, isSuccess: false })).toBe(s)
  })
})

describe('trackNetworkArrival — 네트워크 도착 추적(WP-2790)', () => {
  const init = { pageId: null, sawLoading: false }

  it('불러오는 중을 보면 참이 되고, 이후 도착해도 유지한다', () => {
    const loading = trackNetworkArrival(init, { pageId: 5, isLoading: true })
    expect(loading).toEqual({ pageId: 5, sawLoading: true })
    expect(trackNetworkArrival(loading, { pageId: 5, isLoading: false })).toBe(loading)
  })

  it('캐시에서 바로 나온 노트(불러오는 중을 보지 않음)는 거짓이다', () => {
    const cached = trackNetworkArrival(init, { pageId: 5, isLoading: false })
    expect(cached).toEqual({ pageId: 5, sawLoading: false })
    expect(trackNetworkArrival(cached, { pageId: 5, isLoading: false })).toBe(cached)
  })

  it('노트가 바뀌면 초기화한다 — 이전 노트의 불러오는 중이 새 노트로 새지 않는다', () => {
    const loadedA = { pageId: 5, sawLoading: true }
    expect(trackNetworkArrival(loadedA, { pageId: 6, isLoading: false })).toEqual({ pageId: 6, sawLoading: false })
  })
})

describe('holdEditorMount — 에디터 마운트 지연(WP-2790)', () => {
  it('네트워크로 처음 도착했고 미룬 노트가 비어 있으면 미룬다', () => {
    expect(holdEditorMount({ sawLoading: true, deferredPageId: undefined })).toBe(true)
    expect(holdEditorMount({ sawLoading: true, deferredPageId: null })).toBe(true)
  })

  it('캐시에서 바로 나온 노트는 미룬 값이 비어 있어도 미루지 않는다(오류·공간 첫 화면에서 돌아올 때)', () => {
    expect(holdEditorMount({ sawLoading: false, deferredPageId: undefined })).toBe(false)
  })

  it('미룬 값이 따라잡았거나 이전 노트면 미루지 않는다', () => {
    expect(holdEditorMount({ sawLoading: true, deferredPageId: 10 })).toBe(false)
  })
})

// 지워졌거나 볼 수 없게 된 실패는 성공할 때까지 남는다(WP-3636) — 잠깐의 서버 오류로 지워진 HTML 문서가 되살아나지 않게.
describe('trackGoneError', () => {
  const notFound = new Error('404')
  const forbidden = new Error('403')
  const gone = { pageId: 7, error: notFound }

  it('없음·권한 없음 실패를 기억하고, 새로 온 것으로 바꾼다', () => {
    expect(trackGoneError({ pageId: 7, error: null }, { pageId: 7, isSuccess: false, goneError: notFound })).toEqual(gone)
    expect(trackGoneError(gone, { pageId: 7, isSuccess: false, goneError: forbidden })).toEqual({ pageId: 7, error: forbidden })
  })
  it('그 뒤 다른 실패에는 그대로 둔다 — 같은 객체라 다시 그리지 않는다', () =>
    expect(trackGoneError(gone, { pageId: 7, isSuccess: false, goneError: null })).toBe(gone))
  it('조회가 성공하거나 노트가 바뀌면 버린다', () => {
    expect(trackGoneError(gone, { pageId: 7, isSuccess: true, goneError: null })).toEqual({ pageId: 7, error: null })
    expect(trackGoneError(gone, { pageId: 8, isSuccess: false, goneError: null })).toEqual({ pageId: 8, error: null })
  })
})
