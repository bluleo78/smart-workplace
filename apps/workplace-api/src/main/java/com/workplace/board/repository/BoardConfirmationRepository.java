package com.workplace.board.repository;

import static com.workplace.jooq.Tables.BOARD_POST_CONFIRMATION;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.share.BoardAccess;
import com.workplace.global.util.NameOrder;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 필독 글 「확인」과 대상 명단(WP-3167). 대상은 저장하지 않고 조회 때 {@link BoardAccess} 조각으로 구한다 — 부서 이동·정지에 맞출 것이 없게.
 */
@Repository
@RequiredArgsConstructor
public class BoardConfirmationRepository {

  private final DSLContext dsl;

  /** 그 사람이 지금 이 게시판의 필독 대상인가. */
  public boolean isTarget(long boardId, long userId) {
    return dsl.fetchExists(
        DSL.selectOne().where(BoardAccess.activeHumanInScope(DSL.val(boardId), DSL.val(userId))));
  }

  /** 확인 남기기 — 이미 있으면 그대로(처음 확인한 때를 지킨다). */
  public void confirm(long postId, long userId) {
    dsl.insertInto(BOARD_POST_CONFIRMATION)
        .set(BOARD_POST_CONFIRMATION.POST_ID, postId)
        .set(BOARD_POST_CONFIRMATION.USER_ID, userId)
        .onConflictDoNothing()
        .execute();
  }

  /** 글의 확인을 모두 지운다 — 필독을 새 회차로 다시 켤 때. */
  public void clear(long postId) {
    dsl.deleteFrom(BOARD_POST_CONFIRMATION)
        .where(BOARD_POST_CONFIRMATION.POST_ID.eq(postId))
        .execute();
  }

  /** 그 사람의 확인 시각. 확인한 적이 없으면 empty. */
  public Optional<OffsetDateTime> confirmedAt(long postId, long userId) {
    return dsl.select(BOARD_POST_CONFIRMATION.CONFIRMED_AT)
        .from(BOARD_POST_CONFIRMATION)
        .where(BOARD_POST_CONFIRMATION.POST_ID.eq(postId))
        .and(BOARD_POST_CONFIRMATION.USER_ID.eq(userId))
        .fetchOptional(BOARD_POST_CONFIRMATION.CONFIRMED_AT);
  }

  /** 글의 확인 전체(사람 id → 확인 시각). 대상을 벗어난 사람도 담기므로 부른 쪽이 대상과 겹쳐 본다. */
  public Map<Long, OffsetDateTime> confirmations(long postId) {
    return dsl.select(BOARD_POST_CONFIRMATION.USER_ID, BOARD_POST_CONFIRMATION.CONFIRMED_AT)
        .from(BOARD_POST_CONFIRMATION)
        .where(BOARD_POST_CONFIRMATION.POST_ID.eq(postId))
        .fetchMap(BOARD_POST_CONFIRMATION.USER_ID, BOARD_POST_CONFIRMATION.CONFIRMED_AT);
  }

  /** 한 게시판의 여러 글에서 「확인한 사람 ∩ 지금 대상」 수. 아무도 없는 글은 결과에 없다. */
  public Map<Long, Integer> readCounts(long boardId, Collection<Long> postIds) {
    return dsl.select(BOARD_POST_CONFIRMATION.POST_ID, DSL.count())
        .from(BOARD_POST_CONFIRMATION)
        .where(BOARD_POST_CONFIRMATION.POST_ID.in(postIds))
        .and(BOARD_POST_CONFIRMATION.USER_ID.in(BoardAccess.activeHumansInScope(DSL.val(boardId))))
        .groupBy(BOARD_POST_CONFIRMATION.POST_ID)
        .fetchMap(BOARD_POST_CONFIRMATION.POST_ID, r -> r.value2());
  }

  /** 지금 대상(범위 안 활성 사람) id — 이름순(같으면 id 순). */
  public List<Long> targetIds(long boardId) {
    return dsl.select(USER.ID)
        .from(USER)
        .where(USER.ID.in(BoardAccess.activeHumansInScope(DSL.val(boardId))))
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .fetch(USER.ID);
  }

  /** 아직 확인하지 않은 대상 id — 이름순. */
  public List<Long> unreadTargetIds(long boardId, long postId) {
    return dsl.select(USER.ID)
        .from(USER)
        .where(USER.ID.in(BoardAccess.activeHumansInScope(DSL.val(boardId))))
        .and(
            USER.ID.notIn(
                DSL.select(BOARD_POST_CONFIRMATION.USER_ID)
                    .from(BOARD_POST_CONFIRMATION)
                    .where(BOARD_POST_CONFIRMATION.POST_ID.eq(postId))))
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .fetch(USER.ID);
  }
}
