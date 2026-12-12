import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { FilterInput } from './filter-input';
import { SearchInput } from './search-input';

// WP-2516: 검색 칸이 combobox 속성과 onKeyDown 을 입력에 그대로 넘기는지 본다.
describe('SearchInput combobox 통과', () => {
  it('SearchInput 이 combobox 속성과 onKeyDown 을 입력에 넘긴다', () => {
    const spy = vi.fn();
    render(
      <SearchInput value="" onChange={() => {}} placeholder="페이지 검색" role="combobox" aria-expanded aria-autocomplete="list" aria-controls="lb" aria-activedescendant="opt-1" onKeyDown={spy} />,
    );
    const input = screen.getByRole('combobox', { name: '페이지 검색' });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-controls')).toBe('lb');
    expect(input.getAttribute('aria-activedescendant')).toBe('opt-1');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('props 가 없으면 textbox 이고 aria-activedescendant 가 없다', () => {
    render(<SearchInput value="" onChange={() => {}} placeholder="검색" />);
    const input = screen.getByRole('textbox', { name: '검색' });
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  });
});

/** 실제 호출부처럼 상태를 들고 입력을 띄운다 — 지우기 버튼은 값이 있을 때만 있어 controlled 여야 한다. */
function Stateful({ Comp, inputRef }: { Comp: typeof SearchInput | typeof FilterInput; inputRef?: React.Ref<HTMLInputElement> }) {
  const [value, setValue] = useState('admin');
  return <Comp placeholder="검색칸" value={value} onChange={setValue} inputRef={inputRef} />;
}

describe('검색어 지우기 포커스 (WP-2786)', () => {
  it('지우기 단추를 누르면 값을 비우고 입력에 포커스한다', async () => {
    const user = userEvent.setup();
    render(<Stateful Comp={SearchInput} />);
    const input = screen.getByRole('textbox', { name: '검색칸' });
    screen.getByRole('button', { name: '검색어 지우기' }).focus();
    await user.keyboard('{Enter}');
    expect((input as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(input);
  });

  it('inputRef 를 넘겨도 지우기 뒤 입력에 포커스하고 ref 가 입력을 가리킨다', async () => {
    const user = userEvent.setup();
    const ref = createRef<HTMLInputElement>();
    render(<Stateful Comp={SearchInput} inputRef={ref} />);
    const input = screen.getByRole('textbox', { name: '검색칸' });
    expect(ref.current).toBe(input);
    screen.getByRole('button', { name: '검색어 지우기' }).focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(input);
  });

  it('FilterInput 도 지우기 뒤 입력에 포커스한다', async () => {
    const user = userEvent.setup();
    const ref = createRef<HTMLInputElement>();
    render(<Stateful Comp={FilterInput} inputRef={ref} />);
    const input = screen.getByRole('textbox', { name: '검색칸' });
    expect(ref.current).toBe(input);
    screen.getByRole('button', { name: '입력 지우기' }).focus();
    await user.keyboard('{Enter}');
    expect((input as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(input);
  });
});
