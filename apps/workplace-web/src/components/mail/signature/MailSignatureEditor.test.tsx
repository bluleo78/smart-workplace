// 메일 서명 편집기(MailSignatureEditor) 단위 테스트 — 리렌더 시 editorProps 참조가 바뀌어
// TipTap Editor.setOptions -> view.updateState 로 IME 조합이 끊기지 않는지 검증한다(WP-3122).
import { screen } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import { MailSignatureEditor } from './MailSignatureEditor';

describe('MailSignatureEditor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('onChange 콜백이 바뀌어 리렌더되어도 Editor.setOptions 를 다시 부르지 않는다', async () => {
    const setOptionsSpy = vi.spyOn(Editor.prototype, 'setOptions');
    const { rerender } = renderWithProviders(<MailSignatureEditor initialHtml="<p>서명</p>" onChange={vi.fn()} />);

    await screen.findByTestId('mail-signature-editor');
    setOptionsSpy.mockClear();

    rerender(<MailSignatureEditor initialHtml="<p>서명</p>" onChange={vi.fn()} />);

    expect(setOptionsSpy).not.toHaveBeenCalled();
  });
});
