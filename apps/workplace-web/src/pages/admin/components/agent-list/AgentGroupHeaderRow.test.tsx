// 그룹 머리줄 일반화(WP-2905) — noun·testIdPrefix 로 계정 목록에도 같은 부품을 쓴다. 기본값(에이전트)은 agentListGroups.test 가 지킨다.
import { DndContext } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';

import { Table, TableBody } from '@/components/ui/table';
import { renderWithProviders } from '@/test/renderWithProviders';

import { AgentGroupCreateRow, AgentGroupEmptyRow, AgentGroupHeaderRow } from './AgentGroupHeaderRow';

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

// 새 그룹 줄(WP-2955) — 두 탭이 함께 쓰는 표 안 이름 입력 줄.
function renderCreateRow(props: Partial<React.ComponentProps<typeof AgentGroupCreateRow>> = {}) {
  const onSubmit = props.onSubmit ?? vi.fn().mockResolvedValue(undefined);
  const onCancel = props.onCancel ?? vi.fn();
  renderWithProviders(
    <table>
      <tbody>
        <AgentGroupCreateRow {...props} onSubmit={onSubmit} onCancel={onCancel} />
      </tbody>
    </table>,
  );
  return { onSubmit, onCancel };
}

test('createRow_showsPlaceholderButtonHint', () => {
  renderCreateRow();
  expect(screen.getByPlaceholderText('새 그룹 이름')).toHaveFocus();
  expect(screen.getByRole('button', { name: '만들기' })).toBeInTheDocument();
  expect(screen.getByText('Enter 만들기 · Esc 취소')).toBeInTheDocument();
  expect(screen.getByTestId('agent-group-create-row')).toBeInTheDocument();
});

test('createRow_submitButtonCallsOnSubmitWithTrimmedName', async () => {
  const user = userEvent.setup();
  const { onSubmit } = renderCreateRow();
  await user.type(screen.getByPlaceholderText('새 그룹 이름'), ' 보안 ');
  await user.click(screen.getByRole('button', { name: '만들기' }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledWith('보안');
});

test('createRow_scrollsIntoViewOnMount', () => {
  // jsdom 에는 scrollIntoView 가 없어 prototype 에 심고, 끝나면 원래대로 되돌린다.
  const original = Element.prototype.scrollIntoView;
  const spy = vi.fn();
  Element.prototype.scrollIntoView = spy;
  try {
    renderCreateRow();
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test('createRow_escapeReturnsFocus', async () => {
  const user = userEvent.setup();
  const opener = document.createElement('button');
  opener.textContent = '열기';
  document.body.appendChild(opener);
  opener.focus();
  const { onCancel } = renderCreateRow();
  await user.keyboard('{Escape}');
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(opener).toHaveFocus();
  opener.remove();
});

test('createRow_escapeFocusesReturnFocusToWhenGiven', async () => {
  const user = userEvent.setup();
  const target = document.createElement('button');
  document.body.appendChild(target);
  renderCreateRow({ returnFocusTo: () => target });
  await user.keyboard('{Escape}');
  expect(target).toHaveFocus();
  target.remove();
});

test('createRow_submitSuccess_returnsFocusLikeEscape', async () => {
  const user = userEvent.setup();
  const target = document.createElement('button');
  document.body.appendChild(target);
  const { onSubmit } = renderCreateRow({ returnFocusTo: () => target });
  await user.type(screen.getByPlaceholderText('새 그룹 이름'), '보안{Enter}');
  expect(onSubmit).toHaveBeenCalledWith('보안');
  await vi.waitFor(() => expect(target).toHaveFocus());
  target.remove();
});

test('headerRow_highlighted_setsDataAttr', () => {
  const base = { rowId: 'group:3', groupId: 3, name: '운영', count: 1, fixed: false, droppable: true, isFirst: false, isLast: false, onMove: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() };
  const { unmount } = renderRows(<AgentGroupHeaderRow {...base} highlighted />);
  const on = screen.getByTestId('agent-group-header-3');
  expect(on).toHaveAttribute('data-highlighted', 'true');
  expect(on).toHaveClass('bg-primary/10');
  unmount();
  renderRows(<AgentGroupHeaderRow {...base} />);
  const off = screen.getByTestId('agent-group-header-3');
  expect(off).not.toHaveAttribute('data-highlighted');
  expect(off).not.toHaveClass('bg-primary/10');
});
