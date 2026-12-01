import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import { createIssue } from '../../../../e2e/factories/issue.factory';
import type { IssueListColumnDef } from './issueListColumnDefs';
import { IssueRow } from './IssueListRow';

describe('데스크톱 목록 제목', () => {
  it.each(['IN_PROGRESS', 'DONE', 'CANCELED'] as const)('%s 상태에 맞는 제목 스타일을 적용한다', (status) => {
    const issue = createIssue({ status });
    renderWithProviders(
      <table>
        <tbody>
          <IssueRow
            issue={issue}
            projectKey="WP"
            selected={false}
            onToggleSelect={() => {}}
            columns={{ defs: [], left: [], right: [] }}
          />
        </tbody>
      </table>,
    );

    const title = screen.getByRole('link', { name: issue.title });
    if (status === 'IN_PROGRESS') {
      expect(title).not.toHaveClass('text-muted-foreground');
      expect(title).not.toHaveClass('group-hover:text-foreground');
    } else {
      expect(title).toHaveClass('text-muted-foreground', 'group-hover:text-foreground');
    }
    if (status === 'CANCELED') {
      expect(title).toHaveClass('line-through');
    } else {
      expect(title).not.toHaveClass('line-through');
    }
  });

  it.each(['DONE', 'CANCELED'] as const)('%s 상태에서 행 메뉴를 열면 제목이 배경과 구분된다', (status) => {
    const issue = createIssue({ status });
    renderWithProviders(
      <table>
        <tbody>
          <IssueRow
            issue={issue}
            projectKey="WP"
            selected={false}
            onToggleSelect={() => {}}
            onOpenMenu={() => {}}
            menuOpen
            columns={{ defs: [], left: [], right: [] }}
          />
        </tbody>
      </table>,
    );

    const title = screen.getByRole('link', { name: issue.title });
    expect(title).toHaveClass('text-foreground');
    expect(title).not.toHaveClass('text-muted-foreground');
    if (status === 'CANCELED') expect(title).toHaveClass('line-through');
    else expect(title).not.toHaveClass('line-through');
  });

  it.each(['DONE', 'CANCELED'] as const)('%s 상태에서 여러 행을 고르면 제목 대비를 보존한다', (status) => {
    const issue = createIssue({ status });
    renderWithProviders(
      <table>
        <tbody>
          <IssueRow
            issue={issue}
            projectKey="WP"
            selected
            onToggleSelect={() => {}}
            columns={{ defs: [], left: [], right: [] }}
          />
        </tbody>
      </table>,
    );

    const title = screen.getByRole('link', { name: issue.title });
    expect(title).toHaveClass('text-foreground');
    expect(title).not.toHaveClass('text-muted-foreground');
    expect(title.closest('tr')).toHaveClass('bg-primary/10');
    if (status === 'CANCELED') expect(title).toHaveClass('line-through');
    else expect(title).not.toHaveClass('line-through');
  });
});

// 선택만 바뀐 행은 셀 묶음을 다시 그리지 않는다 — 300건 전체선택 INP(WP-2072).
describe('선택 변경 리렌더(WP-2072)', () => {
  const setup = () => {
    const cell = vi.fn(() => 'x');
    const def = { key: 'priority', header: '우선순위', side: 'right', widthRem: 5, cell } as unknown as IssueListColumnDef;
    const columns = { defs: [def], left: [], right: [def] };
    const issue = createIssue({ status: 'DONE' });
    const onToggleSelect = () => {};
    const row = (selected: boolean, cols = columns) => (
      <table>
        <tbody>
          <IssueRow issue={issue} projectKey="WP" selected={selected} onToggleSelect={onToggleSelect} columns={cols} />
        </tbody>
      </table>
    );
    return { cell, def, columns, issue, row };
  };

  it('선택만 바뀌면 열 셀 렌더러를 다시 부르지 않는다', () => {
    const { cell, issue, row } = setup();
    const { rerender } = renderWithProviders(row(false));
    expect(cell).toHaveBeenCalledTimes(1);
    rerender(row(true));
    expect(cell).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(`select-issue-${issue.number}`)).toBeChecked();
    const title = screen.getByRole('link', { name: issue.title });
    expect(title.closest('tr')).toHaveClass('bg-primary/10');
    expect(title).toHaveClass('text-foreground');
  });

  it('열 정의가 바뀌면 셀을 다시 그린다', () => {
    const { cell, def, row } = setup();
    const { rerender } = renderWithProviders(row(false));
    rerender(row(false, { defs: [def], left: [], right: [def] }));
    expect(cell).toHaveBeenCalledTimes(2);
  });
});
