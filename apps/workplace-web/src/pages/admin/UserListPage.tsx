import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { SettingsPage } from '@/components/layout/SettingsPage';
import { useSettingsScrollRoot } from '@/components/layout/settingsScrollRoot';
import { ResultStatus } from '@/components/ResultStatus';
import { Button } from '@/components/ui/button';
import { LoadMoreFooter } from '@/components/ui/load-more-footer';
import { SearchInput } from '@/components/ui/search-input';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { AddMemberDialog } from '@/components/users/AddMemberDialog';
import { UserAvatar } from '@/components/users/UserAvatar';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { formatNumber } from '@/lib/formatters';
import { flattenUniquePages } from '@/lib/offsetPaging';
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
import { useInfiniteMembers } from '../../hooks/queries/useMembers';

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
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounceValue(search, 300);

  // #833: 계정 관리 API(/users, ADMIN 전용) 대신 구성원 디렉터리(/members)를 읽는다.
  // 이 화면이 답하는 질문은 "우리 워크스페이스에 누가 있는가"이고, 계정 생성·역할변경 같은 관리
  // 동작만 /users 를 쓴다. includeInactive 로 비활성 계정도 함께 보여준다(관리 화면이므로).
  // WP-182: 페이지 번호 대신 무한 스크롤 — 끝에 닿으면 다음 50명을 이어 붙인다.
  const membersQuery = useInfiniteMembers({
    search: debouncedSearch || undefined,
    // WP-1075: 사람만 — AI 는 설정 › 에이전트가 관리한다(같은 AI 가 두 화면에 나뉘어 보이던 것을 없앤다).
    kind: 'HUMAN',
    includeInactive: true,
  });
  // 오류 행은 첫 페이지 실패만(isLoadingError) — LoadMoreFooter 참조
  const { data, isLoading, isLoadingError, isFetching } = membersQuery;
  const users = flattenUniquePages(data?.pages, (u) => u.userId);
  const totalElements = data?.pages[0]?.totalElements;
  const scrollRoot = useSettingsScrollRoot();

  // 결과 공지(WP-2613, WP-1943 관례) — 검색으로 목록이 바뀌어도 스크린리더는 변화를 알 수 없어 인원을 live region 으로 알린다.
  // 조건 키는 쿼리에 넘기는 값(디바운스된 검색어·kind·includeInactive) — 키가 바뀐 뒤에만 읽히므로 첫 진입은 공지하지 않는다.
  // 로딩·조회 실패·총 인원 미확정이면 ready=false 라 비워 둔다. 다시 불러오는 중(isFetching)에도 기다린다 —
  // 캐시된 검색어로 돌아오면 옛 건수를 먼저 읽고 새 건수는 키마다 한 번만 채우는 규칙 때문에 읽지 못하므로(ContactsPage 와 같은 방식).
  const resultKey = JSON.stringify({ search: debouncedSearch, kind: 'HUMAN', includeInactive: true });
  const resultReady = !isLoading && !isLoadingError && !isFetching && totalElements != null;
  const resultText = totalElements == null ? '' : totalElements === 0 ? '검색 결과가 없습니다.' : `총 ${formatNumber(totalElements)}명`;

  return (
    <SettingsPage
      title="구성원"
      actions={<AddMemberAction />}
    >
      <ResultStatus conditionKey={resultKey} ready={resultReady} text={resultText} testId="user-list-result-status" />
      <div className="flex items-center gap-4">
        <SearchInput
          placeholder="이름 또는 아이디로 검색..."
          value={search}
          onChange={setSearch}
        />
        {/* 전체 인원 — 무한 스크롤이라 페이지 표시 대신 총 인원만 보인다(WP-182) */}
        {totalElements != null && (
          <span className="ml-auto text-sm text-muted-foreground" data-testid="user-list-total">
            총 {formatNumber(totalElements)}명
          </span>
        )}
      </div>

      <div className="rounded-md border">
        <Table aria-label="사용자 목록">
          <TableHeader>
            <TableRow>
              {/* WP-182: 아이디·이메일은 대부분 같은 값이라 별도 열 대신 이름 아래 보조 줄로 합쳤다.
                  상태는 배지 폭만큼만(w-px + nowrap) 차지해 이름 열에 공간을 몰아준다. 모두 사람이라 「구분」 열은 없다(WP-1075). */}
              <TableHead className="w-full">구성원</TableHead>
              <TableHead className="w-px whitespace-nowrap">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableSkeletonRows columns={2} rows={5} />
            ) : isLoadingError ? (
              <TableRow>
                <TableCell colSpan={2} className="text-center text-destructive">
                  데이터를 불러오는데 실패했습니다.
                </TableCell>
              </TableRow>
            ) : users.length > 0 ? (
              users.map((u) => (
                <TableRow
                  key={u.userId}
                  className="cursor-pointer hover:bg-muted/50 transition-colors row-hover"
                  // WP-2529: 행은 포커스 대상(tabindex·aria-label)이 아니다 — 마우스는 행 클릭,
                  // 키보드·스크린 리더는 이름 링크가 진입점(RoleListPage 와 같은 방식)
                  onClick={() => navigate(`/settings/users/${u.userId}`)}
                >
                  {/* max-w-0 + 헤더 w-full: 남는 폭을 모두 받되 좁은 화면에선 아이디·이메일이 잘려(truncate) 표가 넘치지 않는다 */}
                  <TableCell className="max-w-0">
                    <div className="flex items-center gap-3">
                      <UserAvatar user={{ id: u.userId, username: u.username, name: u.name }} size="md" />
                      <div className="min-w-0">
                        {/* 행 onClick 과 겹쳐 두 번 이동하지 않게 전파를 막는다. 링크 글자 = 이름 그대로(낭독기 「이름, 링크」) */}
                        {/* truncate 를 링크 자신에 둔다 — 부모가 overflow:hidden 이면 포커스 링(box-shadow)이 잘린다 */}
                        <Link
                          to={`/settings/users/${u.userId}`}
                          onClick={(e) => e.stopPropagation()}
                          className={`inline-block max-w-full truncate align-top font-medium ${ROW_ENTRY_LINK_CLASS}`}
                        >
                          {u.name}
                        </Link>
                        <div className="truncate text-xs text-muted-foreground" data-testid="user-list-username">
                          {u.username}
                          {/* 이메일은 아이디와 다를 때만 덧붙인다(같은 값 중복 표기 방지) */}
                          {u.email && u.email !== u.username && <> · {u.email}</>}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={u.active ? 'default' : 'secondary'}>
                      {u.active ? '활성' : '비활성'}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableEmptyRow
                colSpan={2}
                message="사용자가 없습니다."
                searchKeyword={debouncedSearch || undefined}
                onResetSearch={search ? () => setSearch('') : undefined}
              />
            )}
          </TableBody>
        </Table>
      </div>

      <LoadMoreFooter query={membersQuery} root={scrollRoot} data-testid="user-list-load-more" />
    </SettingsPage>
  );
}
