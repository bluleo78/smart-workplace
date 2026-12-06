package com.workplace.issue.workflow.domain;

/**
 * 실행을 새 버전으로 옮길 수 없는 이유 하나(WP-2490).
 *
 * @param code 이유 코드({@link WorkflowMigrationCheck} 의 상수)
 * @param nodeKey 관련 노드 키(없으면 null)
 * @param label 화면에 보일 이름 — 옛 모델의 노드·결과 이름(없으면 키), 값 이유는 {@code <노드>.<출력>}
 * @param message 화면 문구(한국어)
 */
public record MigrationReason(String code, String nodeKey, String label, String message) {}
