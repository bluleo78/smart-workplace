// 한 줄 입력란 Enter 훅 — 어떤 Enter 를 동작으로 보는지(WP-3427).
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { fireEnterAfterImeWindow, fireImeTrailingEnter } from '@/test/imeEvents';

import { useSingleLineEnter } from './useSingleLineEnter';

function Field({ action }: { action: () => void }) {
  const enterKey = useSingleLineEnter();
  return (
    <input
      aria-label="이름"
      onCompositionEnd={enterKey.onCompositionEnd}
      onKeyDown={(e) => enterKey.handleEnter(e, action)}
    />
  );
}

function setup() {
  const action = vi.fn();
  render(<Field action={action} />);
  return { action, input: screen.getByRole('textbox', { name: '이름' }) };
}

describe('useSingleLineEnter', () => {
  it('Enter 를 누르고 있어도 동작은 한 번만 부른다', () => {
    const { action, input } = setup();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(action).toHaveBeenCalledTimes(1);

    // fireEvent 는 preventDefault 가 불리면 false 를 돌려준다.
    expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(false);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('누른 채 넘어온 반복 Enter 만 오면 부르지 않는다', () => {
    const { action, input } = setup();
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    expect(action).not.toHaveBeenCalled();
  });

  it('한글 확정 Enter 로는 부르지 않는다', () => {
    const { action, input } = setup();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(action).not.toHaveBeenCalled();
  });

  it('한글 확정 직후의 꼬리 Enter 는 한 번 무시하고, 그다음 Enter 는 부른다', () => {
    const { action, input } = setup();
    fireImeTrailingEnter(input, '글');
    expect(action).not.toHaveBeenCalled();
    fireEnterAfterImeWindow(input);
    expect(action).toHaveBeenCalledTimes(1);
  });
});
