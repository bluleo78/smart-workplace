package com.workplace.agentruntime.service;

import com.workplace.agentruntime.config.AgentRuntimeProperties;
import com.workplace.agentruntime.dto.AgentRuntimeProjectResponse;
import com.workplace.agentruntime.dto.AgentRuntimeStatus;
import com.workplace.agentruntime.dto.AgentRuntimeSummaryResponse;
import com.workplace.agentruntime.dto.AgentTemplate;
import com.workplace.agentruntime.dto.Desired;
import com.workplace.agentruntime.exception.AgentWorkspaceRequiredException;
import com.workplace.agentruntime.repository.AgentLocationRepository;
import com.workplace.agentruntime.repository.AgentRuntimeProjectRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.agentruntime.service.AgentLocationService.LostLocations;
import com.workplace.agentruntime.service.AgentRuntimeStatusResolver.HeldWork;
import com.workplace.auth.dto.ManagedKeyChain;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.ai.AgentLastReports;
import com.workplace.global.tenant.TenantContext;
import com.workplace.user.service.WorkspaceMemberGuard;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * AI 실행 조회 서비스(WP-1254·1255) — AI 목록의 실행 상태 요약과, AI 가 작업 공간에서 맡을 프로젝트. 읽기만 한다. 관리자 화면용 조회의 관리자 권한은
 * 컨트롤러({@code @RequireAdmin})가, AI 자신의 조회({@link #myProjects})의 AI 인증은 컨트롤러가 책임진다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AgentRuntimeSummaryService {

  private final AgentRuntimeSettingRepository settings;
  private final AgentLocationRepository locations;
  private final AgentRuntimeProjectRepository projects;
  private final AgentTemplateRegistry registry;
  private final WorkspaceMemberGuard memberGuard;
  private final AgentApiKeyService agentKeys;
  private final AgentRuntimeProperties properties;
  private final AgentLastReports lastReports;

  /**
   * 이 워크스페이스에서 실행 설정 행이 있는 모든 AI 의 실행 상태 요약 — AI id 순. 설정 전체 1회 + 위치 전체 1회로 읽고(AI 마다 다시 읽지 않는다),
   * 템플릿 제목은 메모리의 레지스트리에서 붙인다. 실행 위치 이름은 실제로 도는 곳의 이름을 늘 싣는다 — 지정한 위치, 미지정이면 워크스페이스 기본 위치(WP-1513:
   * 목록 「실행 환경」 열이 기본 환경이어도 이름을 보인다). 기본 위치가 아예 없으면(미지정일 때) null — 지정 위치는 FK(ON DELETE RESTRICT)라 늘
   * 찾는다.
   */
  public List<AgentRuntimeSummaryResponse> summaries() {
    List<Row> rows = settings.findAll();
    if (rows.isEmpty()) return List.of();
    // 위치 전체를 한 번 읽어 id → 이름 맵과 기본 위치 이름을 함께 만든다 — 미지정 AI 는 기본 위치에서 돌므로 그 이름을 쓴다.
    List<AgentLocationRepository.Row> allLocations = locations.findAll();
    Map<Long, String> names =
        allLocations.stream()
            .collect(
                Collectors.toMap(
                    AgentLocationRepository.Row::id, AgentLocationRepository.Row::name));
    String defaultName =
        allLocations.stream()
            .filter(AgentLocationRepository.Row::isDefault)
            .map(AgentLocationRepository.Row::name)
            .findFirst()
            .orElse(null);
    // 끊긴 위치(WP-3056) — 이미 읽은 위치 행으로 한 번에 구한다(AI 마다 다시 묻지 않는다). 기본 위치는 위치를 지정하지 않은 AI 가 쓴다.
    OffsetDateTime now = OffsetDateTime.now();
    LostLocations lostLocations = LostLocations.of(allLocations, now);
    // 시작 실패를 쉴 때로 미룬 AI 만 상태가 갈린다(WP-2000) — 켜져 있고 미반영 generation 이 있고 phase 가 FAILED 인 AI 의 키 사슬만
    // 한 번에 읽는다.
    Set<Long> failedPending =
        rows.stream()
            .filter(
                r ->
                    r.desired() == Desired.RUN
                        && r.hasUnappliedGeneration()
                        && "FAILED".equals(r.phase()))
            .map(Row::agentUserId)
            .collect(Collectors.toSet());
    Map<Long, ManagedKeyChain> chains =
        failedPending.isEmpty()
            ? Map.of()
            : agentKeys.managedChains(failedPending, TenantContext.get());
    // 마지막 진행 보고 시각(WP-3006)은 AI 마다 따로 읽지 않고 한 번에 읽는다 — 이슈 모듈 포트.
    Map<Long, Instant> lastReportAt =
        lastReports.lastReportAt(rows.stream().map(Row::agentUserId).toList());
    return rows.stream()
        .map(
            r -> {
              boolean locationLost = lostLocations.lost(r.locationId());
              // 화면 상태를 한 번만 계산해 사유(접속 실패의 대체 문구)에도 쓴다(WP-3034).
              AgentRuntimeStatus status =
                  // 지금 Pod 의 차단 메시지면 읽을 때만 합쳐 FAILED 로 보인다(WP-1913) — runner 관찰 칸은 그대로다.
                  AgentRuntimeStatusResolver.resolve(
                      r.desired(),
                      r.generation(),
                      r.observedGeneration(),
                      r.failedGeneration(),
                      r.phase(),
                      AgentRuntimeStatusResolver.currentPaneBlocked(r),
                      failedPending.contains(r.agentUserId())
                          && RolloutPolicy.pending(
                                  r,
                                  chains.getOrDefault(r.agentUserId(), ManagedKeyChain.EMPTY),
                                  now,
                                  properties.slotStaleAfter())
                              == RolloutPolicy.Decision.AT_IDLE,
                      // runner 의 접속 감시 결과 — 지금 generation 을 반영한 보고일 때만 읽는다(WP-3034).
                      AgentRuntimeStatusResolver.currentConnection(r),
                      // 끈 AI 의 위치가 끊겼는지(WP-3056) — 끊겼으면 OFF_UNCONFIRMED.
                      locationLost);
              // 정지를 확인하지 못한 AI(OFF_UNCONFIRMED)는 쥔 작업 표시를 비운다(WP-3056).
              HeldWork work = HeldWork.of(r, status);
              return new AgentRuntimeSummaryResponse(
                  r.agentUserId(),
                  r.templateName(),
                  registry
                      .find(r.templateName())
                      .map(AgentTemplate::card)
                      .map(AgentTemplate.Card::title)
                      .orElse(null),
                  status,
                  work.agentState(),
                  work.issueKey(),
                  work.issueKeys(),
                  work.agentNextCheckAt(),
                  r.locationId() == null ? defaultName : names.get(r.locationId()),
                  // 사유도 지금 Pod 의 차단 메시지를 먼저 싣는다 — 없으면 기존 관찰 메시지(실패 이유) 그대로(WP-1913). 접속 실패인데 이유가
                  // 비었으면 대체 문구(WP-3034).
                  AgentRuntimeStatusResolver.reason(
                      AgentRuntimeStatusResolver.currentPaneBlocked(r),
                      r.observedMessage(),
                      status),
                  r.acceptNewWork(),
                  lastReportAt.get(r.agentUserId()));
            })
        .toList();
  }

  /**
   * AI 가 작업 공간에서 맡을 프로젝트 — 실제 멤버이고 연결된 저장소가 있는 프로젝트(프로젝트 키 순). 이 워크스페이스 구성원이 아니면 404(실행 설정 API 와 같은
   * 가드), AI 가 아니어도 404 다(사람에게는 맡을 프로젝트라는 것이 없다 — 실행 설정 조회가 사람에게 404 인 것과 맞춘다). 실행 설정이 아직 없어도
   * 돌려준다(설정을 저장하기 전 화면이 쓴다).
   */
  public List<AgentRuntimeProjectResponse> projects(long agentId) {
    memberGuard.requireAgent(agentId);
    return projects.findMemberProjectsWithRepository(agentId);
  }

  /**
   * AI 자신이 맡을 프로젝트(WP-1275) — {@link #projects} 와 같은 기준을 AI 키로 바로 돌려준다. 작업 공간 엔트리포인트·start-agent·알림
   * 감시가 프로젝트 목록 전체를 쪽마다 받아 거르지 않게 한다. 워크스페이스가 정해지지 않은 키 인증(여러 워크스페이스에 속한 AI 가 밝히지 않음)이면 400 — 빈
   * 목록이면 「맡은 프로젝트 없음」과 구분되지 않는다.
   */
  public List<AgentRuntimeProjectResponse> myProjects(long agentUserId) {
    if (TenantContext.get() == null) throw new AgentWorkspaceRequiredException();
    return projects.findMemberProjectsWithRepository(agentUserId);
  }
}
