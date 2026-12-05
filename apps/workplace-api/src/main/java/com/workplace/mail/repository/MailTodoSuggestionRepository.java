package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static com.workplace.jooq.Tables.PROJECT;

import com.workplace.mail.dto.MailTodoExtracted;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Record;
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

  private final DSLContext dsl;

  /** 목록·단건 조회 결과 — 메일 정보와 담은 이슈 키를 함께 싣는다. */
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
      OffsetDateTime createdAt) {}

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

  /** 내 제안 목록(상태별). 마감 있는 것 마감 오름차순 먼저, 그다음 최근 생성순. */
  public List<SuggestionRow> list(long userId, String status) {
    return baseSelect()
        .where(MAIL_TODO_SUGGESTION.USER_ID.eq(userId))
        .and(MAIL_TODO_SUGGESTION.STATUS.eq(status))
        .orderBy(
            MAIL_TODO_SUGGESTION.DUE_DATE.asc().nullsLast(), MAIL_TODO_SUGGESTION.CREATED_AT.desc())
        .fetch(MailTodoSuggestionRepository::toRow);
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
    return baseSelect()
        .where(MAIL_TODO_SUGGESTION.USER_ID.eq(userId).and(MAIL_TODO_SUGGESTION.ID.eq(id)))
        .forUpdate()
        .of(MAIL_TODO_SUGGESTION)
        .fetchOptional(MailTodoSuggestionRepository::toRow);
  }

  /** 이슈로 담음 처리 — 상태·담은 이슈·결정 시각을 기록한다. */
  public void markAccepted(long id, long issueId) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.STATUS, "ACCEPTED")
        .set(MAIL_TODO_SUGGESTION.ISSUE_ID, issueId)
        .set(MAIL_TODO_SUGGESTION.DECIDED_AT, DSL.currentOffsetDateTime())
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

  /** 제안 + 메일(제목은 공유 content 에서)·계정·이슈(삭제 안 된 것만) 조인. */
  private SelectOnConditionStep<? extends Record> baseSelect() {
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
            MAIL_TODO_SUGGESTION.CREATED_AT)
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
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID));
  }

  /** 조인 결과 한 행 → SuggestionRow. 이슈가 없거나 지워졌으면 issueKey 는 null. */
  private static SuggestionRow toRow(Record r) {
    Integer number = r.get(ISSUE.NUMBER);
    String issueKey = number == null ? null : r.get(PROJECT.KEY) + "-" + number;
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
        r.get(MAIL_TODO_SUGGESTION.CREATED_AT));
  }
}
