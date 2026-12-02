package com.workplace.issue.dto;

import com.workplace.global.ai.AgentDifficulty;
import com.workplace.global.ai.AgentRuntimeSummary;
import com.workplace.global.ai.DifficultySource;
import java.time.Instant;
import java.util.List;

/**
 * AI 가용성 조회 응답(WP-2247) — 개발자를 고르는 팀장 AI 가 후보 AI 의 접속·런타임·자리·진행 중 작업 수와 서버 판정을 한 번에 읽는다. 숫자 userId
 * 와 막힘 사유 글은 싣지 않는다(username 으로만 가리키고, 막힘은 참·거짓만).
 *
 * @param agents 요청 순서대로, 이 워크스페이스 활성 AI 로 풀린 것만
 * @param notFound 풀리지 않은 이름(사람·다른 워크스페이스·없음·비활성) — 요청한 글자 그대로
 */
public record AgentAvailabilityResponse(List<Agent> agents, List<String> notFound) {

  /** 판정 까닭 — 처음 맞는 것 하나. 맞는 것이 없으면 null(배정 가능). */
  public static final String REASON_STOPPED = "STOPPED";

  public static final String REASON_OFFLINE = "OFFLINE";
  public static final String REASON_NOT_ACCEPTING = "NOT_ACCEPTING";
  public static final String REASON_SLOTS_FULL = "SLOTS_FULL";

  /**
   * AI 한 명.
   *
   * @param lastSeenAt 마지막 접속(알림 구독) 시각 — 기록이 없으면 null
   * @param online 외부(EXTERNAL) AI 만 15분 안 접속이면 true — 서버 안(INTERNAL) AI 는 null
   * @param activeWorkCount 모든 프로젝트의 진행 중 작업 수(작업 중·대기 중·답변 필요·시작 전, 무소식 제외)
   * @param tool 실행 도구 — Works 가 띄우면 템플릿 이름, 아니면 가장 최근 작업 보고의 도구(없으면 null)
   * @param model 실행 설정의 model(없으면 null)
   * @param assignable 지금 일을 맡겨도 되는가
   * @param reason assignable=false 일 때의 까닭(STOPPED|OFFLINE|NOT_ACCEPTING|SLOTS_FULL), 아니면 null
   * @param maxDifficulty 맡을 수 있는 난이도(WP-2245) — 저장 값, 없으면 tool 기준 기본값(HIGH|MID|LOW)
   * @param maxDifficultySource 저장 값이면 SET, 기본값이면 DEFAULT
   */
  public record Agent(
      String username,
      String name,
      String agentRuntime,
      Instant lastSeenAt,
      Boolean online,
      Runtime runtime,
      Slots slots,
      int activeWorkCount,
      String tool,
      String model,
      boolean assignable,
      String reason,
      AgentDifficulty maxDifficulty,
      DifficultySource maxDifficultySource) {}

  /**
   * 실행 설정 요약 — Works 가 띄우는(실행 설정 행이 있는) AI 면 managed=true.
   *
   * @param desired 원하는 상태 RUN|STOP — managed 가 아니면 null
   * @param phase runner 가 보고한 단계 — managed 가 아니면 null
   * @param acceptNewWork 새 작업을 받는지 — managed 가 아니면 true 로 본다
   * @param paneBlocked 지금 Pod 의 칸이 막혀 못 뜬 상태인지(막힘 글은 싣지 않는다)
   */
  public record Runtime(
      boolean managed, String desired, String phase, boolean acceptNewWork, boolean paneBlocked) {

    /** 실행 설정 요약에서 만든다 — 설정 행이 없으면(null) 비managed 기본값: 새 작업을 받고 칸은 막히지 않은 것으로 본다. */
    public static Runtime of(AgentRuntimeSummary s) {
      if (s == null) return new Runtime(false, null, null, true, false);
      return new Runtime(true, s.desired(), s.phase(), s.acceptNewWork(), s.paneBlocked());
    }
  }

  /** 동시 진행 자리 — AI 본인 조회(get_member("me")) 와 같은 값. */
  public record Slots(int used, int limit) {}
}
