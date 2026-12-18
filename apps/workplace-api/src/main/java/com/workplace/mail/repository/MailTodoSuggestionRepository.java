package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_STATUS;

import com.workplace.global.util.Texts;
import com.workplace.jooq.tables.EmailMessage;
import com.workplace.mail.dto.MailTodoExtracted;
import java.time.Duration;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.SelectConditionStep;
import org.jooq.SelectFieldOrAsterisk;
import org.jooq.SelectOnConditionStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 메일 할 일 제안(WP-2391) 저장소 — 메일 개인 분석이 뽑은 제안의 저장·목록·상태 전이. 테넌트는 RLS GUC 와 tenant_id 기본값이 정하므로 여기서는
 * user_id 로만 거른다.
 */
@Repository
@RequiredArgsConstructor
public class MailTodoSuggestionRepository {

  /**
   * 본문이 아직 적재되지 않은 답장의 적재를 기다려 주는 기간(서버가 봉투를 저장한 시각 기준). 이 안의 미적재 답장은 판정·지연 알림을 막고, 지나면 영영 오지 않는
   * 답장으로 보아 호출자가 실패 세기로 포기한다.
   */
  private static final Duration UNFETCHED_REPLY_WAIT = Duration.ofDays(3);

  private final DSLContext dsl;

  /**
   * 목록·단건 조회 결과 — 메일 정보와 담은 이슈 키를 함께 싣는다. issueId 는 제안 행의 issue_id 컬럼 원본값이다 — issueKey 는 이슈 조인 결과라
   * 이슈가 지워지면 null 이 되므로, 되돌리기가 「이미 완료」(없음)와 「완료로 담기」(있음)를 가를 때는 이 값을 본다.
   */
  public record SuggestionRow(
      long id,
      String kind,
      String status,
      String title,
      LocalDate dueDate,
      String evidence,
      long messageId,
      long accountId,
      String subject,
      String fromName,
      String fromAddress,
      OffsetDateTime receivedAt,
      String issueKey,
      Long issueId,
      OffsetDateTime createdAt,
      OffsetDateTime delayedAt,
      OffsetDateTime autoCompletedAt,
      Long autoCompleteMessageId,
      Long autoCompleteAccountId,
      String autoCompleteExcerpt,
      boolean undoable,
      String likelyDoneKind,
      OffsetDateTime likelyDoneAt,
      Long likelyDoneMessageId,
      Long likelyDoneAccountId,
      String likelyDoneExcerpt,
      OffsetDateTime decidedAt) {}

  /** 내가 할 일 「완료된 듯」 판정 후보(WP-2395) — 담았고 이슈가 열려 있으며 아직 표시가 없는 MY_TASK 제안. */
  public record TaskCandidate(
      long suggestionId,
      long userId,
      long accountId,
      long issueId,
      long projectId,
      String title,
      String evidence,
      long sourceMessageId,
      Long replyCheckedMessageId,
      OffsetDateTime decidedAt,
      Long mineCheckedMessageId) {}

  /**
   * 판정 대상 스레드 메일 한 통 — mine 은 내가 보낸 회신(보낸 메일 폴더·내 주소 발신), 아니면 남의 받은 메일. excerptSource 는 본문 앞부분(없으면
   * snippet, 본문 미적재면 snippet)이라 본문 전체를 싣지 않는다. bodyState 는 남의 메일 본문의 적재 상태다 — 내 회신은 판정에 본문이 필요 없어 늘
   * {@link BodyState#READY} 로 싣는다.
   */
  public record ThreadMessage(
      long messageId,
      boolean mine,
      String fromName,
      String fromAddress,
      String subject,
      String excerptSource,
      OffsetDateTime receivedAt,
      BodyState bodyState) {}

  /**
   * 「완료된 듯」 표시된 제안(사람이 확정해 닫기용) — 이슈가 아직 열려 있는지와 판정 종류(DONE·CANCELED·DONE_BY_OTHER — 확정 때 완료로 닫을지
   * 취소로 닫을지 가른다)를 함께 싣는다.
   */
  public record LikelyDone(long id, long issueId, long projectId, boolean issueOpen, String kind) {}

  /** 답장 감시 후보 — 답을 기다리는 일(AWAITING_REPLY)을 이슈로 담았고 아직 열려 있는 제안. */
  public record WatchCandidate(
      long suggestionId,
      long userId,
      long accountId,
      long issueId,
      long projectId,
      String title,
      String evidence,
      long sourceMessageId,
      OffsetDateTime sourceAt,
      OffsetDateTime waitSince,
      Long replyCheckedMessageId,
      OffsetDateTime delayedAt,
      OffsetDateTime answeredAt) {}

  /** 판정 대상 답장 메일 한 통(발신자·제목·수신 시각·본문 상태). 본문은 호출자가 따로 읽는다. */
  public record ReplyMessage(
      long messageId,
      String fromName,
      String fromAddress,
      String subject,
      OffsetDateTime receivedAt,
      BodyState bodyState) {}

  /** 답장 본문의 적재 상태 — 판정을 지금 할지, 기다릴지, 포기 쪽으로 셀지 가른다. */
  public enum BodyState {
    /** 본문이 적재·검증됐다(fetched_at 있음) — 바로 판정한다. */
    READY,
    /** 아직 적재되지 않았지만 백그라운드 본문 보충이 받을 대상이고 대기 기간 안이다 — 실패로 세지 않고 기다린다. */
    PENDING,
    /** 적재되지 않았고 곧 받을 것도 아니다(보충 대상 밖 폴더·식별자 없음·대기 기간 경과) — 호출자가 실패로 세어 포기한다. */
    MISSING
  }

  /** 자동 완료된 제안(되돌리기용) — 닫기 전·닫을 때 상태와 완료 시각. */
  public record AutoCompleted(
      long id,
      long issueId,
      long projectId,
      long prevStatusId,
      long doneStatusId,
      OffsetDateTime autoCompletedAt) {}

  /** 자동 완료 근거 답장 메일 — 답장 열기 링크용 계정 id 를 얻으려 조인한다. */
  private static final EmailMessage AUTO_COMPLETE_MSG = EMAIL_MESSAGE.as("ac_msg");

  /** 「완료된 듯」 근거 메일 — 근거 메일 열기 링크용 계정 id 를 얻으려 조인한다. */
  private static final EmailMessage LIKELY_DONE_MSG = EMAIL_MESSAGE.as("ld_msg");

  /** 닫힘으로 보는 상태 범주(완료·취소). */
  private static final List<String> CLOSED_CATEGORIES = List.of("DONE", "CANCELED");

  /**
   * 「완료된 듯」 표시가 살아 있는가(WP-2395) — 표시가 있고 이슈(삭제 안 됨)가 아직 열려 있을 때. 이슈를 닫으면 표시는 보이지 않고, 닫힌 담은 일이라 담은 할
   * 일에도 보이지 않는다({@link #ACCEPTED_LISTED}). ISSUE 는 left join 이라 이슈가 없으면 false(NULL 이 아니게 ISSUE.ID 를
   * 먼저 본다).
   */
  private static final Condition LIKELY_OPEN =
      MAIL_TODO_SUGGESTION
          .LIKELY_DONE_AT
          .isNotNull()
          .and(ISSUE.ID.isNotNull())
          .and(ISSUE.STATUS.in("TODO", "IN_PROGRESS"))
          .and(likelyDoneFresh());

  /**
   * 표시가 낡지 않았는가(WP-2395) — 표시한 뒤 그 이슈가 닫힌 적이 없을 때 참. 표시 뒤 이슈를 닫았다 다시 열면 옛 근거 메일의 표시는 현재 상태와 맞지 않으므로
   * 보이지 않게 한다. 열린 범주 안의 변경(TODO→IN_PROGRESS 등)은 낡음이 아니다. 닫힘 판정 순서는 범주 → id → 이름이다(WP-3017): 이력에 남긴
   * 이후 상태 범주(TO_STATUS_CATEGORY)가 있으면 그것만 보고(상태가 지워지거나 이름이 바뀌어도 변하지 않는다), 범주가 NULL(옛 행)일 때만
   * TO_STATUS_ID 가 가리키는 살아 있는 상태의 범주로 보며, id 도 없거나 그 상태가 지워졌을 때만 TO_VALUE(상태 이름·때로 범주 코드)로 폴백한다.
   * 이름은 V405 백필과 같이 대소문자·앞뒤 공백을 무시해 맞춘다. 이력과 같은 DB 시계로 비교한다. 이슈 id 는 쿼리의 ISSUE 별칭을 따른다.
   */
  private static Condition likelyDoneFresh() {
    // id 가 있고 그 상태가 살아 있으면 그 상태의 범주로만 본다 — 이름이 바뀌거나 겹쳐도 흔들리지 않는다(id 가 NULL 이면 어느 행과도 안 맞는다)
    Condition closedById =
        DSL.exists(
            DSL.selectOne()
                .from(PROJECT_STATUS)
                .where(PROJECT_STATUS.ID.eq(ISSUE_HISTORY.TO_STATUS_ID))
                .and(PROJECT_STATUS.CATEGORY.in(CLOSED_CATEGORIES)));
    // id 가 없거나(옛 행) 그 상태가 지워진 경우만 TO_VALUE 로 본다: 범주 코드이거나 닫힌 범주 상태 이름.
    // 이름 비교는 V405 백필과 같은 규칙(lower(btrim))이다.
    Condition closedByName =
        DSL.not(
                DSL.exists(
                    DSL.selectOne()
                        .from(PROJECT_STATUS)
                        .where(PROJECT_STATUS.ID.eq(ISSUE_HISTORY.TO_STATUS_ID))))
            .and(
                ISSUE_HISTORY
                    .TO_VALUE
                    .in(CLOSED_CATEGORIES)
                    .or(
                        DSL.exists(
                            DSL.selectOne()
                                .from(PROJECT_STATUS)
                                .where(PROJECT_STATUS.PROJECT_ID.eq(ISSUE.PROJECT_ID))
                                .and(
                                    DSL.lower(DSL.trim(PROJECT_STATUS.NAME))
                                        .eq(DSL.lower(DSL.trim(ISSUE_HISTORY.TO_VALUE))))
                                .and(PROJECT_STATUS.CATEGORY.in(CLOSED_CATEGORIES)))));
    // 범주가 있으면 그 범주로만 판정한다(WP-3017) — 범주가 IN_PROGRESS 인 행은 이름·id 가 닫힌 상태를 가리켜도 닫힘이 아니다.
    // 범주가 NULL(옛 행·롤링 배포 중 구 파드 행)일 때만 기존 id → 이름 폴백으로 간다.
    Condition closedTarget =
        ISSUE_HISTORY
            .TO_STATUS_CATEGORY
            .in(CLOSED_CATEGORIES)
            .or(ISSUE_HISTORY.TO_STATUS_CATEGORY.isNull().and(closedById.or(closedByName)));
    return DSL.notExists(
        DSL.selectOne()
            .from(ISSUE_HISTORY)
            .where(ISSUE_HISTORY.ISSUE_ID.eq(ISSUE.ID))
            .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
            .and(ISSUE_HISTORY.CREATED_AT.gt(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT))
            .and(closedTarget));
  }

  /**
   * 「완료로 담기」를 되돌린 뒤 이슈 상태가 한 번도 바뀌지 않았는가(WP-2973 리뷰 후속) — 되돌린 행(reopened_at 있음)이고, 되돌린 시각 뒤에 그 이슈의
   * 상태 변경 이력(STATUS_CHANGED)이 없을 때 참. 되돌린 직후의 닫힌 이슈는 담은 할 일에 보여야 하지만, 사람이 이슈를 다시 열었다 닫으면(이력이 생김) 일반
   * 규칙(닫은 담은 일은 끝난 일)으로 돌아가 빠져야 한다 — 예외가 영구하면 지울 수 없는 카드가 되고 감시 확정 뒤에도 되돌아온다. 이슈 id 는 쿼리의 ISSUE 별칭을
   * 따르고, 이력과 같은 DB 시계로 비교한다({@link #likelyDoneFresh} 와 같은 꼴).
   */
  private static Condition reopenedUnchanged() {
    return MAIL_TODO_SUGGESTION
        .REOPENED_AT
        .isNotNull()
        .and(
            DSL.notExists(
                DSL.selectOne()
                    .from(ISSUE_HISTORY)
                    .where(ISSUE_HISTORY.ISSUE_ID.eq(ISSUE.ID))
                    .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
                    .and(ISSUE_HISTORY.CREATED_AT.gt(MAIL_TODO_SUGGESTION.REOPENED_AT))));
  }

  /**
   * 「담은 할 일」 탭에 보일 담은 제안(목록·건수 공통) — 자동 완료되지 않았고, 「완료된 듯」 확인 대기가 아니며, 이슈가 닫히지(완료·취소) 않은 것. 닫힌 이슈를
   * 빼는 것은 WP-2395 리뷰 후속이다 — 「완료 확정」으로 닫은 항목이 닫힌 이슈로 담은 할 일에 돌아와 되돌린 것처럼 보였다. 사람이 이슈 화면에서 직접 닫은 담은
   * 일도 같은 이유(끝난 일)로 빠진다. 단 「완료로 담기」를 되돌린 행(reopened_at 있음, WP-2973)은 되돌린 뒤 이슈 상태가 바뀌기 전까지 닫힌 이슈여도
   * 남는다({@link #reopenedUnchanged}). 이슈가 지워진(left join 이 비는) 항목은 닫혔는지 알 수 없어 그대로 둔다.
   */
  private static final Condition ACCEPTED_LISTED =
      MAIL_TODO_SUGGESTION
          .AUTO_COMPLETED_AT
          .isNull()
          .and(DSL.not(LIKELY_OPEN))
          .and(
              ISSUE
                  .STATUS
                  .isNull()
                  .or(ISSUE.STATUS.notIn("DONE", "CANCELED"))
                  // 「완료로 담기」를 되돌린 행(WP-2973)은 이슈가 닫혀 있어도 담은 할 일에 보인다 — 단 되돌린 뒤 이슈 상태가 바뀌기 전까지만
                  .or(reopenedUnchanged()));

  /** 직접 완료 상태(COMPLETED — 이미 완료·완료로 담기)인 제안. 완료 탭 정렬·직접 완료·다시 열린 완료 조건이 공유한다. */
  private static final Condition IS_COMPLETED = MAIL_TODO_SUGGESTION.STATUS.eq("COMPLETED");

  /**
   * 「완료로 담기」 행인데 그 이슈가 다시 열려 있는가(WP-2973 리뷰 후속) — 저장 상태는 COMPLETED 그대로이고 이슈(삭제 안 됨)가
   * 열림(TODO·IN_PROGRESS)일 때 참. 이 행은 「담은 할 일」에 보이고 완료 탭에서는 빠진다(열린 이슈가 어느 탭에도 없는 구멍 방지). 이슈를 다시 닫으면
   * 거짓이 되어 직접 완료로 자동 복귀한다. 쓰기 없이 조회 조건만이라 감시 후보 쿼리(ACCEPTED 전용)는 그대로다. ISSUE 는 left join 이라 이슈가 없으면
   * 거짓이다.
   */
  private static final Condition REOPENED_COMPLETED =
      IS_COMPLETED.and(ISSUE.ID.isNotNull()).and(ISSUE.STATUS.in("TODO", "IN_PROGRESS"));

  /**
   * 「담은 할 일」 탭에 보이는 행 전체 — 담은(ACCEPTED) 제안 중 {@link #ACCEPTED_LISTED} + 이슈가 다시 열린 완료로 담기 행. 목록·건수
   * 공통.
   */
  private static final Condition ACCEPTED_TAB =
      // 바깥 status in 은 의미가 같은 중복 가드다 — (user_id, status, …) 인덱스가 status 로 좁힐 수 있게 한다
      MAIL_TODO_SUGGESTION
          .STATUS
          .in("ACCEPTED", "COMPLETED")
          .and(
              MAIL_TODO_SUGGESTION
                  .STATUS
                  .eq("ACCEPTED")
                  .and(ACCEPTED_LISTED)
                  .or(REOPENED_COMPLETED));

  /** 직접 완료 — 완료(COMPLETED)이고 이슈가 다시 열려 있지 않은 것. 이슈가 열리면 {@link #ACCEPTED_TAB} 으로 옮겨 간다. */
  private static final Condition DIRECT_DONE = IS_COMPLETED.and(DSL.not(REOPENED_COMPLETED));

  /**
   * 「완료」 탭에 보이는 행 전체 — 답장으로 자동 완료된·완료된 듯 담은 제안 + {@link #DIRECT_DONE}. 목록·건수 공통. 바깥 status in 은 의미가
   * 같은 중복 가드다 — (user_id, status, …) 인덱스가 status 로 좁힐 수 있게 한다.
   */
  private static final Condition DONE_TAB =
      MAIL_TODO_SUGGESTION
          .STATUS
          .in("ACCEPTED", "COMPLETED")
          .and(
              MAIL_TODO_SUGGESTION
                  .STATUS
                  .eq("ACCEPTED")
                  .and(MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT.isNotNull().or(LIKELY_OPEN))
                  .or(DIRECT_DONE));

  /** 표시가 낡지 않았는가를 행마다 읽는 필드 — toRow 가 낡은 표시의 「완료된 듯」 값을 비우는 데 쓴다. */
  private static final Field<Boolean> LIKELY_FRESH =
      DSL.field(likelyDoneFresh()).as("likely_fresh");

  /** 완료 목록이 아닌 곳의 「표시가 낡지 않음」 자리표시 — 서브쿼리 없이 false 를 고른다(toRow 는 완료 목록 밖에서 이 열로 근거를 내보내지 않는다). */
  private static final Field<Boolean> NOT_LIKELY_FRESH = DSL.inline(false).as("likely_fresh");

  /** 되돌릴 수 없는 목록용 자리표시 — 상관 서브쿼리 없이 false 를 고른다. */
  private static final Field<Boolean> NOT_UNDOABLE = DSL.inline(false).as("undoable");

  /** 되돌릴 수 있는가 — 자동 완료분이고, 이슈가 아직 닫을 때의 완료 상태이며, 자동 완료 뒤 사람이 상태를 바꾼 이력(STATUS_CHANGED)이 없을 때만 참. */
  private static final Field<Boolean> UNDOABLE =
      DSL.field(
              MAIL_TODO_SUGGESTION
                  .AUTO_COMPLETED_AT
                  .isNotNull()
                  .and(ISSUE.ID.isNotNull())
                  .and(ISSUE.STATUS_ID.eq(MAIL_TODO_SUGGESTION.AUTO_CLOSE_DONE_STATUS_ID))
                  .and(
                      DSL.notExists(
                          DSL.selectOne()
                              .from(ISSUE_HISTORY)
                              .where(ISSUE_HISTORY.ISSUE_ID.eq(ISSUE.ID))
                              .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
                              .and(
                                  ISSUE_HISTORY.CREATED_AT.gt(
                                      MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT)))))
          .as("undoable");

  /** 제목 상한(제안 title 컬럼 길이). */
  private static final int TITLE_MAX = 200;

  /** 연속 공백 매칭 — normalize 가 매번 컴파일하지 않게 상수로 둔다. */
  private static final Pattern WHITESPACE = Pattern.compile("\\s+");

  /** 제목 비교용 정규화 — 앞뒤 공백 제거, 연속 공백 1칸, 소문자. 같은 스레드에서 같은 요청이 메일마다 다시 제안되는 것을 거르는 기준이다. */
  public static String normalize(String title) {
    if (title == null) {
      return "";
    }
    return WHITESPACE.matcher(title.trim()).replaceAll(" ").toLowerCase(Locale.ROOT);
  }

  /**
   * 뽑은 제안을 넣는다. 같은 사용자·메일에 행이 하나라도 있으면(상태 무관 — 「할 일 아님」 포함, 재분석·백필로 다시 불려도) 아무것도 넣지 않고 0. 다른 메일이라도
   * 같은 사용자·스레드에 정규화 제목이 같은 행이 있으면 그 항목은 건너뛰고, 한 호출 안의 중복도 건너뛴다.
   *
   * @return 실제로 넣은 건수
   */
  public int insertExtracted(
      long userId, long messageId, String threadKey, List<MailTodoExtracted> todos) {
    if (todos == null || todos.isEmpty()) {
      return 0;
    }
    // 같은 사용자·스레드의 동시 분석이 서로의 미커밋 행을 못 봐 중복을 넣는 것을 막으려
    // 트랜잭션 단위 advisory 잠금으로 직렬화한다(커밋·롤백 때 자동 해제).
    dsl.fetch(
        "select pg_advisory_xact_lock(hashtextextended(?, 0))",
        "mail_todo:" + userId + ":" + threadKey);
    // 같은 사용자·스레드의 기존 행을 한 번에 읽는다. threadKey 는 메일에서 정해지므로 같은 메일의 행도 여기에 잡힌다.
    Set<String> seen = new HashSet<>();
    for (Record r :
        dsl.select(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID, MAIL_TODO_SUGGESTION.TITLE)
            .from(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.USER_ID.eq(userId))
            .and(MAIL_TODO_SUGGESTION.THREAD_KEY.eq(threadKey))
            .fetch()) {
      if (r.get(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID) == messageId) {
        return 0; // 이 메일에 이미 행이 있다(상태 무관)
      }
      seen.add(normalize(r.get(MAIL_TODO_SUGGESTION.TITLE)));
    }
    var insert =
        dsl.insertInto(
            MAIL_TODO_SUGGESTION,
            MAIL_TODO_SUGGESTION.USER_ID,
            MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID,
            MAIL_TODO_SUGGESTION.THREAD_KEY,
            MAIL_TODO_SUGGESTION.KIND,
            MAIL_TODO_SUGGESTION.STATUS,
            MAIL_TODO_SUGGESTION.TITLE,
            MAIL_TODO_SUGGESTION.DUE_DATE,
            MAIL_TODO_SUGGESTION.EVIDENCE);
    int inserted = 0;
    for (MailTodoExtracted t : todos) {
      if (!seen.add(normalize(t.title()))) {
        continue;
      }
      insert =
          insert.values(
              userId,
              messageId,
              threadKey,
              t.kind(),
              "SUGGESTED",
              t.title(),
              t.dueDate(),
              t.evidence());
      inserted++;
    }
    if (inserted > 0) {
      insert.execute(); // 통과한 항목을 다중 values INSERT 한 번으로
    }
    return inserted;
  }

  /**
   * 내 제안 목록(상태별). 마감 있는 것 마감 오름차순 먼저, 그다음 최근 생성순. status 가 DONE 이면 자동 완료된 담은 제안(ACCEPTED ∧
   * auto_completed_at 있음)을 자동 완료 시각 최신순으로, ACCEPTED 는 자동 완료분을 뺀 것만 준다(WP-2394). WP-2395: DONE 에는
   * 「완료된 듯」(표시 ∧ 이슈 열림)도 들어가 맨 앞(표시 시각 최신순)에 오고, ACCEPTED 는 그것도 뺀다. ACCEPTED 는 이슈가 닫힌 것도 뺀다(리뷰 후속 —
   * {@link #ACCEPTED_LISTED}). WP-2973: DONE 에는 직접 완료(status COMPLETED — 이미 완료·완료로 담기)가 맨 뒤(처리 시각
   * 최신순)에 더해진다.
   */
  public List<SuggestionRow> list(long userId, String status) {
    boolean done = "DONE".equals(status);
    var q = baseSelect(done).where(MAIL_TODO_SUGGESTION.USER_ID.eq(userId));
    if (done) {
      // 기존 완료 묶음(담음 ∧ 자동 완료·완료된 듯) + 직접 완료(COMPLETED, WP-2973) — {@link #DONE_TAB}
      return q.and(DONE_TAB)
          .orderBy(
              // 직접 완료(COMPLETED)는 뒤 묶음 — 앞 묶음의 기존 정렬은 그대로 두고, 뒤 묶음은 처리 시각 최신순
              DSL.when(IS_COMPLETED, 1).otherwise(0).asc(),
              DSL.when(LIKELY_OPEN, 0).otherwise(1).asc(),
              DSL.when(LIKELY_OPEN, MAIL_TODO_SUGGESTION.LIKELY_DONE_AT).desc().nullsLast(),
              MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT.desc().nullsLast(),
              DSL.when(IS_COMPLETED, MAIL_TODO_SUGGESTION.DECIDED_AT).desc().nullsLast(),
              MAIL_TODO_SUGGESTION.ID.desc())
          .fetch(MailTodoSuggestionRepository::toRow);
    }
    // 담은 할 일은 ACCEPTED_LISTED 에 이슈가 다시 열린 완료로 담기 행도 더한다(ACCEPTED_TAB)
    q = q.and("ACCEPTED".equals(status) ? ACCEPTED_TAB : MAIL_TODO_SUGGESTION.STATUS.eq(status));
    return q.orderBy(
            MAIL_TODO_SUGGESTION.DUE_DATE.asc().nullsLast(), MAIL_TODO_SUGGESTION.CREATED_AT.desc())
        .fetch(MailTodoSuggestionRepository::toRow);
  }

  /**
   * 감시 후보 — 이슈로 담았고(ACCEPTED) 자동 완료 안 됐으며 이슈가 열림(TODO·IN_PROGRESS)인 회신 대기 제안. 현재 테넌트(RLS) 범위, id 순.
   * 키셋 페이지 — afterId 보다 큰 id 를 limit 건까지 준다. 호출자가 마지막 id 를 넘겨 다음 페이지를 읽는다(앞쪽 후보만 계속 보느라 뒤 후보가 굶지
   * 않게).
   */
  public List<WatchCandidate> listWatchCandidates(long afterId, int limit) {
    return dsl.select(
            MAIL_TODO_SUGGESTION.ID,
            MAIL_TODO_SUGGESTION.USER_ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            ISSUE.ID,
            ISSUE.PROJECT_ID,
            MAIL_TODO_SUGGESTION.TITLE,
            MAIL_TODO_SUGGESTION.EVIDENCE,
            MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID,
            EMAIL_MESSAGE.RECEIVED_AT,
            MAIL_TODO_SUGGESTION.WAIT_SINCE,
            MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID,
            MAIL_TODO_SUGGESTION.DELAYED_AT,
            MAIL_TODO_SUGGESTION.ANSWERED_AT)
        .from(MAIL_TODO_SUGGESTION)
        .join(EMAIL_MESSAGE)
        .on(EMAIL_MESSAGE.ID.eq(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(MAIL_TODO_SUGGESTION.ISSUE_ID).and(ISSUE.DELETED_AT.isNull()))
        .where(MAIL_TODO_SUGGESTION.KIND.eq("AWAITING_REPLY"))
        .and(MAIL_TODO_SUGGESTION.STATUS.eq("ACCEPTED"))
        .and(MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT.isNull())
        .and(ISSUE.STATUS.in("TODO", "IN_PROGRESS"))
        .and(MAIL_TODO_SUGGESTION.ID.gt(afterId))
        .orderBy(MAIL_TODO_SUGGESTION.ID.asc())
        .limit(limit)
        .fetch(
            r ->
                new WatchCandidate(
                    r.get(MAIL_TODO_SUGGESTION.ID),
                    r.get(MAIL_TODO_SUGGESTION.USER_ID),
                    r.get(EMAIL_MESSAGE.ACCOUNT_ID),
                    r.get(ISSUE.ID),
                    r.get(ISSUE.PROJECT_ID),
                    r.get(MAIL_TODO_SUGGESTION.TITLE),
                    r.get(MAIL_TODO_SUGGESTION.EVIDENCE),
                    r.get(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID),
                    r.get(EMAIL_MESSAGE.RECEIVED_AT),
                    r.get(MAIL_TODO_SUGGESTION.WAIT_SINCE),
                    r.get(MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID),
                    r.get(MAIL_TODO_SUGGESTION.DELAYED_AT),
                    r.get(MAIL_TODO_SUGGESTION.ANSWERED_AT)));
  }

  /**
   * 내가 할 일 판정 후보(WP-2395) — 담았고(ACCEPTED) 이슈가 열려(TODO·IN_PROGRESS) 있으며 「완료된 듯」 표시가 아직 없는 MY_TASK
   * 제안. 현재 테넌트(RLS) 범위, id 순 키셋 페이지 — afterId 보다 큰 id 를 limit 건까지 준다.
   */
  public List<TaskCandidate> listTaskCandidates(long afterId, int limit) {
    return dsl.select(
            MAIL_TODO_SUGGESTION.ID,
            MAIL_TODO_SUGGESTION.USER_ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            ISSUE.ID,
            ISSUE.PROJECT_ID,
            MAIL_TODO_SUGGESTION.TITLE,
            MAIL_TODO_SUGGESTION.EVIDENCE,
            MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID,
            MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID,
            MAIL_TODO_SUGGESTION.DECIDED_AT,
            MAIL_TODO_SUGGESTION.MINE_CHECKED_MESSAGE_ID)
        .from(MAIL_TODO_SUGGESTION)
        .join(EMAIL_MESSAGE)
        .on(EMAIL_MESSAGE.ID.eq(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(MAIL_TODO_SUGGESTION.ISSUE_ID).and(ISSUE.DELETED_AT.isNull()))
        .where(MAIL_TODO_SUGGESTION.KIND.eq("MY_TASK"))
        .and(MAIL_TODO_SUGGESTION.STATUS.eq("ACCEPTED"))
        .and(ISSUE.STATUS.in("TODO", "IN_PROGRESS"))
        .and(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT.isNull())
        .and(MAIL_TODO_SUGGESTION.ID.gt(afterId))
        .orderBy(MAIL_TODO_SUGGESTION.ID.asc())
        .limit(limit)
        .fetch(
            r ->
                new TaskCandidate(
                    r.get(MAIL_TODO_SUGGESTION.ID),
                    r.get(MAIL_TODO_SUGGESTION.USER_ID),
                    r.get(EMAIL_MESSAGE.ACCOUNT_ID),
                    r.get(ISSUE.ID),
                    r.get(ISSUE.PROJECT_ID),
                    r.get(MAIL_TODO_SUGGESTION.TITLE),
                    r.get(MAIL_TODO_SUGGESTION.EVIDENCE),
                    r.get(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID),
                    r.get(MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID),
                    r.get(MAIL_TODO_SUGGESTION.DECIDED_AT),
                    r.get(MAIL_TODO_SUGGESTION.MINE_CHECKED_MESSAGE_ID)));
  }

  /**
   * 후보 원본 메일 스레드의 다음 한 통(WP-2395). 같은 계정·원본 아님·원본과 담은 시각 중 늦은 쪽보다 뒤·같은 스레드이거나 머리글이 원본을 가리키는 메일 중,
   * 내가 보낸 회신(보낸 메일 폴더 ∧ 발신이 내 주소 ∧ 제목이 전달 머리말로 시작하지 않음 — 리뷰 후속)이거나 남의 받은 메일(INBOX ∧ 발신이 내 주소 아님 ∧
   * 계정 AI 켜짐)이다. 내 회신은 AI 를 끈 계정에서도 고른다(판정은 호출자 몫이지만 내 회신은 고르기가 계정 단위로 막히지 않게).
   *
   * <p>커서가 둘이다 — 내 회신은 mine_checked_message_id 뒤, 남의 메일은 reply_checked_message_id 뒤만 본다. 커서 뒤에 내
   * 회신이 있으면 id 가 더 작은 남의 메일보다 먼저 고른다 — 남의 메일은 비서 없음·회로 열림·마감·본문 대기로 판정이 미뤄져 커서를 막을 수 있는데, 내 회신은
   * 규칙(AI 무관)이라 막히면 안 된다. 내 회신 표시는 내 회신 커서만 옮기므로, 사람이 「아직 안 끝남」으로 표시를 지우면 그보다 앞서 온 판정 안 한 남의 메일을 다시
   * 본다(커서가 하나면 내 회신 id 로 옮겨 그 메일을 영영 건너뛴다).
   *
   * <p>하한을 담은 시각(decided_at)까지 올린다 — 담기 전에 보낸 「처리하겠습니다」 회신·받은 메일로 담자마자 「완료된 듯」이 뜨지 않게(배포 전에 담은 제안도
   * 담은 뒤 메일만 본다).
   *
   * <p>본문이 아직 적재되지 않은(fetched_at 없음) 메일도 고른다 — 빼면 본문을 늦게 받은 앞선 남의 메일이 있는 채로 뒤 메일 판정이 커서를 그 id 너머로
   * 옮겨 그 메일을 영영 건너뛴다(WP-2441 과 같은 규칙). 남의 메일은 본문 상태를 {@link BodyState} 로 알려 호출자가 적재를 기다리거나(PENDING)
   * 실패로 세어 포기하게(MISSING) 한다. 내 회신은 판정에 본문이 필요 없어 늘 READY 이고, 근거 인용은 검증 안 된 본문 대신 snippet 을 쓴다.
   *
   * @param now 조회 시각 — 본문 미적재 메일의 대기 기간을 재는 기준(호출자 시계)
   */
  public Optional<ThreadMessage> findNextThreadMessage(
      TaskCandidate c, Set<String> myAddresses, OffsetDateTime now) {
    EmailMessage m = EMAIL_MESSAGE.as("m");
    EmailMessage orig = EMAIL_MESSAGE.as("orig");
    List<String> mine = myAddresses.stream().map(a -> a.toLowerCase(Locale.ROOT)).toList();
    Field<String> from = DSL.lower(DSL.coalesce(m.FROM_ADDRESS, DSL.inline("")));
    // 내 회신 — 내 회신 커서 뒤만. 내가 보낸 전달(제목이 전달 머리말로 시작)은 회신이 아니라 빼고, 어느 쪽 후보도 아니게 둔다 — 고르지 않으니
    // 커서를 막지도 않는다
    Condition myReply =
        EmailFolderRepository.sentFolderCondition()
            .and(from.in(mine))
            .and(m.ID.gt(cursorOf(c.mineCheckedMessageId())))
            .and(DSL.not(isForwardSubject(EMAIL_CONTENT.SUBJECT)));
    // 남의 메일 — 남의 메일 커서 뒤만
    Condition othersMail =
        EMAIL_FOLDER
            .NAME
            .eq("INBOX")
            .and(from.notIn(mine))
            .and(m.ID.gt(cursorOf(c.replyCheckedMessageId())))
            .and(
                DSL.exists(
                    DSL.selectOne()
                        .from(EMAIL_ACCOUNT)
                        .where(EMAIL_ACCOUNT.ID.eq(m.ACCOUNT_ID))
                        .and(EMAIL_ACCOUNT.AI_ENABLED.isTrue())));
    // 근거 인용 — 본문이 적재·검증됐으면 본문 앞부분(없으면 snippet), 아니면 snippet
    Field<String> excerpt =
        DSL.when(
                m.FETCHED_AT.isNotNull(),
                DSL.coalesce(
                    DSL.nullif(DSL.left(EMAIL_CONTENT.BODY_TEXT, 1000), DSL.inline("")),
                    EMAIL_CONTENT.SNIPPET))
            .otherwise(EMAIL_CONTENT.SNIPPET);
    Field<Boolean> isMine = DSL.when(myReply, DSL.inline(true)).otherwise(DSL.inline(false));
    Field<Boolean> pending = bodyPendingField(m, now);
    // 하한 — 원본 받은 시각과 담은 시각 중 늦은 쪽(담은 시각이 없으면 원본 시각)
    Field<OffsetDateTime> lowerBound =
        DSL.greatest(
            orig.RECEIVED_AT,
            DSL.coalesce(DSL.val(c.decidedAt(), orig.RECEIVED_AT), orig.RECEIVED_AT));
    return dsl.select(
            m.ID,
            isMine,
            m.FROM_NAME,
            m.FROM_ADDRESS,
            EMAIL_CONTENT.SUBJECT,
            excerpt,
            m.RECEIVED_AT,
            m.FETCHED_AT,
            pending)
        .from(m)
        .join(orig)
        .on(orig.ID.eq(c.sourceMessageId()))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(m.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(m.CONTENT_ID))
        .where(m.ACCOUNT_ID.eq(c.accountId()))
        .and(m.ID.ne(orig.ID))
        .and(m.RECEIVED_AT.gt(lowerBound))
        .and(m.THREAD_ID.eq(orig.THREAD_ID).or(byHeader(orig, m)))
        .and(myReply.or(othersMail))
        .orderBy(isMine.desc(), m.ID.asc()) // 내 회신 먼저, 그다음 id 순
        .limit(1)
        .fetchOptional(
            r -> {
              boolean isMyReply = Boolean.TRUE.equals(r.get(isMine));
              // 내 회신은 본문이 필요 없어 늘 READY — 남의 메일만 적재 상태를 가른다
              BodyState state =
                  isMyReply ? BodyState.READY : bodyStateOf(r.get(m.FETCHED_AT), r.get(pending));
              return new ThreadMessage(
                  r.get(m.ID),
                  isMyReply,
                  r.get(m.FROM_NAME),
                  r.get(m.FROM_ADDRESS),
                  r.get(EMAIL_CONTENT.SUBJECT),
                  r.get(excerpt),
                  r.get(m.RECEIVED_AT),
                  state);
            });
  }

  /**
   * 후보의 원본 메일에 대한 아직 판정하지 않은 답장 중 커서 바로 뒤의 한 통. 답장 조건은 {@link #replySelect} 참고 —
   * 커서(reply_checked)보다 뒤 메일만 본다. 고르기와 커서를 같은 열쇠(메일 id)로 맞춘다 — 받은 시각 순으로 고르면 늦게 동기화·백필돼 id 가 큰 옛
   * 답장을 판정한 뒤 커서가 그 id 로 옮겨, id 는 작지만 더 늦게 받은 실제 답을 영영 건너뛴다(WP-2394 리뷰 후속).
   *
   * <p>계정 AI 를 끈 메일함의 답장은 고르지 않는다(판정 호출이 AI 를 부르지 않고 NOT_READY 로 돌아와 커서를 막는다). 계정 단위 조건이라 그 계정의 답장은
   * 모두 빠져 커서가 앞선 답장을 건너뛰지 않는다. 그런 답장은 판정하지 않지만 {@link #hasReplyAfter} 는 계속 보아 답이 온 일을 지연이라 알리지 않는다.
   * 본문이 아직 적재되지 않은(fetched_at 없음) 답장도 고른다 — 빼면 본문을 늦게 받은 앞선 답장이 있는 채로 뒤 답장 판정이 커서를 그 id 너머로 옮겨 그
   * 답장을 영영 건너뛴다(WP-2441). 고른 답장의 본문 상태는 {@link BodyState} 로 알려, 호출자가 적재를 기다리거나(PENDING) 실패로 세어
   * 포기하게(MISSING) 한다.
   *
   * @param now 판정 시각 — 본문 미적재 답장의 대기 기간을 재는 기준(호출자 시계)
   */
  public Optional<ReplyMessage> findNextUnjudgedReply(
      WatchCandidate c, Set<String> myAddresses, OffsetDateTime now) {
    EmailMessage m = EMAIL_MESSAGE.as("m");
    Field<Boolean> pending = bodyPendingField(m, now);
    return replySelect(c, myAddresses, m, pending, m.FETCHED_AT)
        .and(
            DSL.exists(
                DSL.selectOne()
                    .from(EMAIL_ACCOUNT)
                    .where(EMAIL_ACCOUNT.ID.eq(m.ACCOUNT_ID))
                    .and(EMAIL_ACCOUNT.AI_ENABLED.isTrue())))
        .orderBy(m.ID.asc())
        .limit(1)
        .fetchOptional(
            r ->
                new ReplyMessage(
                    r.get(m.ID),
                    r.get(m.FROM_NAME),
                    r.get(m.FROM_ADDRESS),
                    r.get(EMAIL_CONTENT.SUBJECT),
                    r.get(m.RECEIVED_AT),
                    bodyStateOf(r.get(m.FETCHED_AT), r.get(pending))));
  }

  /**
   * after 뒤에 받은, 아직 판정하지 않은(커서보다 뒤) 답장이 하나라도 있는지 — 지연 판정에서 「답이 와서 판정을 기다리는 중」인지 본다. 이미 판정한 답장(무관한
   * 자동 응답 등)은 지연을 막지 않는다(WP-2394 리뷰).
   *
   * <p>본문이 적재됐거나 적재를 기다리는 중(PENDING)인 답장만 센다 — 적재 대상 밖이거나 기다림이 끝난 미적재 답장(수신 확인·자동 응답일 수도 있다)은 내용을
   * 확인할 수 없어 지연 알림을 늦추지 않는다. 기다리는 동안(최대 {@link #UNFETCHED_REPLY_WAIT})은 답이 왔을 수 있어 알림을 미룬다 — 본문이
   * 들어오면 판정이 정한다.
   *
   * @param now 판정 시각 — 본문 미적재 답장의 대기 기간을 재는 기준(호출자 시계)
   */
  public boolean hasReplyAfter(
      WatchCandidate c, Set<String> myAddresses, OffsetDateTime after, OffsetDateTime now) {
    EmailMessage m = EMAIL_MESSAGE.as("m");
    return dsl.fetchExists(
        replySelect(c, myAddresses, m)
            .and(m.RECEIVED_AT.gt(after))
            .and(m.FETCHED_AT.isNotNull().or(bodyPending(m, now))));
  }

  /**
   * 본문이 아직 적재되지 않았지만 곧 받을 답장 — 백그라운드 본문 보충({@code listMissingBody})이 받을 대상(식별자가 있고 role 없는 폴더)이고,
   * 서버가 봉투를 저장한 뒤 {@link #UNFETCHED_REPLY_WAIT} 안이다. 수신 시각(received_at)이 아니라 저장 시각(created_at)으로
   * 재어, 봉투가 늦게 동기화된 답장이 처음부터 대기 밖이 되지 않게 한다. 적재된 답장에는 거짓이다.
   */
  private static Condition bodyPending(EmailMessage m, OffsetDateTime now) {
    return m.FETCHED_AT
        .isNull()
        .and(m.IMAP_UID.isNotNull().or(m.PROVIDER_MESSAGE_ID.isNotNull()))
        .and(EMAIL_FOLDER.ROLE.isNull())
        .and(m.CREATED_AT.gt(now.minus(UNFETCHED_REPLY_WAIT)));
  }

  /** {@link #bodyPending} 을 행마다 읽는 body_pending 열 — 조회 결과의 본문 상태({@link #bodyStateOf}) 계산용. */
  private static Field<Boolean> bodyPendingField(EmailMessage m, OffsetDateTime now) {
    return DSL.field(bodyPending(m, now)).as("body_pending");
  }

  /** 적재 시각(fetched_at)과 body_pending 열로 본문 상태를 가른다 — 적재됨 READY, 기다릴 대상 PENDING, 그 밖은 MISSING. */
  private static BodyState bodyStateOf(OffsetDateTime fetchedAt, Boolean pending) {
    if (fetchedAt != null) {
      return BodyState.READY;
    }
    return Boolean.TRUE.equals(pending) ? BodyState.PENDING : BodyState.MISSING;
  }

  /**
   * 전달 제목 머리말 — 맨 앞(앞 공백 무시)이 Fwd:·FW:·Fw:·전달:(대소문자 무시, 콜론 앞 공백·전각 콜론 허용)이면 전달이다. 다른 언어의 흔한 전달
   * 머리말(WG 독일어·TR 프랑스어·RV 스페인어·转发·轉寄 중국어·転送 일본어)도 같은 규칙으로 본다 — 「AW:」(독일어 답장)·「RE:」는 답장이라 넣지 않는다. 맨
   * 앞 머리말만 본다 — 「Fwd: Re: …」는 전달, 「Re: Fwd: …」는 전달된 메일에 단 답장이라 회신이다.
   */
  static final String FORWARD_SUBJECT_REGEX = "^\\s*(fwd?|전달|wg|tr|rv|转发|轉寄|転送)\\s*[:：]";

  /**
   * 제목이 전달 머리말로 시작하는가(WP-2395 리뷰 후속) — 같은 스레드로 내가 보낸 전달(동료에게 넘기기)을 「내 회신」으로 보지 않으려 쓴다. 제목이 없으면 거짓.
   * In-Reply-To 로는 가르지 않는다 — Graph 동기화 메일은 In-Reply-To 를 싣지 않아(GraphMessageMapper) 그걸 조건으로 삼으면 진짜
   * 회신까지 빠진다.
   */
  private static Condition isForwardSubject(Field<String> subject) {
    return DSL.condition("coalesce({0}, '') ~* {1}", subject, DSL.inline(FORWARD_SUBJECT_REGEX));
  }

  /** 커서(마지막으로 본 메일 id)의 비교값 — 아직 없으면 0 으로 처음부터 본다. */
  private static long cursorOf(Long cursor) {
    return cursor == null ? 0L : cursor;
  }

  /**
   * 판정 대상 답장 조회의 공통 뼈대. 같은 계정 INBOX 의 메일 중 원본이 아니고, 원본보다 뒤에 받았고, 발신 주소(소문자)가 내 주소가 아니며, 원본과 같은
   * 스레드이거나 In-Reply-To·References 가 원본 Message-ID 를 가리키는 것. 본문 적재 여부는 묻지 않는다(WP-2441 — 호출자가 {@link
   * BodyState} 로 가른다). 이미 판정한 답장은 빼려고 커서(reply_checked_message_id)보다 뒤 메일만 본다.
   *
   * @param extra 기본 열 뒤에 더 고를 열(본문 상태 계산용)
   */
  private SelectConditionStep<? extends Record> replySelect(
      WatchCandidate c, Set<String> myAddresses, EmailMessage m, SelectFieldOrAsterisk... extra) {
    EmailMessage orig = EMAIL_MESSAGE.as("orig");
    List<SelectFieldOrAsterisk> cols =
        new ArrayList<>(
            List.of(m.ID, m.FROM_NAME, m.FROM_ADDRESS, EMAIL_CONTENT.SUBJECT, m.RECEIVED_AT));
    cols.addAll(List.of(extra));
    return dsl.select(cols)
        .from(m)
        .join(orig)
        .on(orig.ID.eq(c.sourceMessageId()))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(m.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(m.CONTENT_ID))
        .where(m.ACCOUNT_ID.eq(c.accountId()))
        .and(EMAIL_FOLDER.NAME.eq("INBOX"))
        .and(m.ID.ne(orig.ID))
        .and(m.RECEIVED_AT.gt(orig.RECEIVED_AT))
        .and(
            DSL.lower(DSL.coalesce(m.FROM_ADDRESS, DSL.inline("")))
                .notIn(myAddresses.stream().map(a -> a.toLowerCase(Locale.ROOT)).toList()))
        .and(m.THREAD_ID.eq(orig.THREAD_ID).or(byHeader(orig, m)))
        .and(m.ID.gt(DSL.coalesce(DSL.val(c.replyCheckedMessageId()), DSL.val(0L))));
  }

  /**
   * 메일 m 이 원본 orig 에 머리글로 답한 것인가(WP-2395 에서 공통 도우미로 뺌 — 답장 조회와 스레드 다음 메일 조회가 함께 쓴다). 원본 Message-ID
   * 는 꺾쇠 유무가 저장처마다 달라 꺾쇠·공백을 벗겨서 비교한다. 빈 Message-ID('' · '<>')는 아무 메일이나 가리키게 되므로 쓰지 않는다.
   * In-Reply-To 는 꺾쇠를 벗겨 정확히 같아야 하고, References 는 공백·쉼표·꺾쇠로 나눈 토큰 중 하나가 정확히 같아야 한다(부분 문자열 일치로 다른 id
   * 안에 든 짧은 id 를 잘못 잡지 않게). Message-ID 에는 공백·꺾쇠가 들어가지 않는다(RFC 5322).
   */
  private static Condition byHeader(EmailMessage orig, EmailMessage m) {
    Field<String> bare = DSL.field("btrim({0}, '<> ')", String.class, orig.MESSAGE_ID);
    return orig.MESSAGE_ID
        .isNotNull()
        .and(bare.ne(DSL.inline("")))
        .and(
            DSL.field("btrim({0}, '<> ')", String.class, m.IN_REPLY_TO)
                .eq(bare)
                .or(
                    DSL.condition(
                        "exists (select 1 from regexp_split_to_table({0}, '[\\s,<>]+') as"
                            + " ref_tok(t) where ref_tok.t = {1})",
                        m.MAIL_REFERENCES, bare)));
  }

  /** 판정만 하고 끝난(또는 포기한) 답장 — 같은 메일을 다시 판정하지 않게 커서만 옮기고, 다음 답장의 실패 횟수를 0 에서 다시 센다. */
  public void markReplyChecked(long id, long messageId) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID, messageId)
        .set(MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES, 0)
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /**
   * 중간 답(INTERIM) — 커서를 옮기고, 지연 기준(wait_since)을 답장 시각으로 당긴다. 지연 기준은 앞으로만 간다 — 지금 기준보다 오래된 답장(늦게 적재된
   * 메일 등)이면 기준·제목·지연 표시를 그대로 두고 커서만 옮긴다(더 새 중간 답의 다음 행동을 옛 답이 덮어쓰지 않게). 새 답이면 지연 표시를 지우고, 새 다음 행동이
   * 있으면 제목을 바꾼다(200자 — 서로게이트 쌍을 가르지 않게 자른다). 새 중간 답은 다시 기다리는 일이라 「답 받음」 표시(answered_at)도 지운다.
   */
  public void markInterim(
      long id, long messageId, String nextActionOrNull, OffsetDateTime waitSince) {
    // 이 답장이 지금 기준과 같거나 더 새 것인가 — 기준이 없으면 언제나 참
    Condition newer =
        MAIL_TODO_SUGGESTION.WAIT_SINCE.isNull().or(MAIL_TODO_SUGGESTION.WAIT_SINCE.le(waitSince));
    var u =
        dsl.update(MAIL_TODO_SUGGESTION)
            .set(MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID, messageId)
            .set(MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES, 0)
            .set(
                MAIL_TODO_SUGGESTION.ANSWERED_AT,
                DSL.when(newer, DSL.castNull(OffsetDateTime.class))
                    .otherwise(MAIL_TODO_SUGGESTION.ANSWERED_AT))
            .set(MAIL_TODO_SUGGESTION.WAIT_SINCE, waitSinceForward(waitSince))
            .set(
                MAIL_TODO_SUGGESTION.DELAYED_AT,
                DSL.when(newer, DSL.castNull(OffsetDateTime.class))
                    .otherwise(MAIL_TODO_SUGGESTION.DELAYED_AT))
            .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime());
    if (nextActionOrNull != null && !nextActionOrNull.isBlank()) {
      String t = Texts.headUtf16(nextActionOrNull.trim(), TITLE_MAX);
      u =
          u.set(
              MAIL_TODO_SUGGESTION.TITLE,
              DSL.when(newer, DSL.val(t)).otherwise(MAIL_TODO_SUGGESTION.TITLE));
    }
    u.where(MAIL_TODO_SUGGESTION.ID.eq(id)).execute();
  }

  /**
   * 답장은 ANSWERED 로 판정됐지만 이슈를 닫지 못한 경우(사람이 먼저 닫았거나 완료 상태 없음·경합) — 이슈·제목은 건드리지 않고 커서를 옮기며, 「답 받음」
   * 표시(answered_at = 답장 시각)를 찍고 지연 표시를 지운다. 지연 기준만 옮기면 3영업일 뒤 답을 받은 일에 「회신 대기 지연」 알림이 가므로(WP-2394
   * 리뷰 후속), 지연 판정은 이 표시가 있으면 건너뛴다. 지연 기준(wait_since)도 답장 시각으로 앞당겨 — 앞으로만 간다 — 이 답보다 먼저 받은 중간 답이 늦게
   * 판정돼도 {@link #markInterim} 이 「더 새 답」으로 보지 않아 표시를 지우지 않게 한다. 이미 표시가 있으면 처음 시각을 둔다.
   */
  public void markAnsweredNotClosed(long id, long messageId, OffsetDateTime receivedAt) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID, messageId)
        .set(MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES, 0)
        .set(
            MAIL_TODO_SUGGESTION.ANSWERED_AT,
            DSL.coalesce(MAIL_TODO_SUGGESTION.ANSWERED_AT, DSL.val(receivedAt)))
        .set(MAIL_TODO_SUGGESTION.WAIT_SINCE, waitSinceForward(receivedAt))
        .setNull(MAIL_TODO_SUGGESTION.DELAYED_AT)
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /** 지연 기준을 at 으로 앞당기는 값 — 앞으로만 간다(지금 기준이 더 새 것이면 그대로, 기준이 없으면 at). */
  private static Field<OffsetDateTime> waitSinceForward(OffsetDateTime at) {
    return DSL.greatest(
        DSL.coalesce(
            MAIL_TODO_SUGGESTION.WAIT_SINCE,
            DSL.field("'-infinity'::timestamptz", OffsetDateTime.class)),
        DSL.val(at));
  }

  /**
   * 커서 바로 뒤 답장의 판정 실패를 한 번 센다(호출 예외·판정 준비 안 됨). 커서가 옮겨지면 0 으로 되돌아간다. 상한을 넘었는지는 호출자가 정한다.
   *
   * @return 센 뒤의 실패 횟수(행이 없으면 0)
   */
  public int incrementReplyCheckFailures(long id) {
    return dsl.update(MAIL_TODO_SUGGESTION)
        .set(
            MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES,
            MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES.plus(1))
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .returningResult(MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES)
        .fetchOptional(MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES)
        .orElse(0);
  }

  /** 자동 완료 기록 — 근거 답장·인용·닫기 전후 상태를 남기고 커서도 그 답장으로 옮긴다. */
  public void markAutoCompleted(
      long id,
      long messageId,
      String excerpt,
      OffsetDateTime at,
      long prevStatusId,
      long doneStatusId) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID, messageId)
        .set(MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES, 0)
        .setNull(MAIL_TODO_SUGGESTION.ANSWERED_AT) // 닫았으니 「답 받음」 표시는 자동 완료 기록이 대신한다(되돌리면 다시 기다린다)
        .set(MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT, at)
        .set(MAIL_TODO_SUGGESTION.AUTO_COMPLETE_MESSAGE_ID, messageId)
        .set(MAIL_TODO_SUGGESTION.AUTO_COMPLETE_EXCERPT, excerpt)
        .set(MAIL_TODO_SUGGESTION.AUTO_CLOSE_PREV_STATUS_ID, prevStatusId)
        .set(MAIL_TODO_SUGGESTION.AUTO_CLOSE_DONE_STATUS_ID, doneStatusId)
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /** 지연 표시 — delayed_at 이 비어 있을 때만 찍는다(알림은 한 번). 바꿨으면 true. */
  public boolean markDelayed(long id, OffsetDateTime at) {
    return dsl.update(MAIL_TODO_SUGGESTION)
            .set(MAIL_TODO_SUGGESTION.DELAYED_AT, at)
            .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
            .where(MAIL_TODO_SUGGESTION.ID.eq(id))
            .and(MAIL_TODO_SUGGESTION.DELAYED_AT.isNull())
            .execute()
        > 0;
  }

  /**
   * 「완료된 듯」 기록 — 종류·근거 메일·인용·표시 시각(DB 시계 — issue_history.created_at 과 같은 시계로 낡음을 비교하려는 것)을 남기고 그 메일
   * 쪽 커서도 그 메일로 옮긴다(같은 메일을 다시 판정하지 않게). 내 회신(mine)이면 내 회신 커서만, 남의 메일이면 남의 메일 커서와 실패 횟수 0 만 옮긴다(커서가
   * 둘인 이유는 {@link #findNextThreadMessage}). 아직 표시가 없고 담은(ACCEPTED) 제안에만 쓴다 — 판정 중 사람이 표시를 다루거나 상태가
   * 바뀌어도 덮어쓰지 않는 방어 조건이다.
   *
   * @param mine 근거 메일이 내 회신인지 — 어느 커서를 옮길지 가른다
   */
  public void markLikelyDone(long id, String kind, long messageId, String excerpt, boolean mine) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.LIKELY_DONE_KIND, kind)
        .set(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT, DSL.currentOffsetDateTime())
        .set(MAIL_TODO_SUGGESTION.LIKELY_DONE_MESSAGE_ID, messageId)
        .set(MAIL_TODO_SUGGESTION.LIKELY_DONE_EXCERPT, excerpt)
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        // 옮길 커서는 근거 메일 쪽 하나뿐이다
        .set(
            mine
                ? MAIL_TODO_SUGGESTION.MINE_CHECKED_MESSAGE_ID
                : MAIL_TODO_SUGGESTION.REPLY_CHECKED_MESSAGE_ID,
            messageId)
        // 실패 횟수 0 초기화는 남의 메일일 때만 — 내 회신이면 현재 값 그대로(자기 자신 대입)
        .set(
            MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES,
            mine ? MAIL_TODO_SUGGESTION.REPLY_CHECK_FAILURES : DSL.inline(0))
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .and(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT.isNull())
        .and(MAIL_TODO_SUGGESTION.STATUS.eq("ACCEPTED"))
        .execute();
  }

  /** 「완료된 듯」 표시 지우기(사람이 아니라고 함) — likely_* 넷을 비운다. 커서는 유지해 같은 메일로 다시 표시하지 않는다. */
  public void clearLikelyDone(long id) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .setNull(MAIL_TODO_SUGGESTION.LIKELY_DONE_KIND)
        .setNull(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT)
        .setNull(MAIL_TODO_SUGGESTION.LIKELY_DONE_MESSAGE_ID)
        .setNull(MAIL_TODO_SUGGESTION.LIKELY_DONE_EXCERPT)
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /**
   * 이슈가 열림(TODO·IN_PROGRESS)이 아니거나 지워졌거나 표시 뒤 상태가 바뀐(낡은) 「완료된 듯」 표시를 일괄로 비운다(WP-2395) — 다른 곳에서 이슈를
   * 닫아도 표시가 남아, 나중에 다시 열면 옛 카드가 되살아나고 감시(listTaskCandidates 는 likely_done_at NULL 만 본다)도 그 제안을 다시
   * 보지 않는 것을 막는다. 현재 테넌트(RLS)의 MY_TASK·ACCEPTED 행만 대상이며, 커서는 그대로 둬 같은 메일로 다시 표시하지 않는다.
   *
   * @return 비운 행 수
   */
  public int clearStaleLikelyDone() {
    return dsl.update(MAIL_TODO_SUGGESTION)
        .setNull(MAIL_TODO_SUGGESTION.LIKELY_DONE_KIND)
        .setNull(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT)
        .setNull(MAIL_TODO_SUGGESTION.LIKELY_DONE_MESSAGE_ID)
        .setNull(MAIL_TODO_SUGGESTION.LIKELY_DONE_EXCERPT)
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.KIND.eq("MY_TASK"))
        .and(MAIL_TODO_SUGGESTION.STATUS.eq("ACCEPTED"))
        .and(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT.isNotNull())
        .and(
            DSL.notExists(
                DSL.selectOne()
                    .from(ISSUE)
                    .where(ISSUE.ID.eq(MAIL_TODO_SUGGESTION.ISSUE_ID))
                    .and(ISSUE.DELETED_AT.isNull())
                    .and(ISSUE.STATUS.in("TODO", "IN_PROGRESS"))
                    // 표시 뒤 상태가 바뀐 이력이 없어야 살아 있는 표시 — 있으면 낡은 표시라 비운다
                    .and(likelyDoneFresh())))
        .execute();
  }

  /** 「완료된 듯」 표시된 내 제안 한 건을 잠그고 읽는다(확정·해제 동시 호출 방지). 남의 것·표시 없음·이슈 없음은 empty. */
  public Optional<LikelyDone> lockLikelyDone(long userId, long id) {
    return dsl.select(
            MAIL_TODO_SUGGESTION.ID,
            ISSUE.ID,
            ISSUE.PROJECT_ID,
            ISSUE.STATUS,
            MAIL_TODO_SUGGESTION.LIKELY_DONE_KIND)
        .from(MAIL_TODO_SUGGESTION)
        .join(ISSUE)
        .on(ISSUE.ID.eq(MAIL_TODO_SUGGESTION.ISSUE_ID).and(ISSUE.DELETED_AT.isNull()))
        .where(MAIL_TODO_SUGGESTION.USER_ID.eq(userId).and(MAIL_TODO_SUGGESTION.ID.eq(id)))
        .and(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT.isNotNull())
        // 열린 이슈에서 표시 뒤 상태가 바뀌었으면 낡은 표시 — 확정·해제 대상이 아니다(404). 닫힌 이슈는 그대로 읽어 200 {closed:false} 로 표시만
        // 비운다
        .and(ISSUE.STATUS.notIn("TODO", "IN_PROGRESS").or(likelyDoneFresh()))
        .forUpdate()
        .of(MAIL_TODO_SUGGESTION)
        .fetchOptional(
            r ->
                new LikelyDone(
                    r.get(MAIL_TODO_SUGGESTION.ID),
                    r.get(ISSUE.ID),
                    r.get(ISSUE.PROJECT_ID),
                    "TODO".equals(r.get(ISSUE.STATUS)) || "IN_PROGRESS".equals(r.get(ISSUE.STATUS)),
                    r.get(MAIL_TODO_SUGGESTION.LIKELY_DONE_KIND)));
  }

  /** 자동 완료된 내 제안 한 건을 잠그고 읽는다(되돌리기 동시 호출 방지). 남의 것·자동 완료 아님·이슈 없음은 empty. */
  public Optional<AutoCompleted> lockAutoCompleted(long userId, long id) {
    return dsl.select(
            MAIL_TODO_SUGGESTION.ID,
            ISSUE.ID,
            ISSUE.PROJECT_ID,
            MAIL_TODO_SUGGESTION.AUTO_CLOSE_PREV_STATUS_ID,
            MAIL_TODO_SUGGESTION.AUTO_CLOSE_DONE_STATUS_ID,
            MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT)
        .from(MAIL_TODO_SUGGESTION)
        .join(ISSUE)
        .on(ISSUE.ID.eq(MAIL_TODO_SUGGESTION.ISSUE_ID).and(ISSUE.DELETED_AT.isNull()))
        .where(MAIL_TODO_SUGGESTION.USER_ID.eq(userId).and(MAIL_TODO_SUGGESTION.ID.eq(id)))
        .and(MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT.isNotNull())
        .and(MAIL_TODO_SUGGESTION.AUTO_CLOSE_PREV_STATUS_ID.isNotNull())
        .and(MAIL_TODO_SUGGESTION.AUTO_CLOSE_DONE_STATUS_ID.isNotNull())
        .forUpdate()
        .of(MAIL_TODO_SUGGESTION)
        .fetchOptional(
            r ->
                new AutoCompleted(
                    r.get(MAIL_TODO_SUGGESTION.ID),
                    r.get(ISSUE.ID),
                    r.get(ISSUE.PROJECT_ID),
                    r.get(MAIL_TODO_SUGGESTION.AUTO_CLOSE_PREV_STATUS_ID),
                    r.get(MAIL_TODO_SUGGESTION.AUTO_CLOSE_DONE_STATUS_ID),
                    r.get(MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT)));
  }

  /** 자동 완료 취소 — 완료 기록을 비우고 지연 기준을 지금으로 되돌린다. 커서는 유지해 같은 답장으로 다시 닫지 않는다. */
  public void clearAutoCompleted(long id) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .setNull(MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT)
        .setNull(MAIL_TODO_SUGGESTION.AUTO_COMPLETE_MESSAGE_ID)
        .setNull(MAIL_TODO_SUGGESTION.AUTO_COMPLETE_EXCERPT)
        .setNull(MAIL_TODO_SUGGESTION.AUTO_CLOSE_PREV_STATUS_ID)
        .setNull(MAIL_TODO_SUGGESTION.AUTO_CLOSE_DONE_STATUS_ID)
        .set(MAIL_TODO_SUGGESTION.WAIT_SINCE, DSL.currentOffsetDateTime())
        .setNull(MAIL_TODO_SUGGESTION.DELAYED_AT)
        .setNull(MAIL_TODO_SUGGESTION.ANSWERED_AT) // 다시 기다리는 일이다 — 지연 판정이 다시 돈다
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /** 「담은 할 일」 탭에 보이는 건수 — 탭 숫자. 목록과 같은 조건({@link #ACCEPTED_LISTED})이다. */
  public int countAccepted(long userId) {
    return countWhere(userId, ACCEPTED_TAB);
  }

  /**
   * 제안 중 조건을 만족하는 건수 — 이슈 상태가 필요한 조건이 있어 이슈를 left join 한다(삭제된 이슈는 조인되지 않음). 상태 조건은 호출부가 cond 에 싣는다.
   */
  private int countWhere(long userId, Condition cond) {
    return dsl.selectCount()
        .from(MAIL_TODO_SUGGESTION)
        .leftJoin(ISSUE)
        .on(ISSUE.ID.eq(MAIL_TODO_SUGGESTION.ISSUE_ID).and(ISSUE.DELETED_AT.isNull()))
        .where(MAIL_TODO_SUGGESTION.USER_ID.eq(userId))
        .and(cond)
        .fetchOne(0, int.class);
  }

  /**
   * 「완료」 탭 건수 — 답장으로 자동 완료된·완료된 듯 담은 제안 + 직접 완료(COMPLETED, 이슈가 다시 열린 것 제외, WP-2973). 목록과 같은 조건이다.
   */
  public int countDone(long userId) {
    return countWhere(userId, DONE_TAB);
  }

  /** 대기 중(SUGGESTED) 제안 건수 — 배지 표시용. */
  public int countSuggested(long userId) {
    return dsl.fetchCount(
        MAIL_TODO_SUGGESTION,
        MAIL_TODO_SUGGESTION.USER_ID.eq(userId).and(MAIL_TODO_SUGGESTION.STATUS.eq("SUGGESTED")));
  }

  /**
   * 내 제안 한 건을 잠그고 읽는다(동시 담기 두 번을 막는다). 목록과 같은 조회에 FOR UPDATE OF 제안 테이블을 붙여 조인된 메일·계정·이슈 행은 잠그지 않는다.
   * 남의 것·없는 id 는 empty.
   */
  public Optional<SuggestionRow> lockOwned(long userId, long id) {
    return baseSelect(false)
        .where(MAIL_TODO_SUGGESTION.USER_ID.eq(userId).and(MAIL_TODO_SUGGESTION.ID.eq(id)))
        .forUpdate()
        .of(MAIL_TODO_SUGGESTION)
        .fetchOptional(MailTodoSuggestionRepository::toRow);
  }

  /** 이슈로 담음 처리 — 상태·담은 이슈·결정 시각을 기록한다. */
  public void markAccepted(long id, long issueId) {
    markDecided(id, "ACCEPTED", issueId);
  }

  /**
   * 직접 완료 처리(WP-2973) — 「이미 완료」(issueId null)·「완료로 담기」(만든 이슈 id). 상태를 COMPLETED 로, 결정 시각을 now 로
   * 기록한다. 「할 일 아님」(DISMISSED)과 달리 끝낸 일로 집계된다.
   */
  public void markCompleted(long id, Long issueId) {
    markDecided(id, "COMPLETED", issueId);
  }

  /** 제안의 결정(담음·완료)을 기록한다 — 상태·담은 이슈(없으면 null)·결정 시각을 한 번에 쓴다. */
  private void markDecided(long id, String status, Long issueId) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.STATUS, status)
        .set(MAIL_TODO_SUGGESTION.ISSUE_ID, issueId)
        .set(MAIL_TODO_SUGGESTION.DECIDED_AT, DSL.currentOffsetDateTime())
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /** 직접 완료를 제안으로 되돌린다(이슈 없는 「이미 완료」) — 결정 시각·이슈 연결을 비워 처음 상태로 돌린다. */
  public void reopenToSuggested(long id) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.STATUS, "SUGGESTED")
        .setNull(MAIL_TODO_SUGGESTION.ISSUE_ID)
        .setNull(MAIL_TODO_SUGGESTION.DECIDED_AT)
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /**
   * 직접 완료를 담음으로 되돌린다(이슈 있는 「완료로 담기」) — 이슈 연결·결정 시각은 두고 상태를 바꾸며, 되돌린 시각(reopened_at)을 남겨 이슈가 닫혀 있어도
   * 담은 할 일 탭에 보이게 한다(이슈 상태는 건드리지 않는다). 되돌린 시각은 {@link #reopenedUnchanged} 가 비교하는 상태 변경 이력과 같은 DB
   * 시계로 남기되, 앱 시계로 찍힌 「완료로 담기」 닫기 이력보다 이르지 않게 그 이슈의 마지막 상태 이력 시각과 GREATEST 를 취한다(WP-2973 리뷰 후속).
   */
  public void reopenToAccepted(long id) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.STATUS, "ACCEPTED")
        .set(
            MAIL_TODO_SUGGESTION.REOPENED_AT,
            DSL.greatest(
                DSL.currentOffsetDateTime(),
                DSL.field(
                    DSL.select(DSL.max(ISSUE_HISTORY.CREATED_AT))
                        .from(ISSUE_HISTORY)
                        .where(ISSUE_HISTORY.ISSUE_ID.eq(MAIL_TODO_SUGGESTION.ISSUE_ID))
                        .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED")))))
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /** 「할 일 아님」 처리 — 상태·결정 시각을 기록한다. */
  public void markDismissed(long id) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.STATUS, "DISMISSED")
        .set(MAIL_TODO_SUGGESTION.DECIDED_AT, DSL.currentOffsetDateTime())
        .set(MAIL_TODO_SUGGESTION.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .execute();
  }

  /**
   * 제안 + 메일(제목은 공유 content 에서)·계정·이슈(삭제 안 된 것만) 조인.
   *
   * @param doneList true 면 완료 목록 전용 값을 계산한다 — 되돌리기 가능 여부(상관 서브쿼리)와 「완료된 듯」 근거 메일의 계정(조인). false 면
   *     서브쿼리·조인을 피하고 되돌리기는 항상 false·근거 메일 계정은 null 자리표시다.
   */
  private SelectOnConditionStep<? extends Record> baseSelect(boolean doneList) {
    return dsl.select(
            MAIL_TODO_SUGGESTION.ID,
            MAIL_TODO_SUGGESTION.KIND,
            MAIL_TODO_SUGGESTION.STATUS,
            MAIL_TODO_SUGGESTION.TITLE,
            MAIL_TODO_SUGGESTION.DUE_DATE,
            MAIL_TODO_SUGGESTION.EVIDENCE,
            MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_CONTENT.SUBJECT,
            EMAIL_MESSAGE.FROM_NAME,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.RECEIVED_AT,
            PROJECT.KEY,
            ISSUE.NUMBER,
            MAIL_TODO_SUGGESTION.ISSUE_ID,
            MAIL_TODO_SUGGESTION.CREATED_AT,
            MAIL_TODO_SUGGESTION.DELAYED_AT,
            ISSUE.STATUS,
            MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT,
            MAIL_TODO_SUGGESTION.AUTO_COMPLETE_MESSAGE_ID,
            AUTO_COMPLETE_MSG.ACCOUNT_ID,
            MAIL_TODO_SUGGESTION.AUTO_COMPLETE_EXCERPT,
            doneList ? UNDOABLE : NOT_UNDOABLE,
            doneList ? LIKELY_FRESH : NOT_LIKELY_FRESH,
            MAIL_TODO_SUGGESTION.LIKELY_DONE_KIND,
            MAIL_TODO_SUGGESTION.LIKELY_DONE_AT,
            MAIL_TODO_SUGGESTION.LIKELY_DONE_MESSAGE_ID,
            LIKELY_DONE_MSG.ACCOUNT_ID,
            MAIL_TODO_SUGGESTION.LIKELY_DONE_EXCERPT,
            MAIL_TODO_SUGGESTION.DECIDED_AT)
        .from(MAIL_TODO_SUGGESTION)
        .join(EMAIL_MESSAGE)
        .on(EMAIL_MESSAGE.ID.eq(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID))
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .leftJoin(ISSUE)
        .on(ISSUE.ID.eq(MAIL_TODO_SUGGESTION.ISSUE_ID).and(ISSUE.DELETED_AT.isNull()))
        .leftJoin(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .leftJoin(AUTO_COMPLETE_MSG)
        .on(AUTO_COMPLETE_MSG.ID.eq(MAIL_TODO_SUGGESTION.AUTO_COMPLETE_MESSAGE_ID))
        .leftJoin(LIKELY_DONE_MSG)
        .on(
            doneList
                ? LIKELY_DONE_MSG.ID.eq(MAIL_TODO_SUGGESTION.LIKELY_DONE_MESSAGE_ID)
                : DSL.falseCondition());
  }

  /** 조인 결과 한 행 → SuggestionRow. 이슈가 없거나 지워졌으면 issueKey 는 null. */
  private static SuggestionRow toRow(Record r) {
    Integer number = r.get(ISSUE.NUMBER);
    String issueKey = number == null ? null : r.get(PROJECT.KEY) + "-" + number;
    String issueStatus = r.get(ISSUE.STATUS);
    boolean issueOpen = "TODO".equals(issueStatus) || "IN_PROGRESS".equals(issueStatus);
    boolean likelyOpen =
        issueOpen
            && r.get(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT) != null
            && Boolean.TRUE.equals(r.get(LIKELY_FRESH)); // 표시 뒤 상태가 바뀌었으면 낡은 표시
    // 「완료된 듯」 값은 이슈가 열려 있는 동안만 내보낸다 — 닫힌 뒤 어느 목록(lockOwned 등)에서도 표시가 남지 않게 비운다
    String ldKind = null;
    OffsetDateTime ldAt = null;
    Long ldMessageId = null;
    Long ldAccountId = null;
    String ldExcerpt = null;
    if (likelyOpen) {
      ldKind = r.get(MAIL_TODO_SUGGESTION.LIKELY_DONE_KIND);
      ldAt = r.get(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT);
      ldMessageId = r.get(MAIL_TODO_SUGGESTION.LIKELY_DONE_MESSAGE_ID);
      ldAccountId = r.get(LIKELY_DONE_MSG.ACCOUNT_ID);
      ldExcerpt = r.get(MAIL_TODO_SUGGESTION.LIKELY_DONE_EXCERPT);
    }
    return new SuggestionRow(
        r.get(MAIL_TODO_SUGGESTION.ID),
        r.get(MAIL_TODO_SUGGESTION.KIND),
        r.get(MAIL_TODO_SUGGESTION.STATUS),
        r.get(MAIL_TODO_SUGGESTION.TITLE),
        r.get(MAIL_TODO_SUGGESTION.DUE_DATE),
        r.get(MAIL_TODO_SUGGESTION.EVIDENCE),
        r.get(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID),
        r.get(EMAIL_MESSAGE.ACCOUNT_ID),
        r.get(EMAIL_CONTENT.SUBJECT),
        r.get(EMAIL_MESSAGE.FROM_NAME),
        r.get(EMAIL_MESSAGE.FROM_ADDRESS),
        r.get(EMAIL_MESSAGE.RECEIVED_AT),
        issueKey,
        r.get(MAIL_TODO_SUGGESTION.ISSUE_ID),
        r.get(MAIL_TODO_SUGGESTION.CREATED_AT),
        // 지연은 이슈가 열려 있는 동안만 보인다 — 사람이 직접 닫은 일에 지연 표시가 남지 않게 닫힌 이슈는 비운다
        issueOpen ? r.get(MAIL_TODO_SUGGESTION.DELAYED_AT) : null,
        r.get(MAIL_TODO_SUGGESTION.AUTO_COMPLETED_AT),
        r.get(MAIL_TODO_SUGGESTION.AUTO_COMPLETE_MESSAGE_ID),
        r.get(AUTO_COMPLETE_MSG.ACCOUNT_ID),
        r.get(MAIL_TODO_SUGGESTION.AUTO_COMPLETE_EXCERPT),
        Boolean.TRUE.equals(r.get(UNDOABLE)),
        ldKind,
        ldAt,
        ldMessageId,
        ldAccountId,
        ldExcerpt,
        r.get(MAIL_TODO_SUGGESTION.DECIDED_AT));
  }
}
