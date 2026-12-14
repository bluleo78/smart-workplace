import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import { mockViewport } from '@/test/viewport';

import { createIssue } from '../../../../e2e/factories/issue.factory';
import { makeSubtaskType, makeTaskType } from '../../../../e2e/factories/issueType.factory';
import { IssueCard } from './IssueCard';
import { IssueCardMenuContext } from './issueCardMenuContext';

mockViewport({ width: 1440, height: 900, pointer: 'fine' });

describe('데스크톱 보드 카드 제목', () => {
  it.each(['DONE', 'CANCELED'] as const)('%s 상태에 맞는 제목 스타일을 적용한다', (status) => {
    const issue = createIssue({ status });

    renderWithProviders(<IssueCard projectKey="WP" issue={issue} />);

    const title = screen.getByTestId(`issue-card-${issue.number}-title`);
    expect(title).toHaveTextContent(issue.title);
    expect(title).toHaveClass('text-muted-foreground', 'group-hover:text-foreground');
    expect(screen.getByTestId(`issue-card-${issue.number}-key`)).toBeInTheDocument();
    if (status === 'CANCELED') {
      expect(title).toHaveClass('line-through');
    } else {
      expect(title).not.toHaveClass('line-through');
    }
  });
});

it('보드 카드에는 메뉴 초점 복귀용 이슈 키를 달고 드래그 고스트에는 달지 않는다(WP-2844)', () => {
  const issue = createIssue();

  const { unmount } = renderWithProviders(<IssueCard projectKey="WP" issue={issue} />);
  expect(screen.getByTestId(`issue-card-${issue.number}`)).toHaveAttribute('data-menu-origin', `WP-${issue.number}`);
  unmount();

  renderWithProviders(<IssueCard projectKey="WP" issue={issue} asOverlay />);
  expect(screen.getByTestId('issue-card-drag-overlay')).not.toHaveAttribute('data-menu-origin');
});

it('메뉴가 열린 종료 카드 제목의 전경색을 복원한다', () => {
  const issue = createIssue({ status: 'DONE' });

  renderWithProviders(
    <IssueCardMenuContext.Provider value={{ openMenu: () => {}, menuIssueNumber: issue.number }}>
      <IssueCard projectKey="WP" issue={issue} />
    </IssueCardMenuContext.Provider>,
  );

  expect(screen.getByTestId(`issue-card-${issue.number}-title`)).toHaveClass('text-foreground');
});

// WP-2346 — 보드 기본 범위에 하위 태스크가 섞여 오므로, SUBTASK 카드 헤더에 「└ 부모 키」가 나와야 한다(데스크톱).
it('SUBTASK 카드는 키 옆에 └ 부모 키를 보이고 부모 칩은 따로 그리지 않는다', () => {
  const issue = createIssue({
    number: 12,
    type: makeSubtaskType(),
    parent: { number: 7, title: '부모 태스크', type: makeTaskType() },
  });

  renderWithProviders(<IssueCard projectKey="WP" issue={issue} />);

  expect(screen.getByTestId('issue-card-12-parent')).toHaveTextContent('└ WP-7');
  // 부모 칩(에픽 배지)은 비SUBTASK 카드만 — SUBTASK 는 └ 키로 부모를 알린다.
  expect(screen.queryByTestId('issue-card-12-epic')).not.toBeInTheDocument();
});

// #234(E2E 에서 이관) — 우선순위 막대는 이름(우선순위 높음)을 가진 그림이고, 카드 전면 링크(상세 보기)는 이슈 상세 주소를 가리킨다.
// 덮개가 담당자 자리까지 덮는지(좌표 클릭)는 jsdom 이 잴 수 없어 여기서 보지 않는다.
it('우선순위 막대는 「우선순위 높음」 이름을 갖고, 카드 전면 상세 링크가 이슈 상세 주소를 가리킨다', () => {
  const issue = createIssue({ number: 7, title: '로그인 버그', status: 'IN_PROGRESS', priority: 'HIGH' });

  renderWithProviders(<IssueCard projectKey="WP" issue={issue} />);

  const card = screen.getByTestId('issue-card-7');
  expect(within(card).getByLabelText('우선순위 높음')).toBeInTheDocument();
  // 담당자 자리를 눌러도 상세로 가는 것은 덮개 링크 덕이다 — 링크가 상세 주소를 가리킨다(좌표 클릭은 E2E 의 에픽 배지 케이스가 본다).
  expect(within(card).getByRole('link', { name: /상세 보기/ })).toHaveAttribute('href', '/projects/WP/issues/7');
});
