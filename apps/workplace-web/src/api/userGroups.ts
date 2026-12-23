/** 사용자 그룹·조직도 API. 각 함수는 raw AxiosResponse 반환(호출부에서 .data). */
import type {
  AddMemberRequest,
  CreateUserGroupRequest,
  GroupMemberType,
  UpdateUserGroupRequest,
  UserGroupDetail,
  UserGroupMemberCount,
  UserGroupMemberHit,
  UserGroupTree,
} from '../types/userGroup'
import { client } from './client'

export const userGroupsApi = {
  tree: () => client.get<UserGroupTree>('/user-groups'),
  detail: (id: number) => client.get<UserGroupDetail>(`/user-groups/${id}`),
  /** 그룹과 하위 조직 전체에서 구성원 찾기(WP-1000). */
  searchMembers: (id: number, q: string) =>
    client.get<UserGroupMemberHit[]>(`/user-groups/${id}/members/search`, { params: { q } }),
  /** 그룹마다 하위 조직 포함 구성원 수(WP-1135) — 구성원 목록 없이 수만. ids 는 1~10개. */
  countMembers: (ids: number[]) =>
    client.get<UserGroupMemberCount[]>('/user-groups/member-counts', { params: { ids: ids.join(',') } }),
  create: (body: CreateUserGroupRequest) => client.post<UserGroupDetail>('/user-groups', body),
  update: (id: number, body: UpdateUserGroupRequest) =>
    client.patch<UserGroupDetail>(`/user-groups/${id}`, body),
  /**
   * 그룹 삭제(하위 조직 포함). knownSubgroupIds 는 삭제하는 쪽이 본 하위 id 전부(WP-3360) — 서버는 여기 없는 하위가 있으면
   * 지우지 않고 409 를 준다. 하위가 없어도 빈 값으로 싣는다.
   */
  remove: (id: number, knownSubgroupIds: number[]) =>
    client.delete<void>(`/user-groups/${id}`, { params: { knownSubgroupIds: knownSubgroupIds.join(',') } }),
  addMember: (id: number, body: AddMemberRequest) =>
    client.post<UserGroupDetail>(`/user-groups/${id}/members`, body),
  removeMember: (id: number, targetType: GroupMemberType, targetId: number) =>
    client.delete<void>(`/user-groups/${id}/members/${targetType}/${targetId}`),
  /** 조직 리더 지정·해제(WP-1327) — 그 조직의 구성원(MEMBER)만. 응답은 갱신된 그룹 상세. */
  setLeader: (id: number, userId: number, leader: boolean) =>
    leader
      ? client.put<UserGroupDetail>(`/user-groups/${id}/leaders/${userId}`)
      : client.delete<UserGroupDetail>(`/user-groups/${id}/leaders/${userId}`),
}
