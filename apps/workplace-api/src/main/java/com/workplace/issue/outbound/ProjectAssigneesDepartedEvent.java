package com.workplace.issue.outbound;

import java.util.List;
import java.util.Map;

/**
 * 프로젝트에서 빠진 사람들을 그 프로젝트 이슈 담당에서 뺐다는 사실(WP-2413) — {@code ProjectMemberDeparture} 가 담당 행을 지운 트랜잭션에서
 * 내고, 워크플로우 모듈이 <b>커밋 뒤</b> 받아 빠진 AI 를 활성 실행의 지금 방문 담당에서도 뺀다.
 *
 * <p>왜 커밋 뒤인가: 탈퇴 정리는 늘 project_member·부서 행을 먼저 지운 트랜잭션 안에서 돈다. 거기서 이슈·실행 행까지 잠그면 「이슈 → 구성원 → 실행」
 * 순서로 잠그는 담당 교체·이동과 순서가 뒤집혀 교착한다. 커밋 뒤의 새 트랜잭션은 구성원 잠금을 쥐지 않으므로 같은 순서(이슈 → 실행)만 남는다.
 *
 * <p>정의 위치: 이슈 모듈(outbound)에 둔다 — 프로젝트 모듈(탈퇴 정리)은 이미 이슈 모듈을 쓰고, 받는 쪽 워크플로우는 이슈 모듈 안이라 의존 방향이 그대로다.
 *
 * @param tenantId 탈퇴 정리를 한 테넌트 — 커밋 뒤 워커 스레드가 이 테넌트로 RLS 를 다시 세운다
 * @param projectId 프로젝트
 * @param actorId 담당을 뺀 사람(요청 밖의 시스템 정리면 null) — 실행 이벤트의 행위자
 * @param removedByIssue 이슈 id → 그 이슈 담당에서 빠진 사람들(사람·AI 모두 — 받는 쪽이 AI 만 고른다). 비어 있으면 내지 않는다
 */
public record ProjectAssigneesDepartedEvent(
    long tenantId, long projectId, Long actorId, Map<Long, List<Long>> removedByIssue) {

  /**
   * 받은 맵과 안쪽 목록을 모두 바꿀 수 없는 복사본으로 둔다 — 커밋 뒤 다른 스레드가 읽으므로, 발행자가 넘긴 목록을 나중에 고쳐도 영향을 받지 않게(WP-2413 리뷰
   * 후속).
   */
  public ProjectAssigneesDepartedEvent {
    removedByIssue =
        removedByIssue.entrySet().stream()
            .collect(
                java.util.stream.Collectors.toUnmodifiableMap(
                    Map.Entry::getKey, en -> List.copyOf(en.getValue())));
  }
}
