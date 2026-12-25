package com.workplace.project.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectMemberRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 프로젝트에서 사람·부서를 빼는 변경(멤버 제거, 멤버 부서 제거)의 맨 앞 잠금(WP-3564). 빼는 변경과 조직도 부서 이탈이 서로의 커밋 전 상태를 보고 둘 다 「아직
 * 멤버」로 판정하면 빠진 사람의 담당·AI 작업·워처·이슈 대화 명단이 남는다. 조직도 변경이 쥐는 배타 락의 공유 모드를 잡아 나중 쪽이 앞 쪽의 커밋을 기다리게 한다.
 *
 * <p>같은 프로젝트의 빼기 두 건도 서로의 커밋 전 상태를 보면(직접 행과 부서, 또는 부서 두 곳) 둘 다 「다른 경로로 아직 멤버」로 판정해 담당이 남는다. 조직도 공유
 * 락끼리는 기다리지 않으므로 빼기끼리는 그 프로젝트의 소유자 행 잠금으로 줄 세운다. 멤버 제거는 「마지막 소유자」 판정이 이미 그 행을 잠그니 부서 제거만 여기서 더
 * 잠근다({@link #lockForGroupRemoval}). 멤버 제거까지 여기서 먼저 잠그면, 두 소유자가 서로를 빼는 겹침의 나중 요청이 「마지막 소유자」(409) 대신
 * 권한 재확인(404)에 걸려 응답이 달라진다.
 *
 * <p>노트 공유는 이 락 없이도 지켜진다({@code WikiShareLifecycle#revokeSharesOfCreatorsWithoutEdit} 주석).
 *
 * <p>순서: 조직도 공유 락 → 프로젝트 소유자 행·멤버 행 → 프로젝트 락(14801, 노트 공간 맞추기) → 공간·부서·공유 행. 조직도 변경은 배타 락을 쥔 채 커밋
 * 직전에 소유자 행·프로젝트 락을 기다리므로, 그중 하나라도 쥐고 조직도 락을 기다리면 교착한다. 그래서 어떤 행·락보다 먼저 부른다.
 *
 * <p>역할 변경({@link ProjectService#updateMemberRole}·{@link ProjectMemberGroupService#changeRole})은
 * 잡지 않는다 — 바뀌는 사람·부서가 멤버로 남아 담당을 풀지 않는다. 추가 경로({@link ProjectService#addMember}·{@link
 * ProjectMemberGroupService#add})도 잡지 않는다 — 들어오는 사람만 늘어 정리할 것이 없고, 개인 작업 반복 저장처럼 이슈 행을 쥔 채 멤버를 더하는
 * 경로가 있어 여기서 조직도 락을 기다리면 잠금 순서가 뒤집힌다. 쓰기 없는 사전검증도 잠그지 않는다.
 */
@Component
@RequiredArgsConstructor
class ProjectMemberLocks {
  private final ProjectAccessGuard accessGuard;
  private final ProjectMemberRepository members;

  /**
   * OWNER 를 확인하고 조직도 공유 락을 트랜잭션 끝까지 잡는다. 권한 없는 사람은 락을 기다리기 전에 거절한다. 기다리는 사이 소유자가 아니게 됐을 수 있어 부르는 쪽은
   * 이 뒤에 OWNER 를 다시 확인해야 한다.
   *
   * @return 잠그기 전에 확인한 프로젝트
   */
  ProjectRow lockForRemoval(Long callerId, String projectKey) {
    ProjectRow project = accessGuard.assertWithRole(projectKey, callerId, "OWNER");
    members.lockDepartmentTreeShared(TenantContext.require());
    return project;
  }

  /**
   * 멤버 부서 제거의 잠금 — {@link #lockForRemoval} 에 이어 그 프로젝트의 소유자 행을 잠가 겹친 멤버 제거·부서 제거와 줄 세운다. 조직도 락 다음에
   * 잠근다 — 조직도 변경이 배타 락을 쥔 채 이 행을 기다리므로 거꾸로 잡으면 교착한다. 부르는 쪽의 OWNER 재확인은 두 잠금 뒤에 온다.
   */
  void lockForGroupRemoval(Long callerId, String projectKey) {
    members.lockOwnersAndCount(lockForRemoval(callerId, projectKey).id());
  }
}
