import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';

import { type FacetDef, FacetFilter, type FilterValue } from '@/components/filter';
import { SettingsPage } from '@/components/layout/SettingsPage';
import { useSettingsScrollRoot } from '@/components/layout/settingsScrollRoot';
import { ResultStatus } from '@/components/ResultStatus';
import { Button } from '@/components/ui/button';
import { LoadMoreFooter } from '@/components/ui/load-more-footer';
import { SearchInput } from '@/components/ui/search-input';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { AddMemberDialog } from '@/components/users/AddMemberDialog';
import { useAdminActions } from '@/hooks/useAdminActions';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { formatNumber } from '@/lib/formatters';
import { flattenUniquePages } from '@/lib/offsetPaging';

import { rolesApi } from '../../api/roles';
import { TableCell, TableRow } from '../../components/ui/table';
import { useInfiniteUserList } from '../../hooks/queries/useUserList';
import { UserListTable } from './UserListTable';

/**
 * 「구성원 추가」 단추와 다이얼로그 — 열림 상태를 이 컴포넌트가 들고 있다.
 * 상태를 페이지(UserListPage)가 들면 단추를 누를 때마다 목록 전체(행마다 UserAvatar)가 다시 그려져
 * 행 수에 비례해 클릭이 느려진다(WP-2622). 상태를 여기에 두어 클릭이 목록 행을 건드리지 않게 한다.
 */
function AddMemberAction() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button data-testid="add-member-button" onClick={() => setOpen(true)}>
        구성원 추가
      </Button>
      <AddMemberDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

export default function UserListPage() {
  // 「구성원 추가」는 user:write + role:assign 이 있을 때만 보인다(WP-3109) — 없으면 비활성이 아니라 숨긴다.
  // 역할 필터용 GET /roles 는 role:read 가 있을 때만 부른다 — 없으면 403 을 맞을 요청 자체를 막는다(ADMIN 은 권한 조회 없이 허용).
  const { addMember, readRoles: canReadRoles } = useAdminActions();
  const [search, setSearch] = useState('');
  // 빈 상태의 「검색 초기화」·「필터 지우기」는 눌리면 사라져 포커스가 body 로 떨어진다 — 검색칸으로 이어 준다(WP-2786, ChannelBrowser 와 같은 규칙).
  const searchRef = useRef<HTMLInputElement>(null);
  const resetSearch = () => {
    setSearch('');
    searchRef.current?.focus();
  };
  const debouncedSearch = useDebounceValue(search, 300);
  // 역할 필터(WP-2633) — 역할 하나(없으면 전체). 검색어와 함께 걸린다.
  const [pickedRoleId, setRoleId] = useState<number | undefined>(undefined);
  // 빈 상태 「필터 지우기」도 사라지는 단추라 resetSearch 와 같이 검색칸으로 포커스를 잇는다(WP-2786).
  const clearRoleFilter = () => {
    setRoleId(undefined);
    searchRef.current?.focus();
  };
  // 필터 옵션 — AGENT 역할은 뺀다(이 화면은 사람만 보인다, WP-1075).
  // 역할 화면에서 역할을 만들거나 지운 뒤에도 낡지 않게 캐시를 남기지 않는다(staleTime·gcTime 0 — 화면에 들어올 때마다 다시 읽는다).
  const rolesQuery = useQuery({
    queryKey: ['roles', 'user-list-filter'],
    queryFn: () => rolesApi.getRoles().then((r) => r.data),
    staleTime: 0,
    gcTime: 0,
    enabled: canReadRoles,
  });
  const facets: FacetDef[] = [
    {
      key: 'role',
      label: '역할',
      single: true,
      options: (rolesQuery.data ?? []).filter((r) => r.name !== 'AGENT').map((r) => ({ value: r.id, label: r.name })),
    },
  ];
  // 역할 필터는 역할 목록(GET /roles — role:read)을 한 번이라도 읽어 온 뒤에만 보인다 — user:read 만 가진 사용자 지정 역할은 조회가 거절돼
  // 옵션이 빈 채로 보이던 것을 숨긴다(WP-2633 리뷰 후속). 판정은 isSuccess 가 아니라 data 로 한다 — 역할을 고른 뒤 다시 읽기가
  // 실패해도(포커스·네트워크) 마지막으로 읽은 목록이 남아 필터·칩이 사라지지 않는다. 숨겨진 필터는 목록에도 걸지 않는다(아래 roleId).
  const showRoleFilter = rolesQuery.data !== undefined;
  // 고른 역할이 지워졌으면(다른 화면에서 삭제) 필터가 없는 것으로 본다 — 빈 목록·이름 없는 칩이 남지 않게(WP-2633 리뷰 후속).
  // 효과로 상태를 되돌리지 않고 읽는 값에서 걸러, 칩·요청·공지 키가 한 번에 함께 바뀐다.
  const knownRoleIds = rolesQuery.data;
  const roleId = pickedRoleId != null && knownRoleIds?.some((r) => r.id === pickedRoleId) ? pickedRoleId : undefined;
  const filterValue: FilterValue = { role: roleId == null ? [] : [roleId] };
  const handleFilterChange = (next: FilterValue) => {
    const v = next.role?.[0];
    setRoleId(v == null ? undefined : Number(v));
  };

  // WP-2633: 역할 열·역할 필터가 필요해 관리자 전용 /users 를 읽는다(#833 은 역할이 없는 /members 를 읽었다).
  // /members 는 모든 구성원에게 열려 있어 역할을 싣지 않는다 — 이 화면은 user:read 가 있어야 들어오고 /users 도 user:read 로 열리므로 /users 로 충분하다.
  // 정지(비활성) 구성원도 /users 가 active=false 로 함께 낸다(WP-417). WP-182: 무한 스크롤 — 끝에 닿으면 다음 50명을 이어 붙인다.
  const membersQuery = useInfiniteUserList({
    search: debouncedSearch || undefined,
    // WP-1075: 사람만 — AI 는 설정 › 에이전트가 관리한다(같은 AI 가 두 화면에 나뉘어 보이던 것을 없앤다).
    kind: 'HUMAN',
    roleId,
  });
  // 오류 행은 첫 페이지 실패만(isLoadingError) — LoadMoreFooter 참조
  const { data, isLoading, isLoadingError, isFetching } = membersQuery;
  // 표(memo)와 창 렌더링 훅이 같은 배열을 받게 고정한다(WP-3292).
  const users = useMemo(() => flattenUniquePages(data?.pages, (u) => u.id), [data?.pages]);
  const totalElements = data?.pages[0]?.totalElements;
  const scrollRoot = useSettingsScrollRoot();

  // 결과 공지(WP-2613, WP-1943 관례) — 검색으로 목록이 바뀌어도 스크린리더는 변화를 알 수 없어 인원을 live region 으로 알린다.
  // 조건 키는 쿼리에 넘기는 값(디바운스된 검색어·kind·역할) — 키가 바뀐 뒤에만 읽히므로 첫 진입은 공지하지 않는다.
  // 로딩·조회 실패·총 인원 미확정이면 ready=false 라 비워 둔다. 다시 불러오는 중(isFetching)에도 기다린다 —
  // 캐시된 검색어로 돌아오면 옛 건수를 먼저 읽고 새 건수는 키마다 한 번만 채우는 규칙 때문에 읽지 못하므로(ContactsPage 와 같은 방식).
  const resultKey = JSON.stringify({ search: debouncedSearch, kind: 'HUMAN', roleId });
  const resultReady = !isLoading && !isLoadingError && !isFetching && totalElements != null;
  const resultText = totalElements == null ? '' : totalElements === 0 ? '검색 결과가 없습니다.' : `총 ${formatNumber(totalElements)}명`;

  // 표의 로딩·오류·빈 상태 행 — 행이 있으면 undefined 라 검색칸 타이핑이 memo 된 표를 다시 그리지 않는다(WP-3292).
  const placeholder =
    users.length > 0 ? undefined : isLoading ? (
      <TableSkeletonRows columns={3} rows={5} />
    ) : isLoadingError ? (
      <TableRow>
        <TableCell colSpan={3} className="text-center text-destructive">
          데이터를 불러오는데 실패했습니다.
        </TableCell>
      </TableRow>
    ) : roleId != null ? (
      // 역할 필터가 걸려 있으면 필터를 풀 길을 함께 둔다(WP-2633) — 칩 × 말고도 빈 상태에서 바로 풀 수 있게.
      <TableEmptyRow
        colSpan={3}
        message="조건에 맞는 구성원이 없습니다."
        emptyAction={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={clearRoleFilter}>
              필터 지우기
            </Button>
            {search && (
              <Button variant="outline" size="sm" onClick={resetSearch}>
                검색 초기화
              </Button>
            )}
          </div>
        }
      />
    ) : (
      <TableEmptyRow
        colSpan={3}
        message="사용자가 없습니다."
        searchKeyword={debouncedSearch || undefined}
        onResetSearch={search ? resetSearch : undefined}
      />
    );

  return (
    <SettingsPage
      title="구성원"
      actions={addMember ? <AddMemberAction /> : undefined}
    >
      <ResultStatus conditionKey={resultKey} ready={resultReady} text={resultText} testId="user-list-result-status" />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchInput
          placeholder="이름 또는 아이디로 검색..."
          value={search}
          onChange={setSearch}
          inputRef={searchRef}
        />
        {/* 역할 필터(WP-2633) — 감사 로그 화면과 같은 단일 값 FacetFilter */}
        {showRoleFilter && <FacetFilter facets={facets} value={filterValue} onChange={handleFilterChange} />}
        {/* 전체 인원 — 무한 스크롤이라 페이지 표시 대신 총 인원만 보인다(WP-182) */}
        {totalElements != null && (
          <span className="ml-auto text-sm text-muted-foreground" data-testid="user-list-total">
            총 {formatNumber(totalElements)}명
          </span>
        )}
      </div>

      <UserListTable users={users} totalElements={totalElements} resetKey={resultKey} placeholder={placeholder} />

      <LoadMoreFooter query={membersQuery} root={scrollRoot} data-testid="user-list-load-more" />
    </SettingsPage>
  );
}
