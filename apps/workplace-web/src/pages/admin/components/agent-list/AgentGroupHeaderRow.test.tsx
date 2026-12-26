// 그룹 머리줄 일반화(WP-2905) — noun·testIdPrefix 로 계정 목록에도 같은 부품을 쓴다. 기본값(에이전트)은 agentListGroups.test 가 지킨다.
import { DndContext } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, type AxiosResponse } from 'axios';
import { expect, onTestFinished, test, vi } from 'vitest';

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

test('createRow_heldEnterDoesNotSubmit', async () => {
  const user = userEvent.setup();
  const { onSubmit } = renderCreateRow();
  const input = screen.getByPlaceholderText('새 그룹 이름');
  await user.type(input, '보안');
  fireEvent.keyDown(input, { key: 'Enter', repeat: true });
  expect(onSubmit).not.toHaveBeenCalled();
  await user.keyboard('{Enter}');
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
  // 접근 가능한 이름은 「<그룹 이름> 접기」(펼친 상태) — ⋯ 메뉴 단추(「보안 그룹 메뉴」)와 구분된다(WP-2961 리뷰 후속)
  const btn = screen.getByRole('button', { name: '보안 접기' });
  expect(btn).toHaveAttribute('aria-expanded', 'true');
  expect(btn).toBe(screen.getByTestId('agent-group-toggle-3'));
  await user.click(btn);
  // 줄 id 를 받아 부른다 — 호출 쪽이 줄마다 새 함수를 만들지 않아도 된다
  expect(onToggle).toHaveBeenCalledTimes(1);
  expect(onToggle).toHaveBeenCalledWith('group:3');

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
  // 접힌 상태의 이름은 「<그룹 이름> 펼치기」
  expect(screen.getByRole('button', { name: '보안 펼치기' })).toBe(screen.getByTestId('agent-group-toggle-3'));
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
  await renameMenuClosed();
  // 마우스로 골라도 메뉴가 닫힌 뒤 초점은 입력 칸이다(WP-3673).
  expect(screen.getByTestId('agent-group-name-input')).toHaveFocus();
  expect(screen.queryByTestId('agent-group-toggle-3')).not.toBeInTheDocument();
});

/** 메뉴가 닫히기를 기다린다 — Radix 는 닫힌 뒤 한 틱 늦게 초점을 되돌리므로 그 뒤까지 본다. */
async function renameMenuClosed() {
  await waitFor(() => expect(screen.queryByTestId('agent-group-rename-3')).not.toBeInTheDocument());
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

/** ⋯ 메뉴를 키보드로 열어 「이름 바꾸기」를 고른다 — 메뉴가 닫힐 때까지 기다린다. */
async function pickRename(user: ReturnType<typeof userEvent.setup>) {
  screen.getByTestId('agent-group-menu-3').focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.getByTestId('agent-group-rename-3')).toHaveFocus());
  await user.keyboard('{Enter}');
  await renameMenuClosed();
}

/** 입력 칸이 사라질 때까지 기다린다. */
const nameInputGone = () => waitFor(() => expect(screen.queryByTestId('agent-group-name-input')).not.toBeInTheDocument());

test('이름 바꾸기를 고르면 메뉴가 닫힌 뒤에도 입력 칸에 초점이 있다(WP-3673)', async () => {
  const user = userEvent.setup();
  renderRows(<AgentGroupHeaderRow {...headerProps()} />);
  await pickRename(user);
  const input = screen.getByTestId('agent-group-name-input');
  expect(input).toHaveFocus();
  await user.keyboard('2');
  expect(input).toHaveValue('보안2');
});

test.each(['{Escape}', '{Enter}'])('Esc 로 취소하거나 이름을 그대로 두고 Enter 하면 ⋯ 단추로 돌아온다(%s)', async (key) => {
  const user = userEvent.setup();
  const onRename = vi.fn();
  renderRows(<AgentGroupHeaderRow {...headerProps({ onRename })} />);
  await pickRename(user);
  await user.keyboard(key);
  await nameInputGone();
  expect(screen.getByTestId('agent-group-menu-3')).toHaveFocus();
  expect(onRename).not.toHaveBeenCalled();
});

test('「이름 바꾸기」를 고른 Enter 를 누르고 있어도 입력 칸이 닫히지 않는다', async () => {
  const user = userEvent.setup();
  renderRows(<AgentGroupHeaderRow {...headerProps()} />);
  await pickRename(user);
  const input = screen.getByTestId('agent-group-name-input');
  // 반복 입력의 기본 동작도 막는다 — fireEvent 는 막힌 이벤트에 false 를 돌려준다.
  expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(false);
  expect(input).toBeInTheDocument();
  expect(input).toHaveFocus();
  // 뗐다가 다시 누른 Enter 는 그대로 입력을 끝낸다.
  await user.keyboard('{Enter}');
  await nameInputGone();
});

test('저장하면 ⋯ 단추로 돌아온다', async () => {
  const user = userEvent.setup();
  const onRename = vi.fn().mockResolvedValue(undefined);
  renderRows(<AgentGroupHeaderRow {...headerProps({ onRename })} />);
  await pickRename(user);
  await user.keyboard('2{Enter}');
  await nameInputGone();
  expect(onRename).toHaveBeenCalledWith(3, '보안2');
  expect(screen.getByTestId('agent-group-menu-3')).toHaveFocus();
});

test('저장을 기다리는 동안 다른 곳으로 옮긴 초점은 뺏지 않는다', async () => {
  const user = userEvent.setup();
  let release = () => {};
  const onRename = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
  const outside = document.createElement('button');
  document.body.appendChild(outside);
  onTestFinished(() => outside.remove());
  renderRows(<AgentGroupHeaderRow {...headerProps({ onRename })} />);
  await pickRename(user);
  await user.keyboard('2{Enter}');
  outside.focus();
  await act(async () => release());
  await nameInputGone();
  expect(outside).toHaveFocus();
});

test('저장을 기다리다 Esc 로 닫고 접기 단추로 옮긴 초점은 늦게 끝난 저장이 뺏지 않는다', async () => {
  const user = userEvent.setup();
  let release = () => {};
  const onRename = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
  renderRows(<AgentGroupHeaderRow {...headerProps({ onRename, collapsed: false, onToggleCollapse: vi.fn() })} />);
  await pickRename(user);
  await user.keyboard('2{Enter}{Escape}');
  await nameInputGone();
  const toggle = screen.getByTestId('agent-group-toggle-3');
  toggle.focus();
  await act(async () => release());
  expect(toggle).toHaveFocus();
});

test('이름이 겹치면(409) 오류를 보이고 초점은 입력 칸에 남는다', async () => {
  const user = userEvent.setup();
  const response = { status: 409, data: { errors: { code: 'AGENT_GROUP_NAME_TAKEN' } } } as AxiosResponse;
  const onRename = vi.fn().mockRejectedValue(new AxiosError('dup', undefined, undefined, undefined, response));
  renderRows(<AgentGroupHeaderRow {...headerProps({ onRename })} />);
  await pickRename(user);
  await user.keyboard('2{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('같은 이름의 그룹이 있어요.');
  expect(screen.getByTestId('agent-group-name-input')).toHaveFocus();
});

test('이름 바꾸기를 취소한 뒤 위로 이동을 고르면 초점은 ⋯ 단추에 있다', async () => {
  const user = userEvent.setup();
  const onMove = vi.fn();
  renderRows(<AgentGroupHeaderRow {...headerProps({ onMove })} />);
  await pickRename(user);
  await user.keyboard('{Escape}');
  await nameInputGone();

  screen.getByTestId('agent-group-menu-3').focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.getByTestId('agent-group-rename-3')).toHaveFocus());
  await user.keyboard('{ArrowDown}{Enter}');
  await waitFor(() => expect(screen.queryByTestId('agent-group-move-up-3')).not.toBeInTheDocument());
  expect(onMove).toHaveBeenCalledWith(3, -1);
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-3')).toHaveFocus());
});
