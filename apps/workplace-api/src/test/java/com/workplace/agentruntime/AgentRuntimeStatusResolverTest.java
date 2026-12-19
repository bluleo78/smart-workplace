package com.workplace.agentruntime;

import static com.workplace.agentruntime.dto.Desired.RUN;
import static com.workplace.agentruntime.dto.Desired.STOP;
import static com.workplace.agentruntime.service.AgentRuntimeStatusResolver.currentPaneBlocked;
import static com.workplace.agentruntime.service.AgentRuntimeStatusResolver.expectedPaneBlockGeneration;
import static com.workplace.agentruntime.service.AgentRuntimeStatusResolver.resolve;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.agentruntime.dto.AgentRuntimeStatus;
import com.workplace.agentruntime.dto.ApplyMode;
import com.workplace.agentruntime.dto.Desired;
import com.workplace.agentruntime.repository.AgentLocationRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.agentruntime.repository.VisibleRuntimeState;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentLocationService.LostLocations;
import com.workplace.agentruntime.service.AgentRuntimeStatusResolver;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** WP-1247 — 원하는 상태·관찰 상태로 화면 상태를 정하는 규칙(위에서부터 처음 맞는 것) 단위 테스트. */
class AgentRuntimeStatusResolverTest {

  /** 최신 generation 을 반영한 관찰이 FAILED 면 FAILED. */
  @Test
  void resolve_whenFailedAtCurrentGeneration_returnsFailed() {
    assertThat(resolve(RUN, 3, 3L, "FAILED")).isEqualTo(AgentRuntimeStatus.FAILED);
  }

  /** 실패 뒤 끄기를 누르면(관찰 generation 이 뒤처짐) FAILED 가 아니라 끄는 중으로 보인다. */
  @Test
  void resolve_whenStopRequestedAfterFailure_returnsStopping() {
    assertThat(resolve(STOP, 4, 3L, "FAILED")).isEqualTo(AgentRuntimeStatus.STOPPING);
  }

  /** 실패 뒤 runner 가 멈춤을 보고하면 OFF. */
  @Test
  void resolve_whenStoppedAfterFailure_returnsOff() {
    assertThat(resolve(STOP, 4, 4L, "STOPPED")).isEqualTo(AgentRuntimeStatus.OFF);
  }

  /** 실패 뒤 다시 시작하면(관찰 generation 이 뒤처짐) FAILED 가 아니라 뜨는 중으로 보인다. */
  @Test
  void resolve_whenRestartedAfterFailure_returnsStarting() {
    assertThat(resolve(RUN, 5, 4L, "FAILED")).isEqualTo(AgentRuntimeStatus.STARTING);
  }

  /** 새 설정을 쉴 때로 미룬 실패(failureHeldUntilIdle)는 관찰이 뒤처져도 FAILED 로 둔다(WP-2000). */
  @Test
  void resolve_whenOlderFailureHeldUntilIdle_returnsFailed() {
    assertThat(resolve(RUN, 4, 3L, "FAILED", null, true)).isEqualTo(AgentRuntimeStatus.FAILED);
  }

  /** 미루지 않은 옛 실패는 새 설정으로 뜨는 중이라 STARTING — 위와 값은 같고 플래그만 다르다(WP-2000). */
  @Test
  void resolve_whenOlderFailureNotHeld_returnsStarting() {
    assertThat(resolve(RUN, 4, 3L, "FAILED", null, false)).isEqualTo(AgentRuntimeStatus.STARTING);
  }

  /** 끄기를 원하고 아직 뜬 적 없거나 멈췄으면 OFF. */
  @Test
  void resolve_whenStopAndStoppedOrNeverStarted_returnsOff() {
    assertThat(resolve(STOP, 1, null, null)).isEqualTo(AgentRuntimeStatus.OFF);
    assertThat(resolve(STOP, 4, 4L, "STOPPED")).isEqualTo(AgentRuntimeStatus.OFF);
  }

  /** 끄기를 원하는데 아직 돌고 있으면 STOPPING. */
  @Test
  void resolve_whenStopButRunning_returnsStopping() {
    assertThat(resolve(STOP, 3, 2L, "RUNNING")).isEqualTo(AgentRuntimeStatus.STOPPING);
  }

  /** 켜기를 원하고 아직 관찰이 없거나 뜨는 중이면 STARTING. */
  @Test
  void resolve_whenRunAndNotObservedOrStarting_returnsStarting() {
    assertThat(resolve(RUN, 2, null, null)).isEqualTo(AgentRuntimeStatus.STARTING);
    assertThat(resolve(RUN, 2, 2L, "STARTING")).isEqualTo(AgentRuntimeStatus.STARTING);
  }

  /** 돌고 있지만 관찰한 generation 이 뒤처졌으면 APPLY_PENDING(새 설정 적용 대기). */
  @Test
  void resolve_whenRunningAndBehind_returnsApplyPending() {
    assertThat(resolve(RUN, 5, 4L, "RUNNING")).isEqualTo(AgentRuntimeStatus.APPLY_PENDING);
  }

  /** 돌고 있고 최신 generation 을 반영했으면 RUNNING. */
  @Test
  void resolve_whenRunningAndCurrent_returnsRunning() {
    assertThat(resolve(RUN, 5, 5L, "RUNNING")).isEqualTo(AgentRuntimeStatus.RUNNING);
  }

  /** 그 밖(켜기를 원하는데 멈춤·멈추는 중으로 보고됨)은 STARTING. */
  @Test
  void resolve_whenRunButStopped_returnsStarting() {
    assertThat(resolve(RUN, 5, 4L, "STOPPED")).isEqualTo(AgentRuntimeStatus.STARTING);
    assertThat(resolve(RUN, 5, 5L, "STOPPING")).isEqualTo(AgentRuntimeStatus.STARTING);
  }

  /** 차단 메시지가 있으면 phase 가 무엇이든(시작 중·실행 중·관찰 없음) 가장 앞에서 FAILED 다(WP-1913). */
  @Test
  void 차단_메시지가_있으면_어떤_단계에서도_FAILED() {
    assertThat(resolve(RUN, 3, 3L, "RUNNING", "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.FAILED);
    assertThat(resolve(RUN, 3, 3L, "STARTING", "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.FAILED);
    assertThat(resolve(RUN, 3, null, null, "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.FAILED);
    assertThat(resolve(RUN, 3, 3L, "FAILED", "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.FAILED);
  }

  /** 차단 메시지가 없으면(5인자 null·공백) 기존 규칙 그대로 계산된다(WP-1913). */
  @Test
  void 차단_메시지가_없으면_지금처럼_계산() {
    assertThat(resolve(RUN, 5, 5L, "RUNNING", null, false)).isEqualTo(AgentRuntimeStatus.RUNNING);
    assertThat(resolve(RUN, 5, 4L, "RUNNING", null, false))
        .isEqualTo(AgentRuntimeStatus.APPLY_PENDING);
    assertThat(resolve(RUN, 3, 3L, "FAILED", null, false)).isEqualTo(AgentRuntimeStatus.FAILED);
    assertThat(resolve(STOP, 3, 2L, "RUNNING", null, false)).isEqualTo(AgentRuntimeStatus.STOPPING);
    assertThat(resolve(STOP, 4, 4L, "STOPPED", null, false)).isEqualTo(AgentRuntimeStatus.OFF);
    assertThat(resolve(RUN, 2, null, null, null, false)).isEqualTo(AgentRuntimeStatus.STARTING);
    // 공백만 있는 메시지는 없다고 본다(저장 검증이 공백을 막지만 읽기에서도 방어).
    assertThat(resolve(RUN, 5, 5L, "RUNNING", "   ", false)).isEqualTo(AgentRuntimeStatus.RUNNING);
  }

  /**
   * 끄기를 원하고 이미 멈췄다면(또는 아직 관찰된 바가 없다면) 차단이 있어도 OFF 다 — 「끄기」를 누른 뒤에도 차단 사유 칸이 그대로라 「오류」가 영원히 남는 것을
   * 막는다(WP-1913). 끄는 중(드레인)의 잠깐 FAILED 는 아래 {@link #끄는_중에는_차단이_먼저다} 가 지킨다.
   */
  @Test
  void 끄기를_원하고_멈췄다면_차단이_있어도_OFF() {
    assertThat(resolve(STOP, 4, 4L, "STOPPED", "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.OFF);
    assertThat(resolve(STOP, 4, null, null, "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.OFF);
  }

  /**
   * 끄는 중(드레인 — 아직 멈추는 중·돌고 있는 중)에는 차단이 먼저다 — 끄는 데에도 이유가 보여야 화면에서 무엇이 막혔는지 안다(설계 결정 4, WP-1913). 멈춘
   * 뒤에만 OFF 로 넘어간다.
   */
  @Test
  void 끄는_중에는_차단이_먼저다() {
    assertThat(resolve(STOP, 4, 3L, "STOPPING", "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.FAILED);
    assertThat(resolve(STOP, 4, 2L, "RUNNING", "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.FAILED);
    assertThat(resolve(STOP, 4, 4L, "STARTING", "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.FAILED);
  }

  /**
   * 켜기를 원하는데 멈춰 있다면(관리자가 껐다 켜는 사이)도 차단이 먼저다 — 끄기와 달리 OFF 로 물러날 상태가 없고, 이유를 잃으면 무엇이 막혔는지 모른다
   * (WP-1913).
   */
  @Test
  void 켜기를_원하고_멈췄다면_차단이_먼저다() {
    assertThat(resolve(RUN, 4, 4L, "STOPPED", "설정 오류로 칸을 못 띄웠어요", false))
        .isEqualTo(AgentRuntimeStatus.FAILED);
  }

  /** 지금 generation 에서 보고한 차단 사유는 그대로 읽는다(WP-1913 리뷰 반려 ①). */
  @Test
  void 지금_generation에서_보고한_차단만_합친다() {
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, at(10), at(1), null, null)).isEqualTo("설정 오류");
    // 모를 때(플러그인을 갈아끼우기 전 이미지)는 지금 것을 본다 — 계약이 날로 없어지지 않게.
    assertThat(currentPaneBlocked("설정 오류", null, 3L, at(10), at(1), null, null)).isEqualTo("설정 오류");
    // 시각을 모를 때(관찰 전)도 견주지 않는다.
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, null, at(1), null, null)).isEqualTo("설정 오류");
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, at(10), null, null, null)).isEqualTo("설정 오류");
    assertThat(currentPaneBlocked(null, 3L, 3L, null, null, null, null)).isNull();
  }

  /**
   * 옛 generation 에서 보고한 차단 사유는 읽지 않는다 — 설정을 고쳐 새 generation 이 뜬 뒤에 옛 사유가 「오류」로 남지 않게(WP-1913 리뷰 반려
   * ①).
   */
  @Test
  void 옛_generation에서_보고한_차단은_합치지_않는다() {
    assertThat(currentPaneBlocked("설정 오류", 3L, 4L, at(10), at(1), null, null)).isNull();
  }

  /**
   * 지금 Pod 가 뜬 시각보다 30초 넘게 먼저 남은 차단 사유는 읽지 않는다 — 재시작해 같은 generation 으로 새 Pod 가 뜬 뒤에도 옛 Pod 의 사유가
   * 「오류」로 남지 않게 (WP-1913 리뷰 반려 ①). 반대로 시작 시각 30초 안의 차단은 지금 Pod 의 것으로 읽는다 — 진입점 차단은 Pod 가 뜬 뒤 몇 초 안에
   * 오는데 blockedAt 은 API 서버 시계, startedAt 은 runner·kubelet 시계라 몇 초만 어긋나도 진짜 차단이 「Pod 시작 전 보고」로 잘못
   * 가려졌다(WP-1913 리뷰 반려 ② — WP-1253 칸 거르기와 같은 30초 여유). 시작 시각 이후의 보고는 그대로다.
   */
  @Test
  void 새_Pod가_뜬_뒤_남은_옛_차단은_합치지_않는다() {
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, at(1), at(40), null, null)).isNull();
    // 정확히 30초 차이(isBefore 가 거짓)는 경계 안 — 지금 Pod 의 것으로 합친다.
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, at(10), at(40), null, null)).isEqualTo("설정 오류");
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, at(11), at(40), null, null)).isEqualTo("설정 오류");
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, at(40), at(40), null, null)).isEqualTo("설정 오류");
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, at(50), at(40), null, null)).isEqualTo("설정 오류");
  }

  /**
   * 차단한 Pod 시작 시각(WP-1958)이 지금 Pod 시작보다 30초 넘게 앞서면 옛 Pod 의 차단이라 가린다 — 관찰 started_at 이 옛 Pod 인 채로 새
   * Pod 가 보고해 기준이 올라간 경우도 포함. 시각을 모르거나 경계 안이면 읽는다.
   */
  @Test
  void currentPaneBlocked_차단한_파드가_지금_파드보다_앞서면_가린다() {
    // 관찰 started_at=at(1)(옛 Pod), 보고로 올라간 지금 Pod=at(50) — 차단한 Pod at(1) 은 옛 것
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, null, at(1), at(1), at(50))).isNull();
    // 정확히 30초 앞선 차단(at(20) vs at(50))은 경계 안
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, null, at(1), at(20), at(50))).isEqualTo("설정 오류");
    // 차단한 Pod 시각을 모르면(옛 이미지) 이 판정은 건너뛴다
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, null, at(1), null, at(50))).isEqualTo("설정 오류");
    // 지금 Pod 시작을 둘 다 모르면 견줄 수 없다
    assertThat(currentPaneBlocked("설정 오류", 3L, 3L, null, null, at(1), null)).isEqualTo("설정 오류");
  }

  /**
   * 관찰 generation 으로 견주는 것은 「쉴 때 적용」 대기 중에만이다(WP-1968 5차 반려 ③·6차 반려 ②) — 즉시 적용(NOW)에서는 관찰이 뒤처진
   * 동안(다음 관찰까지) 옛 Pod 의 차단이 「오류」로 남아 WP-1913 이 회귀한다. 반영 안 된 generation 이 없으면 어느 쪽이든 값이 같다.
   */
  @Test
  void expectedPaneBlockGeneration_observedOnlyWhileApplyingAtIdle() {
    // 쉴 때 적용 대기 중(설정 5 · 관찰 4 · 저장 차단 4) — 지금 도는 Pod 차단을 그대로 보인다.
    assertThat(expectedPaneBlockGeneration(4L, 5L, 4L, true)).isEqualTo(4L);
    // 즉시 적용(NOW) — 같은 값이라도 설정 generation 으로만 견주어 옛 Pod 차단을 가린다.
    assertThat(expectedPaneBlockGeneration(4L, 5L, 4L, false)).isEqualTo(5L);
    // 관찰 전(모르는 값)·저장 차단 generation 을 모르면 쉴 때 적용이어도 설정 generation 그대로다.
    assertThat(expectedPaneBlockGeneration(4L, 5L, null, true)).isEqualTo(5L);
    assertThat(expectedPaneBlockGeneration(null, 5L, 4L, true)).isEqualTo(5L);
    // 반영 안 된 generation 이 없으면 두 값이 같아 어느 쪽이든 같다.
    assertThat(expectedPaneBlockGeneration(5L, 5L, 5L, false)).isEqualTo(5L);
  }

  /**
   * runner 가 새 설정(generation 5)의 실패를 failedGeneration 으로 보고하면 옛 Pod(observed 4)가 남아도
   * FAILED(WP-2019).
   */
  @Test
  void resolve_whenFailedGenerationReachesCurrent_returnsFailedEvenIfObservedBehind() {
    assertThat(resolve(RUN, 5, 4L, 5L, "FAILED", null, false, null))
        .isEqualTo(AgentRuntimeStatus.FAILED);
    assertThat(resolve(RUN, 5, null, 5L, "FAILED", null, false, null))
        .isEqualTo(AgentRuntimeStatus.FAILED);
  }

  /** 옛 generation 의 실패(failedGeneration < generation)는 새 요청을 가리지 못한다. */
  @Test
  void resolve_whenFailedGenerationIsOlder_returnsStarting() {
    assertThat(resolve(RUN, 6, 4L, 5L, "FAILED", null, false, null))
        .isEqualTo(AgentRuntimeStatus.STARTING);
  }

  /** 끄기가 실패 뒤에 오면(generation 이 오름) failedGeneration 이 옛 것이라 끄는 중으로 보인다. */
  @Test
  void resolve_whenStopAfterFailedGeneration_returnsStopping() {
    assertThat(resolve(STOP, 6, 4L, 5L, "FAILED", null, false, null))
        .isEqualTo(AgentRuntimeStatus.STOPPING);
  }

  // ---------------------------------------------------------------- WP-3034 접속 감시 결과

  /** 지금 generation 을 반영한 보고가 접속 실패(CONNECT_FAILED)면 그 상태로 보인다. */
  @Test
  void resolve_connectFailedAtCurrentGeneration_returnsConnectFailed() {
    assertThat(resolve(RUN, 3, 3L, null, "RUNNING", null, false, "CONNECT_FAILED"))
        .isEqualTo(AgentRuntimeStatus.CONNECT_FAILED);
  }

  /** 다시 띄우는 중(RESTARTING)이면 Pod 가 STARTING 이어도 「다시 띄우는 중」이 이긴다. */
  @Test
  void resolve_restartingWhileStarting_returnsReconnecting() {
    assertThat(resolve(RUN, 3, 3L, null, "STARTING", null, false, "RESTARTING"))
        .isEqualTo(AgentRuntimeStatus.RECONNECTING);
  }

  /** 끄기(STOP)는 접속 상태보다 먼저다 — 꺼지는 AI 에 접속 실패가 남지 않는다. */
  @Test
  void resolve_stopWins_overConnection() {
    assertThat(resolve(STOP, 3, 3L, null, "RUNNING", null, false, "CONNECT_FAILED"))
        .isEqualTo(AgentRuntimeStatus.STOPPING);
  }

  /** 실행 실패(phase=FAILED)는 접속 상태보다 먼저다. */
  @Test
  void resolve_phaseFailedWins_overConnection() {
    assertThat(resolve(RUN, 3, 3L, null, "FAILED", null, false, "RESTARTING"))
        .isEqualTo(AgentRuntimeStatus.FAILED);
  }

  /** 진입점 차단은 접속 상태보다 먼저다. */
  @Test
  void resolve_paneBlockedWins_overConnection() {
    assertThat(resolve(RUN, 3, 3L, null, "RUNNING", "막힘", false, "CONNECT_FAILED"))
        .isEqualTo(AgentRuntimeStatus.FAILED);
  }

  /** 접속 값이 없으면(null) 기존 규칙 그대로 — 7인자 호출과 같은 결과. */
  @Test
  void resolve_withoutConnection_keepsOldRules() {
    assertThat(resolve(RUN, 3, 3L, null, "RUNNING", null, false, null))
        .isEqualTo(AgentRuntimeStatus.RUNNING);
    assertThat(resolve(RUN, 3, 3L, null, "RUNNING", null, false, null))
        .isEqualTo(AgentRuntimeStatus.RUNNING);
  }

  /** 사람이 재시작해 generation 이 오르면(관찰이 뒤처지면) 옛 접속 실패를 읽지 않는다. */
  @Test
  void currentConnection_ignoresConnectionWhenObservedGenerationBehind() {
    assertThat(
            AgentRuntimeStatusResolver.currentConnection(row(4, 3L, Desired.RUN, "CONNECT_FAILED")))
        .isNull();
    assertThat(
            AgentRuntimeStatusResolver.currentConnection(row(3, 3L, Desired.RUN, "CONNECT_FAILED")))
        .isEqualTo("CONNECT_FAILED");
    // 관찰 generation 이 없거나(뜬 적 없음) 꺼진 AI 도 읽지 않는다.
    assertThat(
            AgentRuntimeStatusResolver.currentConnection(
                row(3, null, Desired.RUN, "CONNECT_FAILED")))
        .isNull();
    assertThat(
            AgentRuntimeStatusResolver.currentConnection(
                row(3, 3L, Desired.STOP, "CONNECT_FAILED")))
        .isNull();
  }

  /**
   * PR #3043 리뷰 후속 — 실시간 변경 알림은 화면과 같은 걸러내기로 접속 판정을 견준다. 관찰 generation 이 뒤처진(화면에 안 보이는) 옛 판정이 바뀌어도
   * 알리지 않고, 지금 generation 의 판정이 바뀌면 알린다.
   */
  @Test
  void visibleRuntimeState_comparesFilteredConnection() {
    assertThat(
            VisibleRuntimeState.of(row(4, 3L, Desired.RUN, "RESTARTING"))
                .differsFrom(row(4, 3L, Desired.RUN, "CONNECT_FAILED")))
        .isFalse();
    assertThat(
            VisibleRuntimeState.of(row(3, 3L, Desired.RUN, "RESTARTING"))
                .differsFrom(row(3, 3L, Desired.RUN, "CONNECT_FAILED")))
        .isTrue();
  }

  /** 접속 실패에 이유가 없으면 대체 문구를, 이유가 있으면 그것을 보인다. */
  @Test
  void reason_connectFailedWithoutMessage_usesFallback() {
    assertThat(AgentRuntimeStatusResolver.reason(null, null, AgentRuntimeStatus.CONNECT_FAILED))
        .isEqualTo(AgentRuntimeStatusResolver.CONNECT_FAILED_FALLBACK);
    assertThat(AgentRuntimeStatusResolver.reason(" ", "", AgentRuntimeStatus.CONNECT_FAILED))
        .isEqualTo(AgentRuntimeStatusResolver.CONNECT_FAILED_FALLBACK);
    assertThat(
            AgentRuntimeStatusResolver.reason(
                null, "다시 띄운 뒤 15분 동안 Works 에 접속하지 않았습니다", AgentRuntimeStatus.CONNECT_FAILED))
        .startsWith("다시 띄운 뒤 15분");
    // 다른 상태는 이유가 비어도 대체 문구를 쓰지 않는다.
    assertThat(AgentRuntimeStatusResolver.reason(null, null, AgentRuntimeStatus.RUNNING)).isNull();
  }

  /** 끊긴 위치에서 끄는 중인 AI 는 정지 보고가 영영 오지 않으니 「정지 확인 못 함」(OFF_UNCONFIRMED)으로 읽는다(WP-3056). */
  @Test
  void stopOnLostLocationIsOffUnconfirmed() {
    assertThat(resolve(STOP, 5, 4L, null, "RUNNING", null, false, null, true))
        .isEqualTo(AgentRuntimeStatus.OFF_UNCONFIRMED);
  }

  /** 이미 멈춘 보고가 있으면 위치가 끊겨도 확실히 꺼진 것이라 OFF. */
  @Test
  void stopOnLostLocationAlreadyStoppedIsOff() {
    assertThat(resolve(STOP, 5, 5L, null, "STOPPED", null, false, null, true))
        .isEqualTo(AgentRuntimeStatus.OFF);
    assertThat(resolve(STOP, 5, null, null, null, null, false, null, true))
        .isEqualTo(AgentRuntimeStatus.OFF);
  }

  /** 위치가 연결돼 있으면 기존대로 끄는 중. */
  @Test
  void stopOnConnectedLocationIsStopping() {
    assertThat(resolve(STOP, 5, 4L, null, "RUNNING", null, false, null, false))
        .isEqualTo(AgentRuntimeStatus.STOPPING);
  }

  /** 켜 두는 AI 는 위치가 끊겨도 판정이 그대로다(끊김은 끄기에만 영향). */
  @Test
  void runOnLostLocationUnchanged() {
    assertThat(resolve(RUN, 5, 5L, null, "RUNNING", null, false, null, true))
        .isEqualTo(AgentRuntimeStatus.RUNNING);
  }

  /** 차단 메시지가 남은 채 끈 AI 도 끊긴 위치면 FAILED 가 아니라 OFF_UNCONFIRMED. */
  @Test
  void blockedStopOnLostLocationIsOffUnconfirmed() {
    assertThat(resolve(STOP, 5, 5L, null, "RUNNING", "막힘", false, null, true))
        .isEqualTo(AgentRuntimeStatus.OFF_UNCONFIRMED);
  }

  /** 실패한 채 끈 AI 도 끊긴 위치면 FAILED 가 아니라 OFF_UNCONFIRMED. */
  @Test
  void failedStopOnLostLocationIsOffUnconfirmed() {
    assertThat(resolve(STOP, 5, 5L, null, "FAILED", null, false, null, true))
        .isEqualTo(AgentRuntimeStatus.OFF_UNCONFIRMED);
  }

  /** OFF_UNCONFIRMED 사유는 옛 메시지가 아니라 끊김 안내 문구다. */
  @Test
  void reasonForOffUnconfirmed() {
    assertThat(AgentRuntimeStatusResolver.reason(null, "옛 메시지", AgentRuntimeStatus.OFF_UNCONFIRMED))
        .isEqualTo("실행 위치 연결 끊김 — 정지 확인 못 함");
  }

  /** 마지막 사용이 10분을 넘어야 끊김 — 한 번도 안 쓴 위치(null)는 끊김이 아니다. */
  @Test
  void lostRequiresTenMinutes() {
    OffsetDateTime now = OffsetDateTime.now();
    assertThat(AgentLocationService.lost(now.minusMinutes(11), now)).isTrue();
    assertThat(AgentLocationService.lost(now.minusMinutes(3), now)).isFalse();
    assertThat(AgentLocationService.lost(null, now)).isFalse();
  }

  /** 위치를 지정하지 않은 설정은 기본 위치의 끊김을 따른다 — 기본 위치도 없으면 끊김이 아니다. */
  @Test
  void locationLostUsesDefault() {
    OffsetDateTime now = OffsetDateTime.now();
    var lostDefault = row(7L, true, now.minusMinutes(11));
    var healthy = row(3L, false, now.minusMinutes(1));
    var lost = LostLocations.of(List.of(lostDefault, healthy), now);
    assertThat(lost.lost(null)).isTrue();
    assertThat(lost.lost(3L)).isFalse();
    assertThat(LostLocations.of(List.of(row(7L, false, now.minusMinutes(11))), now).lost(null))
        .isFalse();
  }

  /** 위치 행 — 끊김 판정에 쓰는 id·기본 여부·마지막 사용 시각만 채운다. */
  private static AgentLocationRepository.Row row(
      long id, boolean isDefault, OffsetDateTime lastSeenAt) {
    return new AgentLocationRepository.Row(
        id, "loc-" + id, null, isDefault, 3, "prefix", lastSeenAt, null, null);
  }

  /** 접속 칸만 의미 있는 최소 저장 행 — 나머지 칸은 비운다. */
  private static Row row(
      long generation, Long observedGeneration, Desired desired, String connection) {
    return new Row(
        1L,
        "t",
        "v",
        null,
        Map.of(),
        desired,
        ApplyMode.NOW,
        generation,
        observedGeneration,
        null,
        "RUNNING",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        List.of(),
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        true,
        null,
        null,
        connection,
        null);
  }

  private static java.time.OffsetDateTime at(int second) {
    return java.time.OffsetDateTime.of(2026, 11, 21, 20, 0, second, 0, java.time.ZoneOffset.UTC);
  }
}
