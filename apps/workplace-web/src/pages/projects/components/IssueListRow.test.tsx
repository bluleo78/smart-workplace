import { DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { INTENT_PREFETCH_DELAY_MS } from '@/hooks/queries/useIssueIntentPrefetch';
import { countIssueRequests as countAllIssueRequests, NO_ISSUE_REQUESTS } from '@/test/msw/issueRequestCounter';
import { server } from '@/test/msw/server';
import { renderScreen } from '@/test/renderScreen';
import { renderWithProviders } from '@/test/renderWithProviders';

import { createIssue, createIssueDetail } from '../../../../e2e/factories/issue.factory';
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

// WP-2844 — 메뉴 초점 복귀용 키 속성: 행이 리마운트돼도 같은 이슈의 새 행을 찾는 열쇠.
describe('데스크톱 목록 — 메뉴 초점 복귀 키(WP-2844)', () => {
  it('행에 「프로젝트키-번호」 data-menu-origin 을 단다(다른 프로젝트 행은 그 프로젝트 키)', () => {
    const own = createIssue({ id: 201, number: 7 });
    const other = createIssue({ id: 202, number: 9, projectKey: 'OT' });
    renderWithProviders(
      <table>
        <tbody>
          <IssueRow issue={own} projectKey="WP" selected={false} onToggleSelect={() => {}} columns={{ defs: [], left: [], right: [] }} />
          <IssueRow issue={other} projectKey="WP" selected={false} onToggleSelect={() => {}} columns={{ defs: [], left: [], right: [] }} />
        </tbody>
      </table>,
    );
    expect(screen.getByTestId('issue-row-7').closest('tr')).toHaveAttribute('data-menu-origin', 'WP-7');
    expect(screen.getByTestId('issue-row-9').closest('tr')).toHaveAttribute('data-menu-origin', 'OT-9');
  });
});

// WP-2816 — 행에 손이 닿는 시점(호버·포커스·누름)에 이슈 상세·워크플로우를 먼저 받는다. 요청 수는 MSW 핸들러 카운터로 센다.
describe('목록 행 의도 시점 미리 받기(WP-2816)', () => {
  const issue = createIssue({ id: 100, projectKey: 'WP', number: 5 });
  const detail = createIssueDetail({ summary: issue });

  // 와일드카드로 센다 — 엉뚱한 주소로 나간 요청도 잡히고, 경로까지 볼 수 있다.
  const countIssueRequests = () => countAllIssueRequests(detail);

  const renderRow = (target = issue) =>
    renderScreen(
      <table>
        <tbody>
          <IssueRow issue={target} projectKey="WP" selected={false} onToggleSelect={() => {}} columns={{ defs: [], left: [], right: [] }} />
        </tbody>
      </table>,
      { path: '/' },
    );

  it('행에 포인터를 올리면 상세와 워크플로우를 받는다', async () => {
    const counts = countIssueRequests();
    const { user } = renderRow();
    await user.hover(screen.getByTestId('issue-row-5'));
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1, paths: expect.arrayContaining(['/api/v1/projects/WP/issues/5', '/api/v1/issues/100/workflow']) }));
  });

  it('포인터를 올렸다가 지연 안에 벗어나면 요청하지 않는다(스치기만 한 행)', async () => {
    const counts = countIssueRequests();
    const { user } = renderRow();
    await user.hover(screen.getByTestId('issue-row-5'));
    await user.unhover(screen.getByTestId('issue-row-5'));
    await new Promise((r) => setTimeout(r, INTENT_PREFETCH_DELAY_MS + 60));
    expect(counts).toEqual(NO_ISSUE_REQUESTS);
  });

  // 행의 onPointerLeave 는 길게 누르기 취소(useLongPressCapture)가 이미 쓴다 — 미리 받기를 더해도 벗어나면 길게 누르기가 취소돼야 한다.
  it('길게 누르는 중 행을 벗어나면 길게 누르기는 여전히 취소된다', async () => {
    countIssueRequests();
    const onLongPress = vi.fn();
    renderScreen(
      <table>
        <tbody>
          <IssueRow issue={issue} projectKey="WP" selected={false} onToggleSelect={() => {}} onLongPress={onLongPress} columns={{ defs: [], left: [], right: [] }} />
        </tbody>
      </table>,
      { path: '/' },
    );
    const row = screen.getByTestId('issue-row-5');
    fireEvent.pointerDown(row, { clientX: 10, clientY: 10 });
    fireEvent.pointerLeave(row);
    // LONG_PRESS_MS(500ms) 를 넘겨도 발동하지 않는다.
    await new Promise((r) => setTimeout(r, 700));
    expect(onLongPress).not.toHaveBeenCalled();
  });

  // 행 안 제목 링크에 키보드 포커스가 오면 곧 열 신호로 보고 받는다(체크박스·메뉴 버튼 포커스는 아래 테스트처럼 받지 않는다).
  it('제목 링크에 키보드 포커스가 가면 받는다', async () => {
    const counts = countIssueRequests();
    renderRow();
    const link = screen.getByTestId('issue-row-5').querySelector('a');
    expect(link).not.toBeNull();
    act(() => link!.focus());
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }));
  });

  it('호버·포커스·누름이 겹쳐도 요청은 한 번씩이다', async () => {
    const counts = countIssueRequests();
    const { user } = renderRow();
    const row = screen.getByTestId('issue-row-5');
    await user.hover(row);
    await user.pointer({ keys: '[MouseLeft>]', target: row });
    await user.tab();
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }));
    await new Promise((r) => setTimeout(r, 30));
    expect(counts).toMatchObject({ detail: 1, workflow: 1 });
  });

  it('hover 없이 pointerdown 만으로도 상세와 워크플로우를 한 번씩 받는다(마우스 누름)', async () => {
    const counts = countIssueRequests();
    renderRow();
    fireEvent.pointerDown(screen.getByTestId('issue-row-5'));
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }));
    await new Promise((r) => setTimeout(r, 30));
    expect(counts).toMatchObject({ detail: 1, workflow: 1 });
  });

  // 선택 모드의 탭은 선택만 토글하고 이슈를 열지 않는다 — 미리 받지 않는다(/code-review 지적, WP-2816).
  it('선택 모드에서 누르면 미리 받지 않는다', async () => {
    const counts = countIssueRequests();
    renderScreen(
      <table>
        <tbody>
          <IssueRow issue={issue} projectKey="WP" selected={false} selectionMode onToggleSelect={() => {}} columns={{ defs: [], left: [], right: [] }} />
        </tbody>
      </table>,
      { path: '/' },
    );
    fireEvent.pointerDown(screen.getByTestId('issue-row-5'));
    await new Promise((r) => setTimeout(r, INTENT_PREFETCH_DELAY_MS + 60));
    expect(counts).toEqual(NO_ISSUE_REQUESTS);
  });

  // 체크박스로 여러 행을 고를 때 포커스가 행으로 올라와도 미리 받지 않는다(/code-review 지적, WP-2816).
  it('체크박스에 포커스가 가면 미리 받지 않는다', async () => {
    const counts = countIssueRequests();
    renderRow();
    screen.getByTestId('issue-row-5').querySelector('input[type="checkbox"]')?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await new Promise((r) => setTimeout(r, INTENT_PREFETCH_DELAY_MS + 60));
    expect(counts).toEqual(NO_ISSUE_REQUESTS);
  });

  // 길게 누르기(useLongPressCapture)도 onPointerDown 을 쓴다 — 미리 받기를 더해도 길게 누르기는 그대로 발동하고, 미리 받기도 돈다.
  it('길게 누르기를 넘기면 onLongPress 가 불리고 미리 받기도 돈다', async () => {
    const counts = countIssueRequests();
    const onLongPress = vi.fn();
    renderScreen(
      <table>
        <tbody>
          <IssueRow issue={issue} projectKey="WP" selected={false} onToggleSelect={() => {}} onLongPress={onLongPress} columns={{ defs: [], left: [], right: [] }} />
        </tbody>
      </table>,
      { path: '/' },
    );
    fireEvent.pointerDown(screen.getByTestId('issue-row-5'), { clientX: 10, clientY: 10 });
    // LONG_PRESS_MS(500ms) 가 지나야 발동한다 — 그 전에는 불리지 않는다.
    expect(onLongPress).not.toHaveBeenCalled();
    await waitFor(() => expect(onLongPress).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(onLongPress).toHaveBeenCalledWith(issue);
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }));
  });

  // 데스크톱 드래그(dnd-kit PointerSensor)도 행의 onPointerDown 리스너로 시작한다 — 미리 받기를 더해도 끌기는 시작되고, 미리 받기도 돈다.
  it('드래그 가능한 행은 끌기가 시작되고 미리 받기도 돈다', async () => {
    const counts = countIssueRequests();
    const onDragStart = vi.fn();
    function DragHarness() {
      const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
      return (
        <DndContext sensors={sensors} onDragStart={onDragStart}>
          <table>
            <tbody>
              <IssueRow issue={issue} projectKey="WP" selected={false} onToggleSelect={() => {}} canDrag columns={{ defs: [], left: [], right: [] }} />
            </tbody>
          </table>
        </DndContext>
      );
    }
    renderScreen(<DragHarness />, { path: '/' });
    const row = screen.getByTestId('issue-row-5');
    // dnd-kit 은 주 포인터(isPrimary)의 왼쪽 버튼 누름만 받고, 5px 넘게 움직여야 끌기를 시작한다.
    fireEvent.pointerDown(row, { isPrimary: true, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { isPrimary: true, clientX: 30, clientY: 30 });
    await waitFor(() => expect(onDragStart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }));
    // 끌기를 끝낸다 — dnd-kit 이 document 에 건 click 억제·포인터 리스너가 다음 테스트의 클릭을 삼키지 않게.
    fireEvent.pointerUp(document, { isPrimary: true, clientX: 30, clientY: 30 });
    await new Promise((r) => setTimeout(r, 50));
  });

  it('여러 프로젝트 목록에서는 행 자신의 프로젝트 키로 받는다', async () => {
    const other = createIssue({ id: 200, projectKey: 'OPS', number: 9 });
    let detailHit = 0;
    server.use(
      http.get('/api/v1/projects/OPS/issues/9', () => {
        detailHit += 1;
        return HttpResponse.json(createIssueDetail({ summary: other }));
      }),
      http.get('/api/v1/issues/200/workflow', () => HttpResponse.json({ runId: 9, status: 'WAITING', revision: 1 })),
    );
    const { user } = renderRow(other);
    await user.hover(screen.getByTestId('issue-row-9'));
    await waitFor(() => expect(detailHit).toBe(1));
  });

  it('행을 클릭하면 그대로 상세로 이동한다', async () => {
    countIssueRequests();
    const { user, location } = renderRow();
    await user.hover(screen.getByTestId('issue-row-5'));
    await user.click(screen.getByTestId('issue-row-5'));
    await waitFor(() => expect(location()).toBe('/projects/WP/issues/5'));
  });
});
