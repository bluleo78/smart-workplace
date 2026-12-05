// 담당자 아바타 스택 필터 (#647) — 프로젝트 멤버를 상시 노출하고 클릭으로 담당자 필터를 토글한다.
// Jira 타임라인의 아바타 필터 미러. 최대 5명 + 초과분은 +N 팝오버로 폴백.
import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Button } from '@/components/ui/button';
import { AvatarPicture } from '@/components/users/AvatarPicture';
import { avatarInitials } from '@/lib/avatarColor';
import { presenceStyle } from '@/lib/collab/presence';
import { ghostToggleClass } from '@/lib/selectionStyles';
import { cn } from '@/lib/utils';
import type { MemberResponse } from '@/types/project';

const MAX_VISIBLE = 5;

export interface AssigneeAvatarStackProps {
  members: MemberResponse[];
  selectedIds: number[];
  onToggle: (userId: number) => void;
  /** 「미지정」 필터가 켜져 있는가 (WP-2376). */
  unassignedSelected: boolean;
  /** 「미지정」 원 토글. */
  onToggleUnassigned: () => void;
  /**
   * 구성원 목록을 받는 중인가 — 참이면 원을 그리지 않고 같은 크기 자리표시만 둔다.
   * 목록이 오기 전에 「미지정」 원만 혼자 보였다가 아바타가 앞에 끼어들며 자리가 밀리는 것을 막는다(WP-2376 리뷰 후속).
   */
  membersLoading?: boolean;
}

export function AssigneeAvatarStack({
  members,
  selectedIds,
  onToggle,
  unassignedSelected,
  onToggleUnassigned,
  membersLoading = false,
}: AssigneeAvatarStackProps) {
  // 구성원 조회 중에는 묶음 대신 원 하나 크기의 자리표시 — 조회가 끝나면 구성원이 0명이어도 「미지정」 원 하나는 보인다.
  if (membersLoading) {
    return (
      <div className="flex items-center" data-testid="assignee-avatar-stack-loading" aria-hidden="true">
        <span className="size-7 animate-pulse rounded-full bg-muted" />
      </div>
    );
  }
  // 멤버가 없어도 「미지정」 원은 남긴다(WP-2376) — 미지정 필터는 멤버 수와 무관하다.
  const visible = members.slice(0, MAX_VISIBLE);
  const overflow = members.slice(MAX_VISIBLE);
  const isSelected = (id: number) => selectedIds.includes(id);
  // 담당자든 미지정이든 하나라도 켜져 있으면 활성 필터가 있는 것 — 비선택 원을 흐리게 하는 기준.
  // 주소의 담당자 id 가 구성원 목록에 없으면(프로젝트를 나간 구성원) 그 id 는 세지 않는다 — 눌러서 풀 원이 없어 모든 원이 영영 흐려지는 것을 막는다(WP-2376 리뷰 후속).
  const hasActiveFilter = selectedIds.some((id) => members.some((m) => m.userId === id)) || unassignedSelected;

  return (
    <div className="flex items-center" data-testid="assignee-avatar-stack" role="group" aria-label="담당자 필터">
      {visible.map((m, i) => (
        <button
          key={m.userId}
          type="button"
          data-testid={`assignee-avatar-${m.userId}`}
          aria-pressed={isSelected(m.userId)}
          aria-label={`담당자 ${m.name} 필터`}
          title={m.name}
          onClick={() => onToggle(m.userId)}
          className={cn(
            // relative: 올린 이미지(WP-1222)가 테두리 안을 꽉 채운다.
            'relative flex size-7 items-center justify-center rounded-full border-2 border-background text-xs font-medium transition-opacity',
            'bg-presence text-presence-foreground',
            i > 0 && '-ml-2',
            isSelected(m.userId) && 'ring-2 ring-primary',
            // 하나라도 선택되면 비선택 아바타는 흐리게 — 활성 필터를 시각적으로 강조.
            hasActiveFilter && !isSelected(m.userId) && 'opacity-50',
          )}
          style={presenceStyle(m.userId)}
        >
          <AvatarPicture userId={m.userId} name={m.name} px={28}>
            {avatarInitials(m.name)}
          </AvatarPicture>
        </button>
      ))}
      {overflow.length > 0 && (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="assignee-avatar-overflow"
              aria-label={`담당자 ${overflow.length}명 더 보기`}
              className="-ml-2 flex size-7 items-center justify-center rounded-full border-2 border-background bg-muted text-xs font-medium text-muted-foreground"
            >
              +{overflow.length}
            </button>
          </PopoverTrigger>
          <PopoverContent aria-label="담당자 선택" className="w-56 p-2" align="start">
            <ul className="space-y-1">
              {overflow.map((m) => (
                <li key={m.userId}>
                  <Button
                    // WP-2166 — 선택은 variant 가 아니라 토글 켜짐 클래스로 표시한다.
                    variant="ghost"
                    size="sm"
                    className={cn('w-full justify-start gap-2', ghostToggleClass(isSelected(m.userId)))}
                    aria-pressed={isSelected(m.userId)}
                    onClick={() => onToggle(m.userId)}
                  >
                    {/* 이름이 바로 옆 글자로 있어 장식 — 이미지 alt·이니셜을 이름과 겹쳐 읽지 않게. */}
                    <span
                      aria-hidden="true"
                      className={cn(
                        'relative flex size-5 shrink-0 items-center justify-center rounded-full text-xs',
                        'bg-presence text-presence-foreground',
                      )}
                      style={presenceStyle(m.userId)}
                    >
                      <AvatarPicture userId={m.userId} name={m.name} px={20}>
                        {avatarInitials(m.name)}
                      </AvatarPicture>
                    </span>
                    {m.name}
                  </Button>
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      )}
      {/* 담당자가 없는 이슈만 보는 필터 — 담당자 원과 같은 크기의 중립색 원(WP-2376). */}
      <button
        type="button"
        data-testid="assignee-avatar-unassigned"
        aria-pressed={unassignedSelected}
        aria-label="담당자 미지정 필터"
        title="미지정"
        onClick={onToggleUnassigned}
        className={cn(
          'flex size-7 items-center justify-center rounded-full border-2 border-background bg-muted text-xs font-medium text-muted-foreground transition-opacity',
          // 앞에 다른 원이 있을 때만 간격을 둔다 — 겹치지 않아야 마지막 아바타의 선택 링이 가려지지 않는다.
          members.length > 0 && 'ml-1.5',
          unassignedSelected && 'ring-2 ring-primary',
          // 멤버 원과 같이 — 다른 필터만 켜져 있으면 흐리게.
          hasActiveFilter && !unassignedSelected && 'opacity-50',
        )}
      >
        –
      </button>
    </div>
  );
}
