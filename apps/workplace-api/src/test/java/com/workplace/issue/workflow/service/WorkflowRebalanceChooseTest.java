package com.workplace.issue.workflow.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.ai.AgentDifficulty;
import com.workplace.global.ai.DifficultySource;
import com.workplace.issue.dto.AgentAvailabilityResponse.Agent;
import com.workplace.issue.dto.AgentAvailabilityResponse.Runtime;
import com.workplace.issue.dto.AgentAvailabilityResponse.Slots;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * WP-2778 받을 AI 고르기({@link WorkflowRebalanceService#choose}) — 받을 수 있는 후보 중 난이도 낮은 순 → 진행 중 작업 수 적은
 * 순 → 후보 목록 순. 후보 목록 순서는 통합 시험에서 정하기 어려워(프로젝트 활성 구성원 순서) 순수 함수로 확인한다.
 */
class WorkflowRebalanceChooseTest {

  private static final Agent ORIGINAL = agent("orig", AgentDifficulty.MID, 0, null, "EXTERNAL");

  @Test
  @DisplayName("등급이 다르면 원래 AI 이상 중 가장 낮은 등급을 고른다(목록 앞의 높은 등급보다)")
  void lowestGradeFirst() {
    Map<Long, Agent> avail =
        Map.of(
            1L, agent("high", AgentDifficulty.HIGH, 0, null, "EXTERNAL"),
            2L, agent("mid", AgentDifficulty.MID, 0, null, "EXTERNAL"));
    assertThat(WorkflowRebalanceService.choose(List.of(1L, 2L), avail, id -> 0, ORIGINAL))
        .isEqualTo(2L);
  }

  @Test
  @DisplayName("등급이 같으면 진행 중 작업 수가 적은 AI 를 고른다(회차 누적 load 기준)")
  void leastLoadedOfSameGrade() {
    Map<Long, Agent> avail =
        Map.of(
            1L, agent("busy", AgentDifficulty.MID, 1, null, "EXTERNAL"),
            2L, agent("idle", AgentDifficulty.MID, 0, null, "EXTERNAL"));
    assertThat(
            WorkflowRebalanceService.choose(
                List.of(1L, 2L), avail, id -> avail.get(id).activeWorkCount(), ORIGINAL))
        .isEqualTo(2L);
  }

  @Test
  @DisplayName("등급·작업 수가 같으면 후보 목록 앞의 AI 를 고른다")
  void tieKeepsCandidateOrder() {
    Map<Long, Agent> avail =
        Map.of(
            1L, agent("x", AgentDifficulty.MID, 0, null, "EXTERNAL"),
            2L, agent("y", AgentDifficulty.MID, 0, null, "EXTERNAL"));
    assertThat(WorkflowRebalanceService.choose(List.of(2L, 1L), avail, id -> 0, ORIGINAL))
        .isEqualTo(2L);
    assertThat(WorkflowRebalanceService.choose(List.of(1L, 2L), avail, id -> 0, ORIGINAL))
        .isEqualTo(1L);
  }

  @Test
  @DisplayName("받을 수 없는 후보(낮은 등급·꺼짐·서버 안 AI·자리 참)만 있으면 null")
  void noneEligible() {
    Map<Long, Agent> avail =
        Map.of(
            1L, agent("low", AgentDifficulty.LOW, 0, null, "EXTERNAL"),
            2L, agent("stopped", AgentDifficulty.HIGH, 0, "STOPPED", "EXTERNAL"),
            3L, agent("internal", AgentDifficulty.HIGH, 0, null, "INTERNAL"),
            4L, agent("full", AgentDifficulty.HIGH, 2, null, "EXTERNAL"));
    assertThat(
            WorkflowRebalanceService.choose(
                List.of(1L, 2L, 3L, 4L, 5L),
                avail,
                id -> avail.get(id).activeWorkCount(),
                ORIGINAL))
        .isNull();
  }

  @Test
  @DisplayName("자리가 찬 AI(SLOTS_FULL — AUTH_REQUIRED 로 used=limit, 진행 중 작업 0)는 고르지 않는다")
  void slotsFullNeverChosen() {
    Agent full =
        new Agent(
            "full",
            "full",
            "EXTERNAL",
            null,
            null,
            new Runtime(true, "RUN", "RUNNING", true, false),
            new Slots(1, 1),
            0,
            "claude-code",
            null,
            false,
            "SLOTS_FULL",
            AgentDifficulty.MID,
            DifficultySource.SET);
    assertThat(WorkflowRebalanceService.choose(List.of(1L), Map.of(1L, full), id -> 0, ORIGINAL))
        .isNull();
  }

  /** 자리 상한 2 의 AI 가용성 — 등급·진행 중 작업 수·판정 까닭·실행 방식만 시험마다 정한다. */
  private static Agent agent(
      String name, AgentDifficulty grade, int active, String reason, String runtime) {
    return new Agent(
        name,
        name,
        runtime,
        null,
        null,
        new Runtime(true, "RUN", "RUNNING", true, false),
        new Slots(active, 2),
        active,
        "claude-code",
        null,
        reason == null,
        reason,
        grade,
        DifficultySource.SET);
  }
}
