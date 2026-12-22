package com.workplace.auth.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.auth.dto.WorkspaceAiSettingsResponse;
import com.workplace.auth.repository.WorkspaceAiSettingRepository;
import com.workplace.global.share.WorkspaceAiPolicyPort;
import com.workplace.global.tenant.TenantContext;
import com.workplace.user.repository.UserRepository;
import java.util.LinkedHashMap;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 워크스페이스 AI 설정(WP-3175) — 관리자가 정하는 AI 비서 웹 검색 허용. 행이 없으면 허용(기본 켜짐)이다. 구성원의 개인 스위치와는 별개로 저장하므로 막았다
 * 다시 허용하면 구성원이 켜 둔 값이 그대로 돌아온다.
 */
@Service
@RequiredArgsConstructor
public class WorkspaceAiSettingService implements WorkspaceAiPolicyPort {

  private final WorkspaceAiSettingRepository repo;
  private final UserRepository userRepository;
  private final AuditLogService auditLogService;

  /**
   * 웹 검색 허용 여부 — 행이 없으면 true. 단 테넌트 컨텍스트가 없으면 false(WP-3175 fail-closed): workspace_ai_setting 은
   * RLS 표라 테넌트를 못 정하면 행이 가려져 「행 없음 = 허용」으로 읽히는데, 관리자가 막은 값을 우회하게 되므로 막는다.
   */
  @Override
  @Transactional(readOnly = true)
  public boolean webSearchAllowed() {
    if (TenantContext.get() == null) return false;
    return repo.findWebSearchAllowed().orElse(true);
  }

  /** 관리자 화면 조회. */
  @Transactional(readOnly = true)
  public WorkspaceAiSettingsResponse get() {
    return new WorkspaceAiSettingsResponse(webSearchAllowed());
  }

  /** 저장하고 감사 기록(WORKSPACE_AI_SETTINGS_CHANGED)을 남긴다 — 구성원 모두의 AI 외부 검색 가능 여부가 바뀌므로 누가 바꿨는지 남긴다. */
  @Transactional
  public WorkspaceAiSettingsResponse update(long adminId, boolean webSearchAllowed) {
    boolean previous = webSearchAllowed();
    repo.upsertWebSearchAllowed(webSearchAllowed, adminId);
    Map<String, Object> meta = new LinkedHashMap<>();
    meta.put("webSearchAllowed", webSearchAllowed);
    meta.put("previousWebSearchAllowed", previous);
    // 감사 행의 사용자 이름이 비지 않게 — WorkspaceAssistantService.usernameOf 와 같이 못 찾으면 id 문자열.
    String username =
        userRepository.findById(adminId).map(u -> u.username()).orElse(String.valueOf(adminId));
    auditLogService.log(
        adminId,
        username,
        "WORKSPACE_AI_SETTINGS_CHANGED",
        "workspace_ai_setting",
        null,
        "AI 비서 웹 검색 " + (webSearchAllowed ? "허용" : "허용 안 함") + "으로 변경",
        null,
        null,
        "SUCCESS",
        null,
        meta);
    return new WorkspaceAiSettingsResponse(webSearchAllowed);
  }
}
