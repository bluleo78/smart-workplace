import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SendResultLiveRegion } from './SendResultLiveRegion';

/** 전송 결과 공지 영역: 상시 렌더·결과별 영역 분리·같은 문구 재공지(seq key)를 검증한다. */
describe('SendResultLiveRegion', () => {
  it('result 가 null 이면 status·alert 영역이 존재하되 비어 있다', () => {
    const { getByRole } = render(<SendResultLiveRegion result={null} testIdPrefix="t" />);
    expect(getByRole('status').textContent).toBe('');
    expect(getByRole('alert').textContent).toBe('');
    expect(getByRole('status').className).toContain('sr-only');
    expect(getByRole('alert').className).toContain('sr-only');
  });

  it('sent 면 status 영역에만 문구가 들어간다', () => {
    const { getByRole } = render(<SendResultLiveRegion result={{ kind: 'sent', seq: 1 }} testIdPrefix="t" />);
    expect(getByRole('status').textContent).toBe('메시지를 보냈습니다');
    expect(getByRole('alert').textContent).toBe('');
  });

  it('failed 면 alert 영역에만 문구가 들어간다', () => {
    const { getByRole } = render(<SendResultLiveRegion result={{ kind: 'failed', seq: 2 }} testIdPrefix="t" />);
    expect(getByRole('alert').textContent).toBe('메시지를 보내지 못했습니다');
    expect(getByRole('status').textContent).toBe('');
  });

  it('같은 문구라도 seq 가 바뀌면 노드가 새로 만들어진다', () => {
    const { getByRole, rerender } = render(<SendResultLiveRegion result={{ kind: 'sent', seq: 1 }} testIdPrefix="t" />);
    const before = getByRole('status').firstChild;
    rerender(<SendResultLiveRegion result={{ kind: 'sent', seq: 2 }} testIdPrefix="t" />);
    expect(getByRole('status').textContent).toBe('메시지를 보냈습니다');
    expect(getByRole('status').firstChild).not.toBe(before);
  });

  it('testIdPrefix 로 data-testid 가 만들어진다', () => {
    const { getByTestId } = render(<SendResultLiveRegion result={null} testIdPrefix="chat" />);
    expect(getByTestId('chat-status-live')).toBeTruthy();
    expect(getByTestId('chat-alert-live')).toBeTruthy();
  });
});
