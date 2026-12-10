package com.workplace.audit.service;

import com.workplace.audit.dto.AuditLogFilter;
import com.workplace.audit.dto.AuditLogResponse;
import com.workplace.audit.exception.AuditLogExportLimitException;
import com.workplace.audit.repository.AuditLogRepository;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 감사 로그 CSV 내보내기 준비(WP-2656). 워크스페이스 격리가 DB RLS 라 조회는 트랜잭션 안에서 끝낸다 — 스트리밍 응답 본문은 트랜잭션 밖이라 행을 미리 모아
 * 넘긴다.
 */
@Service
@RequiredArgsConstructor
public class AuditLogExportService {

  /** 한 파일에 담을 최대 행 수. 테스트가 바꿀 수 있게 필드로 둔다. */
  private int limit = 50_000;

  private static final DateTimeFormatter FILE_TIME = DateTimeFormatter.ofPattern("yyyyMMdd-HHmm");

  private final AuditLogRepository repository;
  private final AuditLogService auditLogService;
  private final UserRepository userRepository;

  /** 내보낼 준비가 끝난 결과 — 파일명과 (이미 조회한) 행. */
  public record Prepared(String filename, List<AuditLogResponse> rows) {}

  /** 조건에 맞는 행을 모아 돌려주고 내보내기를 감사 기록에 남긴다. 상한을 넘으면 거절하며 기록하지 않는다. 기록은 조회 뒤에 남겨 이번 행에 들어가지 않는다. */
  @Transactional
  public Prepared prepare(AuditLogFilter f, Long userId) {
    // 감사 기록에 남길 행위자 이름 — 트랜잭션 안(RLS)에서 읽는다. 찾지 못하면(삭제된 계정 등) system.
    String username =
        userId == null
            ? "system"
            : userRepository.findById(userId).map(UserResponse::username).orElse("system");
    // count 후 조회하면 그 사이 행이 늘 수 있어, limit + 1 건까지만 읽어 넘는지 본다(별도 count 없음).
    List<AuditLogResponse> rows = repository.findAllForExport(f, limit + 1);
    if (rows.size() > limit) {
      throw new AuditLogExportLimitException();
    }

    Map<String, Object> metadata = f.toMetadata();
    metadata.put("count", rows.size());
    auditLogService.log(
        userId,
        username,
        "DATA_EXPORT",
        "audit_log",
        null,
        "감사 로그 CSV 내보내기: " + rows.size() + "건",
        null,
        null,
        "SUCCESS",
        null,
        metadata);

    String name = "감사-로그-" + FILE_TIME.format(ZonedDateTime.now(ZoneId.of("Asia/Seoul"))) + ".csv";
    return new Prepared(name, rows);
  }
}
