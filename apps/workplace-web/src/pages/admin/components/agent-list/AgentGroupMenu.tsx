// 에이전트 ⋯ 메뉴의 「그룹 옮기기」 하위 메뉴(WP-2916) — 그룹 이름들·「그룹 없음」·「+ 새 그룹…」.

import { Check, FolderInput } from 'lucide-react';

import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/overlay/dropdown-menu';

interface Props {
  agentId: number;
  /** 지금 저장된 소속 — 그룹 없음이면 null. 목록에 없는 그룹 id 여도 그대로 받는다 — 그때는 체크 없이 「그룹 없음」이 열려 있어 뺄 수 있다(WP-2916 리뷰 후속). */
  currentGroupId: number | null;
  groups: { id: number; name: string }[];
  onSelect: (groupId: number | null) => void;
  /** 「+ 새 그룹…」 — 이름 입력을 열어 만든 그룹에 이 에이전트를 넣는다. */
  onNewGroup: () => void;
}

/** 현재 소속은 체크로 표시하고 눌러도 아무 일 없게 비활성으로 둔다. 메뉴는 포털이라 누름이 줄 클릭으로 번지지 않게 전파를 막는다. */
export function AgentGroupMenu({ agentId, currentGroupId, groups, onSelect, onNewGroup }: Props) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid={`agent-move-group-${agentId}`}>
        <FolderInput />
        그룹 옮기기
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent onClick={(e) => e.stopPropagation()}>
          {groups.map((g) => (
            <DropdownMenuItem
              key={g.id}
              disabled={currentGroupId === g.id}
              onSelect={() => onSelect(g.id)}
              data-testid={`agent-move-group-${agentId}-${g.id}`}
            >
              {currentGroupId === g.id ? <Check /> : null}
              {g.name}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem
            disabled={currentGroupId == null}
            onSelect={() => onSelect(null)}
            data-testid={`agent-move-group-${agentId}-none`}
          >
            {currentGroupId == null ? <Check /> : null}
            그룹 없음
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onNewGroup} data-testid={`agent-move-group-${agentId}-new`}>
            + 새 그룹…
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}
