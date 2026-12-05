// AssigneeAvatarStack 컴포넌트 테스트 (WP-2376) — 「미지정」 원의 노출·토글·흐림 판정.
// AvatarPicture 가 쿼리를 쓸 수 있어 renderWithProviders 로 감싼다.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { MemberResponse } from '@/types/project';

import { AssigneeAvatarStack } from './AssigneeAvatarStack';

/** 테스트용 멤버 — 아바타 스택이 쓰는 userId·name 만 채운다. */
function member(userId: number, name: string): MemberResponse {
  return { userId, name } as MemberResponse;
}

const members = [member(1, '김하나'), member(2, '이둘')];

describe('AssigneeAvatarStack 미지정 원', () => {
  it('미지정 원이 아바타 묶음 끝에 있고 title·aria-label 이 「미지정」', () => {
    renderWithProviders(
      <AssigneeAvatarStack members={members} selectedIds={[]} onToggle={vi.fn()} unassignedSelected={false} onToggleUnassigned={vi.fn()} />,
    );
    const circle = screen.getByTestId('assignee-avatar-unassigned');
    expect(circle).toHaveAttribute('title', '미지정');
    expect(circle).toHaveAttribute('aria-label', '담당자 미지정 필터');
    // 묶음의 마지막 요소다.
    expect(screen.getByTestId('assignee-avatar-stack').lastElementChild).toBe(circle);
  });

  it('켜짐이면 aria-pressed true, 꺼짐이면 false, 클릭하면 onToggleUnassigned 호출', async () => {
    const onToggleUnassigned = vi.fn();
    const { rerender } = renderWithProviders(
      <AssigneeAvatarStack
        members={members}
        selectedIds={[]}
        onToggle={vi.fn()}
        unassignedSelected={false}
        onToggleUnassigned={onToggleUnassigned}
      />,
    );
    expect(screen.getByTestId('assignee-avatar-unassigned')).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(screen.getByTestId('assignee-avatar-unassigned'));
    expect(onToggleUnassigned).toHaveBeenCalledTimes(1);

    rerender(
      <AssigneeAvatarStack
        members={members}
        selectedIds={[]}
        onToggle={vi.fn()}
        unassignedSelected
        onToggleUnassigned={onToggleUnassigned}
      />,
    );
    expect(screen.getByTestId('assignee-avatar-unassigned')).toHaveAttribute('aria-pressed', 'true');
  });

  it('미지정이 켜지면 선택 안 된 멤버 아바타가 흐려진다', () => {
    renderWithProviders(
      <AssigneeAvatarStack
        members={members}
        selectedIds={[]}
        onToggle={vi.fn()}
        unassignedSelected
        onToggleUnassigned={vi.fn()}
      />,
    );
    expect(screen.getByTestId('assignee-avatar-1')).toHaveClass('opacity-50');
    expect(screen.getByTestId('assignee-avatar-unassigned')).not.toHaveClass('opacity-50');
  });

  it('담당자만 골라도 꺼진 미지정 원은 흐려지고, 켜지면 흐려지지 않는다', () => {
    const { rerender } = renderWithProviders(
      <AssigneeAvatarStack
        members={members}
        selectedIds={[1]}
        onToggle={vi.fn()}
        unassignedSelected={false}
        onToggleUnassigned={vi.fn()}
      />,
    );
    expect(screen.getByTestId('assignee-avatar-unassigned')).toHaveClass('opacity-50');
    rerender(
      <AssigneeAvatarStack
        members={members}
        selectedIds={[1]}
        onToggle={vi.fn()}
        unassignedSelected
        onToggleUnassigned={vi.fn()}
      />,
    );
    expect(screen.getByTestId('assignee-avatar-unassigned')).not.toHaveClass('opacity-50');
  });

  it('멤버가 0명이어도 미지정 원은 보인다', () => {
    renderWithProviders(
      <AssigneeAvatarStack members={[]} selectedIds={[]} onToggle={vi.fn()} unassignedSelected={false} onToggleUnassigned={vi.fn()} />,
    );
    expect(screen.getByTestId('assignee-avatar-unassigned')).toBeInTheDocument();
  });

  // WP-2376 리뷰 후속 (1) — 구성원 조회 중에는 「미지정」 원만 혼자 보이지 않는다.
  it('구성원 조회 중에는 원을 그리지 않고 자리표시만 보인다', () => {
    renderWithProviders(
      <AssigneeAvatarStack members={[]} selectedIds={[]} onToggle={vi.fn()} unassignedSelected={false} onToggleUnassigned={vi.fn()} membersLoading />,
    );
    expect(screen.queryByTestId('assignee-avatar-unassigned')).not.toBeInTheDocument();
    expect(screen.queryByTestId('assignee-avatar-stack')).not.toBeInTheDocument();
    expect(screen.getByTestId('assignee-avatar-stack-loading')).toBeInTheDocument();
  });

  it('조회가 끝나면(membersLoading 해제) 구성원이 0명이어도 미지정 원이 보인다', () => {
    const { rerender } = renderWithProviders(
      <AssigneeAvatarStack members={[]} selectedIds={[]} onToggle={vi.fn()} unassignedSelected={false} onToggleUnassigned={vi.fn()} membersLoading />,
    );
    rerender(
      <AssigneeAvatarStack members={[]} selectedIds={[]} onToggle={vi.fn()} unassignedSelected={false} onToggleUnassigned={vi.fn()} membersLoading={false} />,
    );
    expect(screen.getByTestId('assignee-avatar-unassigned')).toBeInTheDocument();
    expect(screen.queryByTestId('assignee-avatar-stack-loading')).not.toBeInTheDocument();
  });

  // WP-2376 리뷰 후속 (2) — 구성원 목록에 없는 담당자 id(나간 구성원)는 활성 필터로 세지 않는다.
  it('주소의 담당자 id 가 구성원 목록에 없으면 원들이 흐려지지 않는다', () => {
    renderWithProviders(
      <AssigneeAvatarStack members={members} selectedIds={[99]} onToggle={vi.fn()} unassignedSelected={false} onToggleUnassigned={vi.fn()} />,
    );
    expect(screen.getByTestId('assignee-avatar-1')).not.toHaveClass('opacity-50');
    expect(screen.getByTestId('assignee-avatar-unassigned')).not.toHaveClass('opacity-50');
  });

  it('없는 id 와 함께 구성원 1명을 골랐으면 그 구성원 기준으로 나머지가 흐려진다', () => {
    renderWithProviders(
      <AssigneeAvatarStack members={members} selectedIds={[99, 1]} onToggle={vi.fn()} unassignedSelected={false} onToggleUnassigned={vi.fn()} />,
    );
    expect(screen.getByTestId('assignee-avatar-1')).not.toHaveClass('opacity-50');
    expect(screen.getByTestId('assignee-avatar-2')).toHaveClass('opacity-50');
    expect(screen.getByTestId('assignee-avatar-unassigned')).toHaveClass('opacity-50');
  });

  it('없는 id 만 있어도 미지정이 켜져 있으면 구성원 원은 흐려진다', () => {
    renderWithProviders(
      <AssigneeAvatarStack members={members} selectedIds={[99]} onToggle={vi.fn()} unassignedSelected onToggleUnassigned={vi.fn()} />,
    );
    expect(screen.getByTestId('assignee-avatar-1')).toHaveClass('opacity-50');
    expect(screen.getByTestId('assignee-avatar-unassigned')).not.toHaveClass('opacity-50');
  });
});
