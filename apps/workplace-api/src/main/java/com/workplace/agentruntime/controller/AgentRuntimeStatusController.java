package com.workplace.agentruntime.controller;

import com.workplace.agentruntime.dto.AgentLoginResponse;
import com.workplace.agentruntime.dto.AgentLoginUploadRequest;
import com.workplace.agentruntime.dto.AgentPaneReportRequest;
import com.workplace.agentruntime.dto.AgentRuntimeProjectResponse;
import com.workplace.agentruntime.dto.AgentStatusReportRequest;
import com.workplace.agentruntime.dto.AgentStatusReportResponse;
import com.workplace.agentruntime.dto.AgentWakeSnapshotResponse;
import com.workplace.agentruntime.dto.HeartbeatRequest;
import com.workplace.agentruntime.dto.ReportedModelsRequest;
import com.workplace.agentruntime.service.AgentLoginService;
import com.workplace.agentruntime.service.AgentPaneReportService;
import com.workplace.agentruntime.service.AgentRuntimeSummaryService;
import com.workplace.agentruntime.service.AgentStatusReportService;
import com.workplace.agentruntime.service.AgentWakeSnapshotService;
import com.workplace.auth.dto.ModelOption;
import com.workplace.auth.service.AgentReportedModelService;
import com.workplace.global.ai.AgentHeartbeatSink;
import com.workplace.global.security.RequireAgent;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * AI 자신의 실행 API — 자기 키({@code ak_})로 부른다. 상태 보고(WP-1250): Works 가 띄운 AI 가 지금 상태를 알리고 계속 일할지·멈출지를
 * 받는다. 칸 차단 보고(WP-1913): Pod 안 진입점이 칸을 띄우지 못한 사실·이유를 남긴다. 맡는 프로젝트(WP-1275): 작업 공간·start-agent 가 칸을
 * 열 프로젝트와 저장소를 받는다. 모델 목록 보고(WP-1297): 로그인 계정으로 도는 AI 가 자기 프로그램이 쓸 수 있는 모델 목록을 알린다. 계약은
 * docs/integrations/agent-runner-api.md. 모두 AI 키로 인증한 호출만 — 아니면 403 {@code AGENT_ONLY}({@link
 * RequireAgent}).
 */
@RestController
@RequireAgent
@RequestMapping("/api/v1/agent-runtime/me")
@RequiredArgsConstructor
public class AgentRuntimeStatusController {

  private final AgentStatusReportService service;
  private final AgentPaneReportService paneReports;
  private final AgentRuntimeSummaryService summaries;
  private final AgentReportedModelService reportedModels;
  private final AgentLoginService logins;
  private final AgentWakeSnapshotService wakeSnapshots;
  private final AgentHeartbeatSink heartbeats;

  /**
   * 하트비트(WP-2352) — 일하는 AI 가 지금 이슈에서 살아 있음을 알린다. 이슈(와 상위 이슈)의 내 작업 중 행에 시각만 찍고(1분 제한) 이력·알림·챗은 건드리지
   * 않는다. 행이 없거나 이슈가 없어도 204, 키 꼴이 아니면 400.
   */
  @PutMapping("/heartbeat")
  public ResponseEntity<Void> heartbeat(
      @AuthenticationPrincipal Long userId, @Valid @RequestBody HeartbeatRequest req) {
    heartbeats.touch(userId, req.issueKey());
    return ResponseEntity.noContent().build();
  }

  /** 상태 보고 — 실행 설정이 없는 AI(외부 실행)는 저장 없이 RUN. */
  @PutMapping("/status")
  public ResponseEntity<AgentStatusReportResponse> report(
      @AuthenticationPrincipal Long userId, @Valid @RequestBody AgentStatusReportRequest req) {
    return ResponseEntity.ok(service.report(userId, req));
  }

  /**
   * 칸 차단 보고(WP-1913) — Pod 안 진입점이 칸을 띄우지 못하면(설정·로그인 오류) 이유를 pane_blocked 칸에 남긴다. 본문이 잘못됐을 때만 400,
   * 다시 보내면 성공할 수 있는 보고(정체 불일치 · 지금 Pod 보다 이른 옛 Pod)는 409 로 알려 호출하는 감독 회차가 표식 없이 다시 보내게 하고(WP-1968),
   * 그 밖엔 204 (정체를 모르는 옛 이미지의 generation 불일치는 저장 없이 조용히 204 — 2차 반려 ③ · 워크스페이스·실행 설정이 없어도 저장 없이
   * 204).
   */
  @PutMapping("/pane")
  public ResponseEntity<Void> reportPane(
      @AuthenticationPrincipal Long userId, @Valid @RequestBody AgentPaneReportRequest req) {
    paneReports.report(userId, req);
    return ResponseEntity.noContent().build();
  }

  /**
   * 깨우기 판정용 스냅샷(WP-2328) — work-loop 감시 창이 빈 회차 뒤 서버 쪽 입력이 바뀌었는지·시각이 된 일이 있는지 모델 없이 본다. project 는
   * 필수(없으면 400), 없거나 삭제된 프로젝트는 404. queue 는 대기열 라벨 이름(선택).
   */
  @GetMapping("/wake-snapshot")
  public AgentWakeSnapshotResponse wakeSnapshot(
      @AuthenticationPrincipal Long userId,
      @RequestParam String project,
      @RequestParam(required = false) String queue) {
    return wakeSnapshots.snapshot(userId, project, queue);
  }

  /**
   * 맡는 프로젝트 — 실제 멤버이고 연결된 저장소가 있으며 키가 작업 공간 이름 형식인 프로젝트(키 순). 관리자 화면의 「맡는 프로젝트」와 같은 목록이다. 외부에서 돌리는
   * AI 도 부른다(start-agent).
   */
  @GetMapping("/projects")
  public List<AgentRuntimeProjectResponse> projects(@AuthenticationPrincipal Long userId) {
    return summaries.myProjects(userId);
  }

  /**
   * 로그인 계정 모델 목록 보고(WP-1297) — 이 AI 의 활성 연결이 로그인 계정(genia·chatgpt)이고 보고의 {@code loginVersion} 이 그
   * 연결 id 와 같을 때만 저장하고(덮어쓴다) 아니면 저장 없이 무시한다. 어느 쪽이든 204 — 보고는 최선 노력이라 Pod 가 연결 교체 중의 어긋남으로 실패 신호를
   * 받지 않게 한다. 목록은 관리자 화면의 「모델」 칸이 돌려받는다.
   */
  @PutMapping("/models")
  public ResponseEntity<Void> reportModels(
      @AuthenticationPrincipal Long userId, @Valid @RequestBody ReportedModelsRequest req) {
    reportedModels.report(
        userId,
        req.loginVersion(),
        req.models().stream().map(m -> new ModelOption(m.id(), m.label(), m.efforts())).toList());
    return ResponseEntity.noContent().build();
  }

  /**
   * 묶인 로그인 받기(WP-1450) — 서버가 갱신해 둔 auth.json 을 Pod 가 AI 키로 받아 간다. {@code revision} 이 서버의 현재 번호와 같으면
   * 본문 없이 204(바뀌지 않음). 묶인 genia·chatgpt 계정이 없거나 템플릿과 안 맞으면 404. 원문이 나가는 응답이라 캐시를 막는다.
   */
  @GetMapping("/login")
  public ResponseEntity<AgentLoginResponse> login(
      @AuthenticationPrincipal Long userId, @RequestParam(required = false) Long revision) {
    // 번호가 같으면 서비스가 복호화 없이 empty 를 돌려 204 — 원문을 풀지 않는다.
    return logins
        .get(userId, revision)
        .map(login -> ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(login))
        .orElseGet(() -> ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build());
  }

  /**
   * Pod 가 스스로 갱신한 더 새 로그인 올리기(WP-1450) — 204 저장. 다른 계정·낡은 것·다른 선택(version)이면 409 {@code
   * AGENT_LOGIN_REJECTED} (저장본 불변), 묶인 계정이 없으면 404.
   */
  @PutMapping("/login")
  public ResponseEntity<Void> uploadLogin(
      @AuthenticationPrincipal Long userId, @Valid @RequestBody AgentLoginUploadRequest req) {
    logins.upload(userId, req.version(), req.payload());
    return ResponseEntity.noContent().build();
  }
}
