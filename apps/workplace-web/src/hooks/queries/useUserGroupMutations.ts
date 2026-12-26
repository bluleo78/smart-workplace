import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { userGroupsApi } from '../../api/userGroups'
import { handleApiError } from '../../lib/api-error'
import type {
  AddMemberRequest,
  CreateUserGroupRequest,
  GroupMemberType,
  UpdateUserGroupRequest,
  UserGroupMemberHit,
} from '../../types/userGroup'
import { userGroupKeys } from './userGroupKeys'

export function useCreateUserGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: CreateUserGroupRequest) => userGroupsApi.create(body).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: userGroupKeys.all })
      toast.success('그룹을 생성했습니다')
    },
    onError: (e) => handleApiError(e, '그룹 생성에 실패했습니다'),
  })
}

export function useUpdateUserGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: UpdateUserGroupRequest }) =>
      userGroupsApi.update(id, body).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: userGroupKeys.all })
      toast.success('그룹을 수정했습니다')
    },
    onError: (e) => handleApiError(e, '그룹 수정에 실패했습니다'),
  })
}

export function useDeleteUserGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, knownSubgroupIds }: { id: number; knownSubgroupIds: number[] }) =>
      userGroupsApi.remove(id, knownSubgroupIds).then((r) => r.data),
    onSuccess: () => toast.success('그룹을 삭제했습니다'),
    onError: (e) => handleApiError(e, '그룹 삭제에 실패했습니다'),
    // 실패해도 다시 받는다(WP-3360) — 409(모르는 하위가 생김)·404(이미 지워짐)는 화면의 트리가 낡았다는 뜻이다.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: userGroupKeys.all })
    },
  })
}

export function useAddGroupMember() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: AddMemberRequest }) =>
      userGroupsApi.addMember(id, body).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: userGroupKeys.all }),
    onError: (e) => handleApiError(e, '멤버 편입에 실패했습니다'),
  })
}

export function useRemoveGroupMember() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, targetType, targetId }: { id: number; targetType: GroupMemberType; targetId: number }) =>
      userGroupsApi.removeMember(id, targetType, targetId).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: userGroupKeys.all }),
    onError: (e) => handleApiError(e, '멤버 제외에 실패했습니다'),
  })
}

/**
 * 조직 리더 지정·해제(WP-1327) — 응답으로 받은 상세를 바로 넣어 리더가 맨 위로 오게 하고, 관련 조회를 모두 다시 받는다.
 * 그 그룹의 상세·구성원 검색을 다 받을 때까지만 처리 중으로 둔다 — 옛 상태를 보고 같은 요청을 또 보내지 않게(WP-3668).
 * 조직 트리 같은 나머지는 기다리지 않는다 — 느리거나 실패하면 그동안 왕관이 이유 없이 눌리지 않는다.
 */
export function useSetGroupLeader() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, userId, leader }: { id: number; userId: number; leader: boolean }) =>
      userGroupsApi.setLeader(id, userId, leader).then((r) => r.data),
    onSuccess: (detail, v) => {
      toast.success(v.leader ? '리더로 지정했습니다' : '리더 지정을 해제했습니다')
      const shown = [userGroupKeys.detail(v.id), userGroupKeys.memberSearches(v.id)]
      // 다시 받기가 실패해도 바뀐 상태가 보이게 먼저 넣는다 — 상세는 응답 그대로, 검색 결과는 그 사람의 리더 여부만.
      qc.setQueryData(userGroupKeys.detail(v.id), detail)
      qc.setQueriesData<UserGroupMemberHit[]>({ queryKey: userGroupKeys.memberSearches(v.id) }, (hits) =>
        hits?.map((m) => (m.groupId === v.id && m.targetType === 'MEMBER' && m.targetId === v.userId ? { ...m, leader: v.leader } : m)),
      )
      void qc.invalidateQueries({ queryKey: userGroupKeys.all })
      // 위에서 이미 나간 요청에 합류해(cancelRefetch: false) 보고 있는 두 가지만 기다린다.
      return Promise.all(shown.map((queryKey) => qc.refetchQueries({ queryKey, type: 'active' }, { cancelRefetch: false })))
    },
    onError: (e) => handleApiError(e, '리더 지정을 바꾸지 못했습니다'),
  })
}
