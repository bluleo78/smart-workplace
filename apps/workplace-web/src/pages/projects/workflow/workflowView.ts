// 워크플로우 탭의 보기 값 — 화면 파일이 컴포넌트만 내보내도록(react-refresh) 순수 함수는 따로 둔다.
/** 워크플로우 탭의 보기 — 한 단 탭으로 고른다. */
export type WorkflowView = 'graph' | 'yaml' | 'runs' | 'versions'

/** 주소 `?view=` 값을 보기로 바꾼다 — 기본은 그래프, 예전 `editor` 와 모르는 값도 그래프로 연다(순수 함수). */
export function workflowViewFromParam(value: string | null): WorkflowView {
  return value === 'yaml' || value === 'runs' || value === 'versions' ? value : 'graph'
}

/**
 * 워크플로우 탭 주소(검색 파라미터) 조립 한 곳(WP-2091) — 보기 전환(setView)과 서랍 「최근 실행」 링크가 같은 규칙을 쓴다.
 * current 를 복사해 view·run·node(실행 보기의 노드 거르기)만 바꾼다(`?workflow=` 등 나머지는 지킨다 — 통째로 바꾸면 고른 워크플로우가 사라진다).
 * - view: 주어지면 `?view=` 를 쓴다. 실행(runs)이 아닌 보기로 가면 run·runsView 를 지운다(실행을 떠나면 그 상태도 버린다).
 * - run: 문자열이면 그 실행을 열고, null 이면 실행 선택을 푼다. 주어지면(바꾸면) 모아 보기(runsView)는 항상 지운다.
 */
export function workflowTabSearch(
  current: URLSearchParams,
  patch: { view?: string; run?: string | null; node?: string | null },
): URLSearchParams {
  const params = new URLSearchParams(current)
  if (patch.view !== undefined) params.set('view', patch.view)
  if (patch.run !== undefined) {
    if (patch.run === null) params.delete('run')
    else params.set('run', patch.run)
    params.delete('runsView')
  }
  if (patch.node !== undefined) {
    if (patch.node === null) params.delete('node')
    else params.set('node', patch.node)
  }
  if (patch.view !== undefined && patch.view !== 'runs') {
    params.delete('node')
    params.delete('run')
    params.delete('runsView')
  }
  return params
}

/**
 * 주소 node 값을 실행 보기의 노드 거르기 값으로 읽는다 — 빈 값만 null.
 * 게시본 모델에 없는 키도 그대로 거른다(WP-2179 리뷰): 서버는 어떤 노드 키든 받고, 버리면 서랍 「모두 보기」로 왔는데 전체 실행이 보여
 * 그 노드의 실행으로 오해한다(옛 버전에만 있던 노드 등).
 */
export function runsNodeFromParam(params: URLSearchParams): string | null {
  const node = params.get('node')
  return node ? node : null
}

/**
 * 실행 필터 「노드」 select 의 항목 — 게시본의 일하는 노드(시작·끝 제외). 지금 거르는 키가 그 안에 없으면(시작·끝·모델에 없는 키)
 * 키 글자로 한 항목을 앞에 더한다 — 없으면 select 가 「노드: 전체」로 보여 실제 거름과 어긋난다.
 */
export function runNodeFilterOptions(
  nodes: { key: string; name?: string | null; type: string }[],
  selected: string | undefined,
): { value: string; label: string }[] {
  const options = nodes.filter((n) => n.type !== 'start' && n.type !== 'end').map((n) => ({ value: n.key, label: n.name ?? n.key }))
  if (selected && !options.some((o) => o.value === selected)) options.unshift({ value: selected, label: selected })
  return options
}
