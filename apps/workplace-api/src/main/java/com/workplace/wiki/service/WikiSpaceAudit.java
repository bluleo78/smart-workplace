package com.workplace.wiki.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 노트 스페이스 감사 로그(WP-2271) — 관리자 설정 › 감사 로그에서 액션·리소스로 거르는 기록. 리소스는 {@code wiki_space}, resourceId 는
 * 스페이스 id. {@link WikiShareAudit} 와 같은 모양이다.
 *
 * <p>행위자는 서비스가 권한을 확인한 호출자다 — 보안 컨텍스트가 없는 호출(서비스 직접 호출·이벤트 경로)에서도 바꾼 사람이 남게 한다. 스페이스 변경과 같은 트랜잭션에서만
 * 쓴다 — 변경이 롤백되면 감사도 함께 사라져야 한다. 웹 감사 라벨 스캔(auditLogLabels.backend.test.ts)이 값을 풀 수 있게 {@code
 * auditLogService.log} 를 상수·리터럴로 직접 부른다.
 */
@Component
@RequiredArgsConstructor
public class WikiSpaceAudit {
  public static final String RENAMED = "WIKI_SPACE_RENAMED";

  /** 감사 로그 description — 웹 auditLogLabels 와 같은 말. */
  private static final String RENAMED_LABEL = "노트 스페이스 이름 변경";

  private final AuditLogService auditLogService;
  private final UserRepository userRepository;

  /** 팀 스페이스 이름 변경 한 건 — 행위자는 바꾼 소유자, metadata 에 바뀌기 전·후 이름을 남긴다. */
  @Transactional(propagation = Propagation.MANDATORY)
  public void renamed(long spaceId, long actorId, String oldName, String newName) {
    // 사용자 행이 없으면(지워진 계정 등) username 만 system 으로 남긴다.
    String username = userRepository.findById(actorId).map(UserResponse::username).orElse("system");
    auditLogService.log(
        actorId,
        username,
        RENAMED,
        "wiki_space",
        String.valueOf(spaceId),
        RENAMED_LABEL,
        null,
        null,
        "SUCCESS",
        null,
        Map.<String, Object>of("oldName", oldName, "newName", newName));
  }
}
