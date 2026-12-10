package com.workplace.audit.service;

import com.workplace.audit.dto.AuditLogExportKey;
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
 * 감사 로그 CSV 내보내기(WP-2656·2666). 워크스페이스 격리가 DB RLS 라 조회는 트랜잭션 안에서 해야 한다. 행을 한꺼번에 모으면 최대 50,000건이 힙에
 * 오르므로, 시작 때는 건수·기준점(anchor)만 정하고 본문은 키셋 페이지(기본 1,000행)마다 짧은 읽기 트랜잭션으로 읽는다 — 힙은 한 페이지로 묶이고 DB 커넥션도
 * 페이지를 읽는 동안에만 쥔다. anchor 이하이면서 id 가 시작 시점 최대 id 이하인 행만 읽어 시작 뒤 쌓인 행을 제외, 스냅숏을 흉내 낸다.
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

  /** 한 페이지로 읽는 행 수. 테스트가 바꿀 수 있게 필드로 둔다. */
  private int pageSize = 1_000;

  /** 내보낼 준비가 끝난 결과 — 파일명, 필터, 시작 시점 기준점(0건이면 null), 그때의 최대 id(스냅숏 상한), 그 범위의 행 수. */
  public record Prepared(
      String filename, AuditLogFilter filter, AuditLogExportKey anchor, long maxId, int count) {}

  /** 건수·기준점을 정하고 내보내기를 감사 기록에 남긴다. 상한을 넘으면 거절하며 기록하지 않는다. 기록은 기준점 뒤에 남겨 이번 행에 들어가지 않는다. */
  @Transactional
  public Prepared prepare(AuditLogFilter f, Long userId) {
    // 감사 기록에 남길 행위자 이름 — 트랜잭션 안(RLS)에서 읽는다. 찾지 못하면(삭제된 계정 등) system.
    String username =
        userId == null
            ? "system"
            : userRepository.findById(userId).map(UserResponse::username).orElse("system");
    // 스냅숏 상한 — action_time 은 트랜잭션 시작 시각이라 늦게 커밋된 과거 시각 행이 기준점 아래로 끼어들 수 있어, id 상한(maxId)을 함께 건다.
    // 이 뒤에 들어온 행(이번 DATA_EXPORT 기록 포함)은 id 가 maxId 를 넘어 제외된다.
    long maxId = repository.findMaxId();
    // 정렬 첫 행이 기준점(action_time, id) — 그보다 앞서 정렬되는 행도 제외된다.
    AuditLogExportKey anchor = repository.findFirstExportKey(f, maxId).orElse(null);
    // limit + 1 건까지만 세어 넘는지 본다(전체를 세지 않는다).
    int count = anchor == null ? 0 : repository.countForExport(f, anchor, maxId, limit + 1);
    if (count > limit) {
      throw new AuditLogExportLimitException();
    }

    Map<String, Object> metadata = f.toMetadata();
    metadata.put("count", count);
    auditLogService.log(
        userId,
        username,
        "DATA_EXPORT",
        "audit_log",
        null,
        "감사 로그 CSV 내보내기: " + count + "건",
        null,
        null,
        "SUCCESS",
        null,
        metadata);

    String name = "감사-로그-" + FILE_TIME.format(ZonedDateTime.now(ZoneId.of("Asia/Seoul"))) + ".csv";
    return new Prepared(name, f, anchor, maxId, count);
  }

  /** 한 페이지로 읽는 행 수 — 내보내기 행 순회가 짧은 페이지로 끝을 알아채는 데 쓴다. */
  public int pageSize() {
    return pageSize;
  }

  /**
   * 키셋 한 페이지를 읽는다 — after 가 null 이면 anchor 를 포함한 첫 페이지, 아니면 after 보다 뒤(미만)의 다음 페이지. 페이지마다 짧은 읽기 전용
   * 트랜잭션이라 스트림을 쓰는 긴 시간 동안 커넥션을 쥐지 않는다.
   */
  @Transactional(readOnly = true)
  public List<AuditLogResponse> readPage(Prepared p, AuditLogExportKey after) {
    if (p.anchor() == null) {
      return List.of();
    }
    return after == null
        ? repository.findExportPage(p.filter(), p.anchor(), true, p.maxId(), pageSize)
        : repository.findExportPage(p.filter(), after, false, p.maxId(), pageSize);
  }
}
