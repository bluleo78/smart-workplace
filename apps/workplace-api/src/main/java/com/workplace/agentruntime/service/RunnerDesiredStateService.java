package com.workplace.agentruntime.service;

import com.workplace.agentruntime.config.AgentRuntimeProperties;
import com.workplace.agentruntime.dto.AgentTemplate;
import com.workplace.agentruntime.dto.ApplyMode;
import com.workplace.agentruntime.dto.Desired;
import com.workplace.agentruntime.dto.RunnerAgentKeyResponse;
import com.workplace.agentruntime.dto.RunnerClaudeSecretResponse;
import com.workplace.agentruntime.dto.RunnerDesiredAgent;
import com.workplace.agentruntime.dto.RunnerDesiredResponse;
import com.workplace.agentruntime.dto.RunnerLoginSecretResponse;
import com.workplace.agentruntime.dto.RunnerModelProbe;
import com.workplace.agentruntime.dto.RunnerNodeDisk;
import com.workplace.agentruntime.dto.RunnerObservedAgent;
import com.workplace.agentruntime.dto.RunnerObservedRequest;
import com.workplace.agentruntime.dto.RunnerObservedResponse;
import com.workplace.agentruntime.dto.RunnerPrincipal;
import com.workplace.agentruntime.dto.RunnerReposSecretResponse;
import com.workplace.agentruntime.dto.RunnerSecretRef;
import com.workplace.agentruntime.exception.AgentLocationNotFoundException;
import com.workplace.agentruntime.exception.RunnerAgentNotFoundException;
import com.workplace.agentruntime.exception.RunnerSecretNotFoundException;
import com.workplace.agentruntime.outbound.AgentRuntimeChangeNotifier;
import com.workplace.agentruntime.repository.AgentLocationRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.ObservedUpdate;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.agentruntime.repository.AgentRuntimeSlotRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSlotRepository.Slot;
import com.workplace.agentruntime.repository.VisibleRuntimeState;
import com.workplace.auth.dto.ActiveCredentialRef;
import com.workplace.auth.dto.ManagedKeyChain;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.auth.service.AgentApiKeyService.ManagedKey;
import com.workplace.auth.service.AgentProviders;
import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.auth.service.AiAgentCredentialService.ActiveProviderSecret;
import com.workplace.auth.service.PodAccountSource;
import com.workplace.auth.service.PodAccountSource.BoundRef;
import com.workplace.global.ai.AgentActivityLookup;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

/**
 * runner 쪽 원하는 상태·관찰 상태 서비스(WP-1249) — runner 토큰이 가리키는 위치에 떠 있어야 할 AI 목록을 만들고, runner 가 본 Pod 상태를
 * 저장한다. 테넌트는 인증 필터가 토큰의 테넌트로 세워 두므로 모든 조회가 RLS 로 그 워크스페이스에 갇힌다. 위치 조건은 쿼리 WHERE 에 둔다 — 다른 위치의 AI 가
 * desired 에 나오거나 observed 로 고쳐지지 않게.
 *
 * <p>WP-1253: Works 가 띄운 AI 의 키를 runner 요청으로 자동 발급·교체하고(옛 키는 새 Pod 가 관찰된 뒤 정리), 모델 연결 원문을 runner 에
 * 넘긴다. 원문은 runner 전용 응답으로만 나가고 desired 에는 버전만 싣는다.
 */
@Service
@Transactional
@RequiredArgsConstructor
@Slf4j
public class RunnerDesiredStateService {

  /** runner 가 변경 스트림과 별도로 desired 를 다시 조회하는 주기(초) — 이벤트를 놓쳐도 이 안에 맞춰진다. */
  public static final int POLL_INTERVAL_SECONDS = 300;

  /** runner 가 Pod 를 RUNNING 으로 본다고 알리는 phase 값. */
  private static final String PHASE_RUNNING = "RUNNING";

  private static final TypeReference<Map<String, Object>> MAP_TYPE = new TypeReference<>() {};
  private static final TypeReference<List<Map<String, Object>>> LIST_TYPE =
      new TypeReference<>() {};

  private final AgentLocationRepository locations;
  private final AgentRuntimeSettingRepository settings;
  private final AgentRuntimeSlotRepository slots;
  private final AgentSlotStateWriter slotWriter;
  private final AgentTemplateRegistry registry;
  private final UserRepository userRepository;
  private final AgentRuntimeProperties properties;
  private final AgentRuntimeVersions versions;
  private final ObjectMapper objectMapper;
  private final AgentApiKeyService agentKeys;
  private final AiAgentCredentialService credentials;
  private final PodAccountSource podAccounts;
  private final AgentRepoCredentialService repoCredentials;
  private final AgentRuntimeChangeNotifier changeNotifier;
  private final AgentRuntimeTransitions transitions;
  private final AgentAccountUsageTouch accountUsageTouch;
  private final RunnerWakeup wakeup;
  private final AgentNodeDiskAlertService nodeDiskAlerts;
  private final RunnerModelProbeSource modelProbeSource;

  /** AI 의 마지막 활동 시각(WP-3034, 이벤트 연결·하트비트 중 늦은 것) — desired 항목의 {@code lastSeenAt} 을 채운다. */
  private final AgentActivityLookup agentActivity;

  /**
   * 템플릿 이름@버전 → runner 모양으로 바꾼 자원·보조 컨테이너·플러그인. 템플릿은 시작 때 한 번 읽혀 바뀌지 않으므로 요청마다 다시 바꾸지 않는다. 응답과 같은
   * ObjectMapper 로 바꿔 직렬화 모양이 그대로다.
   */
  private final Map<String, TemplateShape> shapes = new ConcurrentHashMap<>();

  /** runner 모양으로 바꾼 템플릿 값(자원이 없으면 빈 맵). */
  private record TemplateShape(
      Map<String, Object> resources,
      List<Map<String, Object>> sidecars,
      List<Map<String, Object>> plugins) {}

  /**
   * 이 위치에 떠 있어야 할 AI 목록 — desired RUN 이고 실제 위치(지정 위치 ?? 기본)가 이 위치인 AI 만. 템플릿이 사라진 AI 는 띄울 방법이 없어 싣지
   * 않는다(runner 는 목록에 없는 Pod 를 지우므로 결과적으로 내려간다 — 관리자 화면은 templateMissing 으로 알린다).
   */
  @Transactional(readOnly = true)
  public RunnerDesiredResponse desired(RunnerPrincipal principal) {
    AgentLocationRepository.Row location = requireLocation(principal);
    List<Row> rows = settings.findRunningAt(location.id(), location.isDefault());
    OffsetDateTime now = OffsetDateTime.now();
    List<RunnerDesiredAgent> agents = new ArrayList<>();
    if (!rows.isEmpty()) {
      List<Long> ids = rows.stream().map(Row::agentUserId).toList();
      // AI 마다 따로 조회하지 않게 이름·managed 키·모델 연결을 한 번씩 모아 읽는다(WP-1253).
      Map<Long, String> usernames =
          userRepository.findByIds(ids).stream()
              .collect(Collectors.toMap(UserResponse::id, UserResponse::username));
      Map<Long, ManagedKeyChain> chains = agentKeys.managedChains(ids, principal.tenantId());
      // 활성 연결 id·provider 를 한 번에(WP-1296·1297) — claude 버전은 provider 와 상관없이 id,
      // login 버전은 템플릿 계정과 같은 종류일 때만.
      // WP-1448: AI 가 계정 목록의 계정에 묶였으면 그 계정(id 자리 = secret_version)이 활성 연결보다 먼저다.
      // 묶인 AI 의 활성 연결은 어차피 묶인 계정에 가려지므로 묶이지 않은 AI 만 조회한다.
      Map<Long, BoundRef> boundRefs = podAccounts.findBoundRefs(ids);
      Map<Long, ActiveCredentialRef> credentialRefs =
          new HashMap<>(
              credentials.findActiveRefs(
                  ids.stream().filter(id -> !boundRefs.containsKey(id)).toList()));
      boundRefs.forEach((id, bound) -> credentialRefs.put(id, bound.ref()));
      // 템플릿은 행마다 한 번만 찾는다 — 사라진 템플릿의 AI 는 띄울 방법이 없어 아래에서 싣지 않는다.
      Map<Long, AgentTemplate> templates = new HashMap<>();
      for (Row row : rows) {
        registry.find(row.templateName()).ifPresent(t -> templates.put(row.agentUserId(), t));
      }
      // 저장소 토큰 버전은 템플릿이 repo 를 요구하는 AI 만 묻는다 — 쓰지 않는 AI 까지 조회하지 않게.
      List<Long> repoIds =
          templates.entrySet().stream()
              .filter(e -> e.getValue().requires().contains("repo"))
              .map(Map.Entry::getKey)
              .toList();
      Map<Long, Long> reposVersions =
          repoIds.isEmpty() ? Map.of() : repoCredentials.versions(repoIds);
      // login 버전(WP-1296·1297·1410)은 템플릿이 로그인 계정을 요구하고 활성 연결이 바로 그 계정인 AI 만 한 번에 묻는다 —
      // genia·chatgpt 는
      // 연결 id, OpenCode 는 /secrets/login 과 같은 함수로 계산한 값. 맞지 않으면 null(runner 가 Pod 의 로그인 정보를 지운다).
      // 묶인 계정에서 온 참조와 활성 연결에서 온 참조를 나눈다 — 활성 연결 쪽은 연결 행을 몰아 읽는 기존 함수로, 계정 쪽은
      // 계정 원문으로 같은 계산을 한다(WP-1448).
      Map<Long, ActiveCredentialRef> legacyLoginRefs = new HashMap<>();
      Map<Long, ActiveCredentialRef> boundLoginRefs = new HashMap<>();
      templates.forEach(
          (id, t) -> {
            ActiveCredentialRef ref = credentialRefs.get(id);
            if (ref != null
                && AgentProviders.deliversLoginInfo(t.account())
                && AgentAccountFit.fits(t, ref.provider())) {
              (boundRefs.containsKey(id) ? boundLoginRefs : legacyLoginRefs).put(id, ref);
            }
          });
      Map<Long, Long> loginVersions =
          new HashMap<>(
              legacyLoginRefs.isEmpty() ? Map.of() : credentials.podLoginVersions(legacyLoginRefs));
      // 묶인 계정 쪽은 한 프록시 메서드 안에서 복호화·계산하고 AI 하나의 실패를 그 안에서 뺀다 — 여기서 AI 마다 프록시를 부르고 잡으면,
      // 안쪽 프록시를 지난 예외가 이 트랜잭션을 rollback-only 로 표시해 위치 전체가 500 이 된다.
      if (!boundLoginRefs.isEmpty()) {
        loginVersions.putAll(podAccounts.findBoundPodLoginVersions(boundLoginRefs));
      }
      // 로그인 내용 변경 번호(WP-1450) — 묶인 genia·chatgpt 계정만. 갱신은 secret_version 을 안 바꾸므로 이 번호로 runner 가
      // 안다. 위 findBoundRefs 가 읽은 계정 행의 번호를 그대로 쓴다(묶음·계정을 다시 읽지 않게).
      Map<Long, Long> loginRevisions = new HashMap<>();
      boundLoginRefs.forEach(
          (id, ref) -> {
            if (AgentProviders.isLogin(ref.provider())) {
              loginRevisions.put(id, boundRefs.get(id).loginRevision());
            }
          });
      // 마지막 활동 시각(WP-3034)은 AI 마다 따로 읽지 않고 한 번에 모아 읽는다(N+1 방지). 기록이 없는 AI 는 맵에 키가 없다.
      // 정의(이벤트 연결·작업 중 행 하트비트 중 늦은 것)는 포트 한 곳에 있다 — 쉬는 행의 멈춘 하트비트는 세지 않는다(PR #3043 리뷰 후속).
      Map<Long, Instant> activity = agentActivity.lastWorkingActivityAt(ids);
      for (Row row : rows) {
        long id = row.agentUserId();
        AgentTemplate t = templates.get(id);
        if (t == null) continue;
        agents.add(
            toAgent(
                principal,
                row,
                t,
                usernames.get(id),
                chains.getOrDefault(id, ManagedKeyChain.EMPTY),
                credentialRefs.get(id),
                loginVersions.get(id),
                loginRevisions.get(id),
                reposVersions.get(id),
                // 접속·활동 기록이 모두 없으면 null — runner 는 null(기록 없음)과 키 없음(옛 서버)을 가른다.
                activity.get(id),
                now));
      }
    }
    return new RunnerDesiredResponse(
        location.id(),
        location.name(),
        now,
        POLL_INTERVAL_SECONDS,
        properties.mcpUrl(),
        properties.apiUrl(),
        agents,
        modelProbes(location.id()));
  }

  /**
   * 이 위치의 모델 목록 받기(WP-3014) — 유효 PENDING 마다 gemini 와 antigravity 템플릿의 이미지(그 이미지에 {@code agy} 가 있다)를
   * 싣는다. 이미지를 줄 템플릿이 없으면 runner 가 돌릴 수 없으므로 싣지 않는다(받기는 5분 뒤 시간 초과로 끝난다). 읽기만 한다 — 만료는 거르기만 하고 쓰지
   * 않는다.
   */
  private List<RunnerModelProbe> modelProbes(long locationId) {
    List<Long> ids = modelProbeSource.pendingIdsAt(locationId);
    if (ids.isEmpty()) return List.of();
    Optional<String> image =
        registry.list().stream()
            .filter(t -> AgentProviders.GEMINI.equals(t.account()) && t.image() != null)
            .map(AgentTemplate::image)
            .findFirst();
    if (image.isEmpty()) return List.of();
    return ids.stream()
        .map(id -> new RunnerModelProbe(id, AgentProviders.GEMINI, image.get()))
        .toList();
  }

  /**
   * 관찰 상태 저장 — 실제 위치가 이 위치인 AI 만 고치고(단 꺼진 AI(desired STOP)의 STOPPING·STOPPED 보고는 어느 위치에서 와도 받는다 —
   * WP-1751), 없는 AI·다른 위치의 AI 는 {@code ignored} 로 돌려준다. generation·원하는 상태는 바꾸지 않는다(관찰은 원하는 상태가
   * 아니다). 관찰만으로 미뤄 둔 설정이 지금 적용으로 바뀌면 아래 「runner 깨우기」로만 runner 를 깨우고 그 밖의 runner 변경 이벤트는 내지 않는다. 관찰
   * 칸 쓰기는 보고 묶음 전체를 한 번에 보낸다.
   *
   * <p>관리자 화면 실시간 갱신(WP-1254): 관찰 칸을 쓰는 한 문장이 쓰기 전 행도 돌려주므로, 화면에 보이는 값({@code
   * VisibleRuntimeState})이나 화면 적용 판정({@link RolloutPolicy#pending})이 달라진 AI 만 한 이벤트로 알린다 — 같은 상태의
   * 거듭된 보고(60초마다)나 CPU·메모리만 바뀐 보고는 알리지 않는다. 다시 읽지 않는다.
   *
   * <p>runner 깨우기(WP-2000): 관찰만으로 runner 가 읽는 판정({@link RolloutPolicy#decide})이 지금 적용(NOW)이 아니던 것에서
   * NOW 로 바뀐 AI 가 하나라도 있으면(예: 컨테이너가 시작에 실패해 일이 없는 채 FAILED) 보고당 한 번 runner 를 깨워 미뤄 둔 설정이 나가게 한다. 이미
   * NOW 이던 AI 의 거듭된 보고는 깨우지 않는다. 화면 알림은 화면이 읽는 판정({@link RolloutPolicy#pending})의 전후가 다를 때 낸다.
   */
  public RunnerObservedResponse observed(RunnerPrincipal principal, RunnerObservedRequest req) {
    AgentLocationRepository.Row location = requireLocation(principal);
    // 사용량을 잴 수 있는지(WP-1280) — 모르면(null) 마지막 값을 둔다
    if (req.metricsAvailable() != null
        && !req.metricsAvailable().equals(location.metricsAvailable())) {
      locations.updateMetricsAvailable(location.id(), req.metricsAvailable());
    }
    // quota 키가 있을 때만 적는다(없으면 저장값 유지). capacity null 은 쿼터 없음으로 지운다.
    if (req.quota() != null) {
      locations.updateQuotaCapacity(location.id(), req.quota().capacity());
    }
    Map<Long, ObservedUpdate> updated =
        reconcileSlots(settings.updateObserved(location.id(), location.isDefault(), req.agents()));
    List<RunnerObservedAgent> applied = new ArrayList<>();
    List<Long> ignored = new ArrayList<>();
    for (RunnerObservedAgent o : req.agents()) {
      if (updated.containsKey(o.agentUserId())) applied.add(o);
      else ignored.add(o.agentUserId());
    }
    // 키 사슬은 정리 유예로 줄이기 전에 한 번만 읽는다 — 줄인 뒤 사슬로 「전」을 보면 옛 키 만료로 NOW 였던 것처럼 보여 전이를 놓친다.
    long tenantId = principal.tenantId();
    Map<Long, ManagedKeyChain> chains = readKeyChains(tenantId, applied, updated.values());
    Set<Long> decisionChanged = new HashSet<>();
    boolean becameNow = false;
    OffsetDateTime now = OffsetDateTime.now();
    Duration staleAfter = properties.slotStaleAfter();
    for (ObservedUpdate u : updated.values()) {
      if (!pendingApplyPossible(u)) continue;
      ManagedKeyChain keys = chains.getOrDefault(u.row().agentUserId(), ManagedKeyChain.EMPTY);
      // 화면 알림은 화면이 읽는 판정(pending), runner 깨우기는 runner 가 읽는 판정(decide)의 전이로 따로 본다 — 둘을 섞으면
      // 화면만 달라지는 경우(차단 generation 만 바뀜)에 runner 를 깨우거나, runner 가 달라지는 경우를 놓친다.
      // 「전」은 직전 관찰 시각으로 판정한다 — 시간만으로 바뀌는 판정(키 만료 여유·오래된 보고 상한)을 runner 의 60초 관찰 보고마다
      // 잡기 위해서다(최대 지연은 한 관찰 주기).
      OffsetDateTime beforeAt = u.before().observedAt() != null ? u.before().observedAt() : now;
      if (RolloutPolicy.pendingChanged(u.before(), beforeAt, u.row(), keys, now, staleAfter)) {
        decisionChanged.add(u.row().agentUserId());
      }
      if (!becameNow
          && RolloutPolicy.becameNow(u.before(), beforeAt, u.row(), keys, now, staleAfter)) {
        becameNow = true;
      }
    }
    afterObservedUpdated(tenantId, applied, chains);
    touchAccountsOfRunning(applied);
    if (becameNow) wakeup.publishChanged(tenantId, location.id());
    notifyVisibleChanges(updated.values(), decisionChanged);
    // 노드 디스크(WP-2361) — 실렸을 때만 상태를 적고, 필요하면 관리자 알림 이벤트를 낸다(커밋 뒤 notify 가 받는다).
    // 노드 행을 FOR UPDATE 로 잠그므로 잠금을 가장 짧게 쥐도록 트랜잭션 본문의 맨 끝에 둔다.
    applyNodeDisks(principal.tenantId(), location, req.nodeDisks());
    return new RunnerObservedResponse(applied.size(), ignored);
  }

  /**
   * 노드 디스크 보고를 반영한다(WP-2361). 부가 기능이라 실패해도 AI 관찰 상태 저장·응답은 그대로 둔다 — 반영은 세이브포인트(NESTED)에서 돌아 실패가 그
   * 범위에서만 되돌려지고, 여기서는 예외 종류만 남긴다(메시지에 값이 섞이지 않게).
   */
  private void applyNodeDisks(
      long tenantId, AgentLocationRepository.Row location, List<RunnerNodeDisk> disks) {
    // 실린 것이 없으면(대부분의 보고) 세이브포인트를 열지 않게 여기서 거른다
    if (disks == null || disks.isEmpty()) return;
    try {
      nodeDiskAlerts.apply(tenantId, location.id(), location.name(), disks);
    } catch (RuntimeException e) {
      log.warn("노드 디스크 보고 반영 실패: {}", e.getClass().getSimpleName());
    }
  }

  /**
   * 이 위치의 AI 로 반영된 보고 중 RUNNING 인 AI 가 묶인 계정의 마지막 사용 시각을 올린다(WP-1449). 계정 화면의 부가 정보라 실패해도 관찰 응답은
   * 그대로 둔다 — 구현이 세이브포인트로 되돌리고 여기서는 예외 종류만 남긴다(메시지에 값이 섞이지 않게).
   */
  private void touchAccountsOfRunning(List<RunnerObservedAgent> applied) {
    List<Long> running =
        applied.stream()
            .filter(o -> PHASE_RUNNING.equals(o.phase()))
            .map(RunnerObservedAgent::agentUserId)
            .toList();
    if (running.isEmpty()) return;
    try {
      accountUsageTouch.touchRunning(running);
    } catch (RuntimeException e) {
      log.warn("AI 계정 마지막 사용 시각 갱신 실패: {}", e.getClass().getSimpleName());
    }
  }

  /**
   * 새 Pod 가 보인 AI 들의 옛 Pod 칸을 정리하고 합친 AI 상태를 다시 쓴다(WP-1409). 칸 보고만으로는 새 Pod 칸이 보고하기 전까지 옛 Pod 의
   * 칸(마지막 WORKING 등)이 합친 상태에 남는다.
   *
   * <ul>
   *   <li>대상: 시작 시각을 아는 AI 중 시작 시각이 이번 보고로 바뀌었거나, 관찰 UPDATE 가 새 Pod 라 agent_* 를 지운 AI 만. 같은 Pod 의
   *       되풀이 보고(약 60초마다)는 칸을 읽지도 지우지도 않는다.
   *   <li>대상 AI 의 칸을 한 번에 읽어 {@link AgentSlotStateWriter} 로 보고 흐름과 같은 규칙(옛 Pod 칸 빼고 지움 → 오래된 칸 빼고
   *       합침 → 씀)을 적용한다. 새 Pod 판정의 「지우기」 위에 남은 칸이 있으면 그 합친 값으로 채우고, 없으면 지운 그대로(null)다.
   *   <li>시작 시각을 모르는 AI(시각 없는 STARTING)는 손대지 않는다 — 옛 칸을 가를 기준이 없어 다시 합치면 옛 Pod 상태가 되살아난다. 시각을 알리는
   *       다음 보고에서 정리된다.
   * </ul>
   *
   * <p>잠금 순서는 보고 흐름과 같다 — 설정 행(관찰 UPDATE 가 이미 잠금) 다음 칸 테이블.
   *
   * @return 다시 쓴 AI 는 쓴 뒤 행으로 바꾼 결과(쓰기 전 값은 그대로 — 화면 변경 알림 판정용)
   */
  private Map<Long, ObservedUpdate> reconcileSlots(Map<Long, ObservedUpdate> updated) {
    List<Long> targets =
        updated.values().stream()
            .filter(u -> u.row().startedAt() != null)
            .filter(u -> podChanged(u) || clearedByNewPod(u))
            .map(u -> u.row().agentUserId())
            .toList();
    if (targets.isEmpty()) return updated;
    Map<Long, List<Slot>> slotsOf = slots.findAllOf(targets);
    OffsetDateTime now = OffsetDateTime.now();
    Map<Long, ObservedUpdate> out = new LinkedHashMap<>(updated);
    for (Long id : targets) {
      ObservedUpdate u = updated.get(id);
      // 지금 Pod 시작 = 관찰값과 보고값(reported) 중 늦은 쪽 — updateObserved 는 여유를 넘게 앞선 보고값만 비운다(WP-1958).
      OffsetDateTime observed = u.row().startedAt();
      OffsetDateTime current =
          AgentRuntimeSlotRepository.currentPodStart(observed, u.row().reportedPodStartedAt());
      Row written =
          slotWriter.write(
              id,
              slotsOf.getOrDefault(id, List.of()),
              u.row().observedPodUid(),
              observed,
              current,
              now,
              null);
      out.put(id, new ObservedUpdate(written, u.before()));
    }
    return out;
  }

  /**
   * 켜져 있고(RUN) 쓰기 전 또는 쓴 뒤에 반영하지 않은 generation 이 있는 AI 인지 — 적용 판정이 NONE 이 아닐 수 있는 AI 만 판정·키 사슬 조회
   * 대상이다.
   */
  private static boolean pendingApplyPossible(ObservedUpdate u) {
    return u.row().desired() == Desired.RUN
        && (u.before().hasUnappliedGeneration() || u.row().hasUnappliedGeneration());
  }

  /**
   * 이번 관찰 보고에 필요한 키 사슬을 한 번에 읽는다(WP-2000) — 보고에 generation 이 있는 AI(키 정리 대상) ∪ 적용 판정이 필요한 AI. 둘 다
   * 없으면 읽지 않는다.
   */
  private Map<Long, ManagedKeyChain> readKeyChains(
      long tenantId, List<RunnerObservedAgent> applied, Collection<ObservedUpdate> updates) {
    Set<Long> ids = new HashSet<>();
    for (RunnerObservedAgent o : applied) {
      if (o.observedGeneration() != null) ids.add(o.agentUserId());
    }
    for (ObservedUpdate u : updates) {
      if (pendingApplyPossible(u)) ids.add(u.row().agentUserId());
    }
    if (ids.isEmpty()) return Map.of();
    return agentKeys.managedChains(ids, tenantId);
  }

  /** 이번 관찰 보고로 Pod 시작 시각이 바뀌었는지(새 Pod). */
  private static boolean podChanged(ObservedUpdate u) {
    return !Objects.equals(
        VisibleRuntimeState.instant(u.before().startedAt()),
        VisibleRuntimeState.instant(u.row().startedAt()));
  }

  /** 관찰 UPDATE 가 새 Pod 라 AI 상태를 지웠는지 — 쓰기 전에는 있었고 쓴 뒤에는 없다. */
  private static boolean clearedByNewPod(ObservedUpdate u) {
    return u.before().agentState() != null && u.row().agentState() == null;
  }

  /**
   * 고친 AI 들 중 화면에 보이는 값이 쓰기 전과 달라졌거나(WP-1254) 적용 판정이 바뀐(WP-2000 — 상세 응답의 pendingApply) AI 만 모아 한 번
   * 알린다 — 쓰기 전 행은 같은 UPDATE 가 돌려준다. 보이는 값과 판정이 함께 바뀌어도 AI 당 한 번이다.
   */
  private void notifyVisibleChanges(Collection<ObservedUpdate> updates, Set<Long> decisionChanged) {
    List<Long> changed =
        updates.stream()
            .filter(
                u ->
                    VisibleRuntimeState.of(u.before()).differsFrom(u.row())
                        || decisionChanged.contains(u.row().agentUserId()))
            .map(u -> u.row().agentUserId())
            .toList();
    changeNotifier.agentsChanged(ResourceChangedEvent.OP_UPDATED, changed, null);
  }

  /**
   * 관찰 칸을 고친 AI 들에 이어서 할 일 — 같은 트랜잭션에서 돈다(WP-1253). 보고한 generation 으로 현재 managed 키가 확인되면({@link
   * ManagedKeyChain#isConfirmed}) 그 AI 의 이 워크스페이스 다른 managed 키를 정리 유예로 줄인다. 옛 generation 보고·교체
   * generation 이 없는 옛 키는 그대로 둔다. 줄이기는 늦추지 않으므로 60초마다 같은 보고가 와도 만료가 밀리지 않는다. 키 조회와 줄이기는 보고 묶음 전체에 한
   * 번씩 한다.
   *
   * @param applied 이 위치의 AI 로 확인돼 반영된 보고들
   * @param chains 줄이기 전에 한 번 읽은 키 사슬(generation 이 있는 보고의 AI 가 모두 들어 있다)
   */
  private void afterObservedUpdated(
      long tenantId, List<RunnerObservedAgent> applied, Map<Long, ManagedKeyChain> chains) {
    List<RunnerObservedAgent> withGen =
        applied.stream().filter(o -> o.observedGeneration() != null).toList();
    if (withGen.isEmpty()) return;
    List<Long> confirmedAgents = new ArrayList<>();
    List<Long> keep = new ArrayList<>();
    for (RunnerObservedAgent o : withGen) {
      ManagedKeyChain chain = chains.getOrDefault(o.agentUserId(), ManagedKeyChain.EMPTY);
      if (!chain.isConfirmed(o.observedGeneration())) continue;
      confirmedAgents.add(o.agentUserId());
      keep.add(chain.current().orElseThrow().id());
    }
    agentKeys.shortenOthersToGrace(confirmedAgents, tenantId, keep);
  }

  /**
   * AI 키 자동 발급(WP-1253) — 이 위치에서 켜져 있는 AI 만(아니면 404). 설정 행을 먼저 잠가 같은 AI 의 동시 발급·끄기와 차례로 선다. 키 사슬은 이
   * 워크스페이스(토큰의 테넌트) 안에서만 본다.
   *
   * <p>Pod 안의 MCP 헤더·알림 감시는 키를 시작할 때 읽어 들고 있어 새 키는 Pod 를 다시 띄워야 반영된다. 그래서 경우를 나눈다.
   *
   * <ol>
   *   <li><b>재시도</b> — 현재 managed 키가 아직 어떤 Pod 에도 쓰였다고 확인되지 않았으면({@link
   *       ManagedKeyChain#isUndelivered}) runner 가 앞 응답을 받지 못한 것으로 본다. 같은 generation 으로 새 키를 주고
   *       전달되지 않은 앞 키는 바로 만료·회수한다. generation 은 올리지 않는다 — 재시도가 Pod 를 거듭 갈아치우지 않게.
   *   <li><b>죽은 키 교체</b> — 활성 managed 키가 없는데 전에 있었고(회수·만료) Pod 가 떠 있었다면(관찰 generation 있음) 그 Pod 는
   *       이미 인증되지 않는다. 쉬는 중을 보고할 수도 없으니 generation 을 올리고 바로 적용(NOW)한다. 이미 바로 적용이 걸려 있으면(끄고 다시 켬 등 —
   *       runner 가 어차피 새 Pod 를 만든다) 올리지 않는다 — 다시 켤 때마다 Pod 를 두 번 만들지 않게.
   *   <li><b>교체</b> — 활성 managed 키가 있고 쓰였으면 generation 을 올리고 쉴 때 적용(IDLE — 아직 반영 안 된 NOW 가 걸려 있으면
   *       그대로)한다. 옛 키는 지금 줄이지 않는다(지금 Pod 가 계속 쓴다). 옛 키가 24시간 안에 만료되면 {@link RolloutPolicy} 가 쉬기를
   *       기다리지 않는다.
   *   <li><b>첫 발급</b> — generation 을 올리지 않는다. 정리 유예에 든 키만 있을 때(끄고 곧 다시 켬·다른 위치로 옮겼다 돌아옴)도 첫 발급으로 본다
   *       — 그 키는 지워지는 Pod 의 것이고 runner 는 어차피 새 Pod 를 만든다.
   * </ol>
   *
   * <p>새 키 행에는 늘 그 키가 맞춰진 generation(올렸으면 올린 값, 아니면 지금 값)을 교체 generation 으로 남긴다 — 그 generation 의
   * Pod 가 관찰되면 「쓰인 키」가 되고 다른 managed 키가 정리된다.
   *
   * <p>generation 올리기는 generation·apply_mode 만 고친다 — 관리자가 남긴 updated_by 를 지우지 않는다.
   */
  public RunnerAgentKeyResponse issueAgentKey(RunnerPrincipal principal, long agentUserId) {
    AgentLocationRepository.Row location = requireLocation(principal);
    long tenantId = principal.tenantId();
    Row row =
        settings
            .findRunningAtForUpdate(agentUserId, location.id(), location.isDefault())
            .orElseThrow(RunnerAgentNotFoundException::new);
    ManagedKeyChain chain = agentKeys.managedChain(agentUserId, tenantId);
    // 교체·재시도 판정은 정리 유예에 든 키(끄기·위치 이동으로 줄여 retiring_at 이 남은 — 지워지는 Pod 의 키)를 빼고 한다. 죽은 키 판정은 전체
    // 사슬로 한다 — 유예 중인 키가 있다는 것은 일부러 내린 것(Pod 를 지우는 중)이라 죽은 키를 쥔 채 떠 있는 Pod 가 아니다.
    ManagedKeyChain live = chain.live();
    boolean undelivered = live.isUndelivered(row.generation(), row.observedGeneration());
    // 올릴 적용 시점 — null 이면 generation 을 올리지 않는다(재시도·첫 발급).
    ApplyMode bump = null;
    if (!live.isEmpty() && !undelivered) {
      bump = ApplyMode.IDLE;
    } else if (chain.isEmpty()
        && row.observedGeneration() != null
        && !pendingApplyNow(row)
        && agentKeys.hasManagedHistory(agentUserId, tenantId)) {
      bump = ApplyMode.NOW;
    }
    long keyGeneration = row.generation();
    if (bump != null) {
      keyGeneration =
          settings.bumpGenerationForRotation(
              agentUserId, bump, versions.current(row.templateName()).orElse(null));
      transitions.keyRotated(agentUserId, location.id());
    }
    Long replaceKeyId = undelivered ? live.current().orElseThrow().id() : null;
    ManagedKey key =
        agentKeys.issueManaged(agentUserId, tenantId, keyGeneration, replaceKeyId, location.name());
    return new RunnerAgentKeyResponse(
        key.id(), key.plaintext(), key.expiresAt(), key.rotateAfter());
  }

  /** 아직 반영되지 않은 바로 적용(NOW)이 걸려 있는지 — 켜기·다시 시작 직후처럼 runner 가 어차피 Pod 를 새로 만든다. */
  private static boolean pendingApplyNow(Row row) {
    return row.applyMode() == ApplyMode.NOW && row.hasUnappliedGeneration();
  }

  /** 모델 연결 원문(WP-1253) — 이 위치에서 켜져 있는 AI 만(아니면 404), 활성 연결이 없으면 404. */
  @Transactional(readOnly = true)
  public RunnerClaudeSecretResponse claudeSecret(RunnerPrincipal principal, long agentUserId) {
    AgentLocationRepository.Row location = requireLocation(principal);
    if (!settings.isRunningAt(agentUserId, location.id(), location.isDefault())) {
      throw new RunnerAgentNotFoundException();
    }
    // WP-1448: 묶인 계정이 먼저, 없으면 활성 연결 — desired 의 claude 버전과 같은 순서.
    ActiveProviderSecret secret =
        podAccounts
            .findBoundSecret(agentUserId)
            .or(() -> credentials.findActiveSecret(agentUserId))
            .orElseThrow(() -> new RunnerSecretNotFoundException("AI에 등록된 모델 연결이 없습니다"));
    return new RunnerClaudeSecretResponse(secret.id(), secret.provider(), secret.plaintext());
  }

  /**
   * 로그인 정보 원문(WP-1296·1297) — 캐시 금지 응답으로 나간다. 이 위치에서 켜져 있는 AI 만(아니면 RUNNER_AGENT_NOT_FOUND 404 —
   * runner 가 다시 시도한다). 활성 연결이 없거나 템플릿의 로그인 계정과 다른 종류면(템플릿이 로그인 계정을 요구하지 않을 때 포함)
   * RUNNER_SECRET_NOT_FOUND 404 — runner 가 Pod 의 로그인 정보를 지운다. last_used_at 은 갱신하지 않는다(claude 와 같다).
   *
   * <p>WP-1410: OpenCode 템플릿의 OpenAI 호환 연결도 같은 경로로 나간다 — 원문 JSON 에 「연결에 지정한 모델」({@code
   * defaultModel} — 이 연결의 「providerId/」 접두가 아니면 null)을 한 필드 더해, Pod 엔트리포인트가 모델 칸이 {@code auto} 일 때
   * 쓰게 한다(runner 는 provider 를 보지 않는다). version 은 연결 id 가 아니라 desired 의 참조와 같은 함수로 계산한 값이다.
   */
  @Transactional(readOnly = true)
  public RunnerLoginSecretResponse loginSecret(RunnerPrincipal principal, long agentUserId) {
    AgentLocationRepository.Row location = requireLocation(principal);
    if (!settings.isRunningAt(agentUserId, location.id(), location.isDefault())) {
      throw new RunnerAgentNotFoundException();
    }
    // 템플릿이 사라졌거나, 연결이 없거나, 템플릿의 로그인 계정과 다른 종류면 모두 「로그인 정보 없음」이다. OpenCode 는 원문 + defaultModel
    // 과, desired 의 참조와 같은 함수로 계산한 version 이 같은 행에서 나온다(WP-1410).
    ActiveProviderSecret secret =
        settings
            .find(agentUserId)
            .flatMap(row -> registry.find(row.templateName()))
            .filter(t -> AgentProviders.deliversLoginInfo(t.account()))
            .flatMap(
                t ->
                    podLoginSecret(agentUserId)
                        .filter(sec -> AgentAccountFit.fits(t, sec.provider())))
            .orElseThrow(() -> new RunnerSecretNotFoundException("AI에 연결할 로그인 정보가 없습니다"));
    return new RunnerLoginSecretResponse(secret.id(), secret.provider(), secret.plaintext());
  }

  /**
   * Pod 에 넘길 로그인 정보(WP-1448) — 묶인 계정이 먼저, 없으면 활성 연결. 둘 다 같은 함수({@link
   * AiAgentCredentialService#toPodLoginSecret})로 다듬으므로 version 이 desired 의 login 버전과 같다. 묶인 계정이
   * 템플릿에 맞지 않으면 (활성 연결로 내려가지 않고) 호출자의 맞음 검사에서 「없음」이 된다 — desired 도 묶인 계정 참조로 판정해 null 이다.
   */
  private Optional<ActiveProviderSecret> podLoginSecret(long agentUserId) {
    return podAccounts
        .findBoundSecret(agentUserId)
        .map(sec -> credentials.toPodLoginSecret(agentUserId, sec))
        .or(() -> credentials.findPodLoginSecret(agentUserId));
  }

  /**
   * AI 의 저장소 토큰 원문(WP-1268) — 캐시 금지 응답으로 나간다. 이 위치에서 켜져 있는 AI 만(아니면 404). 토큰이 없으면 404 가 아니라 빈
   * 목록·version null 이다(runner 가 남은 키를 지우게). 돌려준 토큰의 last_used_at 을 지금으로 고친다.
   */
  public RunnerReposSecretResponse reposSecret(RunnerPrincipal principal, long agentUserId) {
    AgentLocationRepository.Row location = requireLocation(principal);
    if (!settings.isRunningAt(agentUserId, location.id(), location.isDefault())) {
      throw new RunnerAgentNotFoundException();
    }
    return repoCredentials.secretsFor(agentUserId);
  }

  /** 토큰의 위치 — 토큰은 위치와 함께 지워지므로 보통 있지만, 없으면 404. */
  private AgentLocationRepository.Row requireLocation(RunnerPrincipal principal) {
    return locations
        .findById(principal.locationId())
        .orElseThrow(AgentLocationNotFoundException::new);
  }

  /**
   * 설정 행 + 레지스트리 템플릿 → desired 항목. 이미지·자원·보조 컨테이너·플러그인은 레지스트리의 현재 템플릿 값이다. {@code applyNow} 는
   * {@link RolloutPolicy} 가 지금 적용이라고 할 때만 참이다 — 그 밖에는 runner 가 지금 Pod 를 그대로 두고, AI 가 쉬는 중이라고 보고하면
   * Works 가 변경 이벤트를 내 다시 조회하게 한다(WP-1250).
   *
   * @param keys 이 AI 의 이 워크스페이스 활성 managed 키 사슬
   * @param credential 활성 모델 연결 id·provider(없으면 null)
   * @param loginVersion 로그인 정보 버전(템플릿이 로그인 계정을 요구하고 활성 연결이 그 계정일 때만 — genia·chatgpt 는 연결 id,
   *     OpenCode 는 Pod 에 넘길 원문의 해시. 아니면 null)
   * @param loginRevision 묶인 로그인 계정의 내용 변경 번호(WP-1450, 아니면 null)
   * @param reposVersion 저장소 토큰 버전(등록·교체·폐기 시각의 epoch 밀리초, 행이 없으면 null)
   * @param lastSeenAt AI 의 마지막 활동 시각(WP-3034) — 이벤트 연결(agent_connection)·하트비트 중 늦은 것. 둘 다 없으면 null
   */
  private RunnerDesiredAgent toAgent(
      RunnerPrincipal principal,
      Row row,
      AgentTemplate t,
      String username,
      ManagedKeyChain keys,
      ActiveCredentialRef credential,
      Long loginVersion,
      Long loginRevision,
      Long reposVersion,
      Instant lastSeenAt,
      OffsetDateTime now) {
    TemplateShape shape = shapeOf(t);
    return new RunnerDesiredAgent(
        row.agentUserId(),
        username,
        principal.tenantId(),
        row.generation(),
        RolloutPolicy.decide(row, keys, now, properties.slotStaleAfter())
            == RolloutPolicy.Decision.NOW,
        t.name(),
        t.version(),
        t.image(),
        shape.resources(),
        shape.sidecars(),
        shape.plugins(),
        row.config(),
        secretsFor(t, keys.live(), credential, loginVersion, reposVersion),
        loginVersion == null ? null : loginRevision,
        lastSeenAt);
  }

  /** 템플릿 한 개의 runner 모양 — 이름@버전마다 한 번만 바꾼다. */
  private TemplateShape shapeOf(AgentTemplate t) {
    return shapes.computeIfAbsent(
        t.name() + "@" + t.version(),
        k ->
            new TemplateShape(
                t.resources() == null
                    ? Map.of()
                    : objectMapper.convertValue(t.resources(), MAP_TYPE),
                objectMapper.convertValue(t.sidecars(), LIST_TYPE),
                objectMapper.convertValue(t.plugins(), LIST_TYPE)));
  }

  /**
   * 비밀값 참조 — 원문 없이 이름·출처·버전만. agent-key 는 Works 가 띄우는 AI 모두에(현재 managed 키 id·rotateAfter, 아직 없으면
   * null — 정리 유예에 든 키만 남았으면 그것도 「없음」이라 runner 가 새로 받는다. 끄고 곧 다시 켰을 때 5분 뒤 만료될 키로 Pod 를 띄우지 않게),
   * claude 는 템플릿이 요구할 때(활성 연결 id, 없으면 null), repos 는 템플릿이 {@code repo} 를 요구할 때(AI 별·호스트별 저장소 토큰 묶음의
   * 버전 — 등록·교체·폐기 시각의 epoch 밀리초, 토큰 행이 없으면 null. WP-1268), login 은 템플릿이 genia·chatgpt·opencode 를
   * 요구할 때 {@code loginVersion}(desired 가 미리 정한 값 — 활성 연결이 템플릿 계정과 같을 때만 있고, 없거나 다른 종류면 null 이라
   * runner 가 Pod 의 로그인 정보를 지운다. WP-1296·1297·1410).
   */
  private static List<RunnerSecretRef> secretsFor(
      AgentTemplate t,
      ManagedKeyChain keys,
      ActiveCredentialRef credential,
      Long loginVersion,
      Long reposVersion) {
    Long claudeVersion = credential == null ? null : credential.id();
    List<RunnerSecretRef> out = new ArrayList<>();
    Optional<ManagedKeyChain.Key> key = keys.current();
    out.add(
        new RunnerSecretRef(
            "agent-key",
            RunnerSecretRef.SOURCE_WORKS,
            key.map(ManagedKeyChain.Key::id).orElse(null),
            key.map(ManagedKeyChain.Key::rotateAfter).orElse(null)));
    for (String need : t.requires()) {
      if ("claude".equals(need)) {
        out.add(new RunnerSecretRef("claude", RunnerSecretRef.SOURCE_WORKS, claudeVersion, null));
      } else if ("repo".equals(need)) {
        out.add(new RunnerSecretRef("repos", RunnerSecretRef.SOURCE_WORKS, reposVersion, null));
      } else if (AgentProviders.deliversLoginInfo(AgentProviders.accountForRequirement(need))) {
        out.add(new RunnerSecretRef("login", RunnerSecretRef.SOURCE_WORKS, loginVersion, null));
      }
    }
    return out;
  }
}
