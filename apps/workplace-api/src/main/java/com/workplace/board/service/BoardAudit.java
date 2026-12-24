package com.workplace.board.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.board.dto.PersonRef;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 게시판 감사 로그 — 게시판 만들기·설정·삭제(리소스 {@code board}, resourceId 는 게시판 id)와 게시글 작성자·작성일 지정(WP-3446, 리소스
 * {@code board_post}, resourceId 는 글 id). 변경과 같은 트랜잭션에서만 쓴다. 웹 감사 라벨 대조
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

  /** 작성자 바꿈의 앞뒤 사람. */
  public record AuthorChange(PersonRef from, PersonRef to) {}

  /** 작성일 바꿈의 앞뒤 값. 새 글은 from 이 없다. */
  public record DateChange(OffsetDateTime from, OffsetDateTime to) {}

  /** 게시글 작성자·작성일 지정 기록 — 바뀐 것만 싣고(안 바뀌면 null) 제목·본문은 넣지 않는다. */
  @Transactional(propagation = Propagation.MANDATORY)
  public void authorshipChanged(
      long postId,
      long actorId,
      long boardId,
      boolean newPost,
      AuthorChange author,
      DateChange createdAt) {
    Map<String, Object> metadata = new LinkedHashMap<>();
    metadata.put("boardId", boardId);
    metadata.put("newPost", newPost);
    if (author != null) {
      metadata.put("author", change(person(author.from()), person(author.to())));
    }
    if (createdAt != null) {
      metadata.put("createdAt", change(iso(createdAt.from()), iso(createdAt.to())));
    }
    auditLogService.log(
        actorId,
        username(actorId),
        "BOARD_POST_AUTHORSHIP_CHANGED",
        "board_post",
        String.valueOf(postId),
        "게시글 작성자·작성일 변경",
        null,
        null,
        "SUCCESS",
        null,
        metadata);
  }

  /** from/to 한 쌍 — 값이 없을 수 있어 {@code Map.of} 를 쓰지 않는다. */
  private static Map<String, Object> change(Object from, Object to) {
    Map<String, Object> change = new LinkedHashMap<>();
    change.put("from", from);
    change.put("to", to);
    return change;
  }

  /** 지워진 사용자는 id 없이 「알 수 없음」. */
  private static Map<String, Object> person(PersonRef ref) {
    Map<String, Object> person = new LinkedHashMap<>();
    person.put("id", ref.userId());
    person.put("name", ref.name());
    return person;
  }

  private static String iso(OffsetDateTime at) {
    return at == null ? null : at.toInstant().toString();
  }

  /** 사용자 행이 없으면(지워진 계정 등) username 만 system 으로 남긴다. */
  private String username(long actorId) {
    return userRepository.findById(actorId).map(UserResponse::username).orElse("system");
  }

  private void record(long actorId, String action, long boardId, String description, String name) {
    auditLogService.log(
        actorId,
        username(actorId),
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
