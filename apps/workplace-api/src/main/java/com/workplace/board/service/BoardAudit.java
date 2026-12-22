package com.workplace.board.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 게시판 만들기·설정·삭제 감사 로그 — 리소스 {@code board}, resourceId 는 게시판 id. 변경과 같은 트랜잭션에서만 쓴다. 웹 감사 라벨 대조
 * 테스트(auditLogLabels.backend.test.ts)가 값을 읽을 수 있게 액션·리소스를 리터럴로 넘긴다.
 */
@Component
@RequiredArgsConstructor
public class BoardAudit {

  private final AuditLogService auditLogService;
  private final UserRepository userRepository;

  /** 만들기 기록. */
  @Transactional(propagation = Propagation.MANDATORY)
  public void created(long boardId, long actorId, String name) {
    record(actorId, "CREATE", boardId, "게시판 만들기", name);
  }

  /** 설정 변경 기록. */
  @Transactional(propagation = Propagation.MANDATORY)
  public void updated(long boardId, long actorId, String name) {
    record(actorId, "UPDATE", boardId, "게시판 설정 변경", name);
  }

  /** 삭제 기록 — 게시판이 사라져도 이름은 남는다. */
  @Transactional(propagation = Propagation.MANDATORY)
  public void deleted(long boardId, long actorId, String name) {
    record(actorId, "DELETE", boardId, "게시판 삭제", name);
  }

  private void record(long actorId, String action, long boardId, String description, String name) {
    // 사용자 행이 없으면(지워진 계정 등) username 만 system 으로 남긴다.
    String username = userRepository.findById(actorId).map(UserResponse::username).orElse("system");
    auditLogService.log(
        actorId,
        username,
        action,
        "board",
        String.valueOf(boardId),
        description,
        null,
        null,
        "SUCCESS",
        null,
        Map.<String, Object>of("name", name));
  }
}
