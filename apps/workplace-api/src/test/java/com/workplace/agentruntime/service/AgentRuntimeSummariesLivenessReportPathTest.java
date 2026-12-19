package com.workplace.agentruntime.service;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.agentruntime.dto.AgentPaneReportRequest;
import com.workplace.agentruntime.dto.AgentState;
import com.workplace.agentruntime.dto.AgentStatusReportRequest;
import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.dto.RunnerObservedAgent;
import com.workplace.agentruntime.dto.RunnerObservedRequest;
import com.workplace.agentruntime.dto.RunnerPrincipal;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.agentruntime.repository.AgentRuntimeSlotRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSlotRepository.Slot;
import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2760 실제 보고 경로 시험 — 「칸 막힘 보고는 {@code agent_reported_at} 을 올리지 않는다」는 성질을, 행을 직접 고치지 않고 실제 보고
 * 경로(runner 관찰 보고 → {@link AgentPaneReportService} 막힘 보고)로 DB 상태를 만든 뒤 {@link
 * AgentRuntimeSummaries#recordLiveness} 로 검증한다. 운영 코드는 바꾸지 않는다 — 재장애 판정(WP-2756)이 기대는 전제를 잠그는 시험이라,
 * 실패하면 시험이 아니라 전제(막힘 보고가 보고 시각을 올리지 않음)가 깨진 것이다.
 *
 * <p>시각은 실제 {@code OffsetDateTime.now()} 기준 상대값으로 잡는다(T0 = 지금에서 유예 관계에 맞게 뺀 값) — 운영 코드에 시계를 주입하지
 * 않는다. 시드 순서: 첫 장애 시각 칸({@code setSince} — dsl — 행을 직접 쓰는 유일한 예외) → runner 관찰 보고(새 Pod {@code
 * started_at}·정체) → 막힘 보고 → {@code recordLiveness(표본 시각)}. 시험 2 는 유예 안 상태 보고 1회를, 시험 3(대조)은 시작+유예
 * 이후 상태 보고 1회를 더한다. 표본 시각은 늘 마지막 보고 뒤(지금 +1분)에 둬 실제로 일어날 수 있는 순서를 지킨다 — 상태 보고가 시각 인자 없이 서버 지금으로
 * 찍히므로 그보다 앞선 표본은 있을 수 없는 시간선이다. 시드 헬퍼는 세 시험이 함께 쓴다.
 */
@Transactional
class AgentRuntimeSummariesLivenessReportPathTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired AgentRuntimeSettingRepository settings;
  @Autowired AgentRuntimeSlotRepository slots;
  @Autowired AgentRuntimeSummaries summaries;
  @Autowired RunnerDesiredStateService runnerService;
  @Autowired AgentPaneReportService paneReportService;
  @Autowired AgentStatusReportService statusReportService;

  private long agent;
  private long locationId;

  /** 실행 설정 하나(켜짐) + 기본 위치 시드 — 칸(not_running_since)·started_at 은 각 시험이 실제 경로로 만든다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    long admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    // 첫 위치는 자동으로 기본 위치 — 위치를 지정하지 않은 실행 설정이 이 위치의 runner 관찰 보고에 걸린다.
    var first = locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));
    locationId = first.location().id();
    agent = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    settingService.put(
        admin, agent, new PutAgentRuntimeSettingRequest("claude-code", null, Map.of(), null));
    settingService.start(admin, agent);
  }

  /**
   * 완료 기준 1 — 새 Pod 가 뜨자마자 막힘: 칸 T0, 시작 T0+1분, 막힘 보고 3회 → agent_reported_at 이 시작+유예 이하·null, 칸은 T0
   * 유지.
   */
  @Test
  void paneBlockReports_rightAfterPodStart_keepsSince() {
    // T0 = 지금 − 14분 — 표본(T0+15분)이 막힘 보고(지금) 바로 뒤에 오게 한다. DB(timestamptz)는 마이크로초라 나노 자릿수를 버려 읽어 온
    // 값과 어긋나지 않게 µs 로 끊는다.
    OffsetDateTime T0 = OffsetDateTime.now().minusMinutes(14).truncatedTo(ChronoUnit.MICROS);
    OffsetDateTime podStartedAt = T0.plusMinutes(1);

    // 시드 순서 1 — 첫 장애 시각. 행을 직접 고치는 것은 이 칸 하나뿐이다(계획의 예외 허용).
    setSince(T0);

    // 시드 순서 2 — 새 Pod 를 runner 관찰 보고로 만든다: started_at(T0+1분)·정체(uid-1)가 이 경로에서 나와야 한다.
    observedNewPod(podStartedAt, "uid-1");

    // 시드 순서 3 — 막힘 보고 3회. 막힘 보고는 pane_blocked_at 을 서버 now 로 덮어쓰므로(시계 주입 금지), 회차 사이에 설정 행을 읽어
    // 시각이 흐른 것을 확인한다 — 완료 기준의 「서로 다른 시각으로 세 번 이상」을 여기서 만든다(설계 「정한 것」).
    // 완료 기준 4 (막힘 보고 전) — 아직 막힘 보고를 하기 전이므로 칸 행 reported_at 이 비어 있어야 한다(전후 비교의 「전」 기준선).
    assertThat(slotReportedAtMax()).isNull();
    blockPane("로그인 확인 대기", podStartedAt, "uid-1");
    OffsetDateTime blocked1 = settings.find(agent).orElseThrow().paneBlockedAt();
    waitClockTick();
    blockPane("로그인 확인 대기", podStartedAt, "uid-1");
    OffsetDateTime blocked2 = settings.find(agent).orElseThrow().paneBlockedAt();
    waitClockTick();
    blockPane("로그인 확인 대기", podStartedAt, "uid-1");
    OffsetDateTime blocked3 = settings.find(agent).orElseThrow().paneBlockedAt();
    assertThat(blocked1).isNotNull();
    assertThat(blocked2).isAfter(blocked1);
    assertThat(blocked3).isAfter(blocked2);

    // 막힘 보고는 칸 행(agent_runtime_slot)을 만들지도 밀지도 않는다 — agent_reported_at 은 칸 행 reported_at 의 최대값이라
    // 이 자리에 행이 생기거나 시각이 바뀌면 그 값이 오른다.
    assertThat(slotReportedAtMax()).isNull();

    // 시드 순서 4~5 — 이 시험에는 상태 보고가 없으므로 agent_reported_at 은 비어 있어야 한다: 막힘 보고가 어떤 시각도 그 값에
    // 쓰지 않는다는 완료 기준 1의 첫 단언(유예 안 값이라도 생기면 회귀다).
    assertThat(reportedAt()).isNull();

    // T0+15분 회차 — 막힌 Pod 은 살아 있지 않다(desired RUN·phase RUNNING 이어도 칸 막힘). 칸은 처음 본 시각 T0 그대로여야 한다:
    // 시작이 유예 안(10분)이라도 살아 있는 Pod 로 오인해 비워서는 안 되고, 막힘 보고가 유예 이상 살아 있었다는 흔적(agent_reported_at)을
    // 남겨 샘플 사이 재장애로 다시 세지도 않아야 한다.
    summaries.recordLiveness(T0.plusMinutes(15).toInstant());
    // 칸이 지워졌다면(회귀) NPE 대신 읽기 쉬운 단언 실패로 보이게 한다.
    assertThat(since()).isNotNull();
    assertThat(since().toInstant()).isEqualTo(T0.toInstant());
  }

  /**
   * 완료 기준 2 — 유예 안 상태 보고 1회 뒤 막힘: 칸 T0, 새 Pod(T0+1분) 관찰 → 상태 보고 1회(유예 안 — 이 보고가 agent_reported_at 을
   * 올리는 유일한 경로) → 막힘 보고 3회 → agent_reported_at 은 상태 보고 시각 그대로여야 한다(막힘 보고 3회가 값을 흔들지 않음). 같은 시험에서 완료
   * 기준 4 도 본다: 막힘 보고 전후 칸 행(agent_runtime_slot) reported_at 이 변하지 않는다. 마지막으로 recordLiveness(T0+11분)
   * 을 불러 첫 장애 시각 T0 가 그대로 남는지 확인한다 — 상태 보고가 유예 안이라 「살아 있었던 흔적」이 아니어서, 막힌 칸은 재장애로 다시 세지지 않는다. 막힘 보고가
   * 시각을 올리는 회귀는 이 마지막 단계가 아니라 앞의 전후 비교({@code afterBlock == afterStatus})가 잡는다 — 지금을 올려도 시작+유예보다
   * 앞이라 판정은 그대로다.
   */
  @Test
  void statusReportThenBlock_keepsSinceAndSlotReportedAt() {
    // T0 = 지금 − 10분(micro 로 절사 — DB(timestamptz) 가 micro 단위라 읽어 온 값과 어긋나지 않게). 「유예 안 상태 보고」를 만드려면
    // 상태 보고 시각(≈지금)이 시작(T0+1분)+RECOVERY_GRACE(10분) = 지금+1분 보다 앞서야 하고, 표본(T0+11분 = 지금+1분)은 마지막
    // 막힘 보고 뒤여야 한다 — 둘을 함께 채우는 값이다. 시작+유예 이후 보고면 livedThroughGraceAfter 가 참이 되어 recordLiveness
    // 가 since 를 다시 세고 완료 기준 2 의 단언이 깨진다.
    OffsetDateTime T0 = OffsetDateTime.now().minusMinutes(10).truncatedTo(ChronoUnit.MICROS);
    OffsetDateTime podStartedAt = T0.plusMinutes(1);

    // 시드 순서 1 — 첫 장애 시각(행을 직접 고치는 유일한 예외, 시험 1 과 같은 헬퍼).
    setSince(T0);

    // 시드 순서 2 — 새 Pod 를 runner 관찰 보고로 만든다(시각·정체). started_at 이 실제로 채워졌는지 먼저 확인한다 — 안 채워져도
    // livedThroughGraceAfter 가 started_at 없이는 거짓이라 단언이 빈 값으로 통과하는 허수 검증이 될 수 있다(시험 1 과 같은 방어).
    observedNewPod(podStartedAt, "uid-1");

    // 시드 순서 3 — 상태 보고 1회(WP 칸 IDLE): 칸 행 reported_at 을 서버 now 로 올리는 agent_reported_at 의 유일한
    // 경로다(slots.upsert).
    // 이 값이 실제로 올라야(비어 있지 않아야) 「막힘 보고 3회가 그 값을 흔들지 않는다」(완료 기준 2)가 의미를 갖는다.
    reportIdle(podStartedAt, "uid-1");
    OffsetDateTime afterStatus = reportedAt();
    assertThat(afterStatus).isNotNull();
    // 「유예 안」 고정 — 상태 보고가 시작+RECOVERY_GRACE 이후면 살아 있었던 흔적이 되어 recordLiveness 가 다시 세므로, 이 시험의
    // 전제(유예 안 보고) 자체를 여기서 잡는다.
    assertThat(afterStatus.isBefore(podStartedAt.plus(AgentRuntimeSummariesImpl.RECOVERY_GRACE)))
        .isTrue();

    // 완료 기준 4 — 막힘 보고 전 칸 행 reported_at 을 칸별로 읽는다(칸별 값이 같으면 최대값도 같다 — 최대값만으로는 한 칸이 오르고
    // 다른 칸이 내려도 같을 수 있다).
    Map<String, OffsetDateTime> slotTimesBefore = slotReportedAtByKey();

    // 시드 순서 4 — 막힘 보고 3회(실제 AgentPaneReportService 경로). pane_blocked_at 을 서버 now 로 덮는 것은 이 시험의 대상이
    // 아니다 — 칸 행 reported_at 과 agent_reported_at 은 그대로 남아야 한다.
    blockPane("로그인 확인 대기", podStartedAt, "uid-1");
    blockPane("로그인 확인 대기", podStartedAt, "uid-1");
    blockPane("로그인 확인 대기", podStartedAt, "uid-1");
    OffsetDateTime afterBlock = reportedAt();
    Map<String, OffsetDateTime> slotTimesAfter = slotReportedAtByKey();

    // 완료 기준 2 — 막힘 보고 3회가 상태 보고가 올린 agent_reported_at 을 흔들지 않는다(전후 동일).
    assertThat(afterBlock).isEqualTo(afterStatus);
    // 완료 기준 4 — 막힘 보고는 칸 행 reported_at 을 쓰지 않는다(칸별 값 전후 동일).
    assertThat(slotTimesBefore).isEqualTo(slotTimesAfter);

    // T0+11분 회차 — 막힌 Pod 은 살아 있지 않다(desired RUN·phase RUNNING 이어도 칸 막힘). 상태 보고가 유예 안이라 살아 있었던
    // 근거가 아니므로 칸은 첫 장애 시각 T0 그대로여야 한다.
    summaries.recordLiveness(T0.plusMinutes(11).toInstant());
    // 칸이 지워졌다면(회귀) NPE 대신 읽기 쉬운 단언 실패로 보이게 한다.
    assertThat(since()).isNotNull();
    assertThat(since().toInstant()).isEqualTo(T0.toInstant());
  }

  /**
   * 완료 기준 3 — 유예 이상 산 뒤의 새 장애(대조): 칸 T0, 새 Pod(T0+1분) 관찰 → 상태 보고 1회가 시작+RECOVERY_GRACE 이후에 찍히도록 T0
   * 를 지금 −24분 으로 잡는다 → 막힘 보고 1회 → recordLiveness(T0+25분) 이 「샘플 사이에 한 번 회복했다 새로 멈춘 것」으로 보고 칸을 T0+25분
   * 으로 다시 세야 한다. 시험 1·2 가 유예 안 보고로 칸을 지키는 쪽이라면 이 시험은 반대쪽 — 유예 이상 보고가 있으면 실제로 재치는지 잡는 대조라, 1·2 가
   * 「아무것도 못 잡는 시험」이 아님을 보인다.
   */
  @Test
  void statusReportAfterGrace_thenBlock_restampsNow() {
    // T0 = 지금 − 24분(micro 로 절사 — DB(timestamptz) 가 micro 단위라 읽어 온 값과 어긋나지 않게). 상태 보고는 시각 인자가 없고
    // 서버가 호출 시각(지금)으로 찍으므로(AgentStatusReportService.report 안의 OffsetDateTime.now())
    // 시작(T0+1분)+유예(10분)
    // = 지금 −13분 보다 뒤에 온다. 표본(T0+25분 = 지금+1분)은 그 상태 보고와 막힘 보고 뒤에 와 실제로 일어날 수 있는 순서다.
    OffsetDateTime T0 = OffsetDateTime.now().minusMinutes(24).truncatedTo(ChronoUnit.MICROS);
    OffsetDateTime podStartedAt = T0.plusMinutes(1);

    // 시드 순서 1 — 첫 장애 시각(행을 직접 고치는 유일한 예외, 시험 1·2 과 같은 헬퍼).
    setSince(T0);

    // 시드 순서 2 — 새 Pod 를 runner 관찰 보고로 만든다(시각·정체). started_at 이 실제로 채워졌는지 먼저 확인한다 —
    // livedThroughGraceAfter 가 빈 started_at 에는 거짓이라, 안 채워져도 뒤 단언이 통과할 수 있는 허수 검증을 막는 시험 1·2 와 같은
    // 방어.
    observedNewPod(podStartedAt, "uid-1");

    // 시드 순서 3 — 상태 보고 1회: agent_reported_at 을 올리는 유일의 경로(slots.upsert → 칸 행 reported_at = 서버 지금).
    reportIdle(podStartedAt, "uid-1");
    OffsetDateTime afterStatus = reportedAt();
    assertThat(afterStatus).isNotNull();
    // 「유예 이상」 고정 — 시험 2 의 유예 안 단언과 정반대 전제: 시작+RECOVERY_GRACE 이후 보고여야 livedThroughGraceAfter 가 참이
    // 되어 recordLiveness 가 칸을 다시 세는 이 시험의 근거가 성립한다(전제가 여기서 어긋나면 뒤의 재세기 단언이 허수가 된다).
    assertThat(afterStatus.isBefore(podStartedAt.plus(AgentRuntimeSummariesImpl.RECOVERY_GRACE)))
        .isFalse();

    // 시드 순서 4 — 막힘 보고 1회(실제 AgentPaneReportService 경로): 칸이 막혀 desired RUN·phase RUNNING 이어도 살아 있지
    // 않은
    // 상태(판정의 running=false)를 만든다 — recordLiveness 가 「비우기」가 아니라 「다시 세기」 갈래를 걷게 하기 위한 장치다.
    blockPane("로그인 확인 대기", podStartedAt, "uid-1");

    // T0+25분 회차 — 유예 이상 살아 있었다 회복한 뒤(상태 보고) 곧 막힌 새 장애: 살아 있었던 흔적(시작+유예 이후 보고)이 남아 있으니
    // 칸을 처음 본 시각 T0 가 아니라 지금(T0+25분)으로 다시 세어야 한다. 유예 안 보고였던 시험 1·2 와 갈라지는 이 지점이 대조의 값이다.
    summaries.recordLiveness(T0.plusMinutes(25).toInstant());
    // 칸이 지워졌다면(회귀) NPE 대신 읽기 쉬운 단언 실패로 보이게 한다.
    assertThat(since()).isNotNull();
    assertThat(since().toInstant()).isEqualTo(T0.plusMinutes(25).toInstant());
  }

  /**
   * runner 관찰 보고 1회 — 새 Pod 의 시작 시각(started_at)과 정체(observed_pod_uid)를 서비스 경로로만 만든다(행 직접 쓰기 없음). 관찰
   * generation 을 지금 설정 generation 으로 싣는다 — 실제 runner 가 Pod 환경변수로 받는 값이다.
   */
  private void observedNewPod(OffsetDateTime podStartedAt, String podUid) {
    long generation = settings.find(agent).orElseThrow().generation();
    runnerService.observed(
        new RunnerPrincipal(1L, locationId),
        new RunnerObservedRequest(
            List.of(
                new RunnerObservedAgent(
                    agent,
                    generation,
                    "RUNNING",
                    null,
                    null,
                    null,
                    podStartedAt,
                    null,
                    podUid,
                    null,
                    null))));
    // 관찰이 started_at·정체를 실제로 채웠는지 바로 확인한다 — 안 채우면 뒤 단언이 빈 값으로 통과하는 허수 검증이 된다.
    assertObservedPod(podStartedAt, podUid);
  }

  /**
   * runner 관찰 보고가 started_at·observed_pod_uid 를 실제로 채웠는지 확인한다 — 안 채우면 뒤 단언이 빈 값으로 통과하는 허수 검증이 된다.
   */
  private void assertObservedPod(OffsetDateTime podStartedAt, String podUid) {
    Row observedRow = settings.find(agent).orElseThrow();
    assertThat(observedRow.startedAt()).isNotNull();
    assertThat(observedRow.startedAt().toInstant()).isEqualTo(podStartedAt.toInstant());
    assertThat(observedRow.observedPodUid()).isEqualTo(podUid);
  }

  /**
   * 서버 시계가 마이크로초 한 칸 이상 넘어갈 때까지 기다린다 — 연달아 부른 막힘 보고가 같은 µs 에 찍혀(pane_blocked_at 이 DB 에서 µs 로 끊김)
   * 「서로 다른 시각」 단언이 가끔 깨지지 않게.
   */
  private static void waitClockTick() {
    OffsetDateTime start = OffsetDateTime.now().truncatedTo(ChronoUnit.MICROS);
    while (!OffsetDateTime.now().truncatedTo(ChronoUnit.MICROS).isAfter(start)) {
      Thread.onSpinWait();
    }
  }

  /** 상태 보고 1회(WP 칸 IDLE) — 칸 행 reported_at 을 서버 지금으로 올리는, agent_reported_at 을 앞으로 미는 유일한 경로. */
  private void reportIdle(OffsetDateTime podStartedAt, String podUid) {
    statusReportService.report(
        agent,
        new AgentStatusReportRequest(
            AgentState.IDLE, null, null, null, "WP", podStartedAt, podUid));
  }

  /** 칸 막힘(BLOCKED) 보고 1회 — 진입점이 칸을 못 띄웠다는 이유를 실제 AgentPaneReportService 경로로 보낸다. */
  private void blockPane(String message, OffsetDateTime podStartedAt, String podUid) {
    paneReportService.report(
        agent, new AgentPaneReportRequest("BLOCKED", message, null, podStartedAt, podUid));
  }

  /** agent_reported_at(= 살아 있는 칸 reported_at 최대값)을 읽는다 — 막힘 보고가 이 값을 올리지 않는지 확인하기 위해. */
  private OffsetDateTime reportedAt() {
    return settings.find(agent).orElseThrow().agentReportedAt();
  }

  /**
   * 첫 장애 시각 칸(not_running_since)을 dsl 로 직접 시드한다 — 운영 코드의 조건부 쓰기를 거치지 않고 전제를 만드는, 이 시험에서 행을 직접 쓰는
   * 유일한 곳이다(AgentRuntimeSummariesLivenessTest 와 같은 방식 — WP-2756 리뷰 후속이 무조건 쓰기 메서드를 운영 저장소에서 뺐다).
   */
  private void setSince(OffsetDateTime at) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.NOT_RUNNING_SINCE, at)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** 「살아 있지 않게 된 시각」(not_running_since) 칸 — 없으면 null. */
  private OffsetDateTime since() {
    return settings.find(agent).map(Row::notRunningSince).orElse(null);
  }

  /**
   * 칸 행(agent_runtime_slot.reported_at)의 최대값 — 칸이 없으면 null. agent_reported_at 이 이 값에서 나오므로 그 바닥을
   * 여기로 잡는다.
   */
  private OffsetDateTime slotReportedAtMax() {
    return slots.findAll(agent).stream()
        .map(Slot::reportedAt)
        .filter(Objects::nonNull)
        .max(Comparator.naturalOrder())
        .orElse(null);
  }

  /**
   * 칸 행별 reported_at(칸 키 → 시각) — 최대값만 비교하면 한 칸이 오르고 다른 칸이 내려도 같은 최대값이라 막힘 보고가 칸 행을 건드린 것을 놓칠 수 있어,
   * 완료 기준 4 를 칸 단위로도 잡기 위한 값(보고 시각 없는 칸은 뺀다).
   */
  private Map<String, OffsetDateTime> slotReportedAtByKey() {
    return slots.findAll(agent).stream()
        .filter(s -> s.reportedAt() != null)
        .collect(Collectors.toMap(Slot::slotKey, Slot::reportedAt));
  }
}
