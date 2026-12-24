import { useQuery } from '@tanstack/react-query';
import { Building2, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { SettingsSection } from '@/components/layout/SettingsSection';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/overlay/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { cn, objectParticle, topicParticle } from '@/lib/utils';

import { projectsApi } from '../../../api/projects';
import { GroupMembers } from '../../../components/members/GroupMembers';
import type { GroupOption } from '../../../components/members/groupOptions';
import { PeopleAndDepartmentPicker } from '../../../components/members/PeopleAndDepartmentPicker';
import {
  addGroupMembers,
  fetchPersonalGroupMemberIds,
  groupExpansionMessage,
} from '../../../components/members/personalGroups';
import { DeleteImpactNote } from '../../../components/ui/delete-confirm-dialog';
import {
  useAddMember,
  useAddMemberGroup,
  useProjectMemberGroups,
  useProjectMembers,
  useRemoveMember,
  useRemoveMemberGroup,
  useUpdateMemberRole,
  useUpdateProjectMemberGroupRole,
} from '../../../hooks/queries/useProjectMembers';
import type { MemberPickerCandidate } from '../../../hooks/queries/useUserSearch';
import { useLastPresent, useValueWhileOpen } from '../../../hooks/useLastPresent';
import { useLatest } from '../../../hooks/useLatest';
import { handleApiError } from '../../../lib/api-error';
import { deletionImpactNote } from '../../../lib/deletionImpact';
import { projectRoleLabel, roleOptionsFor } from '../../../lib/projectRoles';
import type { ProjectMemberGroup, ProjectMemberRole } from '../../../types/project';
import type { UserKind } from '../../../types/user';
import { MemberSearchPopover } from './MemberSearchPopover';

interface MemberManagementProps {
  projectKey: string;
  // true 면 AI 어시스턴트(AGENT) 만 추가 가능 — 개인 프로젝트 전용 모드.
  agentOnly?: boolean;
  // 개인 프로젝트 주인 id — 주인 행은 제거 버튼을 두지 않는다(WP-856). agentOnly 일 때만 쓴다.
  ownerId?: number;
  // 멤버 추가·역할 변경·제거를 할 수 있는가(OWNER 또는 비개인 ADMIN, WP-479). false 면 명단만 읽기 전용으로 보인다.
  canManage?: boolean;
  // 공개(OPEN) 프로젝트인가 — 워크스페이스 전원이 읽을 수 있어, 조직을 빼도 그 사람들은 프로젝트를 계속 본다(조직 제거 확인 문구, WP-1128).
  openProject?: boolean;
  // 섹션과 두 제거 확인창이 이어질 매뉴얼 도움말 id(WP-1508) — 팀은 멤버 절, 개인(agentOnly)은 AI 어시스턴트 절이라 호출부가 글자 그대로 넘긴다.
  'data-help': string;
}

// 프로젝트 멤버 관리 — 검색 picker 로 추가, 역할 변경/제거.
// WP-1057 — 팀 프로젝트(TEAM·OPEN)는 조직도 부서 자체도 멤버로 둔다: 사람·조직·내 그룹을 한 창(PeopleAndDepartmentPicker)에서 고르고,
// 부서 행(「개발팀 · 12명 [조직]」, 역할은 멤버 고정 — 소유자는 사람에게만, ▸ 로 하위 부서까지 지금 구성원 펼치기, 제거)을 사람 행 위에 보인다.
// 내 그룹은 그룹 자체를 멤버로 두지 않고 고를 때 그 구성원을 한 명씩 펼쳐 더한다(WP-1052 노트 공유와 같다).
// 멤버 목록 API 는 실효 멤버(부서로 들어온 사람 direct=false 포함)라 표에는 직접 멤버 행만 보인다.
export function MemberManagement({ projectKey, agentOnly = false, ownerId, canManage = true, openProject = false, 'data-help': dataHelp }: MemberManagementProps) {
  const members = useProjectMembers(projectKey);
  const addMember = useAddMember(projectKey);
  const updateRole = useUpdateMemberRole(projectKey);
  const removeMember = useRemoveMember(projectKey);
  // 멤버로 둔 조직도 부서 — 개인 프로젝트(AI 만)는 부서를 둘 수 없어 받지 않는다.
  const groups = useProjectMemberGroups(projectKey, !agentOnly);
  const addGroup = useAddMemberGroup(projectKey);
  const removeGroup = useRemoveMemberGroup(projectKey);
  const updateGroupRole = useUpdateProjectMemberGroupRole(projectKey);
  // 구성원을 펼친 부서 id — 펼칠 때만 구성원을 받는다.
  const [expandedGroups, setExpandedGroups] = useState<Set<number>>(() => new Set());
  // 부서 제거 확인 — 대상 부서가 있으면 확인창을 띄운다(사람 제거 확인과 따로 — 영향 안내·초점 이동이 사람 행 전용이다).
  const [confirmRemoveGroup, setConfirmRemoveGroup] = useState<{ groupId: number; name: string } | null>(null);
  // 확인창 문구에만 쓰는 값(WP-3479) — 닫히는 동안에도 이름이 남는다. 열림과 확인 처리기는 살아 있는 상태를 본다.
  const shownRemoveGroup = useLastPresent(confirmRemoveGroup);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [newRole, setNewRole] = useState<ProjectMemberRole>('MEMBER');
  // 멤버 제거 확인 다이얼로그 — { userId, name } 지정 시 해당 멤버 제거 확인 AlertDialog 표시.
  const [confirmRemove, setConfirmRemove] = useState<{ userId: number; name: string } | null>(null);
  // 제거 뒤 초점을 받을 곳(WP-891) — 확인창은 닫힐 때 초점을 연 버튼(지운 행의 「제거」)으로 돌려주려 하지만 그 버튼이 행과 함께
  // 사라져 초점이 body 로 빠졌다. 이웃 멤버의 「제거」 → 없으면 추가 버튼 순으로 data-testid 를 담아 두고, 지운 행이 표에서 빠진 뒤 옮긴다.
  const focusAfterRemove = useRef<{ removedId: number; targets: string[] } | null>(null);
  // 이번에 연 확인창에서 제거에 성공했는가 — Radix 는 닫힌 뒤 setTimeout 으로 초점 복원(onCloseAutoFocus)을 미루므로,
  // 그 사이 재조회로 초점을 이미 옮겨 focusAfterRemove 가 비었어도 사라진 「제거」로의 기본 복원을 막아야 한다.
  const removedInDialog = useRef(false);

  // 이 행에 「제거」 버튼이 있는가 — 관리 권한이 있고, 개인 프로젝트 주인이 아닐 때(WP-856).
  const canRemove = (userId: number) => canManage && !(agentOnly && userId === ownerId);

  // 지운 행이 표에서 빠졌으면 담아 둔 곳으로 초점을 옮긴다 — 아직 남아 있으면(목록 재조회 전) 다음 기회에.
  // 확인창이 닫히는 중(퇴장 애니메이션)이면 초점 가둠이 바깥 focus() 를 되돌리고, 닫힐 때 연 버튼으로 복원까지 하므로
  // 그때는 옮기지 않고 onCloseAutoFocus 에 맡긴다.
  const moveFocusAfterRemove = () => {
    const pending = focusAfterRemove.current;
    if (!pending || document.querySelector('[role="alertdialog"]')) return;
    if (document.querySelector(`[data-testid="member-remove-${pending.removedId}"]`)) return;
    focusAfterRemove.current = null;
    for (const id of pending.targets) {
      const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      if (el) { el.focus(); return; }
    }
  };
  // 목록이 다시 그려진 뒤(지운 행이 빠진 뒤) 초점을 옮긴다 — 확인창이 이미 닫힌 뒤 재조회가 끝나는 경우.
  useEffect(moveFocusAfterRemove, [members.data]);

  // 표에 보일 직접 멤버 행 — 부서로만 들어온 사람(direct=false)은 부서 행으로 보이고 직접 제거·역할 변경 대상이 아니다.
  const directMembers = useMemo(
    () => (members.data ?? []).filter((m) => m.direct !== false),
    [members.data],
  );
  // 기존 직접 멤버 id 집합 — picker 에서 disabled 처리에 사용. 부서로 들어온 사람은 직접 멤버(예: 소유자)로 더할 수 있어 넣지 않는다.
  const existingIds = useMemo(() => new Set(directMembers.map((m) => m.userId)), [directMembers]);
  // 조직 제거 확인창 문구용 이름 — 조사(을/를)는 이름 받침에 맞춘다(WP-2670).
  const removeGroupName = shownRemoveGroup?.name ?? '';
  const existingGroupIds = useMemo(
    () => new Set((groups.data ?? []).map((g) => g.groupId)),
    [groups.data],
  );
  const toggleGroup = (groupId: number) =>
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });

  // picker 에서 사용자 선택 시 호출 — agentOnly 면 항상 MEMBER, 아니면 선택된 role 로 추가.
  const onPick = async (user: MemberPickerCandidate) => {
    try {
      await addMember.mutateAsync({ userId: user.id, role: agentOnly ? 'MEMBER' : newRole });
      // WP-2670: 이름 받침에 맞는 조사(을/를) — 고정 「을(를)」 표기를 쓰지 않는다.
      toast.success(`${user.name}${objectParticle(user.name)} 추가했습니다`);
    } catch (e) {
      handleApiError(e, '멤버 추가에 실패했습니다');
    }
  };

  // 사람·조직 창에서 사람 한 명을 고르면 — 사람 고르기 팝오버와 같이 고른 역할로 더한다.
  const onPickPerson = async (userId: number) => {
    try {
      const added = await addMember.mutateAsync({ userId, role: newRole });
      toast.success(added?.name ? `${added.name}${objectParticle(added.name)} 추가했습니다` : '멤버를 추가했습니다');
    } catch (e) {
      handleApiError(e, '멤버 추가에 실패했습니다');
    }
  };

  // 조직도 부서를 고르면 부서 자체를 멤버로 더한다 — 고른 역할이 보기 전용이면 보기 전용, 소유자·멤버면 멤버(소유자는 사람에게만, WP-3225).
  const onPickDepartment = async (group: GroupOption) => {
    const role = newRole === 'VIEWER' ? 'VIEWER' : 'MEMBER';
    try {
      await addGroup.mutateAsync({ groupId: group.id, role });
      toast.success(`조직 ${group.name}${objectParticle(group.name)} ${role === 'VIEWER' ? '보기 전용으로' : '멤버로'} 추가했습니다`);
    } catch (e) {
      handleApiError(e, '조직 추가에 실패했습니다');
    }
  };

  // 내 그룹을 고르면 지금 사람 구성원(하위 그룹 포함)을 한 명씩 고른 역할로 더한다 — 그룹 행은 남기지 않는다(WP-1052 노트 공유와 같다).
  const onPickPersonalGroup = async (group: GroupOption) => {
    let memberIds: number[];
    try {
      memberIds = await fetchPersonalGroupMemberIds(group);
    } catch (e) {
      handleApiError(e, '그룹 구성원을 불러오지 못했습니다');
      return;
    }
    const current = directMembers.map((m) => m.userId);
    const { userIds, added, skipped } = addGroupMembers(current, memberIds);
    const fresh = userIds.slice(current.length);
    let failed = 0;
    for (const userId of fresh) {
      try {
        await addMember.mutateAsync({ userId, role: newRole });
      } catch {
        failed += 1;
      }
    }
    const text = groupExpansionMessage(group.name, added - failed, skipped);
    if (failed > 0) toast.error(`${text} — ${failed}명은 추가하지 못했습니다`);
    else if (added === 0) toast.info(text);
    else toast.success(text);
  };

  const onRemoveGroupConfirm = async () => {
    if (!confirmRemoveGroup) return;
    const { groupId } = confirmRemoveGroup;
    try {
      await removeGroup.mutateAsync(groupId);
      toast.success('조직을 제거했습니다');
      // 그사이 다른 조직의 확인 창을 열었으면 그 창은 닫지 않는다(WP-3479).
      setConfirmRemoveGroup((cur) => (cur?.groupId === groupId ? null : cur));
    } catch (e) {
      handleApiError(e, '조직 제거에 실패했습니다');
    }
  };

  // 보기 전용 전환 확인(WP-3066) — 사람 행을 VIEWER 로 바꾸기 전에 영향(이슈 만들기·고치기 불가, 담당자 후보 제외)을 알린다.
  const [confirmViewer, setConfirmViewer] = useState<{ userId: number; name: string } | null>(null);
  const shownViewer = useLastPresent(confirmViewer);
  // 확인창이 열렸을 때만 그 멤버가 담당 중인 열린 이슈 수를 받는다 — 실패·로딩이면 영향 줄 없이 확인창은 그대로 쓸 수 있다.
  const viewerImpact = useQuery({
    // 키는 들고 있는 대상으로(닫히는 동안 안내 유지), 조회 여부는 살아 있는 상태로(닫힌 뒤 다시 조회하지 않는다).
    queryKey: ['projects', projectKey, 'members', shownViewer?.userId, 'open-assigned-issues'],
    queryFn: () => projectsApi.memberOpenAssignedIssues(projectKey, shownViewer!.userId),
    enabled: confirmViewer != null,
    retry: false,
  });
  // 닫히는 동안 늦게 온 조회 결과로 안내 줄이 새로 생기지 않게 닫힐 때 보이던 것을 굳힌다(WP-3479). 아래 두 확인창도 같다.
  const viewerImpactNote = useValueWhileOpen(
    viewerImpact.data && viewerImpact.data.count > 0
      ? `지금 담당 중인 열린 이슈 ${viewerImpact.data.more ? '50개 넘게' : `${viewerImpact.data.count}개`}는 담당이 그대로 남습니다.`
      : null,
    confirmViewer != null,
  );

  // 조직 보기 전용 전환 확인(WP-3225) — 조직 행을 VIEWER 로 바꾸기 전에 영향(새로 보기 전용이 되는 사람 수 등)을 알린다.
  const [confirmGroupViewer, setConfirmGroupViewer] = useState<{ groupId: number; name: string } | null>(null);
  // 닫히는 동안에도 문구의 조직 이름이 남게 마지막 대상을 든다 — 열림과 확인 처리기는 살아 있는 상태를 본다.
  const shownGroupViewer = useLastPresent(confirmGroupViewer);
  // 확인창이 열렸을 때만 영향을 받는다 — 실패하면 수 없는 문구로 확인창은 그대로 쓸 수 있다.
  const groupViewerImpact = useQuery({
    queryKey: ['projects', projectKey, 'member-groups', shownGroupViewer?.groupId, 'viewer-impact'],
    queryFn: () => projectsApi.memberGroupViewerImpact(projectKey, shownGroupViewer!.groupId).then((r) => r.data),
    enabled: confirmGroupViewer != null,
    retry: false,
    // 영향 수는 열 때마다 새로 받는다(받는 동안 옛 수를 숨기는 것은 아래 impact 가 한다).
    staleTime: 0,
  });

  // 조직 역할 변경 — 보기 전용으로 바꿀 때만 확인창을 거치고, 멤버로 되돌리는 것은 바로 저장한다.
  const requestGroupRoleChange = (g: ProjectMemberGroup, role: ProjectMemberGroup['role']) => {
    if (role === g.role) return;
    if (role === 'VIEWER') {
      setConfirmGroupViewer({ groupId: g.groupId, name: g.name });
      return;
    }
    void onChangeGroupRole(g.groupId, role);
  };

  const onChangeGroupRole = async (groupId: number, role: ProjectMemberGroup['role']) => {
    try {
      await updateGroupRole.mutateAsync({ groupId, role });
      toast.success('역할을 변경했습니다');
      // 확인창을 거치지 않는 멤버 전환은 열린 창이 없고, 보기 전용 전환은 자기 창만 닫는다.
      if (role === 'VIEWER') setConfirmGroupViewer((cur) => (cur?.groupId === groupId ? null : cur));
    } catch (e) {
      handleApiError(e, '역할 변경에 실패했습니다');
    }
  };

  // 역할 변경 — 사람 행을 보기 전용으로 바꿀 때만 확인창을 거치고, 나머지(보기 전용 → 멤버 포함)는 바로 저장한다.
  const requestRoleChange = (member: { userId: number; name: string; kind: UserKind; role: ProjectMemberRole }, role: ProjectMemberRole) => {
    if (role === 'VIEWER' && member.role !== 'VIEWER' && member.kind !== 'AGENT') {
      setConfirmViewer({ userId: member.userId, name: member.name });
      return;
    }
    void onChangeRole(member.userId, role);
  };

  // 조직 보기 전용 확인창 문구 — 영향 조회가 끝났으면 수를 넣고, 실패·로딩이면 수 없는 문구.
  const groupViewerName = shownGroupViewer?.name ?? '';
  // 다시 받는 중에는 지난번 수를 쓰지 않는다 — 같은 조직을 다시 열면 옵서버가 남아 있어 옛 데이터가 먼저 보이기 때문이다.
  const impact = useValueWhileOpen(groupViewerImpact.isFetching ? undefined : groupViewerImpact.data, confirmGroupViewer != null);
  const groupViewerLines: string[] = [];
  if (impact && impact.affected === 0) {
    groupViewerLines.push(`조직 ${groupViewerName}${topicParticle(groupViewerName)} 보기 전용이 되지만 지금 구성원은 모두 직접 멤버이거나 다른 조직으로 멤버라 그대로입니다.`);
  } else if (impact) {
    groupViewerLines.push(`조직 ${groupViewerName}(하위 조직 포함) 사람 ${impact.affected}명은 이슈를 만들거나 고칠 수 없고 담당자로 고를 수 없게 됩니다.`);
  } else {
    groupViewerLines.push(`조직 ${groupViewerName}(하위 조직 포함) 사람은 이슈를 만들거나 고칠 수 없고 담당자로 고를 수 없게 됩니다.`);
  }
  if (impact && impact.affected > 0 && impact.unchanged > 0) {
    groupViewerLines.push(`직접 멤버이거나 다른 조직으로 멤버인 ${impact.unchanged}명은 그대로 멤버입니다.`);
  }
  if (impact && impact.openAssignedIssues > 0) {
    groupViewerLines.push(`지금 담당 중인 열린 이슈 ${impact.more ? '50개 넘게' : `${impact.openAssignedIssues}개`}는 담당이 그대로 남습니다.`);
  }

  const onChangeRole = async (userId: number, role: ProjectMemberRole) => {
    try {
      await updateRole.mutateAsync({ userId, data: { role } });
      toast.success('역할을 변경했습니다');
    } catch (e) {
      handleApiError(e, '역할 변경에 실패했습니다');
    }
  };

  // 제거 확인창의 영향 안내(WP-488) — 확인창을 연 멤버가 담당 중인 이슈 수. 열렸을 때만 받는다.
  const shownRemove = useLastPresent(confirmRemove);
  const removeImpact = useQuery({
    // 보기 전용 안내와 같이 키는 들고 있는 대상, 조회 여부는 살아 있는 상태(WP-3479).
    queryKey: ['projects', projectKey, 'members', shownRemove?.userId, 'assigned-issue-count'],
    queryFn: () => projectsApi.memberAssignedIssueCount(projectKey, shownRemove!.userId),
    enabled: confirmRemove != null,
  });
  const removeImpactNote = useValueWhileOpen(deletionImpactNote('member', removeImpact.data), confirmRemove != null);
  // 지금 열려 있는 제거 확인의 대상 — 요청이 끝난 시점에 다른 멤버의 창이 열렸는지 본다(WP-3479).
  const openRemoveId = useLatest(confirmRemove?.userId ?? null);

  // 제거 버튼 클릭 시 확인 다이얼로그 표시 — 실제 제거는 onRemoveConfirm에서 수행.
  const onRemove = (userId: number, name: string) => {
    removedInDialog.current = false;
    setConfirmRemove({ userId, name });
  };

  const onRemoveConfirm = async () => {
    if (!confirmRemove) return;
    // 이웃 멤버 — 지운 자리에 올 다음 행(마지막이었으면 바로 앞 행) 중 「제거」 버튼이 있는 멤버.
    const removable = directMembers.filter((m) => canRemove(m.userId));
    const at = removable.findIndex((m) => m.userId === confirmRemove.userId);
    const neighbor = removable[at + 1] ?? removable[at - 1];
    try {
      await removeMember.mutateAsync(confirmRemove.userId);
      toast.success('멤버를 제거했습니다');
      // 그사이 다른 멤버의 확인 창을 열었으면 그 창과 초점은 건드리지 않는다(WP-3479).
      if (openRemoveId.current != null && openRemoveId.current !== confirmRemove.userId) return;
      removedInDialog.current = true;
      focusAfterRemove.current = {
        removedId: confirmRemove.userId,
        targets: [...(neighbor ? [`member-remove-${neighbor.userId}`] : []), 'member-add-trigger'],
      };
      setConfirmRemove(null);
    } catch (e) {
      handleApiError(e, '멤버 제거에 실패했습니다');
    }
  };

  return (
    <>
    {/* agentOnly 모드(개인 프로젝트)면 "AI 어시스턴트" 섹션, 팀 프로젝트면 "멤버" — 주석 섹션(WP-397). 도움말 절은 호출부가 정한다 — 팀은 멤버 절, 개인은 AI 어시스턴트 절(WP-1508) */}
    <SettingsSection
      data-help={dataHelp}
      title={agentOnly ? 'AI 어시스턴트' : '멤버'}
      description={
        agentOnly
          ? '이 개인 프로젝트에서 함께 일할 AI입니다.'
          : '이 프로젝트에 참여하는 사람·조직과 AI입니다. 조직을 넣으면 그 조직과 하위 조직 사람이 고른 역할로 들어옵니다(소유자는 사람만).'
      }
    >

      {/* 관리 권한이 없으면 추가 줄을 그리지 않는다(WP-479 — 눌러야 403 이 났다). */}
      {canManage && (
      <div className="flex gap-2 items-end">
        {/* agentOnly 모드면 역할 Select 숨김 — 항상 MEMBER 로 고정. */}
        {!agentOnly && (
          <div className="space-y-1">
            <label className="text-sm font-medium" htmlFor="new-member-role">
              역할
            </label>
            {/* shadcn Select — native <select> 대신 사용(다크모드 스타일 일관성 #270) */}
            <Select value={newRole} onValueChange={(v) => setNewRole(v as ProjectMemberRole)}>
              <SelectTrigger id="new-member-role" className="w-auto">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* 추가 역할 — 보기 전용은 사람에게만 줄 수 있어 고르면 아래 고르기 창에서 AI 를 뺀다. */}
                {(['MEMBER', 'VIEWER', 'OWNER'] as const).map((r) => (
                  <SelectItem key={r} value={r}>{projectRoleLabel(r)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {/* includeAgents — 팀 프로젝트에도 AGENT 를 멤버(=담당자 후보)로 추가할 수 있어야 하므로 kind 탭 노출 +
            AGENT 조회 허용(#734). 백엔드 addMember 는 팀 프로젝트에서 kind 제한을 두지 않는다. */}
        {/* 팀 프로젝트는 사람·조직·내 그룹을 한 창에서 고른다(WP-1057). 개인 프로젝트는 AI 만이라 예전 사람 고르기 팝오버. */}
        {agentOnly ? (
        <MemberSearchPopover
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          existingMemberIds={existingIds}
          onSelect={onPick}
          agentOnly={agentOnly}
          includeAgents
          trigger={
            <Button type="button" data-testid="member-add-trigger">
              {/* agentOnly 모드면 AI 어시스턴트 추가 버튼 라벨 */}
              {agentOnly ? '+ AI 어시스턴트 추가' : '+ 멤버 추가'}
            </Button>
          }
        />
        ) : (
        <PeopleAndDepartmentPicker
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          existingUserIds={existingIds}
          existingGroupIds={existingGroupIds}
          onSelectPerson={(userId) => void onPickPerson(userId)}
          onSelectDepartment={(g) => void onPickDepartment(g)}
          onSelectPersonalGroup={(g) => void onPickPersonalGroup(g)}
          includeAgents={newRole !== 'VIEWER'}
          testIdPrefix="project-member-picker"
          trigger={
            <Button type="button" data-testid="member-add-trigger">
              + 멤버 추가
            </Button>
          }
        />
        )}
      </div>
      )}

      {members.isLoading ? (
        <p className="text-muted-foreground">로딩 중…</p>
      ) : (
        // 좁은 본문(@container 640 미만, 모바일·AI 패널)에서는 이메일 열을 숨기고 이름 아래에 이메일을 쌓는다 —
        // 공백 없는 긴 이메일이 열 폭을 차지해 이름이 한 글자 폭으로 접히고 본문이 가로로 넘치던 문제(WP-397 D1).
        <table className="w-full text-sm" role="table">
          <thead>
            <tr className="text-left text-muted-foreground border-b">
              <th className="py-2 min-w-32">이름</th>
              {/* 이메일 열은 좁은 본문에서 숨기되 칸은 남긴다(폭 0) — display:none 이면 열 자리가 사라져 조직 행의 colSpan={2} 가
                  역할 열까지 먹고 역할·「제거」가 한 칸씩 밀렸다(WP-1130). */}
              <th className="w-0 @min-[640px]:w-auto"><span className="hidden @min-[640px]:inline">이메일</span></th>
              <th>역할</th>
              {/* WP-2866: 동작 열 이름을 스크린 리더에 알린다 */}
              <th className="w-24"><span className="sr-only">작업</span></th>
            </tr>
          </thead>
          <tbody>
            {/* 부서 행(WP-1057) — 사람 행 위에. 부서 자체가 멤버라 나중에 들어온 구성원도 멤버가 된다. 역할은 멤버 고정이라 선택 없이 글자로만. */}
            {!agentOnly && groups.data?.map((g) => {
              const open = expandedGroups.has(g.groupId);
              return [
                <tr key={`g${g.groupId}`} className="row-divider" role="row" data-testid={`member-group-row-${g.groupId}`}>
                  {/* max-w-0 — 자동 폭 표에서 긴 조직 이름(nowrap)이 칸의 최소 폭을 키워 표를 화면보다 넓히지 않게, 이름은 남는 폭 안에서 말줄임한다(WP-1130). */}
                  <td className="max-w-0 py-2 pr-3" colSpan={2}>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`${g.name} 구성원 ${open ? '접기' : '펼치기'}`}
                        aria-expanded={open}
                        onClick={() => toggleGroup(g.groupId)}
                        className="-ml-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted"
                        data-testid={`member-group-toggle-${g.groupId}`}
                      >
                        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden="true" />
                      </button>
                      <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                        <Building2 className="size-3.5" />
                      </span>
                      {/* 좁은 본문은 사람 행의 이메일처럼 인원 수·「조직」을 이름 아래 줄로 — 한 줄에 두면 이름이 한두 글자로 줄었다(WP-1130). */}
                      <span className="flex min-w-0 flex-1 flex-col @min-[640px]:flex-row @min-[640px]:items-center @min-[640px]:gap-1.5">
                        <span className="truncate" title={g.name}>{g.name}</span>
                        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground @min-[640px]:text-sm">
                          <span data-testid={`member-group-count-${g.groupId}`}><span className="hidden @min-[640px]:inline">· </span>{g.memberCount}명</span>
                          <span className="rounded border px-1 text-[11px] leading-4">조직</span>
                        </span>
                      </span>
                    </span>
                  </td>
                  <td>
                    {/* 부서에는 소유자를 줄 수 없다 — 멤버·보기 전용만 고른다(WP-3225). 사람 행 역할 Select 와 같은 모양·폭. */}
                    {canManage ? (
                      <Select value={g.role} onValueChange={(v) => requestGroupRoleChange(g, v as ProjectMemberGroup['role'])}>
                        <SelectTrigger aria-label={`${g.name} 역할`} size="sm" data-testid={`member-group-role-${g.groupId}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(['MEMBER', 'VIEWER'] as const).map((r) => (
                            <SelectItem key={r} value={r}>{projectRoleLabel(r)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span data-testid={`member-group-role-${g.groupId}`} title="조직은 멤버 또는 보기 전용으로만 둘 수 있습니다(소유자는 사람만)">{projectRoleLabel(g.role)}</span>
                    )}
                  </td>
                  <td>
                    {canManage && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmRemoveGroup({ groupId: g.groupId, name: g.name })}
                      aria-label={`조직 ${g.name} 제거`}
                      data-testid={`member-group-remove-${g.groupId}`}
                    >
                      제거
                    </Button>
                    )}
                  </td>
                </tr>,
                open && (
                  <tr key={`gm${g.groupId}`}>
                    {/* max-w-0 — 자동 폭 표에서 말줄임(nowrap) 줄이 칸의 최소 폭을 키워 표를 옆으로 늘리지 않게, 펼침 칸은 표 폭 안에서만 쓴다(WP-1094). */}
                    <td colSpan={4} className="max-w-0">
                      <GroupMembers groupId={g.groupId} testId={`member-group-members-${g.groupId}`} />
                    </td>
                  </tr>
                ),
              ];
            })}
            {directMembers.map((m) => (
              <tr key={m.userId} className="row-divider hover:bg-accent/50 transition-colors cursor-pointer" role="row">
                {/* 이름 열 최소 폭(min-w-32)으로 긴 이메일에 밀려 세로로 쌓이지 않게 — 긴 값 줄바꿈은 섹션 입력 열의 wrap-anywhere 를 물려받는다. */}
                <td className="py-2 pr-3">
                  {m.name}
                  <div className="text-xs text-muted-foreground @min-[640px]:hidden">{m.username}</div>
                </td>
                <td className="text-muted-foreground @min-[640px]:pr-3"><span className="hidden @min-[640px]:inline">{m.username}</span></td>
                <td>
                  {/* 관리 권한이 없거나 개인 프로젝트(역할 고정 — 주인 = 소유자, AI = 멤버, WP-856)면 역할은 글자로만(WP-479).
                      shadcn Select — native <select> 대신 사용(다크모드 스타일 일관성 #270) */}
                  {!canManage || agentOnly ? (
                    <span data-testid={`member-role-${m.userId}`}>{projectRoleLabel(m.role)}</span>
                  ) : (
                  <Select
                    value={m.role}
                    onValueChange={(v) => requestRoleChange(m, v as ProjectMemberRole)}
                  >
                    <SelectTrigger aria-label={`${m.name} 역할`} size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {roleOptionsFor(m.kind).map((r) => (
                        <SelectItem key={r} value={r}>{projectRoleLabel(r)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  )}
                </td>
                <td>
                  {/* 개인 프로젝트 주인은 제거할 수 없다(WP-856) — 버튼을 두지 않는다. */}
                  {canRemove(m.userId) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onRemove(m.userId, m.name)}
                    aria-label={`${m.name} 제거`}
                    data-testid={`member-remove-${m.userId}`}
                  >
                    제거
                  </Button>
                  )}
                </td>
              </tr>
            ))}
            {/* 조직 목록을 못 받으면 부서 행이 빠진 채라 알린다 — 부서만 멤버인 프로젝트가 「멤버가 없습니다」로 보이지 않게. */}
            {!agentOnly && groups.isError && (
              <tr>
                <td colSpan={4} className="py-4 text-destructive" data-testid="member-groups-error">
                  조직 멤버를 불러오지 못했습니다
                </td>
              </tr>
            )}
            {/* 빈 상태는 조직 목록까지 받은 뒤에만 — 받는 중·실패면 부서 행이 있는지 모른다(개인 프로젝트는 조직을 받지 않는다). */}
            {directMembers.length === 0 && (agentOnly || (groups.isSuccess && groups.data.length === 0)) && (
              <tr>
                <td colSpan={4} className="py-4 text-muted-foreground">
                  멤버가 없습니다
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </SettingsSection>
    {/* 멤버 제거 확인 AlertDialog — window.confirm() 대체. */}
    <AlertDialog open={!!confirmRemove} onOpenChange={(open) => !open && setConfirmRemove(null)}>
      <AlertDialogContent
        data-help={dataHelp}
        onCloseAutoFocus={(e) => {
          // 제거했으면 지운 「제거」 버튼 대신 이웃으로 옮긴다(WP-891). 취소·Esc 는 기본 복원(연 버튼).
          if (!removedInDialog.current) return;
          e.preventDefault();
          moveFocusAfterRemove();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>멤버 제거</AlertDialogTitle>
          <AlertDialogDescription>
            {shownRemove?.name}{objectParticle(shownRemove?.name ?? '')} 프로젝트에서 제거하시겠습니까? 이 작업은 되돌릴 수 없습니다.
          </AlertDialogDescription>
          <DeleteImpactNote note={removeImpactNote} />
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onRemoveConfirm}>제거</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {/* 보기 전용 전환 확인(WP-3066) — 사람 행을 VIEWER 로 바꿀 때만. 「바꾸기」를 눌러야 PATCH 가 나간다. */}
    <AlertDialog open={!!confirmViewer} onOpenChange={(open) => !open && setConfirmViewer(null)}>
      <AlertDialogContent data-help={dataHelp}>
        <AlertDialogHeader>
          <AlertDialogTitle>보기 전용으로 바꾸기</AlertDialogTitle>
          <AlertDialogDescription>
            {shownViewer?.name}님은 이슈를 만들거나 고칠 수 없고 담당자로 고를 수 없게 됩니다.
          </AlertDialogDescription>
          {viewerImpactNote && (
            <p className="text-sm font-medium text-foreground" data-testid="member-viewer-impact">{viewerImpactNote}</p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (confirmViewer) void onChangeRole(confirmViewer.userId, 'VIEWER');
            }}
          >
            바꾸기
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {/* 조직 보기 전용 전환 확인(WP-3225) — 「바꾸기」를 눌러야 PATCH 가 나간다. */}
    <AlertDialog open={!!confirmGroupViewer} onOpenChange={(open) => !open && setConfirmGroupViewer(null)}>
      <AlertDialogContent data-help={dataHelp}>
        <AlertDialogHeader>
          <AlertDialogTitle>조직을 보기 전용으로 바꾸기</AlertDialogTitle>
          <AlertDialogDescription>
            {groupViewerLines.map((line) => (
              <span key={line} className="block">{line}</span>
            ))}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction
            // 저장 중에 다시 눌러 PATCH 가 겹치지 않게 막는다.
            disabled={updateGroupRole.isPending}
            onClick={(e) => {
              // 저장이 끝나기 전에 닫히지 않게 — 성공하면 onChangeGroupRole 이 닫는다.
              e.preventDefault();
              // 취소한 뒤 닫히는 창의 「바꾸기」는 보내지 않는다(WP-3479).
              if (confirmGroupViewer) void onChangeGroupRole(confirmGroupViewer.groupId, 'VIEWER');
            }}
          >
            바꾸기
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {/* 조직 제거 확인(WP-1057) — 부서로만 들어와 있던 사람은 서버가 멤버 제거처럼 정리한다(담당 해제 등). */}
    <AlertDialog open={!!confirmRemoveGroup} onOpenChange={(open) => !open && setConfirmRemoveGroup(null)}>
      <AlertDialogContent data-help={dataHelp}>
        <AlertDialogHeader>
          <AlertDialogTitle>조직 제거</AlertDialogTitle>
          <AlertDialogDescription>
            {/* 공개 프로젝트는 멤버가 아니어도 읽을 수 있어 「더는 볼 수 없다」고 하지 않는다(WP-1128) — 멤버·담당에서 빠지는 것만 알린다. */}
            {openProject
              ? `이 프로젝트에서 조직 ${removeGroupName}${objectParticle(removeGroupName)} 제거할까요? 그 조직(하위 조직 포함) 사람은 직접 멤버가 아니면 멤버에서 빠지고, 맡은 이슈의 담당자에서도 빠져요. 공개 프로젝트라 프로젝트는 계속 볼 수 있어요.`
              : `이 프로젝트에서 조직 ${removeGroupName}${objectParticle(removeGroupName)} 제거할까요? 그 조직(하위 조직 포함) 사람은 직접 멤버가 아니면 이 프로젝트를 더는 볼 수 없고, 맡은 이슈의 담당자에서도 빠져요.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onRemoveGroupConfirm} data-testid="member-group-remove-confirm">제거</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
