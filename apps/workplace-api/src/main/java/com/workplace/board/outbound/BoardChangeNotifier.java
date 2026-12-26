package com.workplace.board.outbound;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.realtime.UserAudienceResolver;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * 게시판·글 변경 → {@link ResourceChangedEvent} 발행 헬퍼 (WP-3633). 지운 필독 글이 남의 홈에 남지 않게, 열려 있는 게시판 목록·홈 위젯이
 * 새로고침 없이 따라오게 한다. payload 에는 id 만 싣고 제목·게시판 이름은 싣지 않는다. 반드시 쓰기 트랜잭션 안에서 호출해야 한다(AFTER_COMMIT).
 */
@Component
@RequiredArgsConstructor
public class BoardChangeNotifier {

  /** 리소스 이름 — 프론트 무효화 맵(resourceInvalidation RULES) 키와 계약 테스트로 일치를 고정한다. */
  public static final String RESOURCE_BOARD = "board";

  public static final String RESOURCE_BOARD_POST = "board-post";

  /** 필독 확인 신호의 change 값 — 글을 고친 신호와 구분해, 받은 화면이 이때만 글 상세·읽음 현황까지 다시 받는다. */
  private static final String CHANGE_CONFIRMED = "confirmed";

  private final ApplicationEventPublisher publisher;

  /** 글을 쓰거나 고치거나 지움 — 그 게시판의 사람들에게. */
  public void postChanged(String op, long boardId, long postId, Long actorId) {
    publishPost(
        op, BoardAudienceResolver.SCOPE, boardId, postId, Map.of("boardId", boardId), actorId);
  }

  /** 필독 글을 확인함 — 확인한 사람의 다른 탭·기기에만 알린다(남의 필독 목록은 그대로다). */
  public void postConfirmed(long boardId, long postId, long userId) {
    publishPost(
        ResourceChangedEvent.OP_UPDATED,
        UserAudienceResolver.SCOPE,
        userId,
        postId,
        Map.of("boardId", boardId, "change", CHANGE_CONFIRMED),
        userId);
  }

  /**
   * 게시판을 만들거나 설정을 바꾸거나 지움. before 는 쓰기 전 명단이다 — 범위에서 빠진 사람이나 지운 게시판의 사람은 커밋 때 명단에 없어, 따로 실어야 화면에서
   * 게시판과 글이 사라진다.
   */
  public void boardChanged(String op, long boardId, Long actorId, Collection<Long> before) {
    publisher.publishEvent(
        ResourceChangedEvent.of(
            RESOURCE_BOARD,
            op,
            BoardAudienceResolver.SCOPE,
            boardId,
            List.of(boardId),
            Map.of("boardId", boardId),
            actorId,
            before));
  }

  private void publishPost(
      String op,
      String scopeType,
      long scopeId,
      long postId,
      Map<String, Object> attrs,
      Long actorId) {
    publisher.publishEvent(
        ResourceChangedEvent.of(
            RESOURCE_BOARD_POST, op, scopeType, scopeId, List.of(postId), attrs, actorId));
  }
}
