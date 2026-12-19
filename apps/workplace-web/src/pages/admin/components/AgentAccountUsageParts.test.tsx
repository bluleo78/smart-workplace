// Gemini 계정의 창 칸(WP-3042) — Claude·GPT 계열 값은 칸 title 로, 막대 색은 Gemini 값 기준.
import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';

import type { AgentAccountResponse } from '@/types/agentAccount';

import { AccountUsagePair } from './AgentAccountUsageParts';

const FUTURE = new Date(Date.now() + 3 * 3600_000).toISOString();

const account: Pick<AgentAccountResponse, 'provider' | 'status' | 'usage'> = {
  provider: 'gemini',
  status: 'ACTIVE',
  usage: {
    status: 'OK',
    fiveHour: { usedPercent: 20, resetsAt: FUTURE, observedAt: null, secondaryUsedPercent: 100, secondaryResetsAt: FUTURE },
    weekly: { usedPercent: 30, resetsAt: FUTURE, observedAt: null },
    checkedAt: new Date().toISOString(),
    succeededAt: null,
    errorCode: null,
    errorMessage: null,
    lastUsedAt: null,
  },
};

describe('AccountUsagePair — Gemini', () => {
  test('secondary 가 있는 창만 title 이 붙고, 막대는 Gemini 값(20%)을 보인다', () => {
    render(<AccountUsagePair account={account} now={new Date()} />);
    expect(screen.getByTitle('Claude·GPT 계열 100%')).toBeTruthy();
    expect(screen.queryByText('한도 없음')).toBeNull();
    expect(screen.getByText('20%')).toBeTruthy();
    expect(document.querySelectorAll('[title^="Claude·GPT"]')).toHaveLength(1);
  });
});
