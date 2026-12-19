package com.workplace.agentruntime.service;

import com.workplace.agentruntime.dto.AgentLocationAgent;
import com.workplace.agentruntime.dto.AgentLocationResponse;
import com.workplace.agentruntime.dto.AgentLocationTokenResponse;
import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.LocationConnection;
import com.workplace.agentruntime.dto.UpdateAgentLocationRequest;
import com.workplace.agentruntime.exception.AgentLocationConflictException;
import com.workplace.agentruntime.exception.AgentLocationNotFoundException;
import com.workplace.agentruntime.outbound.AgentRuntimeChangeNotifier;
import com.workplace.agentruntime.realtime.RunnerSseRegistry;
import com.workplace.agentruntime.repository.AgentLocationRepository;
import com.workplace.agentruntime.repository.AgentLocationRepository.Row;
import com.workplace.agentruntime.repository.AgentRunnerTokenRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.audit.service.AuditLogService;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AfterCommit;
import com.workplace.global.util.CapabilityTokens;
import com.workplace.global.util.Texts;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * AI 실행 위치 관리 서비스(WP-1248) — 등록·수정·기본 이동·삭제와 runner 토큰 발급·재발급. 관리자 권한은 컨트롤러({@code @RequireAdmin})가
 * 책임진다.
 *
 * <p>토큰 평문은 생성·재발급 응답으로만 한 번 나가고 DB 에는 SHA-256 해시만 남는다. 위치당 쓸 수 있는 토큰은 1개라 재발급하면 옛 토큰을 회수한다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class AgentLocationService {

  /** 이 시간 안에 토큰을 쓴 위치만 CONNECTED 로 본다(runner 가 주기적으로 부르는 것을 전제). */
  static final Duration CONNECTED_WITHIN = Duration.ofMinutes(2);

  /**
   * 이 시간 넘게 토큰을 쓰지 않은 위치는 「끊김」으로 본다(WP-3056) — runner 가 끊긴 위치에선 정지 보고가 오지 않아 끈 AI 가 영영 「종료 중」에 머물기
   * 때문. {@link #CONNECTED_WITHIN} 보다 훨씬 길게 잡아 잠깐의 끊김·재시작에는 흔들리지 않게 한다. 설정으로 빼지 않는다.
   */
  public static final Duration LOST_AFTER = Duration.ofMinutes(10);

  /** 새 위치의 기본 자리 수(요청에 없을 때). */
  private static final int DEFAULT_CAPACITY = 3;

  /** 토큰 평문 앞 몇 자를 화면용 prefix 로 남길지 — 평문 전체를 추측할 수 없는 길이만큼만. */
  private static final int TOKEN_PREFIX_LENGTH = 12;

  private final AgentLocationRepository locations;
  private final AgentRunnerTokenRepository tokens;
  private final AuditLogService auditLogService;
  private final UserRepository userRepository;
  private final RunnerSseRegistry runnerSse;
  private final AgentRuntimeChangeNotifier changeNotifier;
  private final AgentRuntimeSettingRepository settings;
  private final AgentRuntimeTransitions transitions;

  /** 모든 위치 — 기본 위치 먼저. 자리 사용 수·연결 상태·쓰는 AI 포함. */
  @Transactional(readOnly = true)
  public List<AgentLocationResponse> list() {
    // 켜진 수·쓰는 AI 는 위치마다 묻지 않고 한 번씩 읽는다 — 위치 미지정(기본 따라가기) 설정은 기본 위치에 더한다.
    Map<Long, Integer> running = locations.countRunningByLocation();
    int unassigned = running.getOrDefault(null, 0);
    Map<Long, List<AgentLocationAgent>> agents = locations.findAgentsByLocation();
    List<AgentLocationAgent> unassignedAgents = agents.getOrDefault(null, List.of());
    return locations.findAll().stream()
        .map(
            r -> {
              List<AgentLocationAgent> direct = agents.getOrDefault(r.id(), List.of());
              return toResponse(
                  r,
                  running.getOrDefault(r.id(), 0) + (r.isDefault() ? unassigned : 0),
                  r.isDefault() ? merged(direct, unassignedAgents) : direct,
                  direct.size());
            })
        .toList();
  }

  /** 위치 한 개 — 없거나 다른 워크스페이스의 것이면 404. */
  @Transactional(readOnly = true)
  public AgentLocationResponse get(long id) {
    return withUsage(require(id));
  }

  /** 기본 위치 id — 실행 위치를 지정하지 않은 AI 가 쓴다. 없으면 비어 있음. */
  @Transactional(readOnly = true)
  public Optional<Long> defaultLocationId() {
    return locations.findDefaultId();
  }

  /**
   * 그 위치의 runner 가 지금 연결돼 있는가(WP-3014) — 토큰을 {@link #CONNECTED_WITHIN} 안에 쓴 위치만 true. 없는 위치·다른
   * 워크스페이스 위치는 false. 계정 모델 목록 받기가 일을 맡길 위치를 고를 때 쓴다.
   */
  @Transactional(readOnly = true)
  public boolean isConnected(long locationId) {
    return locations
        .findById(locationId)
        .map(r -> connectionOf(r) == LocationConnection.CONNECTED)
        .orElse(false);
  }

  /** AI 의 실제 위치 — 지정 위치 ?? 기본 위치(둘 다 없으면 null). 실행 설정·상태 보고가 이벤트를 낼 위치를 정할 때 쓴다. */
  @Transactional(readOnly = true)
  public Long effectiveLocationId(Long locationId) {
    return locations.effectiveId(locationId);
  }

  /** 위치 등록 + 첫 토큰 발급. 이 워크스페이스의 첫 위치면 자동으로 기본이 된다. 이름이 겹치면 409. */
  public AgentLocationTokenResponse create(long callerId, CreateAgentLocationRequest req) {
    String name = req.name().trim();
    // 「첫 위치」 판정과 기본 유일성이 동시 요청에 깨지지 않게 위치 변경을 차례로 세운다.
    locations.lockTenantLocations();
    requireUniqueName(name, null);
    boolean first = locations.count() == 0;
    int capacity = req.capacity() == null ? DEFAULT_CAPACITY : req.capacity();
    String description = blankToNull(req.description());
    long id;
    try {
      id = locations.insert(name, description, capacity, first, callerId);
    } catch (DuplicateKeyException e) {
      throw AgentLocationConflictException.nameTaken();
    }

    IssuedToken token = issueToken(id, callerId);
    audit(
        callerId,
        "AGENT_LOCATION_CREATED",
        id,
        "AI 실행 위치 등록: " + name,
        Map.of("locationId", id, "name", name, "capacity", capacity));
    // 방금 만든 행으로 응답한다(토큰은 아직 쓰이지 않았다). 첫 위치면 기본이 되어 위치를 지정하지 않은 설정이 이리로 오므로, 쓰는 AI·자리 수는
    // 다시 센다.
    Row created = new Row(id, name, description, first, capacity, token.prefix(), null, null, null);
    changeNotifier.locationChanged(ResourceChangedEvent.OP_CREATED, id, callerId);
    return new AgentLocationTokenResponse(withUsage(created), token.plaintext());
  }

  /**
   * 이름·설명·자리 수 수정. 이름이 겹치면 409, 없으면 404. 자리 수를 지금 켜져 있는 AI 수보다 적게 줄이면 409 — 테넌트 락을 잡은 뒤 세어 동시 켜기와
   * 차례로 일어나게 한다.
   */
  public AgentLocationResponse update(long id, UpdateAgentLocationRequest req) {
    locations.lockTenantLocations();
    Row row = require(id);
    int used = locations.countRunning(id, row.isDefault());
    if (used > req.capacity()) {
      throw new AgentLocationConflictException("켜져 있는 AI 수보다 적게 줄일 수 없습니다. 먼저 AI를 끄세요");
    }
    String name = req.name().trim();
    requireUniqueName(name, id);
    String description = blankToNull(req.description());
    try {
      locations.update(id, name, description, req.capacity());
    } catch (DuplicateKeyException e) {
      throw AgentLocationConflictException.nameTaken();
    }
    changeNotifier.locationChanged(ResourceChangedEvent.OP_UPDATED, id, null);
    return toResponse(
        row.withName(name).withDescription(description).withCapacity(req.capacity()),
        used,
        locations.findAgentsAt(id, row.isDefault()),
        locations.countSettingsUsing(id));
  }

  /**
   * 기본 위치를 이 위치로 옮긴다(옛 기본은 내려간다). 이미 기본이면 변화 없음.
   *
   * <p>위치를 지정하지 않고 켜져 있는 AI 들은 기본을 따라 새 위치로 옮겨 가므로, 새 위치에 직접 지정돼 켜진 AI 와 합쳐 자리 수를 넘으면 409(WP-1247).
   * 테넌트 락을 잡은 뒤 세어 「켜기」와 차례로 일어나게 한다. 옮기면 두 위치의 runner 에게 알린다.
   *
   * <p>위치를 지정하지 않은 AI 들은 실제 위치가 옛 기본 → 새 기본으로 바뀐다 — 켜져 있으면 옛 위치의 runner 가 Pod 를 바로 지우므로, 키 정리 한
   * 규칙({@link AgentKeyRetirement})에 실제 위치 변화로 넘긴다(켜진 AI 만 줄어든다, WP-1264). 옛 기본이 없었으면 옮겨 갈 Pod 가 없어
   * 넘기지 않는다. 관리자 화면 알림은 위치 변경 한 건으로 충분하다 — 웹은 이 리소스를 받으면 AI 실행 조회를 모두 다시 읽는다(WP-1254).
   */
  public void setDefault(long id) {
    locations.lockTenantLocations();
    Optional<Long> oldDefault = locations.findDefaultId();
    if (oldDefault.filter(d -> d == id).isPresent()) return;
    Row row = require(id);
    if (locations.countRunning(id, true) > row.capacity()) {
      throw new AgentLocationConflictException(
          "이 실행 위치의 자리가 모자라 기본으로 바꿀 수 없습니다. 자리 수를 늘리거나 먼저 AI를 끄세요");
    }
    // 부분 유니크(워크스페이스당 기본 1개) 때문에 옛 기본을 먼저 내린 뒤 새 기본을 올린다.
    locations.clearDefault();
    locations.markDefault(id);
    // 설정 행·generation 은 그대로이고 미지정 AI 의 실제 위치만 옮겨 간다 — 키 정리·runner 알림은 전이 규칙이 한다(WP-1287).
    transitions.defaultLocationMoved(oldDefault.orElse(null), id, settings::findUnassigned);
    // 기본 위치가 바뀌면 AI 목록의 실행 위치 표시(기본이면 비움)도 바뀐다(WP-1254).
    changeNotifier.locationChanged(ResourceChangedEvent.OP_UPDATED, id, null);
  }

  /** runner 토큰 재발급 — 옛 토큰을 회수하고 새 평문을 한 번만 돌려준다. 없으면 404. */
  public AgentLocationTokenResponse rotateToken(long callerId, long id) {
    // 테넌트 락으로 동시 재발급·삭제와 차례로 선다 — 「위치당 활성 토큰 1개」 부분 유니크 위반이나 지워진 위치에 토큰을 넣는 FK 위반(500)이 나지 않게.
    locations.lockTenantLocations();
    Row row = require(id);
    tokens.revokeActive(id);
    IssuedToken token = issueToken(id, callerId);
    audit(
        callerId,
        "AGENT_LOCATION_TOKEN_ROTATED",
        id,
        "AI 실행 위치 토큰 재발급: " + row.name(),
        Map.of("locationId", id, "name", row.name()));
    // 새 토큰은 아직 쓰이지 않았다 — 마지막 사용 시각이 비어 연결 상태는 PENDING.
    closeRunnerStreams(id);
    changeNotifier.locationChanged(ResourceChangedEvent.OP_UPDATED, id, callerId);
    Row rotated = row.withTokenPrefix(token.prefix()).withLastSeenAt(null);
    return new AgentLocationTokenResponse(withUsage(rotated), token.plaintext());
  }

  /** 위치 삭제 — 기본 위치와 실행 설정이 쓰는 위치는 지울 수 없다(409). 토큰은 함께 지워진다. */
  public void delete(long callerId, long id) {
    // 테넌트 락을 잡은 뒤 판정한다 — 이 위치로 설정을 저장하는 요청도 같은 락 아래에서 돌아 FK 500 대신 409 가 된다.
    locations.lockTenantLocations();
    Row row = require(id);
    if (row.isDefault()) {
      throw new AgentLocationConflictException("기본 실행 위치는 삭제할 수 없습니다. 다른 위치를 기본으로 바꾼 뒤 삭제하세요");
    }
    // 실행 설정이 이 위치를 가리키면 FK(ON DELETE RESTRICT)가 500 을 내기 전에 409 로 안내한다(WP-1247).
    if (locations.countSettingsUsing(id) > 0) {
      throw new AgentLocationConflictException("이 실행 위치를 쓰는 AI가 있습니다. 먼저 AI의 실행 위치를 바꾸세요");
    }
    locations.delete(id);
    closeRunnerStreams(id);
    changeNotifier.locationChanged(ResourceChangedEvent.OP_DELETED, id, callerId);
    audit(
        callerId,
        "AGENT_LOCATION_DELETED",
        id,
        "AI 실행 위치 삭제: " + row.name(),
        Map.of("locationId", id, "name", row.name()));
  }

  /**
   * 커밋 뒤 이 위치의 runner 변경 스트림을 닫는다(WP-1249) — 회수된 옛 토큰으로 연 스트림이 계속 신호를 받지 않게. runner 는 다시 붙으며 토큰을 다시
   * 검증받는다. 파드 사이 중계(WP-1973)를 켠 상태에서는 다른 인스턴스의 연결까지 같은 신호로 즉시 닫히고, 중계를 끈 상태에서는 자기 인스턴스의 연결만 즉시 닫히고
   * 나머지는 연결 수명(30분)이 지나면 끊긴다.
   */
  private void closeRunnerStreams(long locationId) {
    long tenantId = TenantContext.require();
    AfterCommit.run(() -> runnerSse.closeAll(tenantId, locationId));
  }

  /** 발급한 토큰 — 응답용 평문(한 번만 나간다)과 화면용 앞자리. */
  private record IssuedToken(String plaintext, String prefix) {}

  /** 새 토큰을 만들어 해시로 저장하고 평문·앞자리를 돌려준다(저장된 prefix 는 평문 앞 12자). */
  private IssuedToken issueToken(long locationId, long callerId) {
    String plaintext = CapabilityTokens.generate("rt_");
    String prefix = plaintext.substring(0, Math.min(TOKEN_PREFIX_LENGTH, plaintext.length()));
    tokens.insert(
        locationId,
        TenantContext.require(),
        prefix,
        CapabilityTokens.sha256Hex(plaintext),
        callerId);
    return new IssuedToken(plaintext, prefix);
  }

  /** 위치 한 행 — 없거나 다른 워크스페이스의 것이면 404. */
  private Row require(long id) {
    return locations.findById(id).orElseThrow(AgentLocationNotFoundException::new);
  }

  private void requireUniqueName(String name, Long exceptId) {
    if (locations.existsByName(name, exceptId)) throw AgentLocationConflictException.nameTaken();
  }

  /** 저장 행 → 응답 — 이 위치 하나의 자리 사용 수·쓰는 AI·직접 지정 설정 수를 읽는다(기본 위치면 위치 미지정 AI 포함). */
  AgentLocationResponse withUsage(Row r) {
    return toResponse(
        r,
        locations.countRunning(r.id(), r.isDefault()),
        locations.findAgentsAt(r.id(), r.isDefault()),
        locations.countSettingsUsing(r.id()));
  }

  /** 직접 지정한 AI 와 기본을 따라온 AI 를 이름순으로 합친다(목록에서 기본 위치용). */
  private static List<AgentLocationAgent> merged(
      List<AgentLocationAgent> direct, List<AgentLocationAgent> unassigned) {
    if (unassigned.isEmpty()) return direct;
    List<AgentLocationAgent> all = new ArrayList<>(direct);
    all.addAll(unassigned);
    all.sort(Comparator.comparing(AgentLocationAgent::name).thenComparing(AgentLocationAgent::id));
    return all;
  }

  /** 저장 행 → 응답. 미리 센 자리 사용 수·쓰는 AI·직접 지정 설정 수와 연결 상태를 더한다. */
  private AgentLocationResponse toResponse(
      Row r, int used, List<AgentLocationAgent> agents, int settingCount) {
    return new AgentLocationResponse(
        r.id(),
        r.name(),
        r.description(),
        r.isDefault(),
        r.capacity(),
        used,
        connectionOf(r),
        r.lastSeenAt(),
        r.tokenPrefix(),
        agents,
        settingCount,
        r.metricsAvailable(),
        r.quotaCapacity());
  }

  /**
   * 마지막 사용 시각으로 연결 상태 계산 — 없으면 PENDING, {@link #CONNECTED_WITHIN} 안이면 CONNECTED, 아니면 DISCONNECTED.
   */
  private static LocationConnection connectionOf(Row r) {
    if (r.lastSeenAt() == null) return LocationConnection.PENDING;
    boolean recent = r.lastSeenAt().isAfter(OffsetDateTime.now().minus(CONNECTED_WITHIN));
    return recent ? LocationConnection.CONNECTED : LocationConnection.DISCONNECTED;
  }

  /**
   * 마지막 사용 시각이 {@link #LOST_AFTER} 보다 오래됐는가(WP-3056). 한 번도 쓰지 않은 위치(null — PENDING·토큰 재발급 직후)는 끊긴 게
   * 아니라 아직 연결 전이므로 false.
   */
  public static boolean lost(OffsetDateTime lastSeenAt, OffsetDateTime now) {
    return lastSeenAt != null && lastSeenAt.isBefore(now.minus(LOST_AFTER));
  }

  /**
   * 끊긴 위치 조회 결과(WP-3056) — 끊긴 위치 id 와 기본 위치 id 를 한 번 읽은 위치 행으로 함께 들고, AI 마다 다시 묻지 않고 설정의 실제 위치가
   * 끊겼는지 답한다.
   *
   * @param lostIds 끊긴({@link AgentLocationService#lost}) 위치 id
   * @param defaultId 기본 위치 id — 위치를 지정하지 않은 AI 가 쓴다(없으면 null)
   */
  public record LostLocations(Set<Long> lostIds, Long defaultId) {

    /** 위치 행들에서 끊긴 위치와 기본 위치를 뽑는다 — 같은 {@code now} 로 모든 위치를 판정한다. */
    public static LostLocations of(Collection<Row> rows, OffsetDateTime now) {
      Set<Long> lostIds =
          rows.stream()
              .filter(r -> AgentLocationService.lost(r.lastSeenAt(), now))
              .map(Row::id)
              .collect(Collectors.toSet());
      Long defaultId = rows.stream().filter(Row::isDefault).map(Row::id).findFirst().orElse(null);
      return new LostLocations(lostIds, defaultId);
    }

    /**
     * AI 설정의 실제 위치가 끊겼는가 — 실제 위치는 설정 값이 있으면 그것, 없으면 기본 위치. 실제 위치를 정할 수 없으면(둘 다 null) 끊긴 것으로 보지 않는다.
     */
    public boolean lost(Long settingLocationId) {
      Long actual = settingLocationId != null ? settingLocationId : defaultId;
      return actual != null && lostIds.contains(actual);
    }
  }

  /** 이 워크스페이스의 위치를 한 번 읽어 끊긴 위치·기본 위치를 구한다 — 목록·요약이 AI 마다 다시 묻지 않게 한다(WP-3056). */
  @Transactional(readOnly = true)
  public LostLocations lostLocations() {
    return LostLocations.of(locations.findAll(), OffsetDateTime.now());
  }

  /** 비었으면 null, 아니면 앞뒤 공백을 뗀 값. */
  private static String blankToNull(String s) {
    return s == null ? null : Texts.blankToNull(s.strip());
  }

  private void audit(
      long callerId, String action, long locationId, String description, Map<String, Object> meta) {
    String username =
        userRepository.findById(callerId).map(UserResponse::username).orElse("system");
    auditLogService.log(
        callerId,
        username,
        action,
        "agent_location",
        String.valueOf(locationId),
        description,
        null,
        null,
        "SUCCESS",
        null,
        meta);
  }
}
