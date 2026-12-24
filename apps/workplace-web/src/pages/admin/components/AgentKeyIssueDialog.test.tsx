// 키 발급 창의 첫 초점 (WP-3312) — 「닫기」가 왼쪽에 있어도 열리면 「키 복사」가 받아야 Enter 로 키를 잃지 않는다.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { AgentKeyIssueDialog } from './AgentKeyIssueDialog';

describe('AgentKeyIssueDialog', () => {
  it('열리면 「키 복사」에 초점이 있고 Enter 를 눌러도 창이 닫히지 않는다', async () => {
    const onOpenChange = vi.fn();
    render(<AgentKeyIssueDialog plaintextKey="wp_secret" open onOpenChange={onOpenChange} />);

    await waitFor(() => expect(screen.getByRole('button', { name: '키 복사' })).toHaveFocus());
    await userEvent.keyboard('{Enter}');

    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
