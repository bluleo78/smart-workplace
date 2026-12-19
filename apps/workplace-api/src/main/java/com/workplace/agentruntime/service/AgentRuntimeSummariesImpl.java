package com.workplace.agentruntime.service;

import com.workplace.agentruntime.dto.Desired;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.agentruntime.repository.AgentRuntimeSlotRepository;
import com.workplace.agentruntime.service.AgentLocationService.LostLocations;
import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link AgentRuntimeSummaries} 구현(WP-2247) — 실행 설정 행을 한 번에 읽어 칸 막힘·실행 중 판정을 {@link
 * AgentRuntimeStatusResolver} 규칙 그대로 계산해 요약으로 내린다. 규칙을 여기서 다시 만들지 않는다.
 */
@Service
@RequiredArgsConstructor
public class AgentRuntimeSummariesImpl implements AgentRuntimeSummaries {

  /**
   * 살아 있지 않게 된 시각을 비우거나 다시 세기 전에 요구하는 「계속 살아 있던 시간」(WP-2756). Kubernetes 의 CrashLoopBackOff 가 10분
   * 이상 안정적으로 돈 컨테이너의 백오프를 초기화하는 기준과 맞춘 값이다.
   *
   * <p>한계: 「살아 있던 시간」은 지금 Pod 의 시작({@code started_at} = Pod {@code status.startTime})으로 잰다. Pod 가
   * 새로 만들어지는 경우(축출·노드 유실·STOP→RUN·실패 Pod 교체)에는 정확하지만, 같은 Pod 안에서 컨테이너만 되풀이해 재시작하는 CrashLoopBackOff
   * 는 {@code startTime} 이 바뀌지 않아 잡지 못한다(칸 추가 없이 가기로 한 범위 — 컨테이너 시작 시각 보고는 후속 과제).
   */
  static final Duration RECOVERY_GRACE = Duration.ofMinutes(10);

  private final AgentRuntimeSettingRepository settings;
  private final AgentLocationService locationService;

  /** 설정 행이 있는 AI 만 담는다. */
  @Override
  @Transactional(readOnly = true)
  public Map<Long, AgentRuntimeSummary> summariesOf(Collection<Long> agentIds) {
    if (agentIds.isEmpty()) return Map.of();
    Map<Long, AgentRuntimeSummary> result = new HashMap<>();
    List<Row> rows = settings.findByAgentIds(agentIds);
    // 끊긴 위치(WP-3056)는 끈 채 아직 멈추지 않은 AI 가 있을 때만 한 번 읽는다 — 위치 끊김은 그런 AI 에만 영향이라 대부분의 호출은 위치를 읽지 않는다.
    LostLocations lostLocations =
        rows.stream()
                .anyMatch(
                    r -> AgentRuntimeStatusResolver.offUnconfirmed(r.desired(), r.phase(), true))
            ? locationService.lostLocations()
            : null;
    for (Row r : rows) {
      boolean paneBlocked = paneBlocked(r);
      boolean running = isRunning(r, paneBlocked);
      OffsetDateTime since = r.notRunningSince();
      String connection = AgentRuntimeStatusResolver.currentConnection(r);
      // 정지를 확인하지 못한 AI(OFF_UNCONFIRMED)는 쥔 작업이 없는 것으로 내린다(WP-3056) — 응답 값만이고 저장 칸은 그대로다.
      boolean heldWorkHidden =
          lostLocations != null
              && AgentRuntimeStatusResolver.offUnconfirmed(
                  r.desired(), r.phase(), lostLocations.lost(r.locationId()));
      result.put(
          r.agentUserId(),
          new AgentRuntimeSummary(
              r.templateName(),
              r.config() == null ? null : r.config().get("model"),
              r.desired() == null ? null : r.desired().name(),
              r.phase(),
              r.acceptNewWork(),
              paneBlocked,
              running,
              heldWorkHidden ? List.of() : r.agentIssueKeys(),
              // 칸을 가리지 않고 그대로 싣는다(WP-3034) — 반응 없음 감시의 「살아 있음」이 running 에 runner 의 접속 판정까지 보므로, 다시
              // 띄우는 중인 AI 가 「살아 있지 않음」이 되어도 꺼진 시각부터 셀 수 있어야 한다. recordLiveness 는 새 Pod 가
              // 유예(RECOVERY_GRACE) 넘게 살아야 칸을 비우고, pickupBase 는 !alive 일 때만 칸을 본다.
              since == null ? null : since.toInstant(),
              // runner 의 접속 판정(WP-3034) — 지금 generation 을 반영한 보고만(화면 상태와 같은 걸러내기).
              connection,
              AgentRuntimeStatusResolver.currentConnectionSince(r)));
    }
    return result;
  }

  /**
   * 모든 설정 행의 running 을 {@link #summariesOf} 와 같은 식으로 계산해 「살아 있지 않게 된 시각」 칸을 맞춘다(WP-2753·WP-2756).
   * 칸을 쓸 때는 읽은 값과 같을 때만 쓰는 조건부 쓰기({@code setNotRunningSinceIfUnchanged})로 다른 회차·경로가 그 사이 바꾼 값을 덮지
   * 않는다.
   *
   * <p>판정(행마다):
   *
   * <ol>
   *   <li>살아 있고 칸에 값이 있으면 — 지금 Pod 시작({@code started_at})을 모르거나 시작 후 {@link #RECOVERY_GRACE} 이상 지났을
   *       때만 비운다. 유예 안이면 둔다. 짧게 복귀했다 곧 다시 죽는 Pod 가 매번 값을 지워 처음 멈춘 시각을 잃지 않게 하려는 것이다(같은 Pod 안의 컨테이너
   *       재시작은 {@code started_at} 이 안 바뀌어 잡지 못한다 — {@link #RECOVERY_GRACE} 한계 참고).
   *   <li>살아 있지 않고 값이 없으면 {@code now} 로 기록한다.
   *   <li>살아 있지 않고 값이 있으면 — 칸 이후 시작한 Pod({@code started_at} 이 칸보다 시계 여유 30초 넘게 뒤)가 시작 후 유예 이상 살았다
   *       꺼진 흔적(마지막 보고가 시작 + 유예 이상)이면, 샘플 사이에 한 번 회복했다 새로 멈춘 것이라 {@code now} 로 다시 센다. 아니면 처음 본 시각을
   *       지킨다.
   * </ol>
   *
   * <p>살아 있고 값이 없으면 쓰지 않는다.
   */
  @Override
  @Transactional
  public void recordLiveness(Instant now) {
    OffsetDateTime at = OffsetDateTime.ofInstant(now, ZoneOffset.UTC);
    // 이 시각 이전에 시작한 Pod 만 「유예 이상 계속 살아 있음」 — 회차마다 한 번만 계산한다.
    OffsetDateTime graceCutoff = at.minus(RECOVERY_GRACE);
    List<Row> rows = settings.findAll();
    for (Row r : rows) {
      boolean running = isRunning(r, paneBlocked(r));
      OffsetDateTime since = r.notRunningSince();
      if (running) {
        OffsetDateTime started = r.startedAt();
        if (since != null && (started == null || !started.isAfter(graceCutoff))) {
          settings.setNotRunningSinceIfUnchanged(r.agentUserId(), since, null);
        }
      } else if (since == null || livedThroughGraceAfter(r, since)) {
        // 값이 없으면 처음 꺼진 시각으로, 있으면 샘플 사이 재장애로 보고 now 로 쓴다(읽은 값 `since` 와 같을 때만).
        settings.setNotRunningSinceIfUnchanged(r.agentUserId(), since, at);
      }
    }
  }

  /**
   * 칸({@code since}) 이후 시작한 Pod 가 시작 후 {@link #RECOVERY_GRACE} 이상 살았는지 — 마지막 보고 시각이 시작 + 유예 이상이면 참.
   * 시각을 모르거나 칸 이전에 시작한(옛) Pod 면 거짓이다.
   *
   * <p>「칸 이후 시작」 비교에는 {@link AgentRuntimeSlotRepository#podStartCutoff} 여유(30초)를 쓴다 — {@code
   * started_at} 은 runner·kubelet 시계, 칸({@code since})은 API 시계라 어긋날 수 있어, 같은 Pod 가 시계 차이만으로 칸 이후에
   * 시작한 새 Pod 로 보이지 않게 한다({@link AgentRuntimeStatusResolver} 와 같은 규칙).
   *
   * <p>agent_reported_at 은 칸 행 reported_at 의 최대값을 넘지 않고, 칸 행 reported_at 을 앞으로 미는 것은 상태 보고뿐이다. 칸 막힘
   * 보고는 칸을 다시 합칠 뿐 새 시각을 쓰지 않아 막힌 Pod 는 이 조건을 채우지 못한다(WP-2760). 다만 합치며 낡은·옛 Pod 칸이 빠지면 값이 내려가거나 비고,
   * 새 Pod 관찰 보고도 값을 비우므로 늘 커지기만 하는 값으로 보지 않는다.
   */
  private static boolean livedThroughGraceAfter(Row r, OffsetDateTime since) {
    OffsetDateTime started = r.startedAt();
    OffsetDateTime reported = r.agentReportedAt();
    return started != null
        && since.isBefore(AgentRuntimeSlotRepository.podStartCutoff(started))
        && reported != null
        && !reported.isBefore(started.plus(RECOVERY_GRACE));
  }

  /** 칸 막힘 = 화면 규칙 또는 적용 판정 규칙(지금 도는 Pod 기준) — 즉시 적용 중 화면 규칙이 못 보는 옛 Pod 막힘도 멈춤으로 본다. */
  private static boolean paneBlocked(Row r) {
    return AgentRuntimeStatusResolver.currentPaneBlocked(r) != null
        || AgentRuntimeStatusResolver.blocksRunningPod(r);
  }

  /**
   * 실제로 돌고 있는지 — 원하는 상태가 RUN 이고 단계가 RUNNING 이며 칸이 막히지 않음. summariesOf·recordLiveness 가 같은 식을 쓴다.
   */
  private static boolean isRunning(Row r, boolean paneBlocked) {
    return r.desired() == Desired.RUN
        && AgentRuntimeStatusResolver.PHASE_RUNNING.equals(r.phase())
        && !paneBlocked;
  }
}
