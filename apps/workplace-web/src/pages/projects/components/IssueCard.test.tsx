import { screen } from '@testing-library/react';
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
