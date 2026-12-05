package com.workplace.global.share;

import java.time.LocalDate;
import java.util.List;

/**
 * 다른 모듈(예: 메일 할 일 제안 담기)이 이슈를 만드는 쓰기 포트(WP-2391). 메일 모듈이 issue 모듈의 서비스·DTO 를 직접 import 하지 않고, 권한
 * 확인·번호 발급·이력·알림 같은 생성 절차를 issue 쪽 구현에 맡기려고 둔다.
 */
public interface IssueCreationPort {

  /**
   * 사람이 만든 것과 같은 절차로 이슈를 만든다. 호출 트랜잭션에 합류한다. 프로젝트 멤버가 아니거나 입력이 잘못되면 이슈 서비스의 예외를 그대로 던진다.
   *
   * @param actorId 만드는 사용자 id(보고자·권한 판정 기준)
   * @param projectKey 이슈를 만들 프로젝트 키
   * @param title 제목
   * @param body 본문(없으면 null)
   * @param dueDate 마감일(없으면 null)
   * @param assigneeIds 담당자 id(없으면 빈 목록 또는 null)
   */
  CreatedIssue create(
      long actorId,
      String projectKey,
      String title,
      String body,
      LocalDate dueDate,
      List<Long> assigneeIds);

  /** 만들어진 이슈의 식별 정보 — 호출 쪽이 연결 저장·화면 표시(예: WP-12)에 쓴다. */
  record CreatedIssue(long id, long projectId, String issueKey) {}
}
