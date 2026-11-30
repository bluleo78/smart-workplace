package com.workplace.issue.outbound;

import java.util.List;

/**
 * 이슈에 라벨이 새로 붙었을 때(WP-2182) — 라벨 집합 교체({@code IssueLabelService.replace})의 추가 diff 가 비어 있지 않으면 같은
 * 트랜잭션에서 낸다. 워크플로우의 라벨 추가 트리거가 커밋 뒤(AFTER_COMMIT) 받아 시작 여부를 정한다.
 *
 * <p>이슈를 만들 때 붙인 라벨은 이 이벤트를 내지 않는다 — 생성은 replace 를 거치지 않고(IssueService 가 직접 넣는다) 그 라벨은 이슈 생성 트리거의
 * 라벨 거르기가 본다.
 *
 * @param issueId 이슈
 * @param projectId 프로젝트
 * @param labelNames 이번에 새로 붙은 라벨의 이름(뗀 라벨·이미 있던 라벨은 없다)
 * @param actorId 라벨을 붙인 사람
 */
public record IssueLabelsAddedEvent(
    long issueId, long projectId, List<String> labelNames, Long actorId) {}
