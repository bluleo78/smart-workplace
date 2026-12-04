package com.workplace.agentruntime.exception;

import org.springframework.http.HttpStatus;

/**
 * 깨우기 스냅샷(WP-2328)을 물은 프로젝트가 없거나 이 AI 가 읽을 수 없음 — 404. 둘을 구별하지 않는다(비공개 프로젝트 키가 있는지 알 수 없게). project
 * 모듈 예외를 import 하지 않으려고 agentruntime 의 공통 부모로 둔다 — 문구는 프로젝트 모듈의 「숨김 404」와 같다.
 */
public class WakeSnapshotProjectNotFoundException extends AgentRuntimeException {
  public WakeSnapshotProjectNotFoundException() {
    super(HttpStatus.NOT_FOUND, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없거나 볼 수 없습니다");
  }
}
