package com.workplace.issue.workflow.dto;

import com.workplace.issue.workflow.domain.MigrationReason;
import java.util.List;

/**
 * 일괄 옮기기 응답(WP-2490).
 *
 * @param toVersionNo 옮길(옮긴) 최신 게시 버전 번호(게시본이 없거나 fromVersionNo 가 없는 번호면 0)
 * @param dryRun 검사만 한 요청이었는가
 * @param migrated 옮긴(dryRun 이면 옮길 수 있는) 실행
 * @param rejected 옮기지 않은 실행 — reasons 에 이유
 * @param remaining 이번에 처리하지 않고 남은 대상 수(한 번에 200건까지 처리)
 */
public record WorkflowRunsMigrateResponse(
    int toVersionNo, boolean dryRun, List<Item> migrated, List<Item> rejected, int remaining) {

  /**
   * 실행 한 건의 결과.
   *
   * @param currentNode 지금 노드 키(옮기기 전 기준)
   * @param currentNodeName 지금 노드 이름(옮기기 전 버전의 노드 이름, 없으면 키)
   * @param fromVersionNo 옮기기 전 버전 번호
   * @param toVersionNo 이 건이 실제로 옮겨 간(옮길) 버전 번호 — 일괄 도중 새 게시가 끼어도 건마다 맞게 알린다(거절 건은 대상 읽기 때의 최신 번호)
   * @param reasons 거절 이유(옮긴 건은 빈 목록)
   */
  public record Item(
      long runId,
      String issueKey,
      String title,
      String currentNode,
      String currentNodeName,
      int fromVersionNo,
      int toVersionNo,
      List<MigrationReason> reasons) {}
}
