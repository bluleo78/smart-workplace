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
