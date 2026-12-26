import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { userGroupsApi } from '../../api/userGroups'
import { handleApiError } from '../../lib/api-error'
import type {
  AddMemberRequest,
  CreateUserGroupRequest,
  GroupMemberType,
  UpdateUserGroupRequest,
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

/** 조직 리더 지정·해제(WP-1327) — 성공하면 그룹 상세·검색을 다시 읽어 리더가 맨 위로 오게 한다. 다 읽을 때까지 처리 중으로 두어, 옛 상태를 보고 같은 요청을 또 보내지 않게 한다(WP-3668). */
export function useSetGroupLeader() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, userId, leader }: { id: number; userId: number; leader: boolean }) =>
      userGroupsApi.setLeader(id, userId, leader).then((r) => r.data),
    onSuccess: (_d, v) => {
      toast.success(v.leader ? '리더로 지정했습니다' : '리더 지정을 해제했습니다')
      return qc.invalidateQueries({ queryKey: userGroupKeys.all })
    },
    onError: (e) => handleApiError(e, '리더 지정을 바꾸지 못했습니다'),
  })
}
