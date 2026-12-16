package com.workplace.issue.service;

import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import com.workplace.global.ai.AgentSlotLimits;
import com.workplace.global.ai.AgentToolLookup;
import com.workplace.global.ai.ResolvedDifficulty;
import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.global.realtime.AgentConnectionRepository.LastSeen;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.AgentAvailabilityResponse;
import com.workplace.issue.dto.AgentAvailabilityResponse.Agent;
import com.workplace.issue.dto.AgentAvailabilityResponse.Runtime;
import com.workplace.issue.dto.AgentAvailabilityResponse.Slots;
import com.workplace.issue.repository.AiAgentRepository;
import com.workplace.issue.repository.AiAgentRepository.WorkRow;
import com.workplace.user.dto.AgentRuntime;
import com.workplace.user.repository.UserRepository;
import com.workplace.user.repository.UserRepository.ActiveAgent;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * AI 가용성·작업량 조회(WP-2247) — 「AI 주도 개발」에서 개발자를 고르는 팀장 AI 가 후보 AI 들의 접속·런타임·자리·진행 중 작업 수와 서버
 * 판정(assignable·reason)을 한 번에 읽게 한다. 이름 목록을 이 워크스페이스 활성 AI 로 풀고, 풀린 id 로만 접속·실행 설정·작업 행·상한을 한 번씩 읽어
 * AI 마다 판정한다.
 */
@Service
@RequiredArgsConstructor
public class AgentAvailabilityService {

  /** 한 번에 물을 수 있는 이름 수 상한. */
  public static final int MAX_USERNAMES = 50;

  /** 쉼표로 쪼갠 원본 조각 수 상한 — 공백·중복을 걸러내기 전의 입력 크기를 막는다. */
  static final int MAX_RAW_PIECES = 200;

  private final UserRepository userRepository;
  private final AiAgentRepository aiAgentRepository;
  private final AgentConnectionRepository agentConnectionRepository;
  private final AgentRuntimeSummaries agentRuntimeSummaries;
  private final AgentSlotLimits agentSlotLimits;

  /**
   * 이름 목록의 AI 가용성. 이름은 다듬고(앞뒤 공백·빈 값 제거, 대소문자 무시 중복 제거) 1~50 개여야 하며 아니면 400. 응답은 요청 순서를 지킨다.
   *
   * @param rawUsernames 쉼표로 이은 username 들(요청 그대로)
   */
  @Transactional(readOnly = true)
  public AgentAvailabilityResponse get(List<String> rawUsernames) {
    // 다듬기·중복 제거 전의 원본 조각 수부터 막는다 — 중복투성이 거대한 값이 50개 상한을 피해 가지 못하게.
    if (rawUsernames.size() > MAX_RAW_PIECES) {
      throw new ResponseStatusException(
          HttpStatus.BAD_REQUEST,
          "username 입력이 너무 깁니다. 쉼표로 나눈 항목은 최대 " + MAX_RAW_PIECES + "개까지입니다.");
    }
    // 대소문자만 다른 같은 이름은 먼저 쓴 것 하나로 — 키는 소문자, 값은 요청한 글자.
    Map<String, String> requested = new LinkedHashMap<>();
    for (String raw : rawUsernames) {
      String name = raw.strip();
      if (!name.isEmpty()) requested.putIfAbsent(name.toLowerCase(Locale.ROOT), name);
    }
    if (requested.isEmpty()) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "조회할 username 을 1개 이상 입력해 주세요.");
    }
    if (requested.size() > MAX_USERNAMES) {
      throw new ResponseStatusException(
          HttpStatus.BAD_REQUEST, "username 은 한 번에 최대 " + MAX_USERNAMES + "개까지 조회할 수 있습니다.");
    }

    // 이 워크스페이스 활성 AI 만 이름으로 푼다 — 사람·다른 워크스페이스·없는·비활성 이름은 notFound.
    Map<String, ActiveAgent> byName = new HashMap<>();
    for (ActiveAgent a : userRepository.findActiveAgents(TenantContext.require())) {
      byName.put(a.username().toLowerCase(Locale.ROOT), a);
    }
    List<ActiveAgent> resolved = new ArrayList<>();
    List<String> notFound = new ArrayList<>();
    requested.forEach(
        (key, original) -> {
          ActiveAgent a = byName.get(key);
          if (a == null) notFound.add(original);
          else resolved.add(a);
        });
    return new AgentAvailabilityResponse(judge(resolved), notFound);
  }

  /**
   * id 로 묻는 AI 가용성(WP-2778 다시 나누기) — 서버 작업이 노드 후보(id)를 이름으로 바꾸지 않고 {@link #get} 과 같은 판정을 읽게 한다. 이
   * 워크스페이스({@link TenantContext}) 활성 AI 만 결과에 담고(사람·없는·비활성 id 는 빠진다), 이름 수 상한은 두지 않는다(서버 안 호출).
   *
   * @return AI id → 판정(입력 순서)
   */
  @Transactional(readOnly = true)
  public Map<Long, Agent> byIds(Collection<Long> ids) {
    if (ids.isEmpty()) return Map.of();
    Set<Long> wanted = new HashSet<>(ids);
    List<ActiveAgent> resolved =
        userRepository.findActiveAgents(TenantContext.require()).stream()
            .filter(a -> wanted.contains(a.id()))
            .toList();
    List<Agent> judged = judge(resolved);
    Map<Long, Agent> byId = new HashMap<>();
    for (int i = 0; i < resolved.size(); i++) byId.put(resolved.get(i).id(), judged.get(i));
    Map<Long, Agent> ordered = new LinkedHashMap<>();
    for (Long id : ids) {
      Agent a = byId.get(id);
      if (a != null) ordered.putIfAbsent(id, a);
    }
    return ordered;
  }

  /**
   * 풀린 AI 들을 판정한다(입력 순서) — {@link #get}·{@link #byIds} 가 같은 규칙을 쓰게 한 곳에 둔다. 풀린 id 로만
   * 읽는다(agent_connection 은 전역 표라 다른 워크스페이스 id 를 넣지 않게). 각 표는 한 번씩.
   */
  private List<Agent> judge(List<ActiveAgent> resolved) {
    if (resolved.isEmpty()) return List.of();
    List<Long> ids = resolved.stream().map(ActiveAgent::id).toList();
    Map<Long, LastSeen> lastSeen = agentConnectionRepository.findLastSeen(ids);
    Map<Long, AgentRuntimeSummary> settings = agentRuntimeSummaries.summariesOf(ids);
    // 범위 제한 없이 모든 프로젝트의 열린 작업 — 개수·자리만 쓰고 이슈 정보는 싣지 않는다.
    Map<Long, List<WorkRow>> works =
        aiAgentRepository.findLiveWorks(ids).stream()
            .collect(Collectors.groupingBy(WorkRow::workerId));
    Map<Long, Integer> limits = agentSlotLimits.limitsOf(ids);
    // 비managed AI 의 도구만 최근 작업 보고에서 찾는다.
    List<Long> unmanaged = ids.stream().filter(id -> !settings.containsKey(id)).toList();
    Map<Long, String> latestTools = aiAgentRepository.findLatestTools(unmanaged);

    List<Agent> agents = new ArrayList<>();
    for (ActiveAgent a : resolved) {
      List<WorkRow> rows = works.getOrDefault(a.id(), List.of());
      agents.add(
          toAgent(
              a,
              rows,
              lastSeen.get(a.id()),
              settings.get(a.id()),
              limits.get(a.id()),
              latestTools.get(a.id())));
    }
    return agents;
  }

  /** AI 한 명의 칸을 채우고 판정한다 — 판정은 STOPPED → OFFLINE → NOT_ACCEPTING → SLOTS_FULL 중 처음 맞는 것. */
  private Agent toAgent(
      ActiveAgent a,
      List<WorkRow> rows,
      LastSeen seen,
      AgentRuntimeSummary setting,
      Integer limit,
      String tool) {
    boolean external = AgentRuntime.EXTERNAL.equals(a.runtime());
    // 접속 판정은 외부 AI 만 — 시각을 읽은 같은 문장의 DB now() 와 견줘 파드 시계가 섞이지 않는다. 기록이 없으면 접속 아님.
    Boolean online = null;
    if (external) {
      online =
          seen != null
              && AiAgentStatusService.isConnectedWithin(
                  seen.at(), seen.now(), AiAgentStatusService.ASSIGNABLE_ONLINE_WINDOW);
    }
    // 설정 행이 없는 AI 는 새 작업을 받는 것으로 본다(기존 acceptsNewWork 와 같음) — 기본값은 Runtime.of 가 정한다.
    Runtime runtime = Runtime.of(setting);

    // 자리는 AI 별 보기·get_member("me") 와 같은 규칙(slotRows)·같은 상한(limitsOf).
    int used = AiAgentStatusService.slotRows(rows).size();
    int slotLimit = limit == null ? AgentSlotLimits.DEFAULT : limit;
    // 진행 중 작업 수도 자리와 같은 빼기 규칙(쉬는·줄 대기·자리 대기 행, 센 하위가 있는 부모)을 쓴다 — 상태 집합만 다르다.
    int activeWorkCount = AiAgentStatusService.activeWorkRows(rows).size();

    String reason = null;
    if (runtime.managed() && !setting.running()) {
      reason = AgentAvailabilityResponse.REASON_STOPPED;
    } else if (Boolean.FALSE.equals(online)) {
      // 외부 AI 는 Works 가 띄운 것(managed)이든 아니든 최근 접속이 없으면 OFFLINE — 런타임이 RUNNING 이어도 연결이 끊겼으면 일을 못
      // 받는다.
      reason = AgentAvailabilityResponse.REASON_OFFLINE;
    } else if (!runtime.acceptNewWork()) {
      reason = AgentAvailabilityResponse.REASON_NOT_ACCEPTING;
    } else if (used >= slotLimit) {
      reason = AgentAvailabilityResponse.REASON_SLOTS_FULL;
    }

    // 도구는 AgentToolLookup 과 같은 한 규칙(managed → 템플릿, 아니면 최근 보고 도구). 난이도 기본값도 이 도구로 정한다(WP-2245).
    String resolvedTool = AgentToolLookup.toolOf(setting, tool);
    ResolvedDifficulty difficulty = ResolvedDifficulty.resolve(a.maxDifficulty(), resolvedTool);

    return new Agent(
        a.username(),
        a.name(),
        a.runtime(),
        seen == null ? null : seen.at(),
        online,
        runtime,
        new Slots(used, slotLimit),
        activeWorkCount,
        resolvedTool,
        runtime.managed() ? setting.model() : null,
        reason == null,
        reason,
        difficulty.value(),
        difficulty.source());
  }
}
