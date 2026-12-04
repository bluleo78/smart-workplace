import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import { MOBILE_VIEWPORT, mockViewport } from '@/test/viewport';

import { createIssue } from '../../../../e2e/factories/issue.factory';
import { makeEpicType, makeSubtaskType, makeTaskType } from '../../../../e2e/factories/issueType.factory';
import { IssueCard } from './IssueCard';
import { IssueCardMenuContext } from './issueCardMenuContext';

mockViewport(MOBILE_VIEWPORT);

describe('모바일 보드 카드 본문', () => {
  it.each(['DONE', 'CANCELED'] as const)('%s 종료 제목 표시를 유지하고 모바일 메타를 렌더링한다', (status) => {
    const issue = createIssue({ status });

    renderWithProviders(<IssueCard projectKey="WP" issue={issue} />);

    const title = screen.getByTestId(`issue-card-${issue.number}-title`);
    expect(title).toHaveTextContent(issue.title);
    expect(title).toHaveClass('text-muted-foreground', 'group-hover:text-foreground');
    expect(screen.getByTestId(`issue-card-${issue.number}-meta`)).toBeInTheDocument();
    expect(screen.queryByTestId(`issue-card-${issue.number}-key`)).not.toBeInTheDocument();
    if (status === 'CANCELED') {
      expect(title).toHaveClass('line-through');
    } else {
      expect(title).not.toHaveClass('line-through');
    }
  });

  it.each(['DONE', 'CANCELED'] as const)('%s 카드에서 작업 메뉴가 열리면 제목을 전경색으로 보인다', (status) => {
    const issue = createIssue({ status });

    renderWithProviders(
      <IssueCardMenuContext.Provider value={{ openMenu: () => {}, menuIssueNumber: issue.number }}>
        <IssueCard projectKey="WP" issue={issue} />
      </IssueCardMenuContext.Provider>,
    );

    const title = screen.getByTestId(`issue-card-${issue.number}-title`);
    expect(title).toHaveClass('text-foreground');
    expect(title).not.toHaveClass('text-muted-foreground');
    expect(title).toHaveClass(status === 'CANCELED' ? 'line-through' : 'font-medium');
  });
});

// WP-2346 — 보드 기본 범위에 하위 태스크가 섞여 와도 모바일 카드는 한 줄 메타(키 · ◆에픽)로 그려진다.
// 모바일 메타는 데스크톱 카드의 「└ 부모 키」 줄을 쓰지 않으므로, 하위 태스크 카드는 자기 키와 스토리가 속한 에픽(parent.epic)을 보이는지만 지킨다.
it('SUBTASK 카드는 모바일 메타에 자기 키와 부모 스토리의 에픽을 보이고 데스크톱용 └ 부모 키는 그리지 않는다', () => {
  const issue = createIssue({
    number: 12,
    type: makeSubtaskType(),
    parent: { number: 7, title: '부모 스토리', type: makeTaskType(), epic: { number: 3, title: '큰 에픽', type: makeEpicType() } },
  });

  renderWithProviders(<IssueCard projectKey="WP" issue={issue} />);

  expect(screen.getByTestId('issue-card-12-meta')).toHaveTextContent('WP-12');
  expect(screen.getByTestId('issue-card-12-epic')).toHaveTextContent('◆ 큰 에픽');
  expect(screen.queryByTestId('issue-card-12-parent')).not.toBeInTheDocument();
});
