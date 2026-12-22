package com.workplace.wiki.recording.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * 녹음 감사 기록 한 곳(WP-3232) — 삭제·올리기 완료·내려받기가 같은 모양(대상 wiki_recording, 결과 SUCCESS)으로 남기므로 사용자 이름 찾기와
 * {@link AuditLogService#log} 호출을 모았다. 부르는 쪽 트랜잭션 안에서 부른다. 설명·메타에 파일 이름·회의 내용은 넣지 않는다(id·크기 등만).
 */
@Component
class RecordingAudit {

  private final AuditLogService auditLogService;
  private final UserRepository users;

  RecordingAudit(AuditLogService auditLogService, UserRepository users) {
    this.auditLogService = auditLogService;
    this.users = users;
  }

  /** 녹음 감사 1건 — meta 가 없으면 null. */
  void log(
      long callerId,
      String action,
      long recordingId,
      String description,
      Map<String, Object> meta) {
    // 사용자 행이 없으면(지워진 계정 등) username 만 system 으로 남긴다.
    String username = users.findById(callerId).map(UserResponse::username).orElse("system");
    auditLogService.log(
        callerId,
        username,
        action,
        "wiki_recording",
        String.valueOf(recordingId),
        description,
        null,
        null,
        "SUCCESS",
        null,
        meta);
  }
}
