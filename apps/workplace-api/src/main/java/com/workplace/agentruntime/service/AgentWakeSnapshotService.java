package com.workplace.agentruntime.service;

import com.workplace.agentruntime.dto.AgentWakeSnapshotResponse;
import com.workplace.agentruntime.exception.AgentWorkspaceRequiredException;
import com.workplace.agentruntime.exception.WakeSnapshotProjectNotFoundException;
import com.workplace.global.ai.AgentSlotCounter;
import com.workplace.global.ai.AgentWakeSnapshotSource;
import com.workplace.global.ai.AgentWakeSnapshotSource.WakeInputs;
import com.workplace.global.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 깨우기 판정용 스냅샷(WP-2328) — issue 모듈이 모은 입력(이슈·글·멘션·내 차례·대기열 줄과 dueAt)에 자리 수(slots)와 지금 동작(action) 줄을
 * 더해 정렬·해시한다. 판정 규칙(무엇을 고를지)은 넣지 않고 값만 모은다 — 로컬 상태(seen·notes·PR)가 서버에 없어 「할 일 있음」은 감시 창이 정한다.
 *
 * <p>자리 수는 {@link AgentSlotCounter} 포트를 직접 쓴다 — 자리 수 구현이 실행 설정 서비스에 기대므로 설정 서비스를 거치면 생성자 순환이
 * 된다({@link AgentRuntimeSlotService} 와 같은 이유). 이 서비스는 컨트롤러만 주입받는다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AgentWakeSnapshotService {

  private final AgentWakeSnapshotSource source;
  private final AgentSlotCounter slotCounter;
  private final AgentStatusReportService statusReports;

  /**
   * 이 AI 의 projectKey 프로젝트 스냅샷. 워크스페이스가 정해지지 않은 호출은 400(어느 워크스페이스의 입력인지 알 수 없다), 없거나 삭제된 프로젝트는
   * 404(있는지 숨기는 문구).
   *
   * @param queueLabel 대기열 라벨 이름(null·공백이면 대기열 줄 없음)
   */
  public AgentWakeSnapshotResponse snapshot(long agentId, String projectKey, String queueLabel) {
    if (TenantContext.get() == null) throw new AgentWorkspaceRequiredException();
    WakeInputs in =
        source
            .collect(agentId, projectKey, queueLabel)
            .orElseThrow(WakeSnapshotProjectNotFoundException::new);
    // 같은 입력이면 순서와 상관없이 같은 지문이 되도록 문자열 자연 순서로 정렬한다.
    List<String> items =
        Stream.concat(
                in.items().stream(),
                Stream.of(
                    "slots|" + slotCounter.count(agentId).used(),
                    "action|" + statusReports.currentAction(agentId)))
            .sorted()
            .toList();
    return new AgentWakeSnapshotResponse(fingerprintOf(items), in.dueAt(), items);
  }

  /** 줄을 \n 으로 이은 UTF-8 의 SHA-256 소문자 hex. */
  static String fingerprintOf(List<String> items) {
    try {
      MessageDigest sha = MessageDigest.getInstance("SHA-256");
      byte[] hash = sha.digest(String.join("\n", items).getBytes(StandardCharsets.UTF_8));
      return HexFormat.of().formatHex(hash);
    } catch (NoSuchAlgorithmException e) {
      // SHA-256 은 모든 JVM 이 갖춰야 하는 알고리즘이라 여기 올 일이 없다.
      throw new IllegalStateException("SHA-256 을 쓸 수 없습니다", e);
    }
  }
}
