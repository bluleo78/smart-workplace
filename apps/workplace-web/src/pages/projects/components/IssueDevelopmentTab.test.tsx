// 이슈 「개발」 탭 목록 컴포넌트 테스트(WP-2341) — 응답(IssueDevelopment) → 문구·링크·순서로 브라우저 없이 판정된다.
import { screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { IssueDevelopment } from '@/types/issueDevelopment'

import { createDevBranch, createDevCommit, createDevMergeRequest, createIssueDevelopment } from '../../../../e2e/factories/issueDevelopment.factory'
import { IssueDevelopmentTab } from './IssueDevelopmentTab'

// 빌더는 E2E 와 같은 factory 를 쓰되 이 파일의 기존 이름(mr·branch·commit·data)으로 줄여 쓴다.
const mr = createDevMergeRequest
const branch = createDevBranch
const commit = createDevCommit
const data = createIssueDevelopment

const show = (d: IssueDevelopment, order: 'oldest' | 'newest' = 'oldest') =>
  renderScreen(<IssueDevelopmentTab data={d} order={order} />, { path: '/projects/WP/issues/1' })

describe('IssueDevelopmentTab', () => {
  test('세 목록이 비면 빈 상태 문구 한 줄만 보이고 목록이 없다', () => {
    show(data())
    expect(screen.getByTestId('issue-development-empty')).toHaveTextContent('연결된 브랜치·커밋·MR 없음')
    expect(screen.queryByRole('list')).toBeNull()
    // 토스트 영역 region 은 있으므로 섹션 이름으로만 확인한다.
    for (const name of ['머지 리퀘스트', '브랜치', '커밋']) expect(screen.queryByRole('region', { name })).toBeNull()
  })

  test('MR 줄에 상태·번호·제목·브랜치 방향·파이프라인·시각이 보이고 링크는 새 창 + noopener 다', () => {
    show(data({ mergeRequests: [mr()] }))
    const list = screen.getByRole('list', { name: '머지 리퀘스트' })
    const link = within(list).getByRole('link', { name: /WP-12 로그인 개선/ })
    expect(link).toHaveAttribute('href', 'https://gitlab.example.com/g/p/-/merge_requests/128')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(link).toHaveTextContent('열림')
    expect(link).toHaveTextContent('!128')
    expect(link).toHaveTextContent('main ← feat/wp-12-x')
    expect(link).toHaveTextContent('통과')
    expect(link).toHaveTextContent('2026-12-04 09:22')
    expect(screen.getByRole('region', { name: '머지 리퀘스트' })).toHaveTextContent('머지 리퀘스트 1')
  })

  test.each([['javascript:alert(1)'], [null]])('주소가 %s 이면 링크 없이 글자만 보인다', (url) => {
    show(data({ mergeRequests: [mr({ url })], branches: [branch({ url })], commits: [commit({ url })] }))
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('WP-12 로그인 개선')).toBeInTheDocument()
    expect(screen.getByText('WP-12 로그인 오류 수정')).toBeInTheDocument()
  })

  test('커밋 줄에 짧은 해시 7자·제목·작성자가 보이고 작성자가 null 이면 생략한다', () => {
    show(data({ commits: [commit(), commit({ sha: '1111111999', title: '작성자 없음', author: null })] }))
    const items = within(screen.getByRole('list', { name: '커밋' })).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('abcdef1')
    expect(items[0]).not.toHaveTextContent('abcdef12')
    expect(items[0]).toHaveTextContent('WP-12 로그인 오류 수정')
    expect(items[0]).toHaveTextContent('박개발')
    expect(items[1]).toHaveTextContent('1111111')
    expect(items[1]).not.toHaveTextContent('박개발')
  })

  test.each([
    ['oldest', ['첫째', '둘째']],
    ['newest', ['둘째', '첫째']],
  ] as const)('order=%s 이면 시각 순서대로 항목이 놓인다', (order, expected) => {
    show(
      data({
        mergeRequests: [mr({ iid: 1, title: '첫째', updatedAt: '2026-12-01T00:00:00Z' }), mr({ iid: 2, title: '둘째', updatedAt: '2026-12-03T00:00:00Z' })],
        branches: [branch({ name: '첫째', committedAt: '2026-12-01T00:00:00Z' }), branch({ name: '둘째', committedAt: '2026-12-03T00:00:00Z' })],
        commits: [commit({ title: '첫째', committedAt: '2026-12-01T00:00:00Z' }), commit({ title: '둘째', committedAt: '2026-12-03T00:00:00Z' })],
      }),
      order,
    )
    for (const name of ['머지 리퀘스트', '브랜치', '커밋']) {
      const items = within(screen.getByRole('list', { name })).getAllByRole('listitem')
      expected.forEach((text, i) => expect(items[i]).toHaveTextContent(text))
    }
  })

  test('항목 없는 섹션 제목은 그리지 않는다', () => {
    show(data({ branches: [branch()] }))
    expect(screen.getByRole('region', { name: '브랜치' })).toHaveTextContent('브랜치 1')
    expect(screen.queryByRole('region', { name: '머지 리퀘스트' })).toBeNull()
    expect(screen.queryByRole('region', { name: '커밋' })).toBeNull()
    expect(screen.queryByText(/^머지 리퀘스트/)).toBeNull()
    expect(screen.queryByText(/^커밋/)).toBeNull()
  })

  test('파이프라인이 없으면 「없음」, 모르는 상태는 원문으로 보인다', () => {
    show(data({ mergeRequests: [mr({ iid: 1, title: 'A', pipelineStatus: null }), mr({ iid: 2, title: 'B', pipelineStatus: 'weird' })] }))
    const [a, b] = within(screen.getByRole('list', { name: '머지 리퀘스트' })).getAllByRole('listitem')
    expect(a).toHaveTextContent('없음')
    expect(b).toHaveTextContent('weird')
  })

  test('시각이 null 이어도 렌더되고 시각 칸은 없다', () => {
    show(data({ mergeRequests: [mr({ updatedAt: null })], branches: [branch({ committedAt: null })], commits: [commit({ committedAt: null })] }))
    expect(screen.getByText('WP-12 로그인 개선')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('2026-')
    expect(document.body).not.toHaveTextContent(/\s-\s*$/)
  })

  test('시각을 읽을 수 없는 값이면 시각 칸에 「-」 를 그리지 않는다', () => {
    show(data({ mergeRequests: [mr({ updatedAt: 'not-a-date' })], commits: [commit({ committedAt: 'not-a-date' })] }))
    expect(screen.getByText('!128')).toBeInTheDocument()
    expect(screen.getByText('abcdef1')).toBeInTheDocument()
    expect(screen.queryByText('-')).not.toBeInTheDocument()
  })

  test('긴 제목 줄 컨테이너는 min-w-0 로 넘침을 막는다', () => {
    const long = 'x'.repeat(200)
    show(data({ mergeRequests: [mr({ title: long })] }))
    const item = within(screen.getByRole('list', { name: '머지 리퀘스트' })).getByRole('listitem')
    const title = within(item).getByText(long)
    expect(title.className).toContain('break-words')
    expect(title.parentElement?.className).toContain('min-w-0')
  })
})
