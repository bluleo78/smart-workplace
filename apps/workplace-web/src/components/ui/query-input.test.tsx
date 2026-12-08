import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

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
