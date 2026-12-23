// 설정 › 구성원 표(WP-3292). 페이지에서 떼어 memo 로 감싼다 — 검색칸 타이핑이 표를 다시 그리지 않고, 창 렌더링의 스크롤 상태가 페이지를 다시 그리지 않는다.
// 행이 100개를 넘으면 화면 근처 행만 그리고 나머지는 같은 높이의 빈 행(spacer)으로 대신한다(useUserListWindow).
import { memo, type ReactNode, useLayoutEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { useSettingsScrollRoot } from '@/components/layout/settingsScrollRoot';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { UserAvatar } from '@/components/users/UserAvatar';
import { useResetOnChange } from '@/hooks/useResetOnChange';
import { ROW_ENTRY_LINK_CLASS } from '@/lib/rowEntryLink';

import { Badge } from '../../components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import type { UserListItem } from '../../types/user';
import { useUserListWindow } from './useUserListWindow';

/** 한 행에 바로 보이는 역할 배지 수 — 넘치면 +N 으로 줄여 행 높이가 늘지 않게 한다(WP-2633). */
const ROLE_BADGE_MAX = 2;

/**
 * 구성원이 가진 역할 이름 배지(WP-2633). 2개까지 보이고 나머지는 +N(마우스를 올리면 이름, aria-label 「역할 N개 더: …」).
 * 역할이 없으면 「없음」(옛 데이터·마이그레이션 대비 — 지금 API 는 역할 0개 저장을 막는다).
 */
function RoleBadges({ roles }: { roles: UserListItem['roles'] }) {
  if (roles.length === 0) return <span className="text-xs text-muted-foreground">없음</span>;
  const shown = roles.slice(0, ROLE_BADGE_MAX);
  const rest = roles.slice(ROLE_BADGE_MAX);
  const restNames = rest.map((r) => r.name).join(', ');
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="user-list-roles">
      {shown.map((r) => (
        <Badge key={r.id} variant="outline">
          {r.name}
        </Badge>
      ))}
      {rest.length > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* 행 onClick(상세 이동)으로 번지지 않게 막는다 — 터치에서는 눌러야 툴팁이 보인다 */}
            <Badge
              variant="outline"
              tabIndex={0}
              aria-label={`역할 ${rest.length}개 더: ${restNames}`}
              onClick={(e) => e.stopPropagation()}
            >
              +{rest.length}
            </Badge>
          </TooltipTrigger>
          <TooltipContent>{restNames}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

/**
 * 구성원 한 행. memo 라 창이 옮겨가도 화면에 남는 행은 다시 그리지 않는다.
 * index 는 창이 꺼져 있어도 단다(높이 재기·초점 기억 용). aria-rowindex 는 창이 켜졌을 때만 단다.
 */
const UserListRow = memo(function UserListRow({ user, index, windowed }: { user: UserListItem; index: number; windowed: boolean }) {
  const navigate = useNavigate();
  return (
    <TableRow
      data-index={index}
      // 머리 줄이 1번이라 첫 행은 2번 — 창 밖 행이 있어도 화면 읽기 도구가 전체에서의 자리를 안다(WP-3292).
      aria-rowindex={windowed ? index + 2 : undefined}
      className="cursor-pointer hover:bg-muted/50 transition-colors row-hover"
      // WP-2529: 행은 포커스 대상(tabindex·aria-label)이 아니다 — 마우스는 행 클릭,
      // 키보드·스크린 리더는 이름 링크가 진입점(RoleListPage 와 같은 방식)
      onClick={() => navigate(`/settings/users/${user.id}`)}
    >
      {/* max-w-0 + 헤더 w-full: 남는 폭을 모두 받되 좁은 화면에선 아이디·이메일이 잘려(truncate) 표가 넘치지 않는다 */}
      <TableCell className="max-w-0">
        <div className="flex items-center gap-3">
          <UserAvatar user={{ id: user.id, username: user.username, name: user.name }} size="md" />
          <div className="min-w-0">
            {/* 행 onClick 과 겹쳐 두 번 이동하지 않게 전파를 막는다. 링크 글자 = 이름 그대로(낭독기 「이름, 링크」) */}
            {/* truncate 를 링크 자신에 둔다 — 부모가 overflow:hidden 이면 포커스 링(box-shadow)이 잘린다 */}
            <Link
              to={`/settings/users/${user.id}`}
              onClick={(e) => e.stopPropagation()}
              className={`inline-block max-w-full truncate align-top font-medium ${ROW_ENTRY_LINK_CLASS}`}
            >
              {user.name}
            </Link>
            <div className="truncate text-xs text-muted-foreground" data-testid="user-list-username">
              {user.username}
              {/* 이메일은 아이디와 다를 때만 덧붙인다(같은 값 중복 표기 방지) */}
              {user.email && user.email !== user.username && <> · {user.email}</>}
            </div>
            <div className="mt-1 md:hidden">
              <RoleBadges roles={user.roles} />
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <RoleBadges roles={user.roles} />
      </TableCell>
      <TableCell>
        <Badge variant={user.isActive ? 'default' : 'secondary'}>
          {user.isActive ? '활성' : '비활성'}
        </Badge>
      </TableCell>
    </TableRow>
  );
});

/**
 * 머리 칸이 한 번 넓어진 폭을 최소 폭으로 지킨다 — 자동 폭 표라 그린 행이 바뀌면 열이 흔들린다. resetKey 가 바뀌면 처음부터.
 * 폭은 행이 있으면(hasRows — 로딩 골격은 뺀다) 창이 꺼져 있을 때도 기억해 켜지는 순간 열이 좁아지지 않게 하고, 적용은 창이 켜진 때(windowed)만 한다.
 */
function useKeptMinWidth(resetKey: string, hasRows: boolean, windowed: boolean) {
  const [head, setHead] = useState<HTMLTableCellElement | null>(null);
  const [minWidth, setMinWidth] = useResetOnChange(resetKey, 0);
  // 렌더마다 잰다. 1px 넘게 넓을 때만 키운다 — 폭 0 인 숨은 열·jsdom 을 거르고, 분수 배율에서 렌더마다 자라지 않게 한다.
  useLayoutEffect(() => {
    if (!hasRows) return;
    const width = Math.ceil(head?.getBoundingClientRect().width ?? 0);
    if (width > minWidth + 1) setMinWidth(width);
  });
  return { ref: setHead, style: windowed && minWidth ? { minWidth } : undefined };
}

type Props = {
  users: UserListItem[];
  totalElements: number | undefined;
  /** 검색·역할 조건 — 바뀌면 옛 스크롤 앵커와 열 최소 폭을 버린다. */
  resetKey: string;
  /** users 가 비었을 때 그릴 로딩·오류·빈 상태 행. users 가 있으면 undefined 를 넘겨 memo 가 듣게 한다. */
  placeholder: ReactNode;
};

/** 구성원 표. */
export const UserListTable = memo(function UserListTable({ users, totalElements, resetKey, placeholder }: Props) {
  // SettingsPage 안에서 읽어야 본문 스크롤 요소가 온다.
  const scrollEl = useSettingsScrollRoot();
  const [bodyEl, setBodyEl] = useState<HTMLTableSectionElement | null>(null);
  const keys = useMemo(() => users.map((u) => String(u.id)), [users]);
  const { segments, offsets, onFocusCapture, onBlurCapture } = useUserListWindow({ keys, scrollEl, bodyEl, resetKey });
  const windowed = segments !== null;

  const roleHead = useKeptMinWidth(resetKey, users.length > 0, windowed);
  const statusHead = useKeptMinWidth(resetKey, users.length > 0, windowed);

  // 창이 켜지든 꺼지든 행 key 는 user.id 이고 같은 자식 배열에 그린다 — 켜지는 순간 화면의 행이 다시 붙지 않는다.
  const renderRow = (index: number) => <UserListRow key={users[index].id} user={users[index]} index={index} windowed={windowed} />;
  const rows = segments
    ? segments.map((segment) =>
        segment.kind === 'row' ? (
          renderRow(segment.index)
        ) : (
          <tr
            key={`spacer-${segment.from}`}
            aria-hidden="true"
            style={{ height: offsets[segment.to] - offsets[segment.from] }}
          >
            <td colSpan={3} className="p-0" />
          </tr>
        ),
      )
    : users.map((_, i) => renderRow(i));

  return (
    // 앱 전체에 공급자가 없어 이 표에서 직접 감싼다(IconHint 등과 같은 방식) — 없으면 「+N」 배지의 Tooltip 이 던져 화면이 오류 경계로 간다.
    <TooltipProvider>
      <div className="rounded-md border">
        <Table aria-label="사용자 목록" aria-rowcount={windowed ? (totalElements ?? users.length) + 1 : undefined}>
          <TableHeader>
            <TableRow aria-rowindex={windowed ? 1 : undefined}>
              {/* WP-182: 아이디·이메일은 대부분 같은 값이라 별도 열 대신 이름 아래 보조 줄로 합쳤다.
                  상태는 배지 폭만큼만(w-px + nowrap) 차지해 이름 열에 공간을 몰아준다. 모두 사람이라 「구분」 열은 없다(WP-1075). */}
              <TableHead className="w-full">구성원</TableHead>
              {/* 역할(WP-2633): 모바일(md 미만)은 열 대신 이름 아래 줄에 배지를 둔다 */}
              <TableHead {...roleHead} className="hidden w-px whitespace-nowrap md:table-cell">
                역할
              </TableHead>
              <TableHead {...statusHead} className="w-px whitespace-nowrap">
                상태
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody
            ref={setBodyEl}
            onFocusCapture={onFocusCapture}
            onBlurCapture={onBlurCapture}
          >
            {users.length > 0 ? rows : placeholder}
          </TableBody>
        </Table>
      </div>
    </TooltipProvider>
  );
});
