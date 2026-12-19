package com.workplace.devlink.service;

import com.workplace.devlink.dto.DevSyncSettingsResponse;
import com.workplace.devlink.dto.UpdateDevSyncSettingsRequest;
import com.workplace.devlink.repository.DevLinkRepository;
import com.workplace.devlink.repository.DevLinkRepository.SyncState;
import com.workplace.project.service.ProjectAccessGuard;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 프로젝트 개발 연동 설정 조회·변경(WP-2343). 접근은 기존 {@link ProjectAccessGuard} 가 막는다 — 조회는 프로젝트 구성원, 변경은 저장소 주소
 * 변경({@code ProjectService.update})과 같은 소유자(·관리자) 가드. 볼 수 없는 프로젝트는 다른 프로젝트 API 와 같은 404 다.
 */
@Service
@RequiredArgsConstructor
@Transactional
public class DevLinkSettingsService {

  private final ProjectAccessGuard accessGuard;
  private final DevLinkRepository repository;
  private final DevLinkSyncService syncService;

  /** 설정과 조회 상태 — 행이 없으면 자동 연결 켬·상태 자동 변경 끔·동기화한 적 없음. */
  @Transactional(readOnly = true)
  public DevSyncSettingsResponse get(Long callerId, String projectKey) {
    // 읽기 진입점 — 보기 전용(VIEWER) 멤버도 본다(WP-3065).
    long projectId = accessGuard.assertProjectReader(projectKey, callerId).id();
    return view(projectId);
  }

  /**
   * 설정을 바꾸고 바뀐 뒤 값을 돌려준다. 보낸 값만 바꾸며(null 은 유지), 둘 다 null 이면 저장 없이 현재 값을 돌려준다(멱등).
   *
   * @throws com.workplace.project.exception.ProjectAccessDeniedException 소유자가 아닌 구성원
   */
  public DevSyncSettingsResponse update(
      Long callerId, String projectKey, UpdateDevSyncSettingsRequest req) {
    long projectId = accessGuard.assertWithRole(projectKey, callerId, "OWNER").id();
    if (req.autoLink() != null || req.autoStatus() != null) {
      repository.upsertSettings(projectId, req.autoLink(), req.autoStatus());
    }
    return view(projectId);
  }

  /** 저장된 행(없으면 기본값)과 저장소 판정을 응답으로 묶는다. */
  private DevSyncSettingsResponse view(long projectId) {
    SyncState sync = repository.findSync(projectId).orElse(null);
    return new DevSyncSettingsResponse(
        syncService.isGitLabRepository(projectId),
        sync == null || sync.enabled(),
        sync != null && sync.autoStatus(),
        sync == null ? null : sync.lastSyncedAt(),
        sync == null ? null : sync.lastAttemptAt(),
        sync == null ? null : sync.lastError());
  }
}
