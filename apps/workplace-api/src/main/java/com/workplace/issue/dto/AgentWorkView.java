package com.workplace.issue.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.workplace.global.dto.UserSummary;
import com.workplace.issue.repository.AgentWorkRepository.AgentWorkWithWorker;
import java.time.Instant;

/**
 * 이슈 응답에 싣는 AI 작업 1건(WP-377) — 보통 진행 중 작업이고, AI 위임 작업 「완료」 보기에서만 가장 최근 종료 작업이 대표로 실린다(WP-396).
 * stale 은 "무소식" 표시용 — 작업 중인데 일정 시간 보고가 없는 경우만 true(답변 필요·검토 필요 등 사람이 기다리는 상태는 보고가 없는 게 정상이라 경고하지
 * 않는다). overdue(WP-450)는 다음 회차 대기인데 예정 시각이 그만큼 지나도록 시작하지 않은 경우만 true. tool 은 아직 착수 전(SUBMITTED)이라
 * 도구를 모르면 null 일 수 있다.
 */
public record AgentWorkView(
    UserSummary worker,
    /** 수행 도구 — SUBMITTED 처럼 아직 모르면 null. */
    String tool,
    String state,
    String note,
    Integer progress,
    Integer stepsDone,
    Integer stepsTotal,
    Instant startedAt,
    Instant updatedAt,
    boolean stale,
    boolean overdue,
    /**
     * 시작 보고 없음(WP-3006) — 작업 예정(SUBMITTED)인데 일정 시간 넘게 AI 가 시작 보고를 하지 않은 경우만 true. 작업 중 무소식(stale)과
     * 달리 아직 시작도 안 한 상태라 화면이 따로 알린다.
     */
    boolean unreported,
    /**
     * 담당 AI 오프라인(WP-3006) — 작업자가 외부 AI 이고 지금 연결이 끊긴 경우만 true. 서버 안 AI·사람·연결 중이면 false. 진행 중 행에만 채우고
     * 종료 행은 늘 false.
     */
    boolean workerOffline,
    /** 끊긴 시각 — 오프라인이고 시각을 알 때만 있고(한 번도 연결 없음·하루 넘게 지남은 모름) 아니면 JSON 에서 생략. */
    @JsonInclude(JsonInclude.Include.NON_NULL) Instant workerOfflineSince,
    /** 종료 시각 — 종료 작업(AI 위임 작업 「완료」 보기의 대표)만 있고 진행 중이면 JSON 에서 생략(WP-396). */
    @JsonInclude(JsonInclude.Include.NON_NULL) Instant endedAt,
    /** 다음 실행 시각 — 다음 회차 대기(SCHEDULED)이고 시각을 정했을 때만 있고 아니면 JSON 에서 생략(WP-450). */
    @JsonInclude(JsonInclude.Include.NON_NULL) Instant nextRunAt,
    /**
     * 조회자가 이 행(무소식·지난 예정)을 「작업 기록 정리」로 닫을 수 있는지(WP-2834) — 정리 API 와 같은 규칙. 정리할 행이 아니면 늘 false 이고,
     * 목록 조립 (assembleItems)이 정리할 행에 한해 채운다.
     */
    boolean viewerCanCancel) {

  /**
   * 저장 행 + 작업자 → 뷰. stale·overdue·unreported 는 DB 시계로 조회 시 계산된 값을 그대로 쓴다(앱 서버 시계 차이 배제).
   * workerOffline 은 여기서 false 이고 진행 중 목록 조립이 얹는다.
   */
  public static AgentWorkView of(AgentWorkWithWorker w) {
    var r = w.work();
    return new AgentWorkView(
        w.worker(),
        r.tool(),
        r.state(),
        r.note(),
        r.progress(),
        r.stepsDone(),
        r.stepsTotal(),
        r.startedAt(),
        r.updatedAt(),
        w.stale(),
        w.overdue(),
        w.unreported(),
        false,
        null,
        r.endedAt(),
        r.nextRunAt(),
        false);
  }

  /** 「작업 기록 정리」 대상인지(WP-2834) — 무소식(stale)이거나 지난 예정(overdue)인 진행 행. 판정 대상을 가르는 한 곳이다. */
  public boolean cleanable() {
    return stale || overdue;
  }

  /** 정리 가능 여부만 바꾼 사본(WP-2834) — 권한은 조회자마다 달라 저장 행에서 만든 뷰에 목록 조립이 나중에 얹는다. */
  public AgentWorkView withViewerCanCancel(boolean v) {
    return new AgentWorkView(
        worker,
        tool,
        state,
        note,
        progress,
        stepsDone,
        stepsTotal,
        startedAt,
        updatedAt,
        stale,
        overdue,
        unreported,
        workerOffline,
        workerOfflineSince,
        endedAt,
        nextRunAt,
        v);
  }

  /** 담당 AI 오프라인 여부만 바꾼 사본(WP-3006) — 연결 상태는 DB 의 다른 표라 저장 행에서 만든 뷰에 서비스가 한 번에 모아 얹는다. */
  public AgentWorkView withWorkerOffline(boolean offline, Instant since) {
    return new AgentWorkView(
        worker,
        tool,
        state,
        note,
        progress,
        stepsDone,
        stepsTotal,
        startedAt,
        updatedAt,
        stale,
        overdue,
        unreported,
        offline,
        since,
        endedAt,
        nextRunAt,
        viewerCanCancel);
  }
}
