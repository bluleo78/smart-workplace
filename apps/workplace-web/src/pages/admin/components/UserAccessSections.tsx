// 계정의 「활성 상태」·「역할 할당」 섹션 — 구성원 상세(사람)와 에이전트 상세(공통 비서·일반 AI)가 함께 쓴다(WP-1075).
// API 는 대상 종류와 관계없이 /users/:id/active·/users/:id/roles 다. 자기 자신·마지막 관리자 가드는 화면(내 계정 잠금·내 ADMIN 체크 잠금)과
// 서버(409 사유 토스트)가 나눠 맡는다.

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

import { usersApi } from '../../../api/users';
import { SettingsSection, SettingsToggleRow } from '../../../components/layout/SettingsSection';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../components/ui/alert-dialog';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Checkbox } from '../../../components/ui/checkbox';
import { Label } from '../../../components/ui/label';
import { Switch } from '../../../components/ui/switch';
import { myPermissionsKey } from '../../../hooks/queries/useMyPermissions';
import { useAuth } from '../../../hooks/useAuth';
import { handleApiError } from '../../../lib/api-error';
import { assignableRoles } from '../../../lib/assignableRoles';
import { isMemberConflict } from '../../../lib/memberConflict';
import { sameIdSet } from '../../../lib/sameIdSet';
import type { RoleResponse } from '../../../types/role';
import type { UserDetailResponse } from '../../../types/user';

type AccessUser = Pick<UserDetailResponse, 'id' | 'kind' | 'isActive' | 'roles'>;

/** 활성 저장 직후 다시 읽은 서버 값이 보낸 값과 다를 때의 안내(WP-3072). 원인(다른 탭·다른 관리자·계정 상태)이 여럿이라 주체를 말하지 않는다. */
const ACTIVE_REVERTED_MESSAGE = '저장 직후 활성 상태가 다시 바뀌어 최신 상태로 맞췄습니다.';

/**
 * 활성 상태 — 토글 행(라벨 왼쪽·스위치 오른쪽 끝). 끄기(활성→비활성)는 확인 대화상자를 거치고, 켜기는 바로 저장한다(#50).
 * WP-417: 비활성은 이 워크스페이스 멤버십 정지라 문구도 워크스페이스 범위로 쓴다. AI 는 같은 정지를 「일할 수 없음」으로 안내한다.
 * onChanged 는 저장 뒤 서버에서 다시 읽은 활성 값을 알린다(다시 읽기 실패 시 보낸 값, WP-3072) — 부모가 화면 값·목록을 갱신한다.
 */
export function UserActiveSection({
  user,
  onChanged,
  lockedReason,
}: {
  user: AccessUser;
  onChanged: (active: boolean) => void;
  /** 끌 수 없는 이유 — 있으면 활성인 스위치를 막고 이유를 보인다(예: 공통 비서는 지정 해제가 먼저, WP-1075). 서버도 409 로 막는다. */
  lockedReason?: string;
}) {
  const { user: currentUser } = useAuth();
  const [isToggling, setIsToggling] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const isAgent = user.kind === 'AGENT';
  // WP-909: 내 활성 계정은 끌 수 없으니 스위치를 처음부터 막고 이유를 보인다.
  const isSelfActive = currentUser?.id === user.id && user.isActive;
  const offLockReason = isSelfActive
    ? '내 계정은 비활성화할 수 없습니다.'
    : user.isActive
      ? lockedReason
      : undefined;

  // 서버의 지금 활성 값을 읽는다. 읽기가 실패하면 undefined(WP-3072).
  const readActive = async (): Promise<boolean | undefined> => {
    try {
      const { data: fresh } = await usersApi.getUserById(user.id);
      return fresh.isActive;
    } catch {
      return undefined;
    }
  };

  const toggle = async () => {
    if (isSelfActive) {
      toast.error('자신의 계정을 비활성화할 수 없습니다.');
      return;
    }
    setIsToggling(true);
    try {
      // 화면이 본 활성 값을 함께 보낸다 — 그 사이 다른 관리자가 바꿨으면 서버가 409 MEMBER_CONFLICT 로 막는다(WP-2919).
      await usersApi.setUserActive(user.id, { active: !user.isActive, expectedActive: user.isActive });
      // 성공 토스트는 두지 않는다 — 스위치·라벨이 곧 피드백이고, 우상단 토스트가 오른쪽 끝 스위치를 가린다(WP-397).
      // 저장 뒤 서버 값을 다시 읽어 화면이 서버를 따르게 한다 — 읽기가 실패해도 저장은 됐으니 보낸 값으로 둔다.
      const sent = !user.isActive;
      const fresh = (await readActive()) ?? sent;
      // 다른 값이면 다른 관리자가 곧바로 되돌린 것이다 — 말없이 되돌아가면 클릭이 안 먹힌 것처럼 보여 알린다.
      if (fresh !== sent) toast.info(ACTIVE_REVERTED_MESSAGE);
      onChanged(fresh);
    } catch (error) {
      // 서버 문구(충돌이면 「다른 관리자가 먼저…」)를 알린다.
      handleApiError(error, '상태 변경에 실패했습니다.');
      // 충돌이면 최신 활성 값으로 스위치를 맞춘다(WP-2919). 다시 읽기가 실패하면 지금 값 그대로 둔다.
      if (isMemberConflict(error)) {
        const fresh = await readActive();
        if (fresh !== undefined) onChanged(fresh);
      }
    } finally {
      setIsToggling(false);
    }
  };

  return (
    <>
      <AlertDialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        {/* 확인 창도 같은 도움말 절 — 열려 있는 동안 도움말 패널이 활성 상태 절을 보인다(WP-1508). */}
        <AlertDialogContent size="sm" data-help="user.active">
          <AlertDialogHeader>
            <AlertDialogTitle>{isAgent ? '에이전트 비활성화' : '사용자 비활성화'}</AlertDialogTitle>
            <AlertDialogDescription>
              {isAgent
                ? '비활성화하면 이 AI는 이 워크스페이스에 접속하거나 일할 수 없어요. 다른 워크스페이스는 그대로예요. 계속할까요?'
                : '비활성화하면 이 사용자는 이 워크스페이스에 들어올 수 없어요. 다른 워크스페이스와 계정은 그대로예요. 계속할까요?'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setIsDialogOpen(false);
                void toggle();
              }}
            >
              비활성화
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* data-help 를 리터럴로 둔 것은 의도다 — 이 컴포넌트의 호출처가 사용자 상세 화면뿐이라서다(WP-1508).
          에이전트 화면에서 다시 쓰게 되면 UserRolesSection 처럼 'data-help' prop 으로 받게 바꾼다. */}
      <SettingsSection
        data-help="user.active"
        title="활성 상태"
        description={
          isAgent
            ? '비활성 AI는 이 워크스페이스에 접속하거나 일할 수 없습니다. 다른 워크스페이스에는 영향이 없습니다.'
            : '비활성 구성원은 이 워크스페이스에 들어올 수 없습니다. 다른 워크스페이스에는 영향이 없습니다.'
        }
      >
        <SettingsToggleRow
          label={user.isActive ? '활성' : '비활성'}
          description={offLockReason}
          control={
            <Switch
              checked={user.isActive}
              // 끄기는 확인 대화상자, 켜기는 바로 저장(#50).
              onCheckedChange={() => (user.isActive ? setIsDialogOpen(true) : void toggle())}
              disabled={isToggling || offLockReason != null}
              aria-label="활성 상태"
            />
          }
        />
      </SettingsSection>
    </>
  );
}

/**
 * 역할 할당 — 체크한 역할을 「역할 저장」으로 한 번에 반영한다. 대상 종류에 맞는 역할만 보인다(WP-728).
 * 선택 상태는 user.roles 로 시드한다 — 다른 대상으로 바뀌면 부모가 key 로 다시 마운트한다.
 * onSaved 는 저장 뒤 다시 읽은 계정을 알린다.
 */
export function UserRolesSection({
  user,
  allRoles,
  onSaved,
  'data-help': dataHelp,
}: {
  user: AccessUser;
  allRoles: RoleResponse[];
  onSaved: (updated: UserDetailResponse) => void;
  /** 이 섹션을 만질 때 도움말 패널이 보일 매뉴얼 도움말 id(구성원·에이전트 상세, WP-1507·1508) — 호출부가 글자 그대로 넘긴다. */
  'data-help'?: string;
}) {
  const { user: currentUser, refreshUser } = useAuth();
  const propRoleIds = user.roles.map((r) => r.id);
  const [selectedRoleIds, setSelectedRoleIds] = useState(propRoleIds);
  // 체크 선택을 시드한 서버 역할 — 저장 때 「본 값」으로 보낸다(WP-2919). user prop 은 에이전트 상세처럼 쿼리 재조회로 바뀔 수 있는데,
  // 그 값을 보내면 체크는 옛 값인 채 서버와 같아져 409 없이 다른 관리자의 변경을 덮는다. 그래서 선택과 같은 때에만 바꾼다.
  const [baseRoleIds, setBaseRoleIds] = useState(propRoleIds);
  // 마지막으로 본 prop 역할(바뀜 감지용)과, 지금 알고 있는 서버 역할 — 저장 결과로도 바뀐다(WP-3072).
  const [seenPropRoleIds, setSeenPropRoleIds] = useState(propRoleIds);
  const [serverRoleIds, setServerRoleIds] = useState(propRoleIds);
  if (!sameIdSet(seenPropRoleIds, propRoleIds)) {
    setSeenPropRoleIds(propRoleIds);
    setServerRoleIds(propRoleIds);
  }
  // 본 값이 서버 역할보다 낡았을 때, 선택을 고치지 않았거나(되돌린 경우 포함) 선택이 이미 서버 역할과 같으면 서버 역할로 맞춘다.
  // 그대로 두면 같은 역할이라 저장이 꺼져 맞출 길이 없거나, 같은 값을 저장해 헛 409 를 받는다. 다르게 고치던 중이면 둔다 — 저장 때 409 로 알아챈다(WP-2919).
  if (
    !sameIdSet(baseRoleIds, serverRoleIds) &&
    (sameIdSet(selectedRoleIds, baseRoleIds) || sameIdSet(selectedRoleIds, serverRoleIds))
  ) {
    setSelectedRoleIds(serverRoleIds);
    setBaseRoleIds(serverRoleIds);
  }
  const [isSaving, setIsSaving] = useState(false);
  // 「가진 역할」 — prop 뿐 아니라 서버·본 값·체크 선택까지. 저장 뒤 다시 읽은 역할이 prop 에 안 닿아도 숨기는 종류의 역할을
  // 목록에서 보고 풀 수 있게 한다(WP-3086).
  const heldRoleIds = [...propRoleIds, ...serverRoleIds, ...baseRoleIds, ...selectedRoleIds];
  const queryClient = useQueryClient();
  const isSelf = currentUser?.id === user.id;

  const toggleRole = (roleId: number, checked: boolean) => {
    setSelectedRoleIds((prev) => (checked ? [...prev, roleId] : prev.filter((id) => id !== roleId)));
  };

  const save = async () => {
    // 역할 0개 저장 방지 — 계정에는 역할이 최소 1개 있어야 한다(#150).
    if (selectedRoleIds.length === 0) {
      toast.error('역할은 최소 1개 이상 선택해야 합니다.');
      return;
    }
    setIsSaving(true);
    // 서버의 지금 계정으로 화면을 맞춘다 — 선택도 서버 역할로 되돌려 낡은 체크가 남지 않게 하고, 설정 › 구성원 목록의 역할 배지·필터가
    // 옛 역할을 보이지 않게 목록 캐시를 새로 받는다(WP-2633). 저장 성공 뒤와 충돌(WP-2919) 뒤가 함께 쓴다.
    const refresh = async () => {
      const { data: fresh } = await usersApi.getUserById(user.id);
      const freshIds = fresh.roles.map((r) => r.id);
      setSelectedRoleIds(freshIds);
      setBaseRoleIds(freshIds);
      setServerRoleIds(freshIds);
      onSaved(fresh);
      void queryClient.invalidateQueries({ queryKey: ['members'] });
    };
    // 다시 읽기의 성공 여부만 돌려준다 — 실패 처리는 부른 쪽마다 다르다.
    const tryRefresh = () => refresh().then(() => true, () => false);
    try {
      try {
        // 체크를 시드한 서버 역할(체크 선택도, 재조회된 prop 도 아님)을 본 값으로 보낸다 — 그 사이 다른 관리자가 바꿨으면 409 MEMBER_CONFLICT(WP-2919).
        await usersApi.setUserRoles(user.id, { roleIds: selectedRoleIds, expectedRoleIds: baseRoleIds });
      } catch (error) {
        // 서버 문구(충돌이면 「다른 관리자가 먼저…」)를 알린다.
        handleApiError(error, '역할 저장에 실패했습니다.');
        // 충돌이면 최신 계정으로 다시 맞춘다. 다시 읽기가 실패해도 안내는 이미 떴다 — 화면은 다음 읽기 때 맞춰진다.
        if (isMemberConflict(error)) await tryRefresh();
        return;
      }
      toast.success('역할이 저장되었습니다.');
      // 내 역할을 바꿨다면 내 권한 캐시와 세션(isAdmin·역할)도 새로 받는다 — 사이드바·권한 판정이 옛 권한으로 남지 않게(WP-3109).
      if (isSelf) {
        void queryClient.invalidateQueries({ queryKey: myPermissionsKey });
        void refreshUser();
      }
      // 저장은 이미 됐다 — 다시 읽기 실패를 저장 실패로 보이지 않게 따로 알린다. 서버 역할은 이제 체크 선택과 같으니 그것을 기준으로 둔다.
      if (!(await tryRefresh())) {
        setBaseRoleIds(selectedRoleIds);
        setServerRoleIds(selectedRoleIds);
        toast.error('역할은 저장했지만 최신 상태를 다시 읽지 못했어요. 새로 고침해 주세요.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <SettingsSection
      data-help={dataHelp}
      title="역할 할당"
      description={
        user.kind === 'AGENT'
          ? '관리자 역할·관리 권한이 든 역할은 줄 수 없음'
          : '이 구성원에게 줄 역할을 고릅니다.'
      }
    >
      <div className="space-y-3">
        {/* 대상 종류에 맞는 역할만(WP-728) — 이미 가진 역할은 뺄 수 있게 그대로 보인다. */}
        {assignableRoles(allRoles, user.kind, heldRoleIds).map((role) => {
          // 자기 자신의 ADMIN 역할 제거 차단(#57)
          const isOwnAdminRole = isSelf && role.name === 'ADMIN';
          return (
            // flex-wrap+min-w-0 — 긴 역할명·설명이 한 줄을 넘기면 설명을 다음 줄로 내려 본문 가로 넘침을 막는다(WP-397 D2).
            <div key={role.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <Checkbox
                id={`role-${role.id}`}
                checked={selectedRoleIds.includes(role.id)}
                disabled={isOwnAdminRole}
                onCheckedChange={(checked) => toggleRole(role.id, checked === true)}
              />
              <Label htmlFor={`role-${role.id}`} className="flex min-w-0 items-center gap-2">
                {role.name}
                {role.isSystem && (
                  <Badge variant="outline" className="text-xs">시스템</Badge>
                )}
              </Label>
              {role.description && (
                <span className="min-w-0 text-sm break-words text-muted-foreground">{role.description}</span>
              )}
            </div>
          );
        })}
      </div>
      <Button onClick={save} disabled={isSaving || sameIdSet(selectedRoleIds, baseRoleIds)}>
        {isSaving ? '저장 중...' : '역할 저장'}
      </Button>
    </SettingsSection>
  );
}
