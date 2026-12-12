import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import { createIssue } from '../../../../e2e/factories/issue.factory';
import { makeSubtaskType, makeTaskType } from '../../../../e2e/factories/issueType.factory';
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

// WP-2775 — 제목이 truncate 로 잘려도 호버로 전체를 읽을 수 있게 제목 링크에 title 을 단다.
describe('데스크톱 목록 제목 툴팁(WP-2775)', () => {
  it.each([
    ['IN_PROGRESS', '짧은 제목'],
    ['DONE', '아주 긴 제목 '.repeat(20).trim()],
    ['CANCELED', '취소된 이슈의 제목'],
  ] as const)('%s 상태의 제목 링크 title 이 이슈 제목과 같다', (status, title) => {
    const issue = createIssue({ status, title });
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
    expect(screen.getByRole('link', { name: issue.title })).toHaveAttribute('title', issue.title);
  });
});

// WP-2346 — 목록 기본 범위에 하위 태스크가 섞여 오므로, SUBTASK 행에 부모 칩(키·제목·부모 링크)이 그려져야 한다.
describe('데스크톱 목록 — 하위 태스크 행의 부모 칩', () => {
  it('SUBTASK 행에 부모 칩이 나오고 부모 상세로 링크한다', () => {
    const issue = createIssue({
      number: 12,
      title: '하위 태스크',
      type: makeSubtaskType(),
      parent: { number: 7, title: '부모 태스크', type: makeTaskType() },
    });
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

    const chip = screen.getByTestId('issue-row-12-parent');
    expect(chip).toHaveTextContent('부모 태스크');
    expect(chip).toHaveAttribute('href', '/projects/WP/issues/7');
  });
});

// WP-2652 — 사이클 그룹 목록에서 하위 태스크를 상위 아래 들여써 묶을 때, 행이 └ 안내선을 그리고 부모 칩은 숨긴다.
describe('데스크톱 목록 — 트리 하위 행(WP-2652)', () => {
  const child = () =>
    createIssue({
      number: 12,
      title: '하위 태스크',
      type: makeSubtaskType(),
      parent: { number: 7, title: '부모 태스크', type: makeTaskType() },
    });
  const renderRow = (treeChild?: boolean) =>
    renderWithProviders(
      <table>
        <tbody>
          <IssueRow
            issue={child()}
            projectKey="WP"
            selected={false}
            onToggleSelect={() => {}}
            columns={{ defs: [], left: [], right: [] }}
            treeChild={treeChild}
          />
        </tbody>
      </table>,
    );

  it('issueRow_treeChild_showsGuideAndHidesParentChip', () => {
    renderRow(true);
    const row = screen.getByTestId('issue-row-12');
    expect(row).toHaveAttribute('data-tree-child', 'true');
    const guide = screen.getByTestId('issue-row-12-tree-guide');
    expect(guide).toHaveTextContent('└');
    expect(guide).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('issue-row-12-parent')).not.toBeInTheDocument();
  });

  it('treeChild 가 아니면 부모 칩이 있고 └ 안내선이 없다', () => {
    renderRow();
    expect(screen.getByTestId('issue-row-12')).not.toHaveAttribute('data-tree-child');
    expect(screen.queryByTestId('issue-row-12-tree-guide')).not.toBeInTheDocument();
    expect(screen.getByTestId('issue-row-12-parent')).toBeInTheDocument();
  });
});

// WP-2776 — 말줄임(truncate)으로 잘리는 이슈 키·제목은 호버로 전체를 읽을 수 있게 title 을 단다.
describe('데스크톱 목록 — 잘린 키 툴팁(WP-2776)', () => {
  it('키 칸에 전체 키를 title 로 단다(제목 링크 툴팁은 WP-2775)', () => {
    const issue = createIssue({ number: 7, title: '아주 긴 이슈 제목' });
    renderWithProviders(
      <table>
        <tbody>
          <IssueRow issue={issue} projectKey="WP" selected={false} onToggleSelect={() => {}} columns={{ defs: [], left: [], right: [] }} />
        </tbody>
      </table>,
    );
    expect(screen.getByTestId('issue-row-7-key')).toHaveAttribute('title', 'WP-7');
  });
});
