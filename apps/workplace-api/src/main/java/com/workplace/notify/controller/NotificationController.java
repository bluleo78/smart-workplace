package com.workplace.notify.controller;

import com.workplace.global.time.CursorInstants;
import com.workplace.notify.dto.NotificationCursor;
import com.workplace.notify.dto.NotificationResponse;
import com.workplace.notify.dto.UnarchiveNotificationsRequest;
import com.workplace.notify.service.NotificationService;
import jakarta.validation.Valid;
import java.time.DateTimeException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * 알림 인박스 REST + SSE. 모든 엔드포인트는 본인(callerId) 스코프 — @RequirePermission 대신 recipientId=callerId 격리로 타
 * 사용자 알림 접근을 차단한다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/notifications")
public class NotificationController {

  private final NotificationService service;

  /**
   * 최신 알림 목록(평면). limit 1~100 클램프. 다음 쪽은 두 가지 — offset(#610, 음수는 0 으로 클램프)은 앞 쪽이 그대로일 때만 경계가 맞고, 커서
   * cursorAt·cursorId(WP-2373, 앞 쪽 마지막 행의 createdAt·id)는 앞 쪽의 행이 빠져도 경계 행을 건너뛰지 않는다. 커서가 오면 offset
   * 은 무시한다.
   */
  @GetMapping
  public ResponseEntity<List<NotificationResponse>> list(
      @AuthenticationPrincipal Long callerId,
      @RequestParam(name = "limit", defaultValue = "20") int limit,
      @RequestParam(name = "offset", defaultValue = "0") long offset,
      @RequestParam(name = "cursorAt", required = false) String cursorAt,
      @RequestParam(name = "cursorId", required = false) Long cursorId) {
    return ResponseEntity.ok(
        service.listRecent(
            callerId, clampLimit(limit), clampOffset(offset), parseCursor(cursorAt, cursorId)));
  }

  /**
   * 보관함(WP-1690) — 보관한 내 알림을 최근 보관순으로. 응답 모양·limit(1~100)·offset(음수 0) 클램프는 목록과 같다. 커서(WP-2373)의
   * 시각은 보관 시각 archivedAt 이다.
   */
  @GetMapping("/archived")
  public ResponseEntity<List<NotificationResponse>> archived(
      @AuthenticationPrincipal Long callerId,
      @RequestParam(name = "limit", defaultValue = "20") int limit,
      @RequestParam(name = "offset", defaultValue = "0") long offset,
      @RequestParam(name = "cursorAt", required = false) String cursorAt,
      @RequestParam(name = "cursorId", required = false) Long cursorId) {
    return ResponseEntity.ok(
        service.listArchived(
            callerId, clampLimit(limit), clampOffset(offset), parseCursor(cursorAt, cursorId)));
  }

  /**
   * 목록·보관함 공용 커서 해석(WP-2373) — 둘 다 없으면 null(offset 방식), 하나만 있거나 시각을 ISO-8601 로 읽지 못하면 400. 반쪽 커서를
   * 조용히 offset 으로 받으면 웹 버그가 경계 중복·누락으로 숨어 버려 거절한다.
   */
  private static NotificationCursor parseCursor(String cursorAt, Long cursorId) {
    if (cursorAt == null && cursorId == null) {
      return null;
    }
    if (cursorAt == null || cursorId == null) {
      throw new ResponseStatusException(
          HttpStatus.BAD_REQUEST, "cursorAt 과 cursorId 는 함께 보내야 합니다.");
    }
    try {
      // 앱 공통 키셋 시각 범위 검사(CursorInstants) — 파싱은 되지만 DB 변환에서 500 이 되는 극단 시각을 거른다.
      return new NotificationCursor(CursorInstants.checked(Instant.parse(cursorAt)), cursorId);
    } catch (DateTimeException | IllegalArgumentException e) {
      // 형식 오류(DateTimeParseException)와 범위 초과(IllegalArgumentException)를 함께 400 으로 돌린다.
      throw new ResponseStatusException(
          HttpStatus.BAD_REQUEST, "cursorAt 은 지원 범위의 ISO-8601 시각이어야 합니다.");
    }
  }

  /** 목록·보관함 공용 limit 클램프 — 1~100. */
  private static int clampLimit(int limit) {
    return Math.min(Math.max(limit, 1), 100);
  }

  /** 목록·보관함 공용 offset 클램프 — 음수는 0. */
  private static long clampOffset(long offset) {
    return Math.max(offset, 0);
  }

  /** 안읽음 수. */
  @GetMapping("/unread-count")
  public ResponseEntity<Map<String, Long>> unreadCount(@AuthenticationPrincipal Long callerId) {
    return ResponseEntity.ok(Map.of("count", service.countUnread(callerId)));
  }

  /**
   * 단건 읽음. 타인 id·이미 읽은 알림이면 service 가 0행 — 멱등하게 200 {"changed": 0}. changed 는 실제로 읽음으로 바꾼
   * 수다(WP-2619 — 0 이면 서버가 resource.changed 반향을 보내지 않으므로, 웹이 기다리던 자기 반향 등록을 바로 지워 다른 탭의 변경을 삼키지 않게
   * 한다).
   */
  @PostMapping("/{id}/read")
  public ResponseEntity<Map<String, Integer>> markRead(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long id) {
    return ResponseEntity.ok(Map.of("changed", service.markRead(callerId, id)));
  }

  /** 한 이슈의 내 알림을 모두 읽음(WP-720 — AI 가 그 이슈를 처리한 뒤). 읽을 것이 없거나 볼 수 없는 이슈여도 멱등하게 204. */
  @PostMapping("/issues/{issueId}/read")
  public ResponseEntity<Void> markIssueRead(
      @AuthenticationPrincipal Long callerId, @PathVariable("issueId") long issueId) {
    service.markReadByIssue(callerId, issueId);
    return ResponseEntity.noContent().build();
  }

  /** 모두 읽음 — 200 {"changed": 읽음으로 바꾼 수}. 0 이면 반향이 없다(단건 읽음과 같은 까닭, WP-2619). */
  @PostMapping("/read-all")
  public ResponseEntity<Map<String, Integer>> markAllRead(@AuthenticationPrincipal Long callerId) {
    return ResponseEntity.ok(Map.of("changed", service.markAllRead(callerId)));
  }

  /**
   * 읽은 알림 모두 보관(WP-1689) — 본인의 읽은 알림을 목록에서 치우고 실제 보관한 id 를 돌려준다(웹 「되돌리기」가 그 묶음만 되돌린다). 보관할 것이 없으면 빈
   * 목록. 안 읽은 알림은 그대로라 안 읽은 수는 바뀌지 않는다.
   */
  @PostMapping("/archive-read")
  public ResponseEntity<Map<String, List<Long>>> archiveRead(
      @AuthenticationPrincipal Long callerId) {
    return ResponseEntity.ok(Map.of("archivedIds", service.archiveRead(callerId)));
  }

  /**
   * 보관 되돌리기(WP-1689) — 받은 id 중 본인 것이면서 보관된 것만 목록으로 돌려놓고 그 id 를 돌려준다. 남의 id 는 소리 없이 무시한다. 늘 200 이라
   * 웹이 한 응답 모양만 다룬다.
   */
  @PostMapping("/unarchive")
  public ResponseEntity<Map<String, List<Long>>> unarchive(
      @AuthenticationPrincipal Long callerId,
      @Valid @RequestBody UnarchiveNotificationsRequest req) {
    return ResponseEntity.ok(Map.of("restoredIds", service.unarchive(callerId, req.ids())));
  }
}
