package com.workplace.issue.outbound;

import java.util.Map;

/**
 * 이슈에 라벨이 새로 붙었을 때(WP-2182) — 라벨 집합 교체({@code IssueLabelService.replace})의 추가 diff 가 비어 있지 않으면 같은
 * 트랜잭션에서 낸다. 워크플로우의 라벨 추가 트리거가 커밋 뒤(AFTER_COMMIT) 받아 시작 여부를 정한다.
 *
 * <p>이슈를 만들 때 붙인 라벨은 이 이벤트를 내지 않는다 — 생성은 replace 를 거치지 않고(IssueService 가 직접 넣는다) 그 라벨은 이슈 생성 트리거의
 * 라벨 거르기가 본다.
 *
 * @param issueId 이슈
 * @param projectId 프로젝트
 * @param labels 이번에 새로 붙은 라벨의 (ID → 이름), 붙은 순서(뗀 라벨·이미 있던 라벨은 없다). 라벨 추가 트리거가 게시 때 이은 라벨 ID 로
 *     맞추므로(이름이 바뀌거나 같은 이름으로 다시 만들어져도 어긋나지 않게, WP-2225) ID 와 이름을 한 쌍으로 묶어 둔다. null 이면 빈 맵으로 본다.
 * @param actorId 라벨을 붙인 사람
 */
public record IssueLabelsAddedEvent(
    long issueId, long projectId, Map<Long, String> labels, Long actorId) {}
