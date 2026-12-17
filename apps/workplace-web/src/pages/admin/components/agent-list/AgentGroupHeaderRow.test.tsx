// 그룹 머리줄 일반화(WP-2905) — noun·testIdPrefix 로 계정 목록에도 같은 부품을 쓴다. 기본값(에이전트)은 agentListGroups.test 가 지킨다.
import { DndContext } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';

import { Table, TableBody } from '@/components/ui/table';

import { AgentGroupEmptyRow, AgentGroupHeaderRow } from './AgentGroupHeaderRow';

function renderRows(ui: React.ReactNode) {
  return render(
    <DndContext>
      <SortableContext items={['group:3']}>
        <Table>
          <TableBody>{ui}</TableBody>
        </Table>
      </SortableContext>
    </DndContext>,
  );
}

test('noun 계정 — 삭제 설명이 「계정 2개는 그룹 없음으로 옮겨집니다」이고 testid 는 agent-account 접두어', async () => {
  const user = userEvent.setup();
  renderRows(
    <>
      <AgentGroupHeaderRow
        rowId="group:3"
        groupId={3}
        name="운영"
        count={2}
        fixed={false}
        droppable
        isFirst={false}
        isLast={false}
        onMove={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        noun="계정"
        testIdPrefix="agent-account"
      />
      <AgentGroupEmptyRow rowId="group:none" groupId={null} testIdPrefix="agent-account" />
    </>,
  );
  expect(screen.getByTestId('agent-account-group-header-3')).toBeInTheDocument();
  expect(screen.getByTestId('agent-account-group-empty-none')).toBeInTheDocument();
  await user.click(screen.getByTestId('agent-account-group-menu-3'));
  await user.click(await screen.findByTestId('agent-account-group-delete-3'));
  expect(await screen.findByText('계정 2개는 그룹 없음으로 옮겨집니다')).toBeInTheDocument();
  expect(screen.getByTestId('agent-account-group-delete-confirm-3')).toBeInTheDocument();
});

/** 머리줄 테스트용 기본 props — 필요한 것만 덮어쓴다. */
function headerProps(over: Partial<React.ComponentProps<typeof AgentGroupHeaderRow>> = {}) {
  return {
    rowId: 'group:3',
    groupId: 3,
    name: '보안',
    count: 3,
    fixed: false,
    droppable: true,
    isFirst: false,
    isLast: false,
    onMove: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    ...over,
  };
}

test('머리줄 — 개수는 font-normal 칸에 따로 있고 「·」 구분점이 없다(WP-2961)', () => {
  renderRows(<AgentGroupHeaderRow {...headerProps()} />);
  const count = screen.getByTestId('agent-group-count-3');
  expect(count).toHaveTextContent('3');
  expect(count).toHaveClass('font-normal');
  expect(screen.getByTestId('agent-group-header-3')).not.toHaveTextContent('·');
  expect(screen.getByTestId('agent-group-header-3')).toHaveClass('bg-muted/40', 'hover:bg-muted/40');
});

test('접기 단추 — aria-expanded 가 collapsed 를 따르고 누르면 onToggleCollapse 를 부른다', async () => {
  const user = userEvent.setup();
  const onToggle = vi.fn();
  const { rerender } = renderRows(<AgentGroupHeaderRow {...headerProps({ collapsed: false, onToggleCollapse: onToggle })} />);
  // ⋯ 메뉴 단추(「보안 그룹 메뉴」)와 구분하려고 이름 전체(보안 + 개수)로 찾는다
  const btn = screen.getByRole('button', { name: /^보안\s*3$/ });
  expect(btn).toHaveAttribute('aria-expanded', 'true');
  expect(btn).toBe(screen.getByTestId('agent-group-toggle-3'));
  await user.click(btn);
  expect(onToggle).toHaveBeenCalledTimes(1);

  rerender(
    <DndContext>
      <SortableContext items={['group:3']}>
        <Table>
          <TableBody>
            <AgentGroupHeaderRow {...headerProps({ collapsed: true, onToggleCollapse: onToggle })} />
          </TableBody>
        </Table>
      </SortableContext>
    </DndContext>,
  );
  expect(screen.getByTestId('agent-group-toggle-3')).toHaveAttribute('aria-expanded', 'false');
});

test('onToggleCollapse 가 없으면 단추가 없고 이름·개수는 그대로 보인다', () => {
  renderRows(<AgentGroupHeaderRow {...headerProps()} />);
  expect(screen.queryByTestId('agent-group-toggle-3')).not.toBeInTheDocument();
  expect(screen.getByText('보안')).toBeInTheDocument();
  expect(screen.getByTestId('agent-group-count-3')).toHaveTextContent('3');
});

test('이름 바꾸기를 고르면 입력이 서고 접기 단추는 없다', async () => {
  const user = userEvent.setup();
  renderRows(<AgentGroupHeaderRow {...headerProps({ collapsed: false, onToggleCollapse: vi.fn() })} />);
  await user.click(screen.getByTestId('agent-group-menu-3'));
  await user.click(await screen.findByTestId('agent-group-rename-3'));
  expect(await screen.findByTestId('agent-group-name-input')).toBeInTheDocument();
  expect(screen.queryByTestId('agent-group-toggle-3')).not.toBeInTheDocument();
});
