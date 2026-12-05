package com.workplace.global.share;

import java.time.Instant;

/**
 * 외부 연동(예: GitLab 저장소 연동)이 이슈 상태를 바꾸는 쓰기 포트(WP-2367). 연동 모듈이 issue 모듈의 저장소·알림·이벤트 클래스를 직접 import 하지
 * 않고, 상태 변경과 그에 딸린 후속(알림·화면 갱신·AI 요약)을 issue 쪽 구현에 맡기려고 둔다.
 */
public interface IssueIntegrationStatusPort {

  /**
   * 연동이 할 일 이슈를 진행 중으로 옮긴다. 옮겼으면 true. 이슈가 할 일이 아니거나, 프로젝트에 진행 중 범주 상태가 없거나, 읽은 뒤 그 사이 사람이 먼저 바꿨으면
   * 아무것도 하지 않고 false.
   *
   * @param projectId 이슈가 속한 프로젝트 id
   * @param issueId 이슈 id
   * @param actorLabel 행위자 표시 이름(예: "GitLab 연동") — 이력·알림에 사람 대신 보인다
   * @param at 변경 시각(이력 시각)
   */
  boolean startIfTodo(long projectId, long issueId, String actorLabel, Instant at);
}
