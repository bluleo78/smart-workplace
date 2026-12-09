import { zodResolver } from '@hookform/resolvers/zod';
import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { SettingsPage } from '@/components/layout/SettingsPage';
import { LoadErrorState } from '@/components/LoadErrorState';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useClearOnFormChange } from '@/hooks/useClearOnFormChange';
import { useListFocusRescue } from '@/hooks/useListFocusRescue';
import { extractApiError, handleApiError } from '@/lib/api-error';
import { ROW_ENTRY_LINK_CLASS } from '@/lib/rowEntryLink';
import { iGa } from '@/lib/utils';

import { rolesApi } from '../../api/roles';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import type { CreateRoleFormData } from '../../lib/validations/role';
import { createRoleSchema } from '../../lib/validations/role';
import type { RoleResponse } from '../../types/role';

/** 목록 조회 실패 토스트 id — 실패가 겹쳐도 하나만 띄우고, 성공하면 같은 id 로 닫는다(WP-2573) */
const ROLE_LIST_LOAD_ERROR_TOAST_ID = 'role-list-load-error';

/** 역할 행 선택자 — 초점 이어 주기가 행 순서를 셀 때 쓴다(WP-2577) */
const ROLE_ROW_SELECTOR = '[data-role-row]';

/** 행 안의 이름 링크 — 키보드·스크린 리더 진입점(WP-1555)이라 초점은 행이 아니라 여기로 이어 준다(WP-2577) */
const rowNameLink = (row: HTMLElement) => row.querySelector<HTMLElement>('[data-role-name-link]');

export default function RoleListPage() {
  const navigate = useNavigate();
  const [roles, setRoles] = useState<RoleResponse[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  // 목록 조회 실패 — 빈 목록(「역할이 없습니다」)과 구분해 표 안에 오류 안내를 보이기 위한 상태(WP-2573)
  const [loadError, setLoadError] = useState(false);
  // 목록 조회 순번 — 뒤에 낸 조회가 있으면 앞 조회의 늦은 응답·finally 를 버려 낡은 목록·로딩 해제가 덮지 않게 한다(WP-2573).
  // 이 화면이 아직 useQuery 로 옮기지 않아 두는 임시 장치다 — 옮기면 쿼리 계층이 맡는다.
  const fetchSeqRef = useRef(0);
  // 다시 시도 성공 뒤 초점을 옮길 곳을 찾는 표·「역할 추가」 단추
  const tableRef = useRef<HTMLTableElement>(null);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  // 역할 행 표식 — 삭제·재조회로 지운 행의 초점을 같은 자리 행으로 이어 주는 useListFocusRescue 용(WP-2577)
  // 이어 줄 곳: 행은 이름 링크로(행 자체는 탭 순서 밖), 남은 행이 없거나 오류 행에서 풀렸으면 첫 링크·「역할 추가」 단추 —
  // 다시 시도 성공 때 focusAfterRetry 와 같은 곳이라 둘이 다투지 않는다
  const focusFirstEntry = useCallback(
    () => tableRef.current?.querySelector<HTMLElement>('[data-role-name-link]') ?? createButtonRef.current,
    [],
  );
  const bodyRef = useListFocusRescue(roles, focusFirstEntry, ROLE_ROW_SELECTOR, rowNameLink);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [createError, setCreateError] = useState('');

  const form = useForm<CreateRoleFormData>({
    resolver: zodResolver(createRoleSchema),
    defaultValues: {
      name: '',
      description: '',
    },
  });
  // 입력이 바뀌면 옛 서버 오류(「이미 존재하는 역할 이름입니다」 등)를 지운다 — 클라이언트 검증이 막아 제출 함수가 불리지 않아도
  // 지금 입력과 모순된 문구가 남지 않게(WP-1558).
  useClearOnFormChange(form, () => setCreateError(''));

  const fetchRoles = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setIsLoading(true);
    try {
      const { data } = await rolesApi.getRoles();
      if (seq !== fetchSeqRef.current) return;
      setRoles(data);
      setLoadError(false);
      // 앞 실패 토스트가 남아 있으면 성공한 목록과 모순되니 닫는다
      toast.dismiss(ROLE_LIST_LOAD_ERROR_TOAST_ID);
    } catch {
      if (seq !== fetchSeqRef.current) return;
      // 실패는 늘 알린다 — 토스트(고정 id 로 중복 방지)와 loadError. 목록이 이미 보이면 아래 렌더가 목록을 그대로 두고
      // 표 안 오류 안내는 보이는 목록이 없을 때만 그려 빈 문구로 오해되지 않게 한다(WP-2573).
      setLoadError(true);
      toast.error('역할 목록을 불러오는데 실패했습니다.', { id: ROLE_LIST_LOAD_ERROR_TOAST_ID });
    } finally {
      if (seq === fetchSeqRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRoles();
  }, [fetchRoles]);

  // dialog가 열릴 때 폼 상태 및 에러 초기화 — 닫혀있는 동안 react-hook-form 상태가 유지되므로 재열기 시 reset 필요.
  useEffect(() => {
    if (!dialogOpen) return;
    form.reset();
    setCreateError('');
  }, [dialogOpen, form]);

  const onCreateSubmit = async (data: CreateRoleFormData) => {
    try {
      setCreateError('');
      const { data: created } = await rolesApi.createRole({
        name: data.name,
        description: data.description || undefined,
      });
      // 만든 역할을 곧바로 목록에 더한다 — 느린 망에서 다시 불러오기가 끝날 때까지 새 역할이 안 보이면
      // 실패로 오인해 다시 만들다 이름 중복 오류가 난다(WP-2577 리뷰 후속). 다시 불러온 목록이 오면 그것으로 바뀐다.
      // 보이는 목록이 있을 때만 더한다 — 첫 조회 중(스켈레톤)·첫 조회 실패(표 안 오류 안내)에 더하면 새 역할 하나만 있는
      // 목록이 전체처럼 보이고 오류 안내가 사라진다(시스템 역할이 늘 있어 성공한 목록은 비지 않는다).
      // 끝에 붙인다 — 서버 목록이 id 오름차순(RoleRepository)이라 새 역할은 다시 불러와도 맨 끝이다.
      if (created?.id != null) {
        setRoles((prev) =>
          prev.length === 0 || prev.some((r) => r.id === created.id) ? prev : [...prev, created],
        );
      }
      toast.success('역할이 생성되었습니다.');
      setDialogOpen(false);
      form.reset();
      fetchRoles();
    } catch (error) {
      setCreateError(extractApiError(error, '역할 생성에 실패했습니다.'));
    }
  };

  const handleDelete = async (role: RoleResponse) => {
    try {
      await rolesApi.deleteRole(role.id);
      // 지운 행을 곧바로 뺀다 — 다시 불러오는 동안(또는 그 조회가 실패해도) 지운 역할이 남아 눌리지 않게(WP-2577)
      setRoles((prev) => prev.filter((r) => r.id !== role.id));
      toast.success(`역할 "${role.name}"${iGa(role.name)} 삭제되었습니다.`);
      fetchRoles();
    } catch (error) {
      handleApiError(error, '역할 삭제에 실패했습니다.');
    }
  };

  return (
    <SettingsPage
      title="역할"
      actions={
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogTrigger asChild>
            <Button ref={createButtonRef}>
              <Plus className="h-4 w-4" />
              역할 추가
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>새 역할 생성</DialogTitle>
              <DialogDescription className="sr-only">새로운 사용자 역할을 생성합니다.</DialogDescription>
            </DialogHeader>
            {/* 제출 때 handleSubmit 을 감싸 부른다 — 렌더 중에 넘기면 조회 순번 ref 를 읽는 fetchRoles 까지 렌더 접근으로 본다(react-hooks/refs) */}
            <form onSubmit={(e) => form.handleSubmit(onCreateSubmit)(e)} className="space-y-4">
              <FormField
                label="역할 이름"
                htmlFor="role-name"
                error={form.formState.errors.name?.message}
              >
                <Input
                  id="role-name"
                  {...form.register('name')}
                />
              </FormField>
              <FormField
                label="설명 (선택)"
                htmlFor="role-description"
                error={form.formState.errors.description?.message}
              >
                <Input
                  id="role-description"
                  {...form.register('description')}
                />
              </FormField>
              {createError && (
                <p role="alert" className="text-sm text-destructive">{createError}</p>
              )}
              <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? '생성 중...' : '생성'}
              </Button>
            </form>
          </DialogContent>
        </Dialog>
      }
    >
      <div className="rounded-md border">
        {/* 보이는 목록을 둔 채 다시 불러오는 동안은 표를 aria-busy 로 표시한다 — 스켈레톤을 그리지 않으니 진행 중임을 보조 기술에 알린다(WP-2577 리뷰 후속) */}
        <Table ref={tableRef} aria-label="역할 목록" aria-busy={isLoading && roles.length > 0 ? true : undefined}>
          <TableHeader>
            <TableRow>
              <TableHead>이름</TableHead>
              {/* 좁은 화면은 유형·설명 열을 숨기고 이름 아래 줄로 모은다 — 설명 길이만큼 표가 넓어져 삭제 버튼이 화면 밖에 있었다(WP-686).
                  데스크톱도 같은 문제라 설명 열이 남는 폭만 받고 넘치면 …로 자른다(WP-2592, UserListPage 와 같은 방식: 헤더 w-full + 셀 max-w-0 truncate) */}
              <TableHead className="hidden md:table-cell">유형</TableHead>
              <TableHead className="hidden w-full md:table-cell">설명</TableHead>
              <TableHead className="w-[60px]" />
            </TableRow>
          </TableHeader>
          <TableBody ref={bodyRef}>
            {loadError && roles.length === 0 ? (
              // 다시 부르는 동안에도 안내를 둔다(LoadErrorState 가 잠금 처리) — 성공하면 목록으로 바뀐다
              <TableRow>
                <TableCell colSpan={4} className="whitespace-normal">
                  <LoadErrorState
                    variant="inline"
                    title="역할을 불러오지 못했습니다"
                    onRetry={fetchRoles}
                    retrying={isLoading}
                    testId="role-list-error"
                    // 성공하면 오류 행이 셀째 사라진다 — 첫 역할 이름 링크로, 0건이면 「역할 추가」 단추로 초점을 옮긴다
                    focusAfterRetry={focusFirstEntry}
                  />
                </TableCell>
              </TableRow>
            ) : roles.length === 0 && isLoading ? (
              // 보이는 목록이 없는 첫 조회에서만 스켈레톤 — 목록이 있으면 다시 불러오는 동안에도 그대로 둔다. 지우고 다시 그리면
              // 깜박이고 초점이 있던 행 컨트롤이 사라져 body 로 빠진다(WP-2577)
              <TableSkeletonRows columns={4} rows={3} />
            ) : roles.length > 0 ? (
              roles.map((role) => {
                const to = `/settings/roles/${role.id}`;
                return (
                <TableRow
                  key={role.id}
                  data-testid={`role-row-${role.id}`}
                  // 초점 이어 주기(useListFocusRescue)가 찾는 행 표식 — 테스트 id 와 따로 둔다(WP-2577)
                  data-role-row
                  className="cursor-pointer hover:bg-muted/50 transition-colors row-hover"
                  // WP-1555: 행은 role=button 이 아니다(안의 삭제 버튼 Enter 가 행 이동으로 샜다).
                  // 마우스는 행 클릭, 키보드·스크린 리더는 이름 링크가 진입점 — IssueListTable 과 같은 방식.
                  onClick={() => navigate(to)}
                >
                  <TableCell className="whitespace-normal font-medium md:whitespace-nowrap">
                    {/* 행 onClick 과 겹쳐 두 번 이동하지 않게 전파를 막는다 */}
                    <Link
                      to={to}
                      data-role-name-link
                      onClick={(e) => e.stopPropagation()}
                      className={`break-all ${ROW_ENTRY_LINK_CLASS}`}
                    >
                      {role.name}
                    </Link>
                    {/* 모바일 전용 — 숨긴 유형·설명 열의 값. 긴 설명은 두 줄까지만 보이고 전체는 상세 화면에 */}
                    <div className="mt-1 space-y-1 font-normal md:hidden">
                      <RoleKindBadge isSystem={role.isSystem} />
                      {role.description && (
                        <p className="line-clamp-2 text-xs text-muted-foreground">{role.description}</p>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <RoleKindBadge isSystem={role.isSystem} />
                  </TableCell>
                  {/* WP-2592: max-w-0 truncate — 설명 길이가 표 폭을 늘리지 않게 자르고, 전문은 title 로 남긴다 */}
                  <TableCell className="hidden max-w-0 truncate md:table-cell" title={role.description ?? undefined}>
                    {role.description ?? '-'}
                  </TableCell>
                  <TableCell>
                    {!role.isSystem && (
                      <DeleteConfirmDialog
                        entityName="역할"
                        itemName={role.name}
                        onConfirm={() => handleDelete(role)}
                        trigger={
                          /* 삭제 버튼 — 아이콘만 있으므로 스크린 리더를 위해 aria-label 필수 */
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`${role.name} 역할 삭제`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        }
                      />
                    )}
                  </TableCell>
                </TableRow>
                );
              })
            ) : (
              <TableEmptyRow colSpan={4} message="역할이 없습니다." />
            )}
          </TableBody>
        </Table>
      </div>
    </SettingsPage>
  );
}

/** 역할 유형 배지 — 시스템 / 사용자 정의. 데스크톱 유형 열과 모바일 이름 아래 줄이 같이 쓴다. */
function RoleKindBadge({ isSystem }: { isSystem: boolean }) {
  return isSystem ? <Badge variant="outline">시스템</Badge> : <Badge variant="secondary">사용자 정의</Badge>;
}
