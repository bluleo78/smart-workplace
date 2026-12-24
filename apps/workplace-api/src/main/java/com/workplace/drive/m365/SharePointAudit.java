package com.workplace.drive.m365;

import com.workplace.audit.service.AuditLogService;
import com.workplace.user.repository.UserRepository;
import java.util.LinkedHashMap;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** SharePoint 쓰기(업로드 WP-3310·정리 WP-3356)의 감사 저장을 함께 쓰는 곳. */
@Component
class SharePointAudit {

  private static final Logger log = LoggerFactory.getLogger(SharePointAudit.class);

  private final AuditLogService auditLog;
  private final UserRepository users;
  private final TransactionTemplate tx;

  SharePointAudit(
      AuditLogService auditLog, UserRepository users, PlatformTransactionManager txManager) {
    this.auditLog = auditLog;
    this.users = users;
    this.tx = new TransactionTemplate(txManager);
  }

  /**
   * 감사 한 건. 요청 흐름에 트랜잭션이 없어 짧게 열어야 테넌트 컨텍스트(RLS)가 걸린다. 저장에 실패해도 던지지 않고 로그만 남긴다 — 이미 끝난 쓰기가 실패로 보이면
   * 다시 시도가 중복을 만들고, 거절 이유도 500 에 묻힌다.
   *
   * @param errorCode null 이면 성공
   */
  void record(
      long userId,
      String action,
      String driveId,
      String description,
      String errorCode,
      Map<String, Object> meta) {
    try {
      // 루트의 부모처럼 null 값이 있어 Map.copyOf 를 쓰지 않는다
      Map<String, Object> safeMeta = new LinkedHashMap<>();
      meta.forEach(
          (key, value) -> safeMeta.put(key, value instanceof String s ? withoutNul(s) : value));
      tx.executeWithoutResult(
          status ->
              auditLog.log(
                  userId,
                  users
                      .findById(userId)
                      .map(com.workplace.user.dto.UserResponse::username)
                      .orElse(String.valueOf(userId)),
                  action,
                  "drive",
                  withoutNul(driveId),
                  withoutNul(description),
                  null,
                  null,
                  errorCode == null ? "SUCCESS" : "FAILURE",
                  errorCode,
                  safeMeta));
    } catch (RuntimeException e) {
      log.warn(
          "SharePoint 감사 저장 실패 userId={} action={} result={}",
          userId,
          action,
          errorCode == null ? "SUCCESS" : errorCode,
          e);
    }
  }

  /** DB 는 NUL 문자를 저장하지 못한다 — 그런 이름의 거절(400)이 감사 저장 실패로 사라지지 않게 뺀다. */
  private static String withoutNul(String value) {
    return value.replace("\u0000", "");
  }
}
