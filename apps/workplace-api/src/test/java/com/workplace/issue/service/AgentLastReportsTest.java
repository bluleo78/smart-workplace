package com.workplace.issue.service;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.ai.AgentLastReports;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * AgentLastReports 구현 통합 테스트(WP-3006) — AI 의 마지막 진행 보고 시각은 끝나지 않은 행 중 시작 전(SUBMITTED)이 아닌 행의
 * updated_at 최댓값이다. heartbeat_at 은 보지 않고, 끝난 행·SUBMITTED 행은 세지 않으며, 보고가 없으면 키가 없다.
 */
@Transactional
class AgentLastReportsTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired AgentLastReports lastReports;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectService projectService;

  long humanId;
  long agentId;
  long issueA;
  long issueB;

  /** 사람·AI 사용자와 같은 프로젝트의 이슈 2건 — 진행 중 행은 (이슈, 작업자) 당 1건이라 행마다 이슈를 나눈다. */
  @BeforeEach
  void setUp() {
    humanId = TestFixtures.createHuman(dsl);
    agentId = TestFixtures.createAgentNoToken(dsl);
    String key = TestFixtures.uniqueProjectKey("L");
    var project = projectService.create(humanId, new CreateProjectRequest(key, "PL-" + key, "x"));
    issueA =
        IssueSeeds.insert(
                issueRepository, baseDsl, project.id(), 1, "a", null, "MID", null, humanId)
            .id();
    issueB =
        IssueSeeds.insert(
                issueRepository, baseDsl, project.id(), 2, "b", null, "MID", null, humanId)
            .id();
  }

  private Instant ago(long hours, long minutes) {
    return Instant.now()
        .minus(hours, ChronoUnit.HOURS)
        .minus(minutes, ChronoUnit.MINUTES)
        .truncatedTo(ChronoUnit.MICROS);
  }

  /** 행 시드 — endedAt/heartbeat 가 null 이면 비운다. */
  private void row(
      long issue, String state, Instant updatedAt, Instant heartbeat, Instant endedAt) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issue)
        .set(AGENT_WORK.WORKER_ID, agentId)
        .set(AGENT_WORK.TOOL, "claude-code")
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.UPDATED_AT, updatedAt.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.STATE_CHANGED_AT, updatedAt.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.HEARTBEAT_AT, heartbeat == null ? null : heartbeat.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.ENDED_AT, endedAt == null ? null : endedAt.atOffset(ZoneOffset.UTC))
        .execute();
  }

  /** 작업 중 행이 11시간 전이고 다른 행이 1분 전에 끝났어도, 끝난 행은 세지 않아 11시간 전 값이다. */
  @Test
  void lastReportAt_ignoresEndedRows() {
    Instant old = ago(11, 0);
    row(issueA, "WORKING", old, null, null);
    Instant recent = ago(0, 1);
    row(issueB, "COMPLETED", recent, null, recent);

    assertThat(lastReports.lastReportAt(List.of(agentId))).containsEntry(agentId, old);
  }

  /** 작업 예정(SUBMITTED)만 있으면 AI 가 아직 보고한 적이 없으므로 키가 없다. */
  @Test
  void lastReportAt_submittedOnly_hasNoKey() {
    row(issueA, "SUBMITTED", ago(0, 1), null, null);

    assertThat(lastReports.lastReportAt(List.of(agentId))).doesNotContainKey(agentId);
  }

  /** 하트비트가 최근이어도 보고 시각은 updated_at 이다 — 하트비트는 상태 보고가 아니다. */
  @Test
  void lastReportAt_ignoresHeartbeat() {
    Instant old = ago(11, 0);
    row(issueA, "WORKING", old, ago(0, 1), null);

    assertThat(lastReports.lastReportAt(List.of(agentId))).containsEntry(agentId, old);
  }

  /** 진행 중 행이 여럿이면 가장 최근 보고 시각이다. */
  @Test
  void lastReportAt_takesMaxAcrossOpenRows() {
    row(issueA, "WORKING", ago(5, 0), null, null);
    Instant newer = ago(2, 0);
    row(issueB, "BLOCKED", newer, null, null);

    assertThat(lastReports.lastReportAt(List.of(agentId))).containsEntry(agentId, newer);
  }

  /** 사람 차례(REVIEW·INPUT_REQUIRED·AUTH_REQUIRED·PAUSED)로 멈춘 행만 있으면 AI 의 보고로 치지 않아 키가 없다. */
  @Test
  void lastReportAt_humanWaitingOnly_hasNoKey() {
    row(issueA, "REVIEW", ago(0, 1), null, null);
    row(issueB, "INPUT_REQUIRED", ago(0, 1), null, null);

    assertThat(lastReports.lastReportAt(List.of(agentId))).doesNotContainKey(agentId);
  }

  /** AI 가 일하는 상태(WORKING·BLOCKED·WAITING·SCHEDULED)는 각각 보고로 센다. */
  @Test
  void lastReportAt_countsAgentWorkingStates() {
    for (String state : List.of("WORKING", "BLOCKED", "WAITING", "SCHEDULED")) {
      dsl.deleteFrom(AGENT_WORK).where(AGENT_WORK.WORKER_ID.eq(agentId)).execute();
      Instant at = ago(3, 0);
      row(issueA, state, at, null, null);

      assertThat(lastReports.lastReportAt(List.of(agentId))).containsEntry(agentId, at);
    }
  }

  /** 종료(DONE) 이슈에 남은 진행 중 행은 작업이 아니라 세지 않는다 — 열린 이슈의 행만 센다. */
  @Test
  void lastReportAt_ignoresRowsOnClosedIssues() {
    Instant open = ago(6, 0);
    row(issueA, "WORKING", open, null, null);
    row(issueB, "WORKING", ago(0, 1), null, null);
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "DONE"))
        .where(ISSUE.ID.eq(issueB))
        .execute();

    assertThat(lastReports.lastReportAt(List.of(agentId))).containsEntry(agentId, open);
  }

  /** 빈 id 목록은 빈 맵 — 쿼리를 내지 않는다. */
  @Test
  void lastReportAt_emptyIds_returnsEmpty() {
    assertThat(lastReports.lastReportAt(List.of())).isEmpty();
  }
}
