// 노트 버전 미리보기의 변경 표시 배치·멘션 라벨 — WP-2429(wiki-revisions E2E 의 표 셀·멘션 시나리오를 옮김, WP-324).
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { WikiRevisionPreview } from './WikiRevisionPreview'

/** 멘션 칩 라벨 조회를 준 채 미리보기를 그린다. */
function show(body: string, compareTo: string, mentions: unknown[] = []) {
  renderScreen(<WikiRevisionPreview pageId={282} title="판" body={body} compareTo={compareTo} showDiff />, {
    handlers: [http.get('/api/v1/wiki/pages/:id/mentions', () => HttpResponse.json(mentions))],
  })
  return screen.findByTestId('wiki-revision-preview')
}

describe('WikiRevisionPreview 변경 표시', () => {
  test('표 셀 하나만 바뀐 판은 그 셀(td) 안만 강조하고 표·행 통째 지움·추가는 없다', async () => {
    const table = (status: string) =>
      ['## 일정', '| 단계 | 담당 | 상태 |', '| --- | --- | --- |', '| 서버 스냅샷 정책 정리 | 박민수 | 완료 |', `| 데스크톱 버전 기록 패널 | 이영희 | ${status} |`].join('\n')
    const p = await show(table('디자이너 리뷰 예정'), table('디자이너 리뷰 진행 중'))
    await waitFor(() => expect(p.querySelectorAll('.wiki-diff-removed, .wiki-diff-added')).toHaveLength(2))
    expect(p.querySelectorAll('table')).toHaveLength(1)
    // 지운 낱말·새 낱말은 그 셀(td) 안에만 있다.
    const cell = p.querySelectorAll('tr')[2].querySelectorAll('td')[2]
    expect(cell.querySelector('.wiki-diff-removed')).toHaveTextContent('예정')
    expect(cell.querySelector('.wiki-diff-added')).toHaveTextContent('진행 중')
    // 표·행 통째 표시는 없다(예전엔 표 전체 취소선 + 새 표가 나란히 보였다).
    expect(p.querySelectorAll('table.wiki-diff-removed, table.wiki-diff-added, tr.wiki-diff-removed, tr.wiki-diff-added')).toHaveLength(0)
    expect(p.querySelectorAll('tr')[1]).toHaveTextContent('서버 스냅샷 정책 정리박민수완료')
  })

  test('대상만 바뀐 멘션은 새 멘션을 칩과 같은 라벨로 보이고, 모르는 대상은 칩과 같은 대체 라벨이다', async () => {
    // v5 → 라이브: 첫 문단 멘션은 라벨을 아는 사람(7)으로, 둘째 문단 멘션은 라벨 목록에 없는 사람(99)으로 바뀌었다.
    const live = '담당 <@7> 이 정리했다.\n\n검토 <@99> 이 확인했다.'
    const v5 = '담당 <@11> 이 정리했다.\n\n검토 <@7> 이 확인했다.'
    const p = await show(v5, live, [{ type: 'USER', id: 7, label: '앨리스 (제품기획)', spaceId: null, projectKey: null, number: null, inaccessible: false }])
    // 추가 글자 위젯 — 예전엔 멘션이 "@" 한 글자로만 보였다. 라벨 조회가 늦게 와도 실제 라벨로 다시 그린다.
    await waitFor(() => expect([...p.querySelectorAll('span.wiki-diff-added')].map((e) => e.textContent)).toEqual(['@앨리스 (제품기획)', '@사용자 99']))
    // 지운 멘션은 보는 판의 칩 그대로(취소선) — 칩도 같은 라벨 규칙이다.
    expect([...p.querySelectorAll('[data-mtype].wiki-diff-removed, .wiki-diff-removed [data-mtype]')].map((e) => e.textContent)).toEqual(['@사용자 11', '@앨리스 (제품기획)'])
  })
})

/** 판과 변경 표시를 바꿔 다시 그리는 화면 — 버전 기록에서 다른 판을 고르는 것과 같다. */
function SwitchingPreview() {
  const [next, setNext] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setNext(true)}>
        다음 판
      </button>
      <WikiRevisionPreview pageId={282} title="판" body={next ? '둘째 판' : '첫 판'} compareTo={next ? '셋째 판' : null} showDiff={next} />
    </>
  )
}

/** 읽기 전용 본문은 이름 있는 문서 하나로 읽히고 입력란은 없다. */
function expectReadonlyBody(body: HTMLElement) {
  expect(body).toHaveClass('ProseMirror')
  expect(body).not.toHaveAttribute('aria-multiline')
  expect(body).not.toHaveAttribute('aria-readonly')
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
}

describe('WikiRevisionPreview 접근 이름(WP-3263)', () => {
  test('미리보기 본문은 이름 없는 입력란이 아니라 「페이지 본문」 문서로 읽히고, 판과 변경 표시가 바뀌어도 그대로다', async () => {
    const { user } = renderScreen(<SwitchingPreview />, {
      handlers: [http.get('/api/v1/wiki/pages/:id/mentions', () => HttpResponse.json([]))],
    })
    const body = await screen.findByRole('document', { name: '페이지 본문' })
    await waitFor(() => expect(body).toHaveTextContent('첫 판'))
    expectReadonlyBody(body)

    await user.click(screen.getByRole('button', { name: '다음 판' }))
    const redrawn = screen.getByRole('document', { name: '페이지 본문' })
    await waitFor(() => expect(redrawn).toHaveTextContent('둘째'))
    expectReadonlyBody(redrawn)
  })
})
