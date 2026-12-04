// 이슈 정렬 메뉴 — modal 이 아니어야 열기 INP 가 낮다(WP-2072).
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import { IssueSortMenu } from './IssueSortMenu';

/** 터치 포인터 이벤트 — jsdom 에 PointerEvent 가 없어 pointerType·pointerId 를 붙인 Event 로 만든다. */
function touchPointer(type: string, pointerId: number): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(ev, { pointerType: { value: 'touch' }, pointerId: { value: pointerId } });
  return ev;
}

describe('IssueSortMenu', () => {
  it('열려 있는 동안 body 를 잠그지 않는다(modal 아님 — WP-2072)', async () => {
    const user = userEvent.setup();
    renderWithProviders(<IssueSortMenu sort={null} onChange={vi.fn()} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    expect(await screen.findByTestId('issue-sort-menu')).toBeInTheDocument();
    expect(document.body.style.pointerEvents).not.toBe('none');
  });

  it('기준을 고르면 onChange 를 부르고 메뉴는 열린 채 남는다', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<IssueSortMenu sort={null} onChange={onChange} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    await user.click(await screen.findByTestId('issue-sort-key-dueDate'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('issue-sort-menu')).toBeInTheDocument();
  });

  it('「예상」「남은」 항목이 있고 고르면 그 키로 onChange 를 부른다(WP-2307)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<IssueSortMenu sort={null} onChange={onChange} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    expect(await screen.findByTestId('issue-sort-key-remaining')).toHaveTextContent('남은');
    await user.click(screen.getByTestId('issue-sort-key-estimate'));
    expect(screen.getByTestId('issue-sort-key-estimate')).toHaveTextContent('예상');
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ key: 'estimate' }));
  });

  it('바깥을 눌러 닫으면 그 클릭은 아래 요소에 가지 않는다(modal 일 때와 같다)', async () => {
    const user = userEvent.setup();
    const onBehind = vi.fn();
    renderWithProviders(
      <>
        <IssueSortMenu sort={null} onChange={vi.fn()} />
        <button type="button" onClick={onBehind}>
          뒤 단추
        </button>
      </>,
    );
    await user.click(screen.getByTestId('issue-sort-chip'));
    await screen.findByTestId('issue-sort-menu');
    await user.click(screen.getByRole('button', { name: '뒤 단추', hidden: true }));
    expect(onBehind).not.toHaveBeenCalled();
    expect(screen.queryByTestId('issue-sort-menu')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '뒤 단추' }));
    expect(onBehind).toHaveBeenCalledTimes(1);
  });

  // 터치에서는 Radix 가 바깥 누름 처리를 document 버블 click 으로 미뤄, 그때는 아래 행의 onClick 이 이미 돌았다(리뷰 지적, WP-2072).
  it('터치로 바깥을 탭해 닫아도 그 탭은 아래 요소에 가지 않는다', async () => {
    const user = userEvent.setup();
    const onBehind = vi.fn();
    renderWithProviders(
      <>
        <IssueSortMenu sort={null} onChange={vi.fn()} />
        <button type="button" onClick={onBehind}>
          뒤 단추
        </button>
      </>,
    );
    await user.click(screen.getByTestId('issue-sort-chip'));
    await screen.findByTestId('issue-sort-menu');
    await user.pointer({ keys: '[TouchA]', target: screen.getByRole('button', { name: '뒤 단추', hidden: true }) });
    expect(onBehind).not.toHaveBeenCalled();
    expect(screen.queryByTestId('issue-sort-menu')).not.toBeInTheDocument();
    await user.pointer({ keys: '[TouchA]', target: screen.getByRole('button', { name: '뒤 단추' }) });
    expect(onBehind).toHaveBeenCalledTimes(1);
  });

  // 터치 화면에서 목록을 스크롤하려고 누르기만 해도 메뉴가 닫혔다(리뷰 후속) — 탭으로 끝날 때만 닫고, 스크롤(pointercancel)이면 열어 둔다.
  it('터치로 바깥을 누르기만 하거나 스크롤로 끝나면 메뉴는 열린 채 남는다', async () => {
    const user = userEvent.setup();
    const onBehind = vi.fn();
    renderWithProviders(
      <>
        <IssueSortMenu sort={null} onChange={vi.fn()} />
        <button type="button" onClick={onBehind}>
          뒤 단추
        </button>
      </>,
    );
    await user.click(screen.getByTestId('issue-sort-chip'));
    await screen.findByTestId('issue-sort-menu');
    const behind = screen.getByRole('button', { name: '뒤 단추', hidden: true });
    act(() => {
      behind.dispatchEvent(touchPointer('pointerdown', 7));
    });
    expect(screen.getByTestId('issue-sort-menu')).toBeInTheDocument();
    // 브라우저가 스크롤로 넘기며 누름을 취소한다 — 그 누름은 잊으므로 같은 id 의 pointerup 이 늦게 와도 닫지 않는다.
    act(() => {
      behind.dispatchEvent(touchPointer('pointercancel', 7));
      behind.dispatchEvent(touchPointer('pointerup', 7));
    });
    expect(screen.getByTestId('issue-sort-menu')).toBeInTheDocument();
    expect(onBehind).not.toHaveBeenCalled();
  });

  it('바깥 누름은 아래 요소의 pointerdown(행 끌기·길게 누르기)에도 가지 않는다', async () => {
    const user = userEvent.setup();
    const onBehindDown = vi.fn();
    renderWithProviders(
      <>
        <IssueSortMenu sort={null} onChange={vi.fn()} />
        <button type="button" onPointerDown={onBehindDown}>
          뒤 단추
        </button>
      </>,
    );
    await user.click(screen.getByTestId('issue-sort-chip'));
    await screen.findByTestId('issue-sort-menu');
    await user.pointer({ keys: '[MouseLeft]', target: screen.getByRole('button', { name: '뒤 단추', hidden: true }) });
    expect(onBehindDown).not.toHaveBeenCalled();
    expect(screen.queryByTestId('issue-sort-menu')).not.toBeInTheDocument();
  });

  it('열린 메뉴 안을 탭하면 항목이 골라지고 메뉴는 그대로다(터치)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<IssueSortMenu sort={null} onChange={onChange} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    await user.pointer({ keys: '[TouchA]', target: await screen.findByTestId('issue-sort-key-dueDate') });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('issue-sort-menu')).toBeInTheDocument();
  });

  // WP-2346 — 「하위 태스크 표시」 체크: 켜짐이 기본, closedLast 없이도(그룹·보드) 보이고, 끈 것도 기본 순서가 아니다.
  it('하위 태스크 표시 체크가 켜진 채 보이고, 누르면 onChange(false) 를 부르며 메뉴는 열린 채 남는다', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<IssueSortMenu sort={null} onChange={vi.fn()} subtasks={{ on: true, onChange, resetOrder: vi.fn() }} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    const item = await screen.findByTestId('issue-sort-subtasks');
    expect(item).toHaveAttribute('aria-checked', 'true');
    expect(item).toHaveTextContent('하위 태스크 표시');
    await user.click(item);
    expect(onChange).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('issue-sort-menu')).toBeInTheDocument();
  });

  it('subtasks 를 안 넘기면 하위 태스크 표시 항목이 없다', async () => {
    const user = userEvent.setup();
    renderWithProviders(<IssueSortMenu sort={null} onChange={vi.fn()} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    await screen.findByTestId('issue-sort-menu');
    expect(screen.queryByTestId('issue-sort-subtasks')).not.toBeInTheDocument();
  });

  it('하위 태스크를 끈 것만으로 「기본으로」가 활성이고, 누르면 subtasks.resetOrder 를 부른다', async () => {
    const user = userEvent.setup();
    const resetOrder = vi.fn();
    const onChange = vi.fn();
    renderWithProviders(<IssueSortMenu sort={null} onChange={onChange} subtasks={{ on: false, onChange: vi.fn(), resetOrder }} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    const reset = await screen.findByTestId('issue-sort-reset');
    expect(reset).not.toHaveAttribute('data-disabled');
    await user.click(reset);
    expect(resetOrder).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('하위 태스크가 켜진 기본 상태에서는 「기본으로」가 비활성이다', async () => {
    const user = userEvent.setup();
    renderWithProviders(<IssueSortMenu sort={null} onChange={vi.fn()} subtasks={{ on: true, onChange: vi.fn(), resetOrder: vi.fn() }} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    expect(await screen.findByTestId('issue-sort-reset')).toHaveAttribute('data-disabled');
  });

  it('Esc 로 닫으면 포커스는 정렬 칩으로 돌아간다(키보드 사용자 — 바깥의 포커스 받는 곳을 누를 때만 막는다)', async () => {
    const user = userEvent.setup();
    renderWithProviders(<IssueSortMenu sort={null} onChange={vi.fn()} />);
    await user.click(screen.getByTestId('issue-sort-chip'));
    await screen.findByTestId('issue-sort-menu');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByTestId('issue-sort-chip')).toHaveFocus());
  });

  // modal 일 때는 body pointer-events 가 막던 것 — 바깥 우클릭이 행의 우클릭 메뉴를 함께 열면 안 된다(리뷰 지적 2회차).
  it('메뉴를 연 채 바깥을 우클릭하면 메뉴만 닫히고 아래 요소의 contextmenu 는 불리지 않는다', async () => {
    const user = userEvent.setup();
    const onBehindMenu = vi.fn();
    renderWithProviders(
      <>
        <IssueSortMenu sort={null} onChange={vi.fn()} />
        <div onContextMenu={onBehindMenu}>뒤 행</div>
      </>,
    );
    await user.click(screen.getByTestId('issue-sort-chip'));
    await screen.findByTestId('issue-sort-menu');
    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('뒤 행') });
    expect(onBehindMenu).not.toHaveBeenCalled();
    expect(screen.queryByTestId('issue-sort-menu')).not.toBeInTheDocument();
    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('뒤 행') });
    expect(onBehindMenu).toHaveBeenCalledTimes(1);
  });

  // 포커스 받지 못하는 빈 곳을 눌러 닫으면 칩으로 돌아간다 — 막으면 body 로 떨어져 키보드 자리를 잃는다(자체 리뷰).
  it('빈 곳을 눌러 닫으면 포커스는 정렬 칩으로 돌아간다', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <IssueSortMenu sort={null} onChange={vi.fn()} />
        <div>빈 곳</div>
      </>,
    );
    await user.click(screen.getByTestId('issue-sort-chip'));
    await screen.findByTestId('issue-sort-menu');
    await user.click(screen.getByText('빈 곳'));
    await waitFor(() => expect(screen.getByTestId('issue-sort-chip')).toHaveFocus());
  });
});
