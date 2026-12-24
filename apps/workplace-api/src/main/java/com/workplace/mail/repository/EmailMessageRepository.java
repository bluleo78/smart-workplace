package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.MAIL_TODO_BACKFILL_USAGE;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;

import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.LikePatternUtils;
import com.workplace.jooq.tables.EmailContent;
import com.workplace.jooq.tables.EmailFolder;
import com.workplace.jooq.tables.EmailMessage;
import com.workplace.jooq.tables.records.EmailMessageRecord;
import com.workplace.mail.dto.BodyTarget;
import com.workplace.mail.dto.ContentSource;
import com.workplace.mail.dto.EmailAttachmentMeta;
import com.workplace.mail.dto.EmailMessageDetail;
import com.workplace.mail.dto.EmailMessageSummary;
import com.workplace.mail.dto.MailConversationInfo;
import com.workplace.mail.dto.MailListCursor;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.dto.OutgoingMail;
import com.workplace.mail.dto.ParsedMessage;
import com.workplace.mail.dto.ReadSyncLocator;
import com.workplace.mail.dto.ReplyContext;
import com.workplace.mail.dto.SeenSyncItem;
import com.workplace.mail.outbound.MailAiMessages;
import com.workplace.mail.service.folder.ImapFolderClassifier;
import com.workplace.mail.service.folder.MailFolderLabels;
import com.workplace.mail.util.MailAddresses;
import com.workplace.mail.util.MailAttachmentNames;
import com.workplace.mail.util.MailAttachmentSizes;
import com.workplace.mail.util.MailBodyText;
import com.workplace.mail.util.MessageIds;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Record1;
import org.jooq.Record2;
import org.jooq.Select;
import org.jooq.SelectFieldOrAsterisk;
import org.jooq.Table;
import org.jooq.UpdateSetMoreStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import org.springframework.util.StringUtils;

/**
 * email_message jOOQ 리포지토리. 목록/검색은 account 스코프, 상세는 소유 검증을 위해 email_account 와 조인한다. 첨부 메타는 message
 * 의 자식이라 상세 조립 시 함께 읽는다.
 */
@Repository
@RequiredArgsConstructor
public class EmailMessageRepository {

  private final DSLContext dsl;

  /** email_content 공유 저장소 — sync 단계에서 envelope 에 content_id 를 연결할 때 사용한다. */
  private final EmailContentRepository contentRepo;

  /**
   * 회신필요 기간 — 받은 지 이 기간 안의 메일만 회신필요로 보고, 선제 분석(③ 원본·④ 개인)도 이 안에서만 한다. 오래된 메일에 "지금 답장 필요"를 붙이는 건 의미가
   * 없고, 기간이 없으면 백필이 안 읽은 옛 메일까지 최근순으로 끝없이 내려가 LLM 을 쓴다(WP-151 후속). 기간 밖 메일은 열람 시 요약 GET 이 온디맨드로
   * 분석한다.
   */
  public static final Duration NEEDS_REPLY_WINDOW = Duration.ofDays(2);

  /** 회신필요 기간 술어 — received_at 이 기간 안. 수신 시각이 없는 행은 제외한다. */
  public static Condition withinNeedsReplyWindow() {
    return EMAIL_MESSAGE.RECEIVED_AT.ge(OffsetDateTime.now().minus(NEEDS_REPLY_WINDOW));
  }

  /** {@link #withinNeedsReplyWindow()} 의 자바 쪽 판정 — 이미 읽어 온 행(요약 DTO·분석 컨텍스트)에 같은 기준을 적용한다. */
  public static boolean isWithinNeedsReplyWindow(OffsetDateTime receivedAt) {
    return receivedAt != null
        && !receivedAt.isBefore(OffsetDateTime.now().minus(NEEDS_REPLY_WINDOW));
  }

  /**
   * 회신필요 단일 술어(WP-146) — AI 판정 true + 안 읽음 + 회신필요 기간 안. 목록 필터·사이드바·홈 카운트가 모두 이 메서드만 써서 화면마다 기준이
   * 어긋나지 않게 한다(#485 드리프트 방지). pending(NULL)·false 는 isTrue() 가 제외한다.
   */
  public static Condition needsReplyCondition() {
    return EMAIL_MESSAGE
        .AI_NEEDS_REPLY
        .isTrue()
        .and(EMAIL_MESSAGE.SEEN.isFalse())
        .and(withinNeedsReplyWindow());
  }

  /**
   * 옮기기 판정용 보낸 시각(WP-2625 3회차 /code-review 4) — 보낸 시각이 없는 기록(예전 행)은 행을 만든 시각으로 대신한다. 없다고 늘 오래된
   * 것(동기화 창 밖)으로 보면 보낸 직후 유예를 건너뛰거나 창 판정이 틀린다.
   */
  private static final Field<OffsetDateTime> SENT_OR_CREATED_AT =
      DSL.coalesce(EMAIL_MESSAGE.SENT_AT, EMAIL_MESSAGE.CREATED_AT);

  /** 업무 보기 분류 이름(WP-186). 웹 기본 보기가 이 값을 보낸다. */
  public static final String WORK_CATEGORY = "업무";

  /**
   * 유효 분류(WP-1341) — 직접 바꾼 분류(사본) &gt; 개인 비서 분류(사본) &gt; 검증된 공용 분류(원본). 목록·상세·업무 보기·분류별 보기·안 읽은
   * 수·「분류 전」·⑤ 회신필요 차단 판정이 모두 이 한 정의를 쓴다. 공용 분류는 {@link #verified} 와 같은 규칙으로 자기 사본을 검증한 뒤에만
   * 쓴다(WP-130) — 사본 두 층은 이 사용자 것이라 검증 전이어도 쓴다. EMAIL_CONTENT LEFT JOIN 을 전제한다.
   */
  public static Field<String> effectiveCategory() {
    return effectiveCategory(EMAIL_MESSAGE, EMAIL_CONTENT.AI_CATEGORY);
  }

  /**
   * {@link #effectiveCategory()} 를 주어진 별칭의 메일 테이블과 공용 분류 값에 건다(WP-2984 — 대화 묶음 바깥 걷기는 별칭 o 로 읽고 공용
   * 분류를 조인 대신 스칼라 하위 쿼리로 읽는다). 규칙은 하나라 별칭 없는 정의와 어긋나지 않는다.
   */
  private static Field<String> effectiveCategory(EmailMessage m, Field<String> contentAiCategory) {
    return DSL.coalesce(
        m.USER_CATEGORY,
        m.AI_PERSONAL_CATEGORY,
        DSL.when(m.FETCHED_AT.isNotNull(), contentAiCategory));
  }

  /** 목록·상세 select 의 유효 분류 열 이름. */
  private static final String EFFECTIVE_CATEGORY = "effective_category";

  /** 목록·상세 select 의 「내가 정한 분류」 열 이름. */
  private static final String CATEGORY_BY_ME = "category_by_me";

  /** 분석 컨텍스트 select 의 사내 발신 판정 열 이름(WP-1346). */
  private static final String SENDER_IS_MEMBER = "sender_is_member";

  /** 유효 분류 select 열(별칭 {@link #EFFECTIVE_CATEGORY}). */
  private static Field<String> effectiveCategoryField() {
    return effectiveCategory().as(EFFECTIVE_CATEGORY);
  }

  /** 사용자가 직접 바꾼 분류인지(WP-1341 — 목록 배지의 사람 아이콘·「AI 분류로 되돌리기」 근거). */
  private static Field<Boolean> categoryByMeField() {
    return DSL.field(EMAIL_MESSAGE.USER_CATEGORY.isNotNull()).as(CATEGORY_BY_ME);
  }

  /**
   * 업무 보기 술어(WP-186) — 유효 분류(WP-1341)가 업무이거나 비어 있는 메일. 본문 검증 전(공유 content 의 분류를 믿지 않음 — WP-130)이면
   * 공용 분류가 가려져 비므로 내 분류가 없는 한 업무에 남는다. "분류가 늦어지거나 AI 가 연결되지 않아도 새 메일이 기본 보기에서 사라지지 않게" 하는 단일 정의 —
   * 목록·안 읽은 수·모두 읽음이 모두 이 메서드를 쓴다.
   */
  public static Condition workViewCondition() {
    return workViewCondition(EMAIL_MESSAGE, EMAIL_CONTENT.AI_CATEGORY);
  }

  /** {@link #workViewCondition()} 를 주어진 별칭의 메일 테이블과 공용 분류 값에 건다(WP-2984 — 대화 묶음 바깥 걷기용). */
  static Condition workViewCondition(EmailMessage m, Field<String> contentAiCategory) {
    Field<String> cat = effectiveCategory(m, contentAiCategory);
    return cat.isNull().or(cat.eq(WORK_CATEGORY));
  }

  /** 분류 카테고리 전체(표시 순서). 웹 types/mailMessage.ts MAIL_CATEGORIES 와 값·순서 일치 유지. */
  public static final List<String> CATEGORIES = List.of(WORK_CATEGORY, "개인", "알림", "프로모션", "뉴스레터");

  /**
   * 분류 보기 단일 술어(WP-186) — 업무는 {@link #workViewCondition()}, 그 외는 유효 분류(WP-1341)가 그 분류인 메일. 공용 분류는
   * 검증된 사본에서만 보이므로(WP-130) 검증 전 envelope 로 공유 content 의 분류를 추론할 수 없다. 목록·안 읽은 수가 모두 이 메서드를 써서 숫자와
   * 목록이 어긋나지 않게 한다.
   */
  public static Condition categoryViewCondition(String category) {
    return WORK_CATEGORY.equals(category) ? workViewCondition() : effectiveCategory().eq(category);
  }

  /**
   * "분류 전" 배지 여부(WP-186·WP-1347·WP-1346) — 유효 분류({@link #effectiveCategory()})가 없는 메일. 시도 기록·요약 유무와
   * 무관하게 분류가 없으면 늘 true 다 — 제공자 장애·재시도 중·최종 실패 모두 사용자에겐 "아직 분류 안 됨"이고, 최종 실패 구분은 {@link
   * #categoryFailedField()} 가 맡는다. 내가 고른 분류·개인 비서 분류(사본)가 있으면 공용 분류가 비어 있거나 본문 검증 전이어도 분류된 메일이라
   * false 다 — 내가 분류한 메일에 「분류 전」이 붙지 않게(WP-1346).
   */
  static Field<Boolean> categoryPendingField() {
    return DSL.field(effectiveCategory().isNull()).as("category_pending");
  }

  /**
   * 분류 최종 실패 여부(WP-1347) — 유효 분류가 없고(내 분류·개인 비서 분류도 없음, WP-1346) 본문 검증 후 공용 분류 시도
   * 기록(ai_categorized_at)이 남은 메일. 분류 일괄이 재시도를 모두 소진한(4번째 실패) 때만 시도 기록이 남으므로, 배지 title 을 "분류하지
   * 못했습니다"로 바꾸는 데 쓴다.
   *
   * <p>V265 이전 옛 코드가 표시한 행은 시도 횟수가 없어도, 14일 넘게 지났으면 최종 실패로 함께 친다(의도된 동작).
   */
  static Field<Boolean> categoryFailedField() {
    return DSL.field(
            effectiveCategory()
                .isNull()
                .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
                .and(EMAIL_CONTENT.AI_CATEGORIZED_AT.isNotNull()))
        .as("category_failed");
  }

  /**
   * 폴더의 메일을 최대 {@code batch} 통 지운다(WP-2206). 한 문장이 폴더 전체를 지우면 스케줄러 문장 제한(30초)에 걸리므로, 묶음으로 나눠 지우고
   * 호출자가 지운 수가 0 이 될 때까지 되풀이한다({@code MailFolderMessagePurger}) — 그 사이 다른 폴더로 옮겨진 메일은 지우지 않아 지운 수가
   * {@code batch} 보다 작아도 폴더에 메일이 남아 있을 수 있다.
   *
   * <p>지운 행의 content_id 를 {@code RETURNING} 으로 받아, 마지막 참조가 사라진 content 만 정리한다(다른 메일이 참조 중이면 유지).
   * 트랜잭션은 열지 않는다 — 호출자가 묶음마다 연다.
   *
   * @return 지운 메일 수
   */
  public int deleteByFolderBatch(long accountId, long folderId, int batch) {
    // 바깥 WHERE 에도 계정·폴더 조건을 다시 둔다 — READ COMMITTED 에서 하위 질의가 고른 뒤 사용자가 그 메일을 다른 폴더(휴지통 등)로
    // 옮기고 커밋하면, Postgres 는 잠금을 기다린 뒤 바깥 조건만 다시 확인한다. id 만 보면 옮겨진 메일까지 지워 버린다.
    List<Long> rows =
        dsl.deleteFrom(EMAIL_MESSAGE)
            .where(
                EMAIL_MESSAGE.ID.in(
                    dsl.select(EMAIL_MESSAGE.ID)
                        .from(EMAIL_MESSAGE)
                        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
                        .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
                        .limit(batch)))
            .and(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
            .returning(EMAIL_MESSAGE.CONTENT_ID)
            .fetch(EMAIL_MESSAGE.CONTENT_ID);
    // content_id 가 null 인 메일은 정리 대상에서 뺀다. FK RESTRICT 라 envelope 삭제 뒤에 고아 content 를 지운다.
    List<Long> contentIds = rows.stream().filter(Objects::nonNull).distinct().toList();
    contentRepo.deleteOrphans(contentIds);
    return rows.size();
  }

  /**
   * 공유 content 의 본문 유래 값(본문·스니펫·AI 요약/분류)은 이 envelope 가 자기 사본을 적재·검증한 뒤(fetched_at)에만 노출한다(WP-130).
   * 동기화 지문은 발신자가 정할 수 있는 헤더라, 검증 전에 공유 본문을 보여 주면 위조 메일로 다른 사람 본문을 열람할 수 있다. 별칭을 원래 컬럼명으로 둬 {@code
   * r.get(EMAIL_CONTENT.X)} 조회를 그대로 쓴다.
   */
  private static <T> Field<T> verified(Field<T> contentField) {
    return DSL.when(EMAIL_MESSAGE.FETCHED_AT.isNotNull(), contentField).as(contentField.getName());
  }

  /**
   * 파싱된 메시지를 저장. (account_id, folder_id, imap_uid) 유니크 충돌 시 무시(재동기화 멱등성). 새로 삽입되면 생성 id 를, 이미 있으면
   * empty 를 반환한다.
   */
  public Optional<Long> insertIgnoreConflict(long accountId, long folderId, ParsedMessage m) {
    return insertOrRaise(accountId, folderId, m).insertedId();
  }

  /**
   * 동기화용 저장 — {@link #insertIgnoreConflict} 와 같고, 이미 있는 envelope 의 content 를 이번에 기밀로 올렸는지도
   * 돌려준다(WP-2030). 올렸으면 새 메일은 아니지만 목록이 바뀐 것이라 호출자가 상태 변화로 세어 목록 갱신 이벤트(SSE)를 보낸다.
   */
  public UpsertOutcome insertForSync(long accountId, long folderId, ParsedMessage m) {
    InsertResult r = insertOrRaise(accountId, folderId, m);
    if (r.insertedId().isPresent()) {
      return UpsertOutcome.INSERTED;
    }
    return r.raisedConfidential() ? UpsertOutcome.SEEN_CHANGED : UpsertOutcome.UNCHANGED;
  }

  /** {@link #insertOrRaise} 결과 — 새로 넣은 id(이미 있으면 empty)와 기존 envelope 의 content 를 기밀로 올렸는지. */
  private record InsertResult(Optional<Long> insertedId, boolean raisedConfidential) {}

  private InsertResult insertOrRaise(long accountId, long folderId, ParsedMessage m) {
    // 이미 있는 envelope(재동기화)면 content 를 만들지 않는다 — 지문 없는 content 는 매번 새 행이 생겨 고아가 된다(WP-130)
    var existing =
        dsl.select(EMAIL_MESSAGE.CONTENT_ID)
            .from(EMAIL_MESSAGE)
            .where(
                EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId),
                EMAIL_MESSAGE.FOLDER_ID.eq(folderId),
                EMAIL_MESSAGE.IMAP_UID.eq(m.imapUid()))
            .fetchOptional();
    if (existing.isPresent()) {
      // WP-2030: 기밀 판정이 이 동기화 이후 생겼어도(예: 이미 공유된 content) 기존 envelope 의 content 를 올린다(false→true 만)
      Long existingContentId = existing.get().value1();
      boolean raised =
          m.confidential()
              && existingContentId != null
              && contentRepo.markConfidential(existingContentId);
      return new InsertResult(Optional.empty(), raised);
    }
    // 현재 GUC 와 일치하는 테넌트 ID 로 email_content 를 공유 생성(find-or-create).
    // TenantContext.get() 은 TenantAwareTransactionManager 가 GUC 로 주입한 값과 동일하다.
    long tenantId = requireTenantId();
    long contentId = contentRepo.findOrCreate(tenantId, m, ContentSource.IMAP);
    // WP-2030: 공유 content 는 한 번 기밀이면 계속 기밀(false→true 만) — 이미 false 로 있던 공유 content 도 올린다
    boolean raisedShared = m.confidential() && contentRepo.markConfidential(contentId);
    Optional<Long> insertedId =
        dsl.insertInto(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.ACCOUNT_ID, accountId)
            .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
            .set(EMAIL_MESSAGE.IMAP_UID, m.imapUid())
            .set(EMAIL_MESSAGE.MESSAGE_ID, m.messageId())
            .set(EMAIL_MESSAGE.THREAD_ID, m.threadId())
            .set(EMAIL_MESSAGE.IN_REPLY_TO, m.inReplyTo())
            .set(EMAIL_MESSAGE.MAIL_REFERENCES, m.references())
            .set(EMAIL_MESSAGE.FROM_ADDRESS, m.fromAddress())
            .set(EMAIL_MESSAGE.FROM_NAME, m.fromName())
            .set(EMAIL_MESSAGE.TO_ADDRESSES, m.toAddresses())
            .set(EMAIL_MESSAGE.CC_ADDRESSES, m.ccAddresses())
            // subject 는 email_content.subject 에 저장(Task9: envelope 중복 제거)
            .set(EMAIL_MESSAGE.SENT_AT, toOffset(m.sentAt()))
            .set(EMAIL_MESSAGE.RECEIVED_AT, toOffset(m.receivedAt()))
            .set(EMAIL_MESSAGE.SEEN, m.seen())
            .set(EMAIL_MESSAGE.FLAGGED, m.flagged()) // WP-1741: 서버 \Flagged
            .set(EMAIL_MESSAGE.HAS_ATTACHMENT, m.hasAttachment())
            .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
            .onConflictDoNothing()
            .returning(EMAIL_MESSAGE.ID)
            .fetchOptional()
            .map(r -> r.get(EMAIL_MESSAGE.ID));
    // 동시 삽입 충돌로 넣지 못했어도 공유 content 를 올렸으면 변화로 알린다(목록 SSE — 리뷰 후속)
    return new InsertResult(insertedId, insertedId.isEmpty() && raisedShared);
  }

  /**
   * Graph upsert 결과(WP-148). 신규 삽입만 "새 메일"로 세고, 기존 행의 읽음 갱신은 따로 센다 — 읽음 갱신을 새 메일로 오인하면 새 메일 SSE·본문
   * 백필 판단이 어긋난다.
   */
  public enum UpsertOutcome {
    /** 새 envelope 삽입. */
    INSERTED,
    /**
     * 기존 envelope 의 seen·flagged(WP-1741) 중 하나 이상이 서버 값으로 바뀌었거나 기밀로 올라감(WP-2030) — 새 메일이 아닌 상태 변화.
     */
    SEEN_CHANGED,
    /** 변화 없음(기존 행 · 같은 seen · 동시 삽입 충돌). */
    UNCHANGED
  }

  /**
   * Graph provider_message_id 키로 메시지를 UPSERT 한다.
   *
   * <p>이미 있는 envelope(delta 재전송)면 INSERT 하지 않는다 — 지문 없는 content 가 매번 새로 생겨 고아가 되기 때문(WP-130). 대신
   * {@code syncSeen} 이면 <b>seen 만</b> 서버 isRead 로 맞춘다(WP-148, 서버 기준 — 안읽음 되돌림 포함). 다른 컬럼은 건드리지 않는다.
   *
   * <p>스펙의 "ON CONFLICT DO UPDATE SET seen" 을 기존-행 분기 UPDATE 로 구현한 이유: 위 사전 조회 때문에 ON CONFLICT 에
   * 도달하지 않고, {@code DO UPDATE … RETURNING} 은 갱신된 행도 반환해 신규 삽입과 구별되지 않는다. INSERT 의 {@code
   * onConflictDoNothing} 은 동시 삽입 경합 안전망으로 남긴다.
   *
   * <p>반영 대기(seen_push_pending) 행은 덮어쓰지 않는다. 서버 반영이 계속 실패하면 재시도 배치가 상한에서 포기하고 대기를 풀므로(WP-188), 그 뒤의
   * 동기화부터 서버 상태를 따른다.
   *
   * <p>imapUid 는 Graph 계정에서 사용하지 않으므로 null 저장(IMAP 분기와 구별).
   *
   * @param accountId 계정 id
   * @param folderId 폴더 id
   * @param m 매핑된 ParsedMessage(imapUid 는 무시됨). 기존 행이면 {@code m.seen()} 만 쓴다
   * @param providerMessageId Graph 메시지 id
   * @param syncSeen false 면 기존 행의 seen 을 건드리지 않는다(delta 항목에 isRead 가 없을 때)
   * @return 삽입 · 읽음 변경 · 변화 없음
   */
  public UpsertOutcome upsertByProviderId(
      long accountId, long folderId, ParsedMessage m, String providerMessageId, boolean syncSeen) {
    return upsertByProviderId(accountId, folderId, m, providerMessageId, syncSeen, false);
  }

  /**
   * {@link #upsertByProviderId(long, long, ParsedMessage, String, boolean)} 에 별표(WP-1741)를 더한 판. 기존
   * 행이면 seen 과 flagged 를 <b>따로</b> 맞춘다 — 각자 자기 반영 대기만 보므로 읽음 반영 대기 중이어도 서버 별표는 들어오고, 그 반대도 같다.
   *
   * @param syncFlagged false 면 기존 행의 flagged 를 건드리지 않는다(delta 항목에 flag 가 없을 때)
   */
  public UpsertOutcome upsertByProviderId(
      long accountId,
      long folderId,
      ParsedMessage m,
      String providerMessageId,
      boolean syncSeen,
      boolean syncFlagged) {
    // 존재 확인은 계정 단위 — (account_id, provider_message_id) 유니크라 한 메일은 계정에 한 행뿐이다(폴더 무관).
    // WP-2030: 존재 확인과 기밀 반영에 쓸 content id 를 한 번에 읽는다.
    var existing =
        dsl.select(EMAIL_MESSAGE.CONTENT_ID)
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.eq(providerMessageId))
            .fetchOptional();
    if (existing.isPresent()) {
      // WP-2030: 기밀 판정이 이 동기화 이후 생겼어도 기존 envelope 의 content 를 올린다(false→true 만)
      Long existingContentId = existing.get().value1();
      // 이번에 기밀로 올렸으면 상태 변화로 센다 — 열린 목록에 배지가 바로 보이게 갱신 이벤트(SSE)를 보낸다
      int changed =
          m.confidential()
                  && existingContentId != null
                  && contentRepo.markConfidential(existingContentId)
              ? 1
              : 0;
      // 기존 행 — 서버 읽음·별표 상태만 반영(값이 같으면 0건이라 SSE·순환 없음).
      // 두 속성은 반영 대기가 따로라 UPDATE 도 따로 한다 — 한 문장으로 묶으면 한쪽 대기가 다른 쪽 갱신까지 막는다.
      if (syncSeen) {
        changed +=
            dsl.update(EMAIL_MESSAGE)
                .set(EMAIL_MESSAGE.SEEN, m.seen())
                .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
                .and(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.eq(providerMessageId))
                .and(serverApplicable(SEEN_PUSH, m.seen()))
                .execute();
      }
      if (syncFlagged) {
        changed +=
            dsl.update(EMAIL_MESSAGE)
                .set(EMAIL_MESSAGE.FLAGGED, m.flagged())
                .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
                .and(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.eq(providerMessageId))
                .and(serverApplicable(FLAGGED_PUSH, m.flagged()))
                .execute();
      }
      return changed > 0 ? UpsertOutcome.SEEN_CHANGED : UpsertOutcome.UNCHANGED;
    }
    // Graph 경로도 동일하게 email_content 공유(find-or-create).
    long tenantId = requireTenantId();
    long contentId = contentRepo.findOrCreate(tenantId, m, ContentSource.GRAPH);
    // WP-2030: 공유 content 는 한 번 기밀이면 계속 기밀(false→true 만) — 이미 false 로 있던 공유 content 도 올린다
    boolean raisedShared = m.confidential() && contentRepo.markConfidential(contentId);
    boolean inserted =
        dsl.insertInto(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.ACCOUNT_ID, accountId)
            .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
            .set(EMAIL_MESSAGE.IMAP_UID, (Long) null) // Graph 계정: IMAP UID 없음
            .set(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID, providerMessageId)
            .set(EMAIL_MESSAGE.MESSAGE_ID, m.messageId())
            .set(EMAIL_MESSAGE.THREAD_ID, m.threadId())
            .set(EMAIL_MESSAGE.IN_REPLY_TO, m.inReplyTo())
            .set(EMAIL_MESSAGE.MAIL_REFERENCES, m.references())
            .set(EMAIL_MESSAGE.FROM_ADDRESS, m.fromAddress())
            .set(EMAIL_MESSAGE.FROM_NAME, m.fromName())
            .set(EMAIL_MESSAGE.TO_ADDRESSES, m.toAddresses())
            .set(EMAIL_MESSAGE.CC_ADDRESSES, m.ccAddresses())
            // subject 는 email_content.subject 에 저장(Task9: envelope 중복 제거)
            .set(EMAIL_MESSAGE.SENT_AT, toOffset(m.sentAt()))
            .set(EMAIL_MESSAGE.RECEIVED_AT, toOffset(m.receivedAt()))
            .set(EMAIL_MESSAGE.SEEN, m.seen())
            .set(EMAIL_MESSAGE.FLAGGED, m.flagged()) // WP-1741: 서버 flag.flagStatus
            .set(EMAIL_MESSAGE.HAS_ATTACHMENT, m.hasAttachment())
            .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
            .onConflictDoNothing() // 동시 삽입 경합 안전망 — 충돌이면 새 메일로 세지 않는다
            .returning(EMAIL_MESSAGE.ID)
            .fetchOptional()
            .isPresent();
    if (inserted) return UpsertOutcome.INSERTED;
    // 동시 삽입 충돌로 넣지 못했어도 공유 content 를 올렸으면 변화로 알린다(목록 SSE — 리뷰 후속)
    return raisedShared ? UpsertOutcome.SEEN_CHANGED : UpsertOutcome.UNCHANGED;
  }

  /**
   * Graph provider_message_id 로 메시지를 삭제한다.
   *
   * <p>Graph delta 에서 {@code @removed} 마커가 있는 항목을 DB 에서 제거한다. 이미 없는 경우(멱등) 무시한다. WP-960: 동기화 중인 폴더의
   * 행만 지운다 — 한 폴더의 delta 가 「이 폴더에서 빠짐」(다른 폴더로 옮김 포함)을 알릴 때 다른 폴더 행을 지우면 안 된다.
   *
   * @param accountId 계정 id(타 계정 메시지 차단)
   * @param folderId 동기화 중인 폴더 id
   * @param providerMessageId 삭제할 Graph 메시지 id
   */
  public int deleteByProviderId(long accountId, long folderId, String providerMessageId) {
    // envelope 삭제 전 영향받을 content_id 를 수집
    List<Long> affectedContentIds =
        dsl.selectDistinct(EMAIL_MESSAGE.CONTENT_ID)
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
            .and(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.eq(providerMessageId))
            .and(EMAIL_MESSAGE.CONTENT_ID.isNotNull())
            .fetchInto(Long.class);

    int deleted =
        dsl.deleteFrom(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
            .and(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.eq(providerMessageId))
            .execute();

    // 마지막 envelope 가 사라진 content 만 삭제
    contentRepo.deleteOrphans(affectedContentIds);
    return deleted;
  }

  /**
   * 폴더에 적재된 IMAP 메일의 UID 전부(WP-959). 서버에 아직 있는지 대조해 옮겨졌거나 지워진 메일을 찾는 데 쓴다.
   *
   * @param accountId 계정 id(타 계정 메시지 차단)
   * @param folderId 폴더 id
   * @return 로컬 UID 목록(오름차순)
   */
  public List<Long> listImapUids(long accountId, long folderId) {
    return dsl.select(EMAIL_MESSAGE.IMAP_UID)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
        .and(EMAIL_MESSAGE.IMAP_UID.isNotNull())
        .orderBy(EMAIL_MESSAGE.IMAP_UID)
        .fetchInto(Long.class);
  }

  /**
   * 서버에서 사라진 IMAP 메일을 UID 로 지운다(WP-959). 다른 envelope 가 참조하지 않게 된 content 도 함께 정리한다.
   *
   * @param accountId 계정 id(타 계정 메시지 차단)
   * @param folderId 폴더 id
   * @param imapUids 지울 UID
   * @return 실제로 지운 행 수
   */
  public int deleteByImapUids(long accountId, long folderId, Collection<Long> imapUids) {
    if (imapUids.isEmpty()) {
      return 0;
    }
    return deleteWithContentGc(
        EMAIL_MESSAGE
            .ACCOUNT_ID
            .eq(accountId)
            .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
            .and(EMAIL_MESSAGE.IMAP_UID.in(imapUids)));
  }

  /**
   * 한 메일함의 Graph 메일들을 provider id 로 지운다(WP-1682 — Outlook 휴지통 비우기에서 서버에서 지운 메일의 로컬 행). {@link
   * #deleteByImapUids} 와 같게 다른 envelope 가 참조하지 않게 된 content 도 함께 정리한다.
   *
   * @param accountId 계정 id(타 계정 메시지 차단)
   * @param folderId 메일함 id(휴지통 — 같은 id 가 다른 메일함 행에 있어도 건드리지 않는다)
   * @param providerMessageIds 지울 Graph 메시지 id
   * @return 실제로 지운 행 수
   */
  public int deleteByProviderIds(
      long accountId, long folderId, Collection<String> providerMessageIds) {
    if (providerMessageIds.isEmpty()) {
      return 0;
    }
    return deleteWithContentGc(
        EMAIL_MESSAGE
            .ACCOUNT_ID
            .eq(accountId)
            .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
            .and(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.in(providerMessageIds)));
  }

  /**
   * 조건에 맞는 메일 행을 지우고 마지막 envelope 가 사라진 content 를 정리한다. content_id 는 지우기 전에 모은다 — FK ON DELETE
   * RESTRICT 이므로 envelope 를 먼저 지운 뒤 GC 한다.
   */
  private int deleteWithContentGc(Condition target) {
    List<Long> affectedContentIds =
        dsl.selectDistinct(EMAIL_MESSAGE.CONTENT_ID)
            .from(EMAIL_MESSAGE)
            .where(target)
            .and(EMAIL_MESSAGE.CONTENT_ID.isNotNull())
            .fetchInto(Long.class);
    int deleted = dsl.deleteFrom(EMAIL_MESSAGE).where(target).execute();
    contentRepo.deleteOrphans(affectedContentIds);
    return deleted;
  }

  /**
   * 테스트용 — provider_message_id 로 메시지 id(PK)를 조회한다.
   *
   * <p>fetchNewMessages_appliesDeltaAndRemovals 에서 G1/G2 존재 여부를 단언할 때 사용.
   *
   * @param accountId 계정 id
   * @param folderId 폴더 id(WP-960 — 폴더 단위로 한정)
   * @param providerMessageId Graph 메시지 id
   * @return 존재하면 메시지 PK, 없으면 empty
   */
  public Optional<Long> findByProviderId(long accountId, long folderId, String providerMessageId) {
    return dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
        .and(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.eq(providerMessageId))
        .fetchOptional(EMAIL_MESSAGE.ID);
  }

  /**
   * 속성(읽음·별표)별 서버 반영 컬럼 묶음(WP-1741). 읽음(WP-148·187·188)과 별표는 반영 대기·재시도 규칙이 같고 컬럼만 달라, 규칙은 한 번만 쓰고 이
   * 묶음으로 컬럼을 고른다. 한 속성의 반영 실패·포기·해제가 다른 속성의 대기 표시를 건드리지 않도록 컬럼은 속성마다 따로다.
   *
   * @param value 속성 값(seen·flagged)
   * @param pending 원본 서버 반영 대기
   * @param attempts 반영 연속 실패 횟수
   * @param nextAt 다음 시도 시각(NULL 이면 즉시 대상)
   */
  private record PushColumns(
      Field<Boolean> value,
      Field<Boolean> pending,
      Field<Integer> attempts,
      Field<OffsetDateTime> nextAt) {}

  /** 읽음 반영 컬럼(WP-148·188). */
  private static final PushColumns SEEN_PUSH =
      new PushColumns(
          EMAIL_MESSAGE.SEEN,
          EMAIL_MESSAGE.SEEN_PUSH_PENDING,
          EMAIL_MESSAGE.SEEN_PUSH_ATTEMPTS,
          EMAIL_MESSAGE.SEEN_PUSH_NEXT_AT);

  /** 별표 반영 컬럼(WP-1741). */
  private static final PushColumns FLAGGED_PUSH =
      new PushColumns(
          EMAIL_MESSAGE.FLAGGED,
          EMAIL_MESSAGE.FLAGGED_PUSH_PENDING,
          EMAIL_MESSAGE.FLAGGED_PUSH_ATTEMPTS,
          EMAIL_MESSAGE.FLAGGED_PUSH_NEXT_AT);

  /**
   * 서버 값을 로컬에 반영해도 되는 행 조건(WP-148 단일 규칙, WP-1741 별표도 같음): 값이 실제로 다르고, 그 속성의 로컬 변경이 서버 반영 대기 중이 아니어야
   * 한다. 대기 중인 행을 서버 상태로 덮으면 방금 로컬에서 읽은(별표한) 메일이 되돌아간다. 반영이 실패한 메일은 재시도 배치가 백오프로 다시 보내고, 상한에 닿으면 대기를
   * 풀어 서버 상태를 따른다(WP-188). 다른 속성의 반영 대기 여부는 보지 않는다(속성별로 독립).
   */
  private static Condition serverApplicable(PushColumns c, boolean serverValue) {
    return c.value().ne(serverValue).and(c.pending().isFalse());
  }

  /** 두 속성(읽음·별표)이 모두 반영 대기인 행은 서버 값으로 바꿀 것이 없어 재조회에서 뺀다(WP-1741). */
  private static Condition notBothPushPending() {
    return EMAIL_MESSAGE
        .SEEN_PUSH_PENDING
        .isFalse()
        .or(EMAIL_MESSAGE.FLAGGED_PUSH_PENDING.isFalse());
  }

  /**
   * IMAP 상태 동기화 대상 한 건(WP-148, WP-1741 별표 추가) — 로컬 envelope 의 UID 와 현재 seen·flagged, 속성별 서버 반영 대기
   * 여부. 대기 중인 속성은 서버 값으로 덮어쓰지 않는다.
   */
  public record ImapSeenState(
      long imapUid, boolean seen, boolean flagged, boolean seenPending, boolean flaggedPending) {

    /** 별표 없음·대기 없음 상태(테스트·기존 호출 호환). */
    public ImapSeenState(long imapUid, boolean seen) {
      this(imapUid, seen, false, false, false);
    }
  }

  /** ImapSeenState 조회 컬럼. */
  private static final List<Field<?>> IMAP_STATE_FIELDS =
      List.of(
          EMAIL_MESSAGE.IMAP_UID,
          EMAIL_MESSAGE.SEEN,
          EMAIL_MESSAGE.FLAGGED,
          EMAIL_MESSAGE.SEEN_PUSH_PENDING,
          EMAIL_MESSAGE.FLAGGED_PUSH_PENDING);

  private static ImapSeenState toImapState(Record r) {
    return new ImapSeenState(
        r.get(EMAIL_MESSAGE.IMAP_UID),
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.SEEN)),
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.FLAGGED)),
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.SEEN_PUSH_PENDING)),
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.FLAGGED_PUSH_PENDING)));
  }

  /**
   * IMAP 상태 재조회 대상(WP-148). 같은 계정·폴더에서 {@code received_at >= since} 인 행을 UID 큰 순으로 {@code limit} 건
   * — "최근 N일 또는 최근 M건 중 작은 쪽". 범위 밖 메일의 외부 열람은 반영하지 않는다(알려진 한계 — 서버 FETCH 비용 상한).
   *
   * <p>WP-1741: 한 속성만 반영 대기인 행도 다른 속성은 서버 값을 따라야 하므로 대상에 넣는다(속성별 대기 여부를 함께 돌려준다). 두 속성 모두 대기인 행만
   * 뺀다.
   */
  public List<ImapSeenState> listRecentImapSeenStates(
      long accountId, long folderId, OffsetDateTime since, int limit) {
    return dsl.select(IMAP_STATE_FIELDS)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
        .and(EMAIL_MESSAGE.IMAP_UID.isNotNull())
        .and(notBothPushPending())
        .and(EMAIL_MESSAGE.RECEIVED_AT.ge(since))
        .orderBy(EMAIL_MESSAGE.IMAP_UID.desc())
        .limit(limit)
        .fetch(EmailMessageRepository::toImapState);
  }

  /**
   * 로컬에 별표가 켜진 IMAP 메일(WP-1741) — 수신 시각과 무관하게 UID 큰 순으로 {@code limit} 건. 다른 앱에서 오래된 메일(최근 범위 밖이거나
   * 최근 범위 상한에 밀린 메일)의 별표를 끈 것을 반영하려면 최근 범위만으로는 부족하다. 별표 메일은 대개 소수라 따로 상한을 둔다. 별표 반영 대기 행은 서버 값으로 덮지
   * 않으므로 뺀다. 최근 범위 조회와 겹칠 수 있어 호출 측이 UID 로 합친다.
   */
  public List<ImapSeenState> listFlaggedImapStates(long accountId, long folderId, int limit) {
    return dsl.select(IMAP_STATE_FIELDS)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
        .and(EMAIL_MESSAGE.IMAP_UID.isNotNull())
        .and(EMAIL_MESSAGE.FLAGGED.isTrue())
        .and(EMAIL_MESSAGE.FLAGGED_PUSH_PENDING.isFalse())
        .orderBy(EMAIL_MESSAGE.IMAP_UID.desc())
        .limit(limit)
        .fetch(EmailMessageRepository::toImapState);
  }

  /**
   * IMAP UID 로 flagged 를 서버 값으로 맞춘다(WP-1741 — {@link #updateSeenByImapUid} 와 같은 규칙). 값이 같거나 별표 반영
   * 대기면 0.
   *
   * @return 실제 갱신 행 수(0|1)
   */
  public int updateFlaggedByImapUid(long accountId, long folderId, long imapUid, boolean flagged) {
    return updateByImapUid(FLAGGED_PUSH, accountId, folderId, imapUid, flagged);
  }

  /**
   * IMAP UID 로 seen 을 서버 값으로 맞춘다(WP-148, 서버 기준 — 안읽음 되돌림 포함). 값이 같으면 갱신하지 않아(0) 로컬→서버 역동기화 후 재동기화
   * 순환·불필요 SSE 가 생기지 않는다.
   *
   * @return 실제 갱신 행 수(0|1)
   */
  public int updateSeenByImapUid(long accountId, long folderId, long imapUid, boolean seen) {
    return updateByImapUid(SEEN_PUSH, accountId, folderId, imapUid, seen);
  }

  /** IMAP UID 로 한 속성을 서버 값으로 맞추는 공통 구현 — {@link #serverApplicable} 인 행만 바꾼다. */
  private int updateByImapUid(
      PushColumns c, long accountId, long folderId, long imapUid, boolean serverValue) {
    return dsl.update(EMAIL_MESSAGE)
        .set(c.value(), serverValue)
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
        .and(EMAIL_MESSAGE.IMAP_UID.eq(imapUid))
        .and(serverApplicable(c, serverValue))
        .execute();
  }

  /** 서버 사본 중복 검사용 별칭 — 앱이 보낸 행(SENT 폴더)과 그 폴더(WP-950). */
  private static final EmailMessage APP_SENT = EMAIL_MESSAGE.as("app_sent");

  private static final EmailFolder APP_SENT_FOLDER = EMAIL_FOLDER.as("app_sent_folder");

  /**
   * 서버 보낸편지함 행 중 앱이 보낸 기록(SENT)과 같은 메일이 아닌 것(WP-950). 앱은 발송본을 서버 보낸편지함에도 남기므로(IMAP APPEND·Exchange
   * 자동 저장) 동기화한 서버 사본은 같은 Message-ID 의 앱 행과 겹친다 — 첨부·숨은 참조 기록이 있는 앱 행을 남기고 사본을 가린다. 서버 보낸편지함이 아닌 행은
   * 언제나 참. EMAIL_FOLDER 조인을 전제한다.
   */
  public static Condition notAppSentCopy() {
    return EMAIL_FOLDER
        .SERVER_SENT
        .isFalse()
        .or(
            DSL.notExists(
                DSL.selectOne()
                    .from(APP_SENT)
                    .join(APP_SENT_FOLDER)
                    .on(APP_SENT_FOLDER.ID.eq(APP_SENT.FOLDER_ID))
                    .where(APP_SENT.ACCOUNT_ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
                    .and(APP_SENT_FOLDER.NAME.eq(EmailFolderRepository.LOCAL_SENT))
                    .and(APP_SENT.MESSAGE_ID.isNotNull())
                    .and(
                        MessageIds.bare(APP_SENT.MESSAGE_ID)
                            .eq(MessageIds.bare(EMAIL_MESSAGE.MESSAGE_ID)))));
  }

  /**
   * 목록 폴더 범위. 보낸편지함(SENT)은 앱이 보낸 기록과 동기화한 서버 보낸편지함(외부 클라이언트 발송 포함)을 합치되 겹치는 서버 사본은 뺀다(WP-950). 그 밖의
   * 폴더는 이름 그대로. EMAIL_FOLDER 조인을 전제한다.
   */
  public static Condition folderScope(String folderName) {
    if (!EmailFolderRepository.LOCAL_SENT.equals(folderName)) {
      return folderRowScope(folderName);
    }
    return EMAIL_FOLDER
        .NAME
        .eq(EmailFolderRepository.LOCAL_SENT)
        .or(EMAIL_FOLDER.SERVER_SENT.isTrue().and(notAppSentCopy()));
  }

  /**
   * 목록 폴더 범위의 폴더 행 조건(WP-2984) — {@link #folderScope} 에서 메일 단위 조건(앱 발송본의 서버 사본 제외)을 뺀 것.
   * 보낸편지함(SENT)은 앱 발송 기록 폴더와 서버 보낸편지함(server_sent), 그 밖은 이름 그대로이되 서버 보낸편지함은 뺀다 — 서버 보낸편지함
   * 이름(「Sent」·sentitems)으로 직접 찾으면 앱 발송본의 사본까지 보이므로 그 폴더는 SENT 보기로만 보인다. 두 범위가 어긋나지 않게 folderScope 와
   * 대화 묶음의 폴더 id 읽기가 함께 쓴다.
   */
  private static Condition folderRowScope(String folderName) {
    if (EmailFolderRepository.LOCAL_SENT.equals(folderName)) {
      return EMAIL_FOLDER
          .NAME
          .eq(EmailFolderRepository.LOCAL_SENT)
          .or(EMAIL_FOLDER.SERVER_SENT.isTrue());
    }
    return EMAIL_FOLDER.NAME.eq(folderName).and(EMAIL_FOLDER.SERVER_SENT.isFalse());
  }

  /** 폴더에서 가장 오래된 수신 시각(WP-965 — 이전 메일 더 가져오기 경계가 없을 때). 메일이 없으면 empty. */
  public Optional<Instant> oldestReceivedAt(long accountId, long folderId) {
    OffsetDateTime oldest =
        dsl.select(DSL.min(EMAIL_MESSAGE.RECEIVED_AT))
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
            .fetchOne(0, OffsetDateTime.class);
    return Optional.ofNullable(oldest).map(OffsetDateTime::toInstant);
  }

  /** 기존 호출 호환(받은편지함). 폴더 미지정은 INBOX 로 스코프. */
  public List<EmailMessageSummary> listByAccount(long accountId, String query, int limit) {
    return listByAccount(accountId, "INBOX", query, limit);
  }

  /** 기존 호출 호환 — unread 필터 없이(모든 메일) 조회. */
  public List<EmailMessageSummary> listByAccount(
      long accountId, String folderName, String query, int limit) {
    return listByAccount(accountId, folderName, query, false, limit);
  }

  /** 기존 5-arg → 신규 7-arg 위임(하위호환). */
  public List<EmailMessageSummary> listByAccount(
      long accountId, String folderName, String query, boolean unreadOnly, int limit) {
    return listByAccount(accountId, folderName, query, unreadOnly, null, false, limit);
  }

  /**
   * 목록 보기 조건(WP-187 추출) — 계정·폴더·안읽음·분류(업무 = 업무 ∪ 미분류 ∪ 미적재)·회신필요·검색어. 목록 조회와 "모두 읽음"·건수가 같은 술어를 써서
   * "보이는 범위 = 처리 범위"가 되게 한다. EMAIL_FOLDER 조인과 EMAIL_CONTENT LEFT JOIN 을 전제한다.
   */
  public Condition viewCondition(
      long accountId,
      String folderName,
      String query,
      boolean unreadOnly,
      String category,
      boolean needsReply) {
    Condition where = EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId).and(folderScope(folderName));
    if (unreadOnly) {
      where = where.and(EMAIL_MESSAGE.SEEN.isFalse());
    }
    if (category != null && !category.isBlank()) {
      // WP-186: 업무 = 업무 ∪ 미분류 ∪ 미적재, 그 외는 검증된 사본의 해당 분류(단일 술어)
      where = where.and(categoryViewCondition(category));
    }
    if (needsReply) {
      // 회신필요 단일 술어(AI 판정 true + 안 읽음)
      where = where.and(needsReplyCondition());
    }
    if (query != null && !query.isBlank()) {
      where = where.and(searchTermCondition(query));
    }
    return where;
  }

  /**
   * 검색어 조건(viewCondition 에서 추출, WP-1359) — 메일함 목록 검색과 통합 검색의 전 메일함 검색이 같은 규칙을 쓰게 한다. 본문은 검증된 사본의
   * FTS, 검증 전은 제목 부분 일치, 보낸 사람은 주소·이름 부분 일치. EMAIL_CONTENT LEFT JOIN(별칭 없음)을 전제한다. query 는 비어 있지
   * 않아야 한다.
   */
  public static Condition searchTermCondition(String query) {
    // Task8: email_content.search_tv(tsvector) 를 FTS 로 검색.
    // 'simple' 토크나이저는 공백 분리 + 소문자화만 수행(한국어 형태소 미지원, 영문·고유명사 단어 일치).
    // plainto_tsquery 는 & 연산자로 단어 연결 — 인젝션 방지를 위해 파라미터 바인딩({0}) 사용.
    // 발신자(from_address/from_name) 검색은 LIKE 로 보존(FTS 토크나이저가 이메일 주소를 토큰 분리하지 않아
    // "user@domain.com" 같은 패턴은 FTS 로 매칭이 불가함).
    String q = query.trim();
    // 발신자·제목 LIKE 는 %·_·\ 를 글자 그대로 찾는다(WP-471).
    String like = LikePatternUtils.containsPattern(q);
    // WP-130: 본문 FTS 는 자기 사본을 적재·검증한 envelope 에만 — 검증 전 매칭 여부로 공유 본문 단어를 추론하지 못하게 한다
    Condition ftsCond =
        DSL.condition("email_content.search_tv @@ plainto_tsquery('simple', {0})", q)
            .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull());
    Condition envelopeCond =
        EMAIL_MESSAGE
            .FROM_ADDRESS
            .likeIgnoreCase(like, '\\')
            .or(EMAIL_MESSAGE.FROM_NAME.likeIgnoreCase(like, '\\'));
    // 검증 전 envelope 는 본문 FTS 대신 제목(동기화 지문의 공개 헤더)만 부분 일치로 찾는다 — 적재 전 새 메일도 제목 검색 가능
    Condition unverifiedSubjectCond =
        EMAIL_MESSAGE.FETCHED_AT.isNull().and(EMAIL_CONTENT.SUBJECT.likeIgnoreCase(like, '\\'));
    return ftsCond.or(unverifiedSubjectCond).or(envelopeCond);
  }

  /** 커서 없이 첫 페이지(기존 호출 호환). */
  public List<EmailMessageSummary> listByAccount(
      long accountId,
      String folderName,
      String query,
      boolean unreadOnly,
      String category,
      boolean needsReply,
      int limit) {
    return listByAccount(
        accountId, folderName, query, unreadOnly, category, needsReply, null, limit);
  }

  /** 정렬(received_at DESC NULLS LAST, id DESC)에서 커서 행 뒤에 오는 행의 조건(WP-965). */
  static Condition afterCursor(MailListCursor c) {
    return afterCursor(c, EMAIL_MESSAGE.RECEIVED_AT, EMAIL_MESSAGE.ID);
  }

  /**
   * 커서 조건을 주어진 수신 시각·id 컬럼에 건다(WP-2981 — 대화 묶음 목록은 바깥 별칭 o 의 컬럼에 건다, WP-2984). 규칙은 하나라 일반 목록과 묶음
   * 목록의 페이지 경계가 같게 움직인다.
   */
  static Condition afterCursor(MailListCursor c, Field<OffsetDateTime> receivedAt, Field<Long> id) {
    if (c.receivedAt() == null) {
      return receivedAt.isNull().and(id.lt(c.id()));
    }
    OffsetDateTime at = c.receivedAt().atOffset(ZoneOffset.UTC);
    return receivedAt.lt(at).or(receivedAt.eq(at).and(id.lt(c.id()))).or(receivedAt.isNull());
  }

  /**
   * P2: 계정 + 폴더 스코프 목록(최신순, 본문 제외). category/needsReply 필터 추가. 회신필요는 단일 술어 needsReplyCondition().
   * query 가 있으면 제목/보낸사람/스니펫 부분일치. unreadOnly=true 면 seen=false(안 읽은) 메일만 반환한다. 소유 검증은 호출 측에서 수행.
   * cursor 가 있으면 그 행 다음부터(WP-965 — 끝까지 내리며 이어 보기).
   *
   * <p>Task6: subject·snippet SELECT 를 email_content 로 전환. 검색 WHERE 는 Task8 에서 전환(현재 email_message
   * 컬럼 유지).
   */
  public List<EmailMessageSummary> listByAccount(
      long accountId,
      String folderName,
      String query,
      boolean unreadOnly,
      String category,
      boolean needsReply,
      MailListCursor cursor,
      int limit) {
    Condition where = viewCondition(accountId, folderName, query, unreadOnly, category, needsReply);
    if (cursor != null) {
      where = where.and(afterCursor(cursor));
    }
    return fetchSummaries(where, false, limit);
  }

  /** WP-2981 대화 펼침({@link #listConversationOf})이 한 번에 읽는 메일 수 상한. */
  public static final int CONVERSATION_EXPAND_CAP = 200;

  /** WP-2981 대화 묶음의 folderMessageIds 상한 — 넘으면 잘라 folderMessageTruncated=true. */
  public static final int CONVERSATION_FOLDER_IDS_CAP = 200;

  /**
   * WP-2984 대화 요약의 참여자를 훑는 메일 수 상한(양 끝 각각) — 대화마다 가장 오래된 이 통수와 가장 최신 이 통수(겹치면 한 번), 그리고 대표 메일에서
   * 참여자를 모은다. 그래서 대화를 시작한 사람·최근 보낸 사람(내 늦은 답장 포함)·대표 메일의 보낸 사람은 늘 들고, 아주 긴 대화(200통 초과)의 가운데에서만 처음
   * 나온 보낸 사람은 빠질 수 있다. 참여자 목록에는 잘림 표시가 없다 — folderMessageTruncated 는 메일함 id 목록만의 잘림이고, 수·안 읽음은 SQL
   * 집계라 상한과 무관하게 대화 전체 기준이다.
   */
  public static final int CONVERSATION_PARTICIPANT_END_CAP = 100;

  /**
   * 대화 묶음 목록(WP-2981) — 일반 목록과 같은 보기 조건(검색어 제외)의 메일을 대화(thread_id)마다 최신 한 통(대표)으로 묶어 같은 정렬·커서로 읽고,
   * 대표 행마다 대화 요약(conversation)을 붙인다. 대표는 폴더·안 읽음·업무 보기에서는 대화마다 최신 한 통을 고르는 상관 하위 쿼리로 정하고(WP-2984 —
   * 메일함 전체를 DISTINCT ON 으로 묶지 않는다 — 업무 보기는 바깥 걷기에도 업무 조건을 건다), 그 밖의 보기는 걸러 놓고 DISTINCT ON 으로 고른다(경로
   * 고르기는 본문의 distinctOn 주석). 커서는 대표 행에 걸어 한 대화가 두 페이지에 나오지 않게 한다. 안 읽음·분류 보기의 대표는 조건에 맞는 최신 메일이다.
   * 소유 검증은 호출 측 — accountAddress 는 호출 측이 이미 읽은 계정 주소로, 참여자 me 판정에 쓴다.
   */
  public List<EmailMessageSummary> listConversations(
      long accountId,
      String accountAddress,
      String folderName,
      boolean unreadOnly,
      String category,
      boolean needsReply,
      MailListCursor cursor,
      int limit) {
    Condition where = viewCondition(accountId, folderName, null, unreadOnly, category, needsReply);
    // 대표 고르기 경로(WP-2984). 걸러 놓고 DISTINCT ON 으로 묶는 경로(선형)는 ① 회신필요·업무 밖 분류 보기 — 걸러진 집합이 작아
    // 걷기가 거의 모든 폴더 행을 훑으며 대화 안에서 제곱이 될 수 있다 — 와 ② 보낸편지함(SENT) — 앱 발송 기록·서버 보낸편지함 두
    // 폴더라 (received_at, id) 순서로 걸을 수 없다 — 에 쓴다. 나머지 폴더·안 읽음·업무(업무 ∪ 미분류 ∪ 미적재라 받은편지함 대부분)
    // 보기는 후보가 촘촘해 한 폴더를 순서대로 걸으며 한 페이지만 읽고 멈추는 걷기 경로를 쓴다.
    boolean distinctOn =
        needsReply
            || (category != null && !category.isBlank() && !WORK_CATEGORY.equals(category))
            || EmailFolderRepository.LOCAL_SENT.equals(folderName);
    List<Long> ids =
        distinctOn
            ? conversationRepIdsDistinctOn(where, cursor, limit)
            : conversationRepIdsByWalk(
                accountId,
                folderName,
                unreadOnly,
                WORK_CATEGORY.equals(category),
                where,
                cursor,
                limit);
    if (ids.isEmpty()) {
      return List.of();
    }
    // 목록 행 컬럼은 일반 목록과 같은 fetchSummaries 로 — 정렬이 같아 페이지 순서가 유지된다.
    List<EmailMessageSummary> rows = fetchSummaries(EMAIL_MESSAGE.ID.in(ids), false, limit);
    List<String> threads = rows.stream().map(EmailMessageSummary::threadId).distinct().toList();
    Map<String, ConversationAcc> byThread =
        conversationStats(accountId, accountAddress, folderName, threads, ids);
    return rows.stream()
        .map(
            r -> {
              // 대표 행은 지금 메일함의 메일이고 그 메일함은 「모든 메일함」 범위 안이라(휴지통·스팸 이름은 묶지 않는다) 통계에 반드시 든다.
              ConversationAcc acc = byThread.getOrDefault(r.threadId(), ConversationAcc.EMPTY);
              // 지금 메일함의 메일 id — 통계가 상한(200)까지만 오래된 순으로 모았으니 뒤집어 최신순으로, 넘침은 메일함 메일 전체 수로 판정한다
              List<Long> newestFirst = acc.folderIds.reversed();
              boolean truncated = acc.folderCount > CONVERSATION_FOLDER_IDS_CAP;
              return r.withConversation(
                  new MailConversationInfo(
                      acc.count,
                      acc.participants(),
                      acc.unread,
                      List.copyOf(newestFirst),
                      truncated));
            })
        .toList();
  }

  /**
   * 대화 대표 id — 희소 보기(분류·회신필요)용 DISTINCT ON 경로(WP-2984). 보기 조건으로 먼저 거른 뒤 대화(thread_id)마다 최신 한 통을 골라,
   * 걸러진 집합 크기에 선형이다(상관 하위 쿼리 걷기는 이런 보기에서 대화 안을 반복해 훑어 제곱이 될 수 있어 쓰지 않는다). 커서·정렬·limit 은 대표 행에 건다.
   */
  private List<Long> conversationRepIdsDistinctOn(
      Condition where, MailListCursor cursor, int limit) {
    // 안쪽: 대화마다 대표(최신) 한 통 — DISTINCT ON 은 ORDER BY 가 thread_id 로 시작해야 한다.
    Table<?> reps =
        dsl.select(EMAIL_MESSAGE.ID, EMAIL_MESSAGE.RECEIVED_AT)
            .distinctOn(EMAIL_MESSAGE.THREAD_ID)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .leftJoin(EMAIL_CONTENT)
            .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            .where(where)
            .orderBy(
                EMAIL_MESSAGE.THREAD_ID,
                EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(),
                EMAIL_MESSAGE.ID.desc())
            .asTable("reps");
    Field<Long> repId = reps.field(EMAIL_MESSAGE.ID);
    Field<OffsetDateTime> repAt = reps.field(EMAIL_MESSAGE.RECEIVED_AT);
    // 바깥: 대표 행에 커서·정렬·limit
    Condition page = cursor == null ? DSL.noCondition() : afterCursor(cursor, repAt, repId);
    return dsl.select(repId)
        .from(reps)
        .where(page)
        .orderBy(repAt.desc().nullsLast(), repId.desc())
        .limit(limit)
        .fetch(repId);
  }

  /**
   * 대화 대표 id — 폴더·안 읽음·업무 보기용 걷기 경로(WP-2984). 메일함 전체를 묶지 않고 목록 정렬대로 걸으며 대화마다 최신 한 통(상관 하위 쿼리)인 행만
   * 남겨 한 페이지를 채우면 멈춘다. 업무 보기(workView)는 바깥 걷기에도 업무 조건을 걸어 업무가 아닌 행에서 하위 쿼리를 부르지 않는다.
   */
  private List<Long> conversationRepIdsByWalk(
      long accountId,
      String folderName,
      boolean unreadOnly,
      boolean workView,
      Condition where,
      MailListCursor cursor,
      int limit) {
    // 폴더 id 는 먼저 읽어 리터럴로 건다 — 하위 select 면 플래너가 후보가 한 폴더라는 것을 몰라 인덱스 순서를 못 쓰고
    // 정렬(Sort)로 빠져 상관 하위 쿼리가 후보 전부에 돈다. 폴더가 없으면 보일 메일도 없다.
    Optional<Long> scopeFolder = scopeFolderId(accountId, folderName);
    if (scopeFolder.isEmpty()) {
      return List.of();
    }
    long folderId = scopeFolder.get();
    // 대화 최신 id(상관 하위 쿼리) — 바깥 행과 같은 thread_id 중 보기 조건에 맞는 최신 한 통.
    // 폴더 id 리터럴을 함께 걸어 (account_id, thread_id, folder_id, received_at, id) 인덱스로 같은 대화·같은 폴더의 메일만
    // 최신순으로 짚는다 — 같은 대화의 더 최신 메일이 다른 메일함(보관함 등)에 수천 통 있어도 건너뛰며 훑지 않는다(WP-2984 리뷰).
    // 안 읽음 보기는 seen = false 부분 인덱스(같은 열)로 더 최신의 읽은 메일도 건너뛴다. 그래서 폴더·안 읽음 보기는 행마다 한 번 짚고 끝난다.
    // 폴더 id 는 보기 조건의 폴더 범위(folderScope)와 같은 규칙으로 읽었으므로(scopeFolderId) 결과를 바꾸지 않는다.
    // 별칭 없는 email_message 는 이 하위 쿼리의 FROM 에 묶이므로 바깥은 반드시 별칭(o)이어야 한다
    // — 아니면 thread_id 비교가 자기 자신과의 비교가 되어 상관이 끊긴다.
    EmailMessage o = EMAIL_MESSAGE.as("o");
    Field<Long> latestOfThread =
        DSL.field(
            dsl.select(EMAIL_MESSAGE.ID)
                .from(EMAIL_MESSAGE)
                .join(EMAIL_FOLDER)
                .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
                .leftJoin(EMAIL_CONTENT)
                .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
                .where(where)
                .and(EMAIL_MESSAGE.THREAD_ID.eq(o.THREAD_ID))
                .and(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
                .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(), EMAIL_MESSAGE.ID.desc())
                .limit(1));
    // 바깥: 지금 메일함 폴더의 메일을 목록 정렬대로 걸으며(folder_id, received_at, id 인덱스)
    // 자기가 대화 대표인 행만 남긴다 — 대표 id 는 대화마다 하나라 한 대화가 두 번 나오지 않고,
    // 커서·limit 이 대표 행에 걸려 한 페이지를 채우면 멈춘다(메일함 전체를 묶지 않는다).
    // 폴더 범위·안 읽음은 후보를 줄이는 거름일 뿐 — 대표가 보기 조건(분류 포함)에 맞는지는 하위 쿼리의 where 가 보장한다.
    Condition outer = o.ACCOUNT_ID.eq(accountId).and(o.FOLDER_ID.eq(folderId));
    if (unreadOnly) {
      outer = outer.and(o.SEEN.isFalse());
    }
    if (cursor != null) {
      outer = outer.and(afterCursor(cursor, o.RECEIVED_AT, o.ID));
    }
    // 대표 판정: 바깥 행이 자기 대화의 최신(보기 조건에 맞는) 메일인지.
    Condition isRep = o.ID.eq(latestOfThread);
    // 업무 보기는 바깥 걷기에도 메일 단위 업무 조건을 먼저 건다 — 업무가 아닌 행(예: 같은 루트 Message-ID 를 나누는 알림 수천 통)이
    // 상관 하위 쿼리를 부르면 하위 쿼리가 업무 메일을 찾아 그 대화를 끝까지 훑어 행마다 대화 길이만큼 들어 제곱이 된다(WP-2984 리뷰).
    // 결과는 그대로다 — 하위 쿼리는 업무 조건을 포함한 보기 조건(where)에 맞는 행만 돌려주므로 업무가 아닌 바깥 행은 원래도
    // 대표가 될 수 없다(바깥 조건이 하위 쿼리 조건보다 강해지지 않게 같은 술어를 별칭 o 에 건다).
    // 업무 조건과 대표 판정을 AND 로 나란히 두면 플래너가 대표 판정을 먼저 돌릴 수 있어(EXPLAIN 으로 확인) CASE 로 묶어 업무 조건이
    // 참인 행에서만 하위 쿼리가 돌게 순서를 못 박는다. 공용 분류는 본문 조인 대신 스칼라 하위 쿼리로 읽는다 — 조인하면 플래너가 해시
    // 조인 + 정렬로 바꿔 메일함 전체를 읽을 수 있는데, 스칼라면 바깥은 인덱스 순서 걷기 그대로이고 필요한 행(내 분류 없음·본문 적재됨)에서만
    // 본문을 짚는다. 별칭 oc 는 하위 쿼리의 별칭 없는 email_content 와 겹치지 않게 따로 둔다.
    if (workView) {
      EmailContent oc = EMAIL_CONTENT.as("oc");
      Field<String> ocCategory =
          DSL.field(dsl.select(oc.AI_CATEGORY).from(oc).where(oc.ID.eq(o.CONTENT_ID)));
      isRep =
          DSL.condition(
              DSL.when(workViewCondition(o, ocCategory), DSL.field(isRep))
                  .otherwise(DSL.inline(false)));
    }
    return dsl.select(o.ID)
        .from(o)
        .where(outer)
        .and(isRep)
        .orderBy(o.RECEIVED_AT.desc().nullsLast(), o.ID.desc())
        .limit(limit)
        .fetch(o.ID);
  }

  /**
   * 목록 폴더 범위({@link #folderRowScope})에 드는 계정의 EMAIL_FOLDER id(WP-2984). 대화 묶음 바깥 걷기에 리터럴 id 로 걸어
   * (folder_id, received_at, id) 인덱스 순서를 쓰게 하려고 먼저 읽는다. 걷기 경로는 보낸편지함(SENT)이 아닌 한 폴더 보기만 오고(SENT 는
   * listConversations 가 DISTINCT ON 으로 보낸다), 폴더 이름은 계정마다 하나(UNIQUE (account_id, name))라 많아야 한 개다.
   */
  private Optional<Long> scopeFolderId(long accountId, String folderName) {
    return dsl.select(EMAIL_FOLDER.ID)
        .from(EMAIL_FOLDER)
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(folderRowScope(folderName))
        .fetchOptional(EMAIL_FOLDER.ID);
  }

  /**
   * 대화 하나의 수·안 읽음·참여자(주소 정규화 키 → 첫 등장 순)·지금 메일함의 메일 수·메일 id 누적(WP-2981, WP-2984).
   * count·unread·folderCount 는 대화 전체 기준 SQL 집계값이고, folderIds 는 지금 메일함의 최신 {@link
   * #CONVERSATION_FOLDER_IDS_CAP}(200)통 id 를 오래된 순으로 담는다(넘침은 folderCount 로 판정).
   */
  private static final class ConversationAcc {
    /** 통계에 들지 않은 대화의 빈 값(읽기 전용으로만 쓴다). */
    static final ConversationAcc EMPTY = new ConversationAcc();

    int count;
    boolean unread;

    /** 지금 메일함에 든 메일 전체 수 — folderIds 는 상한까지만 담으므로 넘침(truncated) 판정에 쓴다. */
    int folderCount;

    final Map<String, MailConversationInfo.Participant> people = new LinkedHashMap<>();
    final List<Long> folderIds = new ArrayList<>();

    List<MailConversationInfo.Participant> participants() {
      return List.copyOf(people.values());
    }
  }

  /**
   * 대화 펼침(WP-2981) — 기준 메일과 같은 계정·같은 thread_id 의 메일을 「모든 메일함」 범위(휴지통·스팸 제외, {@link
   * #allMailboxesScope()})·앱 발송본의 서버 사본 제외({@link #notAppSentCopy()})로 최신순 읽는다. 행마다 원래
   * 메일함(folderName· folderId·folderRole)을 채우고 conversation 은 null(펼친 행은 대화 요약이 없다).
   *
   * <p>기준 메일이 내 활성 계정의 것인지만 본다 — 기준 메일 자신이 휴지통에 있어도 조회는 되고 결과에서만 빠진다. 내 것이 아니거나 없으면 empty(호출자가 404
   * 로 바꾼다). 답장 초안용 {@link #findThreadByIdAndUser} 와 달리 범위를 좁히지 않고 따로 둔다. 한 대화가 아주 길어도 {@link
   * #CONVERSATION_EXPAND_CAP}(200)통까지만 읽는다.
   */
  public Optional<List<EmailMessageSummary>> listConversationOf(long userId, long messageId) {
    Record2<Long, String> base =
        dsl.select(EMAIL_MESSAGE.ACCOUNT_ID, EMAIL_MESSAGE.THREAD_ID)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_ACCOUNT)
            .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
            .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
            .fetchOne();
    if (base == null) {
      return Optional.empty();
    }
    String threadId = base.value2();
    // email_message.thread_id 는 NOT NULL(V32) — null 분기가 필요 없다.
    return Optional.of(
        fetchSummaries(
            EMAIL_MESSAGE
                .ACCOUNT_ID
                .eq(base.value1())
                .and(EMAIL_MESSAGE.THREAD_ID.eq(threadId))
                .and(allMailboxesScope())
                .and(notAppSentCopy()),
            true,
            CONVERSATION_EXPAND_CAP));
  }

  /**
   * 대화 전체 요약(WP-2981, WP-2984) — 같은 계정의 그 대화 메일을 「모든 메일함」 범위(휴지통·스팸 제외, {@link
   * #allMailboxesScope()})·앱 발송본의 서버 사본 제외({@link #notAppSentCopy()})로 읽어 요약한다. 수·안 읽음·지금 메일함 수는
   * SQL 창 함수 집계라 대화 전체 기준이고, 참여자는 가장 오래된·가장 최신 {@link #CONVERSATION_PARTICIPANT_END_CAP}(100)통씩과 대표
   * 메일(repIds)에서 모아 첫 등장(오래된 순)으로 늘어놓는다(긴 대화의 가운데에서만 나온 보낸 사람은 빠질 수 있다). 참여자 me = 보낸편지함 범위의 메일이거나
   * 주소가 계정 주소와 같음(대소문자 무시) — 같은 주소의 행 중 하나라도 그러면 me. 지금 메일함({@link #folderScope})의 메일 id 는 최신
   * {@link #CONVERSATION_FOLDER_IDS_CAP}(200)통만 오래된 순으로 모은다 — 웹이 이 id 들로 대화 단위 옮기기·지우기를 하므로 다른
   * 메일함(보낸편지함 등)의 메일은 담지 않는다. 현재 메일함은 항상 이 범위 안이다.
   */
  private Map<String, ConversationAcc> conversationStats(
      long accountId,
      String accountAddress,
      String folderName,
      List<String> threads,
      List<Long> repIds) {
    Set<Long> reps = Set.copyOf(repIds);
    String mine = MailAddresses.normalize(accountAddress);
    // 보낸편지함·지금 메일함 여부는 폴더 행 조건(folderRowScope)으로 계산한다(WP-2984 리뷰) — 아래 WHERE 가 앱 발송본의 서버 사본을
    // 이미 빼므로(notAppSentCopy) 남은 행에서 folderScope 의 메일 단위 조건은 늘 참이라 같은 값이고, 하위 쿼리가 없어 select·FILTER·
    // PARTITION BY 에 여러 번 써도 행마다 상관 NOT EXISTS 가 다시 돌지 않는다.
    Condition inSentCond = folderRowScope(EmailFolderRepository.LOCAL_SENT);
    Condition inFolderCond = folderRowScope(folderName);
    Field<Boolean> inSent = DSL.field(inSentCond).as("in_sent");
    Field<Boolean> inFolder = DSL.field(inFolderCond).as("in_folder");
    // 대화(thread_id)별 창 함수 — 수·안 읽음·지금 메일함 수는 행을 다 읽지 않고 DB 가 센다(WP-2984).
    Field<Integer> cnt = DSL.count().over().partitionBy(EMAIL_MESSAGE.THREAD_ID).as("cnt");
    Field<Boolean> anyUnread =
        DSL.boolOr(DSL.coalesce(EMAIL_MESSAGE.SEEN, false).isFalse())
            .over()
            .partitionBy(EMAIL_MESSAGE.THREAD_ID)
            .as("any_unread");
    Field<Integer> folderCnt =
        DSL.count()
            .filterWhere(inFolderCond)
            .over()
            .partitionBy(EMAIL_MESSAGE.THREAD_ID)
            .as("folder_cnt");
    // 오래된 순 번호 — 최신순 번호는 cnt - rn_old + 1 이다((received_at, id) 는 전순서라 거꾸로 세면 정확히 같다)
    Field<Integer> rnOld =
        DSL.rowNumber()
            .over()
            .partitionBy(EMAIL_MESSAGE.THREAD_ID)
            .orderBy(EMAIL_MESSAGE.RECEIVED_AT.asc().nullsFirst(), EMAIL_MESSAGE.ID.asc())
            .as("rn_old");
    // 지금 메일함 메일의 최신순 번호 — 상한 이하(최신 200통)만 id 로 모은다
    Field<Integer> rnFolder =
        DSL.rowNumber()
            .over()
            .partitionBy(EMAIL_MESSAGE.THREAD_ID, DSL.field(inFolderCond))
            .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(), EMAIL_MESSAGE.ID.desc())
            .as("rn_folder");
    Table<?> t =
        dsl.select(
                EMAIL_MESSAGE.ID,
                EMAIL_MESSAGE.THREAD_ID,
                EMAIL_MESSAGE.FROM_ADDRESS,
                EMAIL_MESSAGE.FROM_NAME,
                EMAIL_MESSAGE.RECEIVED_AT,
                inSent,
                inFolder,
                cnt,
                anyUnread,
                folderCnt,
                rnOld,
                rnFolder)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_MESSAGE.THREAD_ID.in(threads))
            .and(allMailboxesScope())
            .and(notAppSentCopy())
            .asTable("s");
    Field<Long> fId = t.field(EMAIL_MESSAGE.ID);
    Field<String> fThread = t.field(EMAIL_MESSAGE.THREAD_ID);
    Field<String> fAddress = t.field(EMAIL_MESSAGE.FROM_ADDRESS);
    Field<String> fName = t.field(EMAIL_MESSAGE.FROM_NAME);
    Field<Boolean> fInSent = t.field("in_sent", Boolean.class);
    Field<Boolean> fInFolder = t.field("in_folder", Boolean.class);
    Field<Integer> fCnt = t.field("cnt", Integer.class);
    Field<Boolean> fAnyUnread = t.field("any_unread", Boolean.class);
    Field<Integer> fFolderCnt = t.field("folder_cnt", Integer.class);
    Field<Integer> fRnOld = t.field("rn_old", Integer.class);
    Field<Integer> fRnFolder = t.field("rn_folder", Integer.class);
    Map<String, ConversationAcc> out = new LinkedHashMap<>();
    // 바깥: 메일함 id 대상(지금 메일함 최신 200통)과 참여자 훑기 대상(양 끝 상한 — 오래된 순 번호가 상한 이하이거나 최신순 번호
    // cnt - rn_old + 1 이 상한 이하 — 과 대표 메일)만 남기고, 오래된 순으로 읽는다. 행이 어느 대상인지는 Java 에서 같은 번호로 다시 가른다.
    dsl.select(
            fId,
            fThread,
            fAddress,
            fName,
            fInSent,
            fInFolder,
            fCnt,
            fAnyUnread,
            fFolderCnt,
            fRnOld,
            fRnFolder)
        .from(t)
        .where(
            fInFolder
                .isTrue()
                .and(fRnFolder.le(CONVERSATION_FOLDER_IDS_CAP))
                .or(fRnOld.le(CONVERSATION_PARTICIPANT_END_CAP))
                .or(fCnt.minus(fRnOld).lt(CONVERSATION_PARTICIPANT_END_CAP))
                .or(fId.in(repIds)))
        .orderBy(t.field(EMAIL_MESSAGE.RECEIVED_AT).asc().nullsFirst(), fId.asc())
        .forEach(
            r -> {
              ConversationAcc acc = out.computeIfAbsent(r.get(fThread), k -> new ConversationAcc());
              // 수·안 읽음·메일함 전체 수는 대화 전체 기준 집계 — 어느 행에서 읽어도 같은 값
              int count = r.get(fCnt);
              acc.count = count;
              acc.unread = Boolean.TRUE.equals(r.get(fAnyUnread));
              acc.folderCount = r.get(fFolderCnt);
              boolean inFolderRow = Boolean.TRUE.equals(r.get(fInFolder));
              if (inFolderRow && r.get(fRnFolder) <= CONVERSATION_FOLDER_IDS_CAP) {
                acc.folderIds.add(r.get(fId));
              }
              // 참여자 훑기 대상 — 오래된 쪽 상한 안(rn_old)·최신 쪽 상한 안(최신순 번호 = cnt - rn_old + 1)·대표 메일
              int rnOldRow = r.get(fRnOld);
              boolean participantRow =
                  rnOldRow <= CONVERSATION_PARTICIPANT_END_CAP
                      || count - rnOldRow < CONVERSATION_PARTICIPANT_END_CAP
                      || reps.contains(r.get(fId));
              if (!participantRow) {
                return; // 참여자 훑기 대상(양 끝·대표) 밖의 행은 메일함 id 용으로만 읽었다
              }
              String address = r.get(fAddress);
              if (address == null || address.isBlank()) {
                return; // 보낸 사람 주소가 없으면 참여자로 세지 않는다
              }
              String key = MailAddresses.normalize(address);
              boolean me = Boolean.TRUE.equals(r.get(fInSent)) || key.equals(mine);
              MailConversationInfo.Participant seen = acc.people.get(key);
              if (seen == null) {
                acc.people.put(
                    key, new MailConversationInfo.Participant(address.trim(), r.get(fName), me));
              } else if (me && !seen.me()) {
                // 같은 주소의 다른 메일이 내 메일이면 me 로 올린다(첫 등장 위치·표기는 유지)
                acc.people.put(
                    key, new MailConversationInfo.Participant(seen.address(), seen.name(), true));
              }
            });
    return out;
  }

  /**
   * 별표 모아 보기 범위(WP-1742) — 계정 · 별표 · 「모든 메일함」({@link #allMailboxesScope()}: 받은편지함·보낸편지함 범위·보관·사용자
   * 메일함). 휴지통(역할 TRASH)과 휴지통·스팸 이름의 메일함은 허용 목록에 없어 빠지고, 보낸편지함은 앱 발송본의 서버 사본이 겹치지 않는다(WP-950). 목록과
   * 사이드바 수({@link #countFlagged})가 같은 술어를 써서 어긋나지 않게 한다. EMAIL_FOLDER 조인을 전제한다.
   */
  public static Condition flaggedScope(long accountId) {
    return EMAIL_MESSAGE
        .ACCOUNT_ID
        .eq(accountId)
        .and(EMAIL_MESSAGE.FLAGGED.isTrue())
        .and(allMailboxesScope());
  }

  /**
   * 별표 모아 보기 목록(WP-1742) — {@link #flaggedScope} 의 메일을 일반 목록과 같은 정렬(received_at DESC NULLS LAST, id
   * DESC)·커서로 읽고, 메일마다 원래 메일함 이름(folderName)을 채운다. unreadOnly·query 는 일반 목록과 같은 술어. 소유 검증은 호출 측.
   */
  public List<EmailMessageSummary> listFlagged(
      long accountId, String query, boolean unreadOnly, MailListCursor cursor, int limit) {
    Condition where = flaggedScope(accountId);
    if (unreadOnly) {
      where = where.and(EMAIL_MESSAGE.SEEN.isFalse());
    }
    if (query != null && !query.isBlank()) {
      where = where.and(searchTermCondition(query));
    }
    if (cursor != null) {
      where = where.and(afterCursor(cursor));
    }
    return fetchSummaries(where, true, limit);
  }

  /** 별표 모아 보기의 메일 수(WP-1742) — 목록과 같은 {@link #flaggedScope}, 읽음 여부 무관. 사이드바 「별표」 옆 숫자. */
  public long countFlagged(long accountId) {
    return dsl.fetchCount(
        dsl.selectOne()
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(flaggedScope(accountId)));
  }

  /**
   * 행에 원래 메일함(표시 이름·id·역할)을 붙인다(WP-1742). 앱 발송 기록(LOCAL_SENT)은 서버 메일함이 아니라 id 를 싣지 않는다 — 화면이 그 id 로
   * 메일함 보기를 열거나 옮기기 대상을 고르지 않게. 역할은 받은·보낸편지함까지 채운 {@link MailFolderLabels#role}.
   */
  private static EmailMessageSummary withFolderOf(EmailMessageSummary row, Record r) {
    String name = r.get(EMAIL_FOLDER.NAME);
    String role = r.get(EMAIL_FOLDER.ROLE);
    boolean serverSent = Boolean.TRUE.equals(r.get(EMAIL_FOLDER.SERVER_SENT));
    Long folderId =
        EmailFolderRepository.LOCAL_SENT.equals(name) && !serverSent
            ? null
            : r.get(EMAIL_FOLDER.ID);
    return row.withFolder(
        MailFolderLabels.label(name, r.get(EMAIL_FOLDER.DISPLAY_NAME), role, serverSent),
        folderId,
        MailFolderLabels.role(name, role, serverSent));
  }

  /**
   * 목록 한 페이지 읽기(WP-1742 에서 listByAccount 본문을 추출) — 목록 행 컬럼·조인·정렬·limit 을 한 곳에 둔다. withFolderName 이면
   * 메일함 컬럼을 함께 읽어 folderName·folderId·folderRole 을 채운다(여러 메일함을 섞는 목록만 — 일반 목록은 null).
   */
  private List<EmailMessageSummary> fetchSummaries(
      Condition where, boolean withFolderName, int limit) {
    List<SelectFieldOrAsterisk> fields =
        new ArrayList<>(
            List.of(
                EMAIL_MESSAGE.ID,
                EMAIL_MESSAGE.ACCOUNT_ID,
                EMAIL_MESSAGE.THREAD_ID,
                EMAIL_MESSAGE.FROM_ADDRESS,
                EMAIL_MESSAGE.FROM_NAME,
                EMAIL_CONTENT.SUBJECT, // content 에서 읽음
                verified(EMAIL_CONTENT.SNIPPET), // content 에서 읽음
                // WP-2029 기밀 발송 표시. WP-2030: 받은 메일도 동기화 때 헤더로 판정해 저장하므로
                // verified() 를 쓰지 않는다 — 본문 적재 전에도 배지를 보여야 한다.
                // 기밀 여부는 본문 유래 값이 아니라 발신 측 헤더로 정한 메타라 위조 메일이 다른 사람 본문을 여는 경로가 아니다
                EMAIL_CONTENT.CONFIDENTIAL,
                EMAIL_MESSAGE.RECEIVED_AT,
                EMAIL_MESSAGE.SEEN,
                EMAIL_MESSAGE.FLAGGED, // WP-1741 별표
                EMAIL_MESSAGE.HAS_ATTACHMENT,
                effectiveCategoryField(), // WP-1341: 유효 분류(직접 > 개인 비서 > 검증된 공용)
                EMAIL_MESSAGE.AI_NEEDS_REPLY,
                categoryPendingField(), // WP-186: 분류 전 배지
                categoryFailedField(), // WP-1347: 분류 최종 실패(배지 title)
                categoryByMeField())); // WP-1341: 내가 정한 분류
    if (withFolderName) {
      // WP-1742: 원래 메일함 이름 판정용 메일함 컬럼(이미 조인한 EMAIL_FOLDER 라 추가 비용 없음)
      fields.addAll(
          List.of(
              EMAIL_FOLDER.ID,
              EMAIL_FOLDER.NAME,
              EMAIL_FOLDER.DISPLAY_NAME,
              EMAIL_FOLDER.ROLE,
              EMAIL_FOLDER.SERVER_SENT));
    }
    return dsl.select(fields)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT) // subject·snippet 을 content 에서 읽기 위한 LEFT JOIN
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(where)
        .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(), EMAIL_MESSAGE.ID.desc())
        .limit(limit)
        .fetch(
            r -> {
              EmailMessageSummary row = toSummary(r);
              return withFolderName ? withFolderOf(row, r) : row;
            });
  }

  /**
   * 통합 검색(WP-1359)의 전 메일함 검색 한 행 — 메일과 그 메일이 든 메일함(이름·역할·서버 보낸편지함 여부)·받는 사람 헤더.
   *
   * @param folderRole 서버 메일함 역할("ARCHIVE"|"USER"), 받은편지함·보낸편지함이면 null
   * @param serverSent 서버 보낸편지함을 동기화한 메일함인지
   * @param toAddresses 저장된 받는 사람 헤더(IMAP 은 표시 이름 포함, Graph 는 주소만 ", " 로 이음)
   */
  public record AllFolderSearchRow(
      long id,
      long accountId,
      String subject,
      String snippet,
      String fromAddress,
      String fromName,
      Instant receivedAt,
      long folderId,
      String folderName,
      String folderDisplayName,
      String folderRole,
      boolean serverSent,
      String toAddresses) {}

  /**
   * 「모든 메일함」 범위(EMAIL_FOLDER 조인 필요) — 받은편지함 · 보낸편지함 범위(folderScope("SENT"), 앱 발송본의 서버 사본 제외 WP-950)
   * · 역할이 보관함·사용자인 서버 메일함 중 표시 이름이 휴지통·스팸이 아닌 것. 통합 검색(WP-1359)과 드라이브 「첨부 모아보기」의 메일 첨부(WP-1392)가 같은
   * 범위를 쓰도록 한 곳에 둔다. 허용 목록이라 저장되지 않아야 할 메일함이 어떤 경로로 생겨도 새지 않는다.
   */
  public static Condition allMailboxesScope() {
    Condition inbox =
        EMAIL_FOLDER
            .NAME
            .eq("INBOX")
            .and(EMAIL_FOLDER.ROLE.isNull())
            .and(EMAIL_FOLDER.SERVER_SENT.isFalse());
    // 표시 이름(IMAP 은 마지막 경로 조각, Graph 는 displayName)이 휴지통·스팸 이름이면 뺀다.
    Field<String> label =
        DSL.lower(DSL.trim(DSL.coalesce(EMAIL_FOLDER.DISPLAY_NAME, EMAIL_FOLDER.NAME)));
    Condition serverBox =
        EMAIL_FOLDER
            .ROLE
            .in("ARCHIVE", "USER")
            .and(EMAIL_FOLDER.SERVER_SENT.isFalse())
            .and(label.notIn(ImapFolderClassifier.TRASH_OR_JUNK_NAMES));
    return inbox.or(folderScope(EmailFolderRepository.LOCAL_SENT)).or(serverBox);
  }

  /**
   * 통합 검색(WP-1359) — 사용자 본인의 활성 계정 전부에서 휴지통·스팸·임시보관함을 뺀 모든 메일함(받은편지함·보낸편지함·보관함·사용자 메일함)의 메일을 검색어로
   * 찾아 최신순(received_at DESC NULLS LAST, id DESC)으로 limit 건 돌려준다. cursor 가 있으면 그 행 다음부터.
   *
   * <p>메일함은 허용 목록으로 고른다(받은편지함 · 보낸편지함 범위 · 역할이 있는 서버 메일함) — 저장되지 않아야 할 메일함이 어떤 경로로 생겨도 새지 않게 한다.
   * 보낸편지함은 메일함 화면과 같은 folderScope("SENT")라 앱 발송본의 서버 사본은 빠진다(WP-950). 휴지통·스팸은 원래 저장되지 않지만, 깊은 경로에
   * 사용자 메일함으로 저장된 「고객사/Trash」 같은 이름은 여기서 한 번 더 거른다. 임시보관함은 별도 표(mail_draft)라 대상이 아니다.
   */
  public List<AllFolderSearchRow> searchAllFolders(
      long userId, String query, MailListCursor cursor, int limit) {
    Condition where =
        EMAIL_ACCOUNT
            .USER_ID
            .eq(userId)
            .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
            .and(allMailboxesScope())
            .and(searchTermCondition(query));
    if (cursor != null) {
      where = where.and(afterCursor(cursor));
    }
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_CONTENT.SUBJECT,
            verified(EMAIL_CONTENT.SNIPPET), // 검증 전 공유 본문 유래 값은 숨긴다(WP-130)
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.FROM_NAME,
            EMAIL_MESSAGE.RECEIVED_AT,
            EMAIL_FOLDER.ID,
            EMAIL_FOLDER.NAME,
            EMAIL_FOLDER.DISPLAY_NAME,
            EMAIL_FOLDER.ROLE,
            EMAIL_FOLDER.SERVER_SENT,
            EMAIL_MESSAGE.TO_ADDRESSES)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(where)
        .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(), EMAIL_MESSAGE.ID.desc())
        .limit(limit)
        .fetch(
            r -> {
              OffsetDateTime received = r.get(EMAIL_MESSAGE.RECEIVED_AT);
              return new AllFolderSearchRow(
                  r.get(EMAIL_MESSAGE.ID),
                  r.get(EMAIL_MESSAGE.ACCOUNT_ID),
                  r.get(EMAIL_CONTENT.SUBJECT),
                  r.get(EMAIL_CONTENT.SNIPPET),
                  r.get(EMAIL_MESSAGE.FROM_ADDRESS),
                  r.get(EMAIL_MESSAGE.FROM_NAME),
                  received == null ? null : received.toInstant(),
                  r.get(EMAIL_FOLDER.ID),
                  r.get(EMAIL_FOLDER.NAME),
                  r.get(EMAIL_FOLDER.DISPLAY_NAME),
                  r.get(EMAIL_FOLDER.ROLE),
                  Boolean.TRUE.equals(r.get(EMAIL_FOLDER.SERVER_SENT)),
                  r.get(EMAIL_MESSAGE.TO_ADDRESSES));
            });
  }

  /**
   * 홈 위젯용 — 사용자 본인 INBOX 의 안읽은 메일 건수. 소유 검증을 위해 email_account 와 조인(user_id = callerId, 비활성 제외)하고,
   * INBOX 스코프를 위해 email_folder 와 조인(folder.name = 'INBOX')한다. seen = false 만 집계.
   */
  public long countUnread(long callerId) {
    return dsl.fetchCount(
        dsl.selectOne()
            .from(EMAIL_MESSAGE)
            .join(EMAIL_ACCOUNT)
            .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_ACCOUNT.USER_ID.eq(callerId))
            .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
            .and(EMAIL_FOLDER.NAME.eq("INBOX"))
            .and(EMAIL_MESSAGE.SEEN.isFalse()));
  }

  /**
   * 홈 위젯용 — 사용자 본인 INBOX 의 "회신 필요" 메일 건수(#474).
   *
   * <p>countUnread 와 동일한 소유·INBOX 조건에 needsReplyCondition()(AI 판정 true + 안 읽음)을 적용한다. pending(null)
   * 과 false 는 제외된다 — isTrue() 가 null-safe FALSE 처리를 포함한다.
   */
  public long countNeedsReply(long callerId) {
    return dsl.fetchCount(
        dsl.selectOne()
            .from(EMAIL_MESSAGE)
            .join(EMAIL_ACCOUNT)
            .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_ACCOUNT.USER_ID.eq(callerId))
            .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
            .and(EMAIL_FOLDER.NAME.eq("INBOX"))
            .and(needsReplyCondition())); // WP-146: 회신필요 단일 술어
  }

  /**
   * 홈 위젯용 — 사용자 본인 INBOX 의 최근 안읽은 메일 N건(최신순). countUnread 와 동일한 소유·INBOX·seen=false 필터를 쓰고,
   * listByAccount 의 select 컬럼/정렬/매퍼(toSummary)를 그대로 재사용해 DTO 를 동일하게 만든다.
   *
   * <p>Task6: subject·snippet 을 email_content LEFT JOIN 으로 읽는다.
   */
  public List<EmailMessageSummary> listRecentUnread(long callerId, int limit) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_MESSAGE.THREAD_ID,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.FROM_NAME,
            EMAIL_CONTENT.SUBJECT, // content 에서 읽음
            verified(EMAIL_CONTENT.SNIPPET), // content 에서 읽음
            // WP-2029 기밀 발송 표시. WP-2030: 받은 메일도 동기화 때 헤더로 판정해 저장하므로
            // verified() 를 쓰지 않는다 — 본문 적재 전에도 배지를 보여야 한다.
            // 기밀 여부는 본문 유래 값이 아니라 발신 측 헤더로 정한 메타라 위조 메일이 다른 사람 본문을 여는 경로가 아니다
            EMAIL_CONTENT.CONFIDENTIAL,
            EMAIL_MESSAGE.RECEIVED_AT,
            EMAIL_MESSAGE.SEEN,
            EMAIL_MESSAGE.FLAGGED, // WP-1741 별표
            EMAIL_MESSAGE.HAS_ATTACHMENT,
            effectiveCategoryField(), // WP-1341: 유효 분류(직접 > 개인 비서 > 검증된 공용)
            EMAIL_MESSAGE.AI_NEEDS_REPLY,
            categoryPendingField(), // WP-186: 분류 전 배지
            categoryFailedField(), // WP-1347: 분류 최종 실패(배지 title)
            categoryByMeField()) // WP-1341: 내가 정한 분류
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT) // subject·snippet 을 content 에서 읽기 위한 LEFT JOIN
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_ACCOUNT.USER_ID.eq(callerId))
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .and(EMAIL_FOLDER.NAME.eq("INBOX"))
        .and(EMAIL_MESSAGE.SEEN.isFalse())
        // 회신필요(needsReplyCondition — 기간 포함) 우선 → 최신순. 적은 회신필요 메일이 항상 상위 N 에 끼게 해
        // 홈 위젯/필터가 전역 needsReplyCount 와 어긋나지 않도록 한다(분류 off 면 전부 해당 없음 → 최신순).
        .orderBy(
            DSL.when(needsReplyCondition(), 1).otherwise(0).desc(),
            EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(),
            EMAIL_MESSAGE.ID.desc())
        .limit(limit)
        .fetch(this::toSummary);
  }

  /**
   * 새 메일 OS 푸시 후보 한 건(WP-1739) — 제목·자동발송 판정값은 email_content 에 있어 함께 읽고, 분류는 목록 화면과 같은 유효 분류 ({@link
   * #effectiveCategory()})를 쓴다.
   */
  public record InboxPushCandidate(
      long id,
      String senderName,
      String senderAddress,
      String subject,
      String category,
      boolean autoGenerated) {}

  /**
   * 새 메일 OS 푸시 후보(WP-1739) — 같은 계정 받은편지함에서 {@code id > afterId} 인 안 읽은 메일을 id 내림차순 {@code limit} 건.
   * 동기화 전에 부른 {@link #maxInboxId} 경계 이후로 들어온 행만 「새 메일」로 본다.
   *
   * <p>받은편지함 판정은 목록 조회와 같은 {@link #folderScope}("INBOX") — 이름 그대로(INBOX) + 서버 보낸편지함 아님. 범위는
   * accountId 로만 고정해 타 계정 메일이 새지 않는다(테넌트 격리는 RLS). 안 읽은 메일만 — 이미 읽은 메일을 새 메일로 또 알리지 않는다.
   */
  public List<InboxPushCandidate> findNewUnreadInbox(long accountId, long afterId, int limit) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.FROM_NAME,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_CONTENT.SUBJECT, // subject 는 email_content 에서 읽음
            effectiveCategoryField(), // 목록과 같은 유효 분류(직접 > 개인 비서 > 검증된 공용)
            EMAIL_CONTENT.AUTO_GENERATED)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(folderScope("INBOX"))
        .and(EMAIL_MESSAGE.SEEN.isFalse())
        .and(EMAIL_MESSAGE.ID.gt(afterId))
        .orderBy(EMAIL_MESSAGE.ID.desc())
        .limit(limit)
        .fetch(
            r ->
                new InboxPushCandidate(
                    r.get(EMAIL_MESSAGE.ID),
                    r.get(EMAIL_MESSAGE.FROM_NAME),
                    r.get(EMAIL_MESSAGE.FROM_ADDRESS),
                    r.get(EMAIL_CONTENT.SUBJECT),
                    r.get(EFFECTIVE_CATEGORY, String.class),
                    Boolean.TRUE.equals(r.get(EMAIL_CONTENT.AUTO_GENERATED))));
  }

  /**
   * 받은편지함 최대 메일 id — 행이 없으면 0(WP-1739). Task 4 가 동기화 전에 불러 두었다가, 동기화 후 이 id 보다 큰 행만 {@link
   * #findNewUnreadInbox} 후보로 삼는다(경계는 같은 folderScope("INBOX") 기준이라 어긋나지 않는다). 읽음 여부는 여기서 세지 않고 —
   * 백필·과거 미읽음 메일이 경계 밖에 남아도 동기화로 새로 들어온 메일만 새 메일로 친다.
   */
  public long maxInboxId(long accountId) {
    Long max =
        dsl.select(DSL.max(EMAIL_MESSAGE.ID))
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(folderScope("INBOX"))
            .fetchOne(0, Long.class);
    return max == null ? 0L : max;
  }

  /**
   * 로컬에서 작성한 보낸메일 1건 저장(imap_uid=NULL, seen=true). 생성된 id 반환.
   *
   * <p>본문은 envelope 에 직접 저장하지 않고 email_content 에 기록한 뒤 content_id 로 연결한다(수신 sync 경로와 동일). 보낸메일은 전송
   * 시점에 본문이 확정되므로 findOrCreate 직후 updateBody 를 호출해 즉시 적재한다.
   */
  public long insertSent(long accountId, long folderId, OutgoingMail m) {
    return insertSentRow(accountId, folderId, m).messageId();
  }

  /** 보낸 메일 행과 그 전용 content id(WP-574 — 첨부 기록이 다시 조회하지 않게). */
  public record SentRow(long messageId, long contentId) {}

  /** {@link #insertSent} 와 같되 전용 content id 도 돌려준다. */
  public SentRow insertSentRow(long accountId, long folderId, OutgoingMail m) {
    Instant sentAt = m.sentAt();

    // 보낸메일용 ParsedMessage: imapUid=0(사용하지 않음), 첨부 빈 목록
    // threadId 는 OutgoingMail 에서 이미 설정된 값 사용(null 가능 — content 는 허용)
    ParsedMessage sentAsMsg =
        new ParsedMessage(
            0L,
            m.messageId(),
            m.threadId() != null ? m.threadId() : "sent:" + m.messageId(),
            m.inReplyTo(),
            m.references(),
            m.fromAddress(),
            m.fromName(),
            joinOrNull(m.to()),
            joinOrNull(m.cc()),
            m.subject(),
            sentAt,
            sentAt,
            true,
            false,
            null, // 본문은 아래 updateBody 로 적재
            null,
            null,
            List.of());

    // 본문 즉시 적재(보낸메일은 전송 시점에 본문 확정)
    long tenantId = requireTenantId();
    // WP-130: 수신 사본과 공유하지 않는 전용 content — 아래 updateBody 는 첫 적재자 선점 없이 무조건 기록하므로 전용이어야 안전하다
    long contentId = contentRepo.createDedicated(tenantId, sentAsMsg);
    contentRepo.updateBody(contentId, m.bodyText(), m.bodyHtml(), m.snippet());
    // WP-1364: 이 앱이 보낸 메일이라 X-Mailer 를 붙였다 — 서버에서 동기화된 보낸 사본과 같게 표시를 세운다
    contentRepo.markSentByGeniaWorks(contentId);
    // WP-2029: 기밀로 보낸 메일이면 보낸 사본에도 표시 — 제목은 m.subject() 가 이미 머리말 적용본이다
    if (m.confidential()) {
      contentRepo.markConfidential(contentId);
    }

    long messageId =
        dsl.insertInto(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.ACCOUNT_ID, accountId)
            .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
            .set(EMAIL_MESSAGE.IMAP_UID, (Long) null)
            .set(EMAIL_MESSAGE.MESSAGE_ID, m.messageId())
            .set(EMAIL_MESSAGE.THREAD_ID, m.threadId())
            .set(EMAIL_MESSAGE.IN_REPLY_TO, m.inReplyTo())
            .set(EMAIL_MESSAGE.MAIL_REFERENCES, m.references())
            .set(EMAIL_MESSAGE.FROM_ADDRESS, m.fromAddress())
            .set(EMAIL_MESSAGE.FROM_NAME, m.fromName())
            .set(EMAIL_MESSAGE.TO_ADDRESSES, joinOrNull(m.to()))
            .set(EMAIL_MESSAGE.CC_ADDRESSES, joinOrNull(m.cc()))
            .set(EMAIL_MESSAGE.BCC_ADDRESSES, joinOrNull(m.bcc()))
            // subject 는 email_content.subject 에 저장(Task9: envelope 중복 제거)
            .set(EMAIL_MESSAGE.SENT_AT, toOffset(sentAt))
            .set(EMAIL_MESSAGE.RECEIVED_AT, toOffset(sentAt))
            .set(EMAIL_MESSAGE.SEEN, true)
            .set(EMAIL_MESSAGE.HAS_ATTACHMENT, false)
            .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
            // 본문을 직접 기록한 전용 content — 적재·검증 완료로 표시해야 본문이 노출된다(WP-130 verified)
            .set(EMAIL_MESSAGE.FETCHED_AT, OffsetDateTime.now())
            .returning(EMAIL_MESSAGE.ID)
            .fetchOne()
            .get(EMAIL_MESSAGE.ID);
    // WP-1364 후속: 같은 테넌트 수신자가 이 보낸 사본 저장보다 먼저 본문을 적재했으면 그 사본도 표시한다(Exchange 는 X-Mailer 를 지운다)
    contentRepo.markReceivedCopiesOfOwnSent(contentId, m.messageId());
    return new SentRow(messageId, contentId);
  }

  /** 답장 헤더/스레드 구성용 부모 컨텍스트(thread_id, 부모 Message-ID, 부모 References). 소유 검증 포함. */
  public Optional<ReplyContext> findReplyContextByIdAndUser(long userId, long messageId) {
    return dsl.select(
            EMAIL_MESSAGE.THREAD_ID, EMAIL_MESSAGE.MESSAGE_ID, EMAIL_MESSAGE.MAIL_REFERENCES)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .fetchOptional(
            r ->
                new ReplyContext(
                    r.get(EMAIL_MESSAGE.THREAD_ID),
                    r.get(EMAIL_MESSAGE.MESSAGE_ID),
                    r.get(EMAIL_MESSAGE.MAIL_REFERENCES)));
  }

  /**
   * 채팅 앱 링크 카드용 메일 머리(WP-1236) — 제목·보낸 사람·날짜만 저장된 행에서 읽는다(본문 IMAP 적재 없음). 소유 판정은 상세
   * 조회(findDetailByIdAndUser)와 같다 — 계정 주인이고 계정이 꺼지지 않았을 때만. 타인/없음이면 empty.
   */
  public Optional<MailLinkCard> findLinkCardByIdAndUser(long userId, long messageId) {
    return dsl.select(
            EMAIL_CONTENT.SUBJECT, // subject 는 email_content 에서 읽음(Task9)
            EMAIL_MESSAGE.FROM_NAME,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.SENT_AT,
            EMAIL_MESSAGE.RECEIVED_AT)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .fetchOptional(
            r -> {
              // Date 헤더가 없거나 깨진 메일은 sent_at 이 비어 있다 — 받은 시각으로 대신한다.
              OffsetDateTime at =
                  r.get(EMAIL_MESSAGE.SENT_AT) != null
                      ? r.get(EMAIL_MESSAGE.SENT_AT)
                      : r.get(EMAIL_MESSAGE.RECEIVED_AT);
              return new MailLinkCard(
                  r.get(EMAIL_CONTENT.SUBJECT),
                  r.get(EMAIL_MESSAGE.FROM_NAME),
                  r.get(EMAIL_MESSAGE.FROM_ADDRESS),
                  at == null ? null : at.toInstant());
            });
  }

  /** 앱 링크 카드용 메일 머리(WP-1236). subject·fromName·fromAddress·sentAt 은 비어 있을 수 있다. */
  public record MailLinkCard(String subject, String fromName, String fromAddress, Instant sentAt) {}

  /** 주소 리스트를 쉼표로 합침. 비어있으면 null(TEXT 컬럼). */
  private static String joinOrNull(List<String> addrs) {
    return (addrs == null || addrs.isEmpty()) ? null : String.join(", ", addrs);
  }

  /**
   * 메시지 단건 상세(본문 + 첨부 메타). 소유 검증을 위해 email_account 와 조인해 account.user_id = userId 인 경우만 반환. 타인/없음이면
   * empty(컨트롤러에서 404).
   *
   * <p>Task5(부분 Task6): 본문은 email_content LEFT JOIN 으로 읽는다 — lazy fetch 이후
   * email_message.body_text/html 이 미설정된 경우에도 content 에서 올바른 본문을 반환한다. Task6 에서 나머지 reader 도 동일하게
   * 마이그레이션 예정.
   */
  public Optional<EmailMessageDetail> findDetailByIdAndUser(long userId, long messageId) {
    Optional<EmailMessageDetail> base =
        dsl.select(
                EMAIL_MESSAGE.ID,
                EMAIL_MESSAGE.THREAD_ID,
                EMAIL_MESSAGE.MESSAGE_ID,
                EMAIL_MESSAGE.FROM_ADDRESS,
                EMAIL_MESSAGE.FROM_NAME,
                EMAIL_MESSAGE.TO_ADDRESSES,
                EMAIL_MESSAGE.CC_ADDRESSES,
                EMAIL_MESSAGE.BCC_ADDRESSES,
                EMAIL_CONTENT.SUBJECT, // subject 는 email_content 에서 읽음(Task9)
                EMAIL_MESSAGE.SENT_AT,
                EMAIL_MESSAGE.RECEIVED_AT,
                EMAIL_MESSAGE.SEEN,
                EMAIL_MESSAGE.FLAGGED, // WP-1741 별표
                verified(EMAIL_CONTENT.BODY_TEXT),
                verified(EMAIL_CONTENT.BODY_HTML),
                effectiveCategoryField(), // WP-1341: 상세 분류 메뉴의 현재 분류
                categoryByMeField(),
                // WP-1364: 공유 content 의 속성이라 본문처럼 검증된 사본에만 보인다(WP-130)
                verified(EMAIL_CONTENT.SENT_BY_GENIA_WORKS),
                EMAIL_CONTENT.CONFIDENTIAL) // WP-2029·2030 동기화 때 판정한 메타 — verified 미적용
            .from(EMAIL_MESSAGE)
            .join(EMAIL_ACCOUNT)
            .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
            .leftJoin(EMAIL_CONTENT)
            .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
            .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
            .fetchOptional(r -> toDetail(r, List.of()));
    if (base.isEmpty()) {
      return base;
    }
    List<EmailAttachmentMeta> attachments = listAttachments(messageId);
    EmailMessageDetail d = base.get();
    return Optional.of(d.withAttachments(attachments));
  }

  /** 메시지의 첨부 메타 목록 — {@link #listAttachments(Collection)} 의 한 건 판(메일 상세 응답). */
  private List<EmailAttachmentMeta> listAttachments(long messageId) {
    return listAttachments(List.of(messageId)).getOrDefault(messageId, List.of());
  }

  /**
   * 여러 메시지의 첨부 메타 목록(message id → 첨부, 메일마다 ordinal 오름차순·없으면 뒤·다음 id).
   * filename/content_type/size_bytes 는 content_attachment(공유 manifest)에서 읽는다(Task5). V102 이후
   * email_attachment 에 메타 컬럼이 없으므로 폴백 없음 — manifest 미매핑 레거시 행은 null 메타로 반환된다. sizeBytes 는 실제 바이트
   * 추정치(WP-1329, {@link MailAttachmentSizes}). 메일 상세 응답과 드라이브 「첨부 모아보기」의 인라인 이미지 판정(WP-1392)이 같은
   * 값·순서를 쓴다 — 소유 검증은 호출자 몫이다. 첨부가 없는 메시지는 맵에 없다.
   */
  public Map<Long, List<EmailAttachmentMeta>> listAttachments(Collection<Long> messageIds) {
    Map<Long, List<EmailAttachmentMeta>> out = new LinkedHashMap<>();
    if (messageIds.isEmpty()) return out;
    dsl.select(
            EMAIL_ATTACHMENT.MESSAGE_ID,
            EMAIL_ATTACHMENT.ID,
            CONTENT_ATTACHMENT.FILENAME,
            CONTENT_ATTACHMENT.CONTENT_TYPE,
            CONTENT_ATTACHMENT.SIZE_BYTES,
            CONTENT_ATTACHMENT.MIME_CONTENT_ID,
            EMAIL_MESSAGE.IMAP_UID)
        .from(EMAIL_ATTACHMENT)
        .join(EMAIL_MESSAGE)
        .on(EMAIL_MESSAGE.ID.eq(EMAIL_ATTACHMENT.MESSAGE_ID))
        .leftJoin(CONTENT_ATTACHMENT)
        .on(CONTENT_ATTACHMENT.ID.eq(EMAIL_ATTACHMENT.CONTENT_ATTACHMENT_ID))
        .where(EMAIL_ATTACHMENT.MESSAGE_ID.in(messageIds))
        .orderBy(
            EMAIL_ATTACHMENT.MESSAGE_ID,
            EMAIL_ATTACHMENT.ORDINAL.asc().nullsLast(),
            EMAIL_ATTACHMENT.ID.asc())
        .forEach(
            r ->
                out.computeIfAbsent(r.get(EMAIL_ATTACHMENT.MESSAGE_ID), k -> new ArrayList<>())
                    .add(
                        new EmailAttachmentMeta(
                            r.get(EMAIL_ATTACHMENT.ID),
                            // WP-3474: 저장값은 원본 그대로라 내보낼 때 정리한다
                            MailAttachmentNames.display(r.get(CONTENT_ATTACHMENT.FILENAME)),
                            r.get(CONTENT_ATTACHMENT.CONTENT_TYPE),
                            // WP-1329: IMAP 수신 첨부는 저장 크기(base64 인코딩)를 실제 크기 추정으로 — 작성창 전달 칩·합계·보내기
                            // 잠금이
                            // 이 값을 쓴다
                            MailAttachmentSizes.estimatedRawBytes(
                                r.get(CONTENT_ATTACHMENT.SIZE_BYTES) == null
                                    ? 0L
                                    : r.get(CONTENT_ATTACHMENT.SIZE_BYTES),
                                r.get(EMAIL_MESSAGE.IMAP_UID) != null),
                            // 빈 문자열은 지연 백필의 내부 표시("확인했지만 없음", WP-68) — API 로는 "없음"(null)으로만 노출
                            emptyToNull(r.get(CONTENT_ATTACHMENT.MIME_CONTENT_ID)))));
    return out;
  }

  private static String emptyToNull(String v) {
    return v == null || v.isEmpty() ? null : v;
  }

  /** envelope 를 다른 content 로 옮긴다(WP-130 공유 content 분리). */
  public void repointContent(long messageId, long contentId) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .execute();
  }

  /**
   * per-envelope 본문 적재 완료 마커(V97). 이 envelope 의 본문/첨부 적재가 완료됐음을 기록한다. 공유
   * email_content.body_fetched_at 과 분리된 per-envelope 게이트로, 같은 content 를 공유하는 다른 수신자의 fetch 가 이
   * envelope 를 건너뛰지 않도록 보장한다.
   */
  public void markFetched(long messageId) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.FETCHED_AT, OffsetDateTime.now())
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .execute();
  }

  /**
   * WP-188 사용자가 읽음(또는 WP-1741 별표) 상태를 바꿀 때 재시도 상태를 초기화하는 SET 묶음 — 실패 횟수 0, 다음 시도 = 지금(DB 시각). 새 사용자
   * 조작은 지난 실패의 백오프를 기다리지 않고 바로 반영 대상이 되며, 이벤트가 큐 포화로 거절돼도 재시도 배치가 곧바로 줍는다.
   */
  private static Map<Field<?>, Object> resetPushRetry(PushColumns c) {
    Map<Field<?>, Object> m = new LinkedHashMap<>();
    m.put(c.attempts(), 0);
    m.put(c.nextAt(), DSL.currentOffsetDateTime());
    return m;
  }

  /**
   * 로컬 열람 읽음 처리 — seen=true 와 함께 seen_push_pending=true(원본 서버 반영 대기)로 업데이트. 이미 읽은 건은
   * 스킵(SEEN.isFalse 조건). 실제 갱신된 행 수(0|1)를 반환한다. 대기 표시는 서버 반영이 예외 없이 끝나거나 반영할 방법이 없을 때 {@link
   * #clearSeenPushPendingIn} 로 풀린다(WP-148, WP-187 조건부).
   */
  public int markSeen(long messageId) {
    return dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.SEEN, true)
        .set(EMAIL_MESSAGE.SEEN_PUSH_PENDING, true)
        .set(resetPushRetry(SEEN_PUSH))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_MESSAGE.SEEN.isFalse())
        .execute();
  }

  /** WP-187 안읽음으로 표시 — seen=false 와 원본 서버 반영 대기. 이미 안 읽은 행은 건너뛰고 갱신 행 수(0|1)를 돌려준다. */
  public int markUnseen(long messageId) {
    return dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.SEEN, false)
        .set(EMAIL_MESSAGE.SEEN_PUSH_PENDING, true)
        .set(resetPushRetry(SEEN_PUSH))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_MESSAGE.SEEN.isTrue())
        .execute();
  }

  /**
   * WP-1741 별표 켜기/끄기 — flagged 와 원본 서버 반영 대기(flagged_push_pending)를 함께 켜고 재시도 상태를 초기화한다. 이미 같은 값이면
   * 건너뛰고 갱신 행 수(0|1)를 돌려준다(멱등 — 알림·역동기화 없음).
   */
  public int markFlagged(long messageId, boolean flagged) {
    return dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.FLAGGED, flagged)
        .set(EMAIL_MESSAGE.FLAGGED_PUSH_PENDING, true)
        .set(resetPushRetry(FLAGGED_PUSH))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_MESSAGE.FLAGGED.ne(flagged))
        .execute();
  }

  /**
   * WP-187 보기 안의 안 읽은 메일 id 서브쿼리 — 폴더 이름 스코프(기본 INBOX, WP-960 서버 메일함). asOf 경계는 "이 DB 에 asOf 이전에
   * 들어옴"(created_at &lt;= asOf) 하나뿐이다: 다이얼로그가 열린 사이 동기화로 들어온 메일(수신 시각이 과거여도)이 보지도 않고 읽음 처리되는 것을
   * 막는다. 수신 시각은 경계에 쓰지 않는다 — 발신자가 정한 Date 헤더로 미래 시각이 들어올 수 있어, 사이드바 집계({@link
   * #countUnreadAggregate})에는 잡히는데 모두 읽음으로는 영영 지울 수 없는 행이 생기기 때문이다.
   */
  private Select<Record1<Long>> unreadInView(
      long accountId,
      String folderName,
      String category,
      boolean needsReply,
      String query,
      OffsetDateTime asOf) {
    return dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(viewCondition(accountId, folderName, query, true, category, needsReply))
        .and(EMAIL_MESSAGE.CREATED_AT.le(asOf));
  }

  /** WP-187 모두 읽음 확인 다이얼로그용 건수(받은편지함). */
  public long countUnreadInView(
      long accountId, String category, boolean needsReply, String query, OffsetDateTime asOf) {
    return countUnreadInView(accountId, "INBOX", category, needsReply, query, asOf);
  }

  /** 폴더를 지정한 모두 읽음 건수(WP-960 — 서버 메일함 보기). */
  public long countUnreadInView(
      long accountId,
      String folderName,
      String category,
      boolean needsReply,
      String query,
      OffsetDateTime asOf) {
    return dsl.fetchCount(unreadInView(accountId, folderName, category, needsReply, query, asOf));
  }

  /** WP-187 모두 읽음 — 보기 조건 ∧ asOf 경계 ∧ 안 읽음을 한 번에 읽음 + 반영 대기로 바꾸고 바뀐 id 를 돌려준다. */
  public List<Long> markAllSeenInView(
      long accountId, String category, boolean needsReply, String query, OffsetDateTime asOf) {
    return markAllSeenInView(accountId, "INBOX", category, needsReply, query, asOf);
  }

  /** 폴더를 지정한 모두 읽음(WP-960 — 서버 메일함 보기). */
  public List<Long> markAllSeenInView(
      long accountId,
      String folderName,
      String category,
      boolean needsReply,
      String query,
      OffsetDateTime asOf) {
    return dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.SEEN, true)
        .set(EMAIL_MESSAGE.SEEN_PUSH_PENDING, true)
        .set(resetPushRetry(SEEN_PUSH))
        .where(
            EMAIL_MESSAGE.ID.in(
                unreadInView(accountId, folderName, category, needsReply, query, asOf)))
        .and(EMAIL_MESSAGE.SEEN.isFalse())
        .returning(EMAIL_MESSAGE.ID)
        .fetch(EMAIL_MESSAGE.ID);
  }

  /** WP-188 반영 대기이면서 백오프가 끝난(또는 처음인) 행 조건. 시각은 DB now() 로 비교한다. 읽음·별표(WP-1741)를 속성별 컬럼으로 따로 센다. */
  private static Condition pushDue(PushColumns c) {
    return c.pending()
        .isTrue()
        .and(c.nextAt().isNull().or(c.nextAt().le(DSL.currentOffsetDateTime())));
  }

  /**
   * WP-188 계정의 "지금 반영할" 대기 행 — 읽음 또는 별표(WP-1741)가 반영 대기 ∧ 다음 시도 시각이 됐거나 비어 있음, id 순 최대 limit 건.
   * 메일·계정·폴더를 묶어 서버 식별자와 처리 시점의 값을 담는다 — 계정 리스를 쥔 뒤에 읽어야 늦게 도착한 옛 값이 최종값이 되지 않는다. 지금 반영할 속성만 값을 싣고
   * 나머지는 null 로 둔다(처리기가 바뀌지 않은 속성을 서버에 보내지 않게).
   */
  public List<SeenSyncItem> findDueSeenSyncItems(long accountId, int limit) {
    Field<Boolean> seenDue = DSL.field(pushDue(SEEN_PUSH)).as("seen_due");
    Field<Boolean> flaggedDue = DSL.field(pushDue(FLAGGED_PUSH)).as("flagged_due");
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_ACCOUNT.PROVIDER,
            EMAIL_MESSAGE.PROVIDER_MESSAGE_ID,
            EMAIL_MESSAGE.IMAP_UID,
            EMAIL_FOLDER.NAME,
            EMAIL_MESSAGE.SEEN,
            EMAIL_MESSAGE.FLAGGED,
            seenDue,
            flaggedDue)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(pushDue(SEEN_PUSH).or(pushDue(FLAGGED_PUSH)))
        .orderBy(EMAIL_MESSAGE.ID)
        .limit(limit)
        .fetch(
            r ->
                new SeenSyncItem(
                    r.get(EMAIL_MESSAGE.ID),
                    new ReadSyncLocator(
                        r.get(EMAIL_MESSAGE.ACCOUNT_ID),
                        MailProvider.valueOf(r.get(EMAIL_ACCOUNT.PROVIDER)),
                        r.get(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID),
                        r.get(EMAIL_MESSAGE.IMAP_UID),
                        r.get(EMAIL_FOLDER.NAME)),
                    Boolean.TRUE.equals(r.get(seenDue))
                        ? Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.SEEN))
                        : null,
                    Boolean.TRUE.equals(r.get(flaggedDue))
                        ? Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.FLAGGED))
                        : null));
  }

  /**
   * WP-187 조건부 대기 해제(묶음) — 서버에 보낸 값(pushedSeen)과 지금 seen 이 같은 행만 푼다. 그 사이 사용자가 다시 바꿨다면 표시를 유지해 다음
   * 반영이 새 값을 보낸다(마지막 상태로 수렴 — WP-188 에서 계정 리스로 반영이 직렬화되므로 "다음 반영"이 옛 반영을 앞지르지 않는다). 풀 때 재시도 상태도
   * 초기화한다. 보낸 값별로 한 번씩 호출한다. 빈 목록이면 쿼리 없이 0.
   */
  public int clearSeenPushPendingIn(Collection<Long> messageIds, boolean pushedSeen) {
    return clearPushPendingIn(SEEN_PUSH, messageIds, pushedSeen);
  }

  /**
   * WP-188 반영 실패 기록(묶음) — 보낸 값(pushedSeen)과 지금 seen 이 같은 대기 행만 대상으로 한다(그 사이 사용자가 바꿨다면 mark* 가 이미
   * 재시도 상태를 초기화했으므로 건드리지 않는다).
   *
   * <ol>
   *   <li>이번 실패로 횟수가 maxAttempts 에 닿는 행은 <b>포기</b> — 대기를 풀어 다음 동기화가 서버 값으로 맞추게 한다(사용자 승인 정책).
   *   <li>나머지는 횟수 +1, 다음 시도 = DB now() + min(2^이전횟수, 60)분(지수 백오프).
   * </ol>
   *
   * @return 포기한(대기를 푼) 행 수 — 호출 측이 경고 로그에 쓴다
   */
  public int recordSeenPushFailure(
      Collection<Long> messageIds, boolean pushedSeen, int maxAttempts) {
    return recordPushFailure(SEEN_PUSH, messageIds, pushedSeen, maxAttempts);
  }

  /**
   * WP-1741 별표 조건부 대기 해제(묶음) — {@link #clearSeenPushPendingIn} 과 같은 규칙을 별표 컬럼에 적용한다. 서버에 보낸
   * 값(pushedFlagged)과 지금 flagged 가 같은 행만 풀고 별표 재시도 상태를 초기화한다. 빈 목록이면 쿼리 없이 0.
   */
  public int clearFlaggedPushPendingIn(Collection<Long> messageIds, boolean pushedFlagged) {
    return clearPushPendingIn(FLAGGED_PUSH, messageIds, pushedFlagged);
  }

  /**
   * WP-1741 별표 대기 보류(묶음) — 메일함이 \Flagged 를 영구 저장하지 못해 별표를 앱 안에만 둘 때. 대기 표시는 남겨 동기화가 서버 값(별표 없음)으로
   * 로컬 별표를 지우지 않게 하고, 다음 시도 시각을 아주 먼 미래로 미뤄 재시도하지 않는다. 사용자가 별표를 다시 바꾸면 {@link #markFlagged} 가 시각을
   * 지금으로 되돌려 한 번 더 시도한다. 보낸 값(pushedFlagged)과 지금 값이 같은 대기 행만 대상이다. 빈 목록이면 쿼리 없이 0.
   */
  public int parkFlaggedPushIn(Collection<Long> messageIds, boolean pushedFlagged) {
    if (messageIds.isEmpty()) {
      return 0;
    }
    return dsl.update(EMAIL_MESSAGE)
        .set(FLAGGED_PUSH.attempts(), 0)
        // 'infinity' 는 JDBC → OffsetDateTime 변환이 불안정해 유한한 먼 미래(100년)로 둔다
        .set(FLAGGED_PUSH.nextAt(), DSL.field("now() + interval '100 years'", OffsetDateTime.class))
        .where(pushedPendingRows(FLAGGED_PUSH, messageIds, pushedFlagged))
        .execute();
  }

  /**
   * WP-1741 별표 반영 실패 기록(묶음) — {@link #recordSeenPushFailure} 와 같은 규칙(상한 도달 시 포기·그 밖은 지수 백오프)을 별표
   * 컬럼에 적용한다. 읽음 재시도 상태와는 독립이다.
   *
   * @return 포기한(대기를 푼) 행 수
   */
  public int recordFlaggedPushFailure(
      Collection<Long> messageIds, boolean pushedFlagged, int maxAttempts) {
    return recordPushFailure(FLAGGED_PUSH, messageIds, pushedFlagged, maxAttempts);
  }

  /**
   * 반영 결과를 적용할 행 조건 — 주어진 id 중 보낸 값(pushed)과 지금 값이 같고 아직 반영 대기인 행. 그 사이 사용자가 값을 바꿨다면 mark* 가 재시도
   * 상태를 새로 잡았으므로 대상에서 뺀다(WP-187·188, 별표는 WP-1741).
   */
  private static Condition pushedPendingRows(
      PushColumns c, Collection<Long> messageIds, boolean pushed) {
    return EMAIL_MESSAGE.ID.in(messageIds).and(c.value().eq(pushed)).and(c.pending().isTrue());
  }

  /** 조건부 대기 해제 공통 구현 — {@link #clearSeenPushPendingIn}·{@link #clearFlaggedPushPendingIn} 참조. */
  private int clearPushPendingIn(PushColumns c, Collection<Long> messageIds, boolean pushed) {
    if (messageIds.isEmpty()) {
      return 0;
    }
    return dsl.update(EMAIL_MESSAGE)
        .set(c.pending(), false)
        .set(c.attempts(), 0)
        .setNull(c.nextAt())
        .where(pushedPendingRows(c, messageIds, pushed))
        .execute();
  }

  /**
   * 반영 실패 기록 공통 구현 — {@link #recordSeenPushFailure} 참조. 상한에 닿는 행은 대기를 풀고(포기), 나머지는 지수 백오프로 다음 시도를
   * 미룬다.
   *
   * @return 포기한(대기를 푼) 행 수
   */
  private int recordPushFailure(
      PushColumns c, Collection<Long> messageIds, boolean pushed, int maxAttempts) {
    if (messageIds.isEmpty()) {
      return 0;
    }
    Condition target = pushedPendingRows(c, messageIds, pushed);
    int givenUp =
        dsl.update(EMAIL_MESSAGE)
            .set(c.pending(), false)
            .set(c.attempts(), 0)
            .setNull(c.nextAt())
            .where(target)
            .and(c.attempts().plus(1).ge(maxAttempts))
            .execute();
    // 위에서 포기한 행은 pending=false 라 target 에서 빠진다
    dsl.update(EMAIL_MESSAGE)
        .set(c.attempts(), c.attempts().plus(1))
        .set(
            c.nextAt(),
            DSL.field(
                "now() + make_interval(mins => least(60, power(2, {0})::int))",
                OffsetDateTime.class, c.attempts()))
        .where(target)
        .execute();
    return givenUp;
  }

  /**
   * WP-188 재시도 배치 대상 — 현재 테넌트(RLS)에서 지금 반영할 대기 행(읽음 또는 별표)이 있는 활성 계정과 소유자. 부분 인덱스(반영 대기 행만)로 찾는다.
   */
  @org.springframework.transaction.annotation.Transactional(readOnly = true)
  public List<DueSeenPushAccount> findAccountsWithDueSeenPush() {
    return dsl.selectDistinct(EMAIL_ACCOUNT.ID, EMAIL_ACCOUNT.USER_ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .where(pushDue(SEEN_PUSH).or(pushDue(FLAGGED_PUSH))) // WP-1741: 별표 반영 대기도 대상
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .fetch(r -> new DueSeenPushAccount(r.get(EMAIL_ACCOUNT.ID), r.get(EMAIL_ACCOUNT.USER_ID)));
  }

  /** WP-188 재시도 배치가 처리할 계정 식별자와 소유 사용자. */
  public record DueSeenPushAccount(long accountId, long userId) {}

  /** 사이드바용 — 특정 계정 INBOX 의 회신필요 건수. 목록 필터(needsReply)와 같은 단일 술어를 쓴다(WP-146). */
  public long countNeedsReplyForAccount(long accountId) {
    return dsl.fetchCount(
        dsl.selectOne()
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_FOLDER.NAME.eq("INBOX"))
            .and(needsReplyCondition()));
  }

  /** 계정 INBOX 안 읽은 메일 술어(WP-186) — 안 읽은 수 집계의 공통 범위. EMAIL_FOLDER 조인이 필요하다. */
  private static Condition inboxUnreadCondition(long accountId) {
    return EMAIL_MESSAGE
        .ACCOUNT_ID
        .eq(accountId)
        .and(EMAIL_FOLDER.NAME.eq("INBOX"))
        .and(EMAIL_MESSAGE.SEEN.isFalse());
  }

  /**
   * WP-186 계정 INBOX 안 읽은 메일 집계 — 쿼리 1회. inbox 는 분류 필터 없는 "전체"(알 수 없는 분류값 포함), byCategory 는 목록과 같은
   * categoryViewCondition, needsReply 는 목록 필터와 같은 needsReplyCondition 으로 센다.
   */
  public UnreadAggregate countUnreadAggregate(long accountId) {
    List<Field<Integer>> fields = new ArrayList<>();
    fields.add(DSL.count());
    for (String c : CATEGORIES) {
      fields.add(DSL.count().filterWhere(categoryViewCondition(c)));
    }
    fields.add(DSL.count().filterWhere(needsReplyCondition()));
    Record r =
        dsl.select(fields)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .leftJoin(EMAIL_CONTENT)
            .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            .where(inboxUnreadCondition(accountId))
            .fetchOne();
    Map<String, Long> byCategory = new LinkedHashMap<>();
    for (int i = 0; i < CATEGORIES.size(); i++) {
      byCategory.put(CATEGORIES.get(i), r.get(i + 1, Long.class));
    }
    return new UnreadAggregate(
        r.get(0, Long.class), byCategory, r.get(CATEGORIES.size() + 1, Long.class));
  }

  /** {@link #countUnreadAggregate(long)} 결과 — 받은편지함 전체·분류별·회신필요 안 읽은 수. */
  public record UnreadAggregate(long inbox, Map<String, Long> byCategory, long needsReply) {}

  /** WP-186 탭 배지용 — 계정 INBOX 안 읽은 업무 보기 건수(분류 꺼짐이면 {@link #countUnreadInbox}). */
  public long countUnreadWork(long accountId) {
    return dsl.fetchCount(
        dsl.selectOne()
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .leftJoin(EMAIL_CONTENT)
            .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            .where(inboxUnreadCondition(accountId))
            .and(workViewCondition()));
  }

  /** WP-186 계정 INBOX 안 읽은 메일 전체 건수 — 목록의 "전체"(분류 필터 없음) 보기와 같다. 알 수 없는 분류값도 포함한다. */
  public long countUnreadInbox(long accountId) {
    return dsl.fetchCount(
        dsl.selectOne()
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(inboxUnreadCondition(accountId)));
  }

  /** #484: 공백 요약은 '결과 없음'(NULL)으로 저장 — 읽는 쪽이 공백 여부를 다시 판정하지 않게 한다. */
  private static String blankToNull(String s) {
    return StringUtils.hasText(s) ? s : null;
  }

  /**
   * 첨부플래그(has_attachment)만 envelope 에 기록한다. Task5 이후 본문·스니펫은 email_content 에 저장하고, 첨부 존재 여부만
   * envelope 속성으로 남긴다(수신자별로 동일 메일도 첨부 보기 상태가 다를 수 있으므로 envelope 컬럼 유지).
   */
  public void markHasAttachment(long messageId, boolean hasAttachment) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.HAS_ATTACHMENT, hasAttachment)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .execute();
  }

  /**
   * 선제 배치 요약 대상 — INBOX 안읽음 중 공유 content 미시도(c.ai_summarized_at IS NULL) 최근 limit건.
   *
   * <p>#484: ai_summary IS NULL 기준이면 LLM 이 빈 결과를 낸 메일이 매 배치 재선택돼 LIMIT 슬롯을 영구 점유하고 LLM 비용이 샌다. 시도
   * 시각 기준으로 '시도했으나 결과 없음' 행을 제외한다.
   */
  public List<Long> listRecentUnreadUnsummarizedIds(long accountId, int limit) {
    return dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.NAME.eq("INBOX"))
        .and(EMAIL_MESSAGE.SEEN.isFalse())
        .and(EMAIL_CONTENT.AI_SUMMARIZED_AT.isNull()) // 슬라이스② content 기준 + #484 시도 시각 기준
        .and(withinNeedsReplyWindow()) // 옛 메일까지 내려가지 않게 — 기간 밖은 열람 시 온디맨드
        .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(), EMAIL_MESSAGE.ID.desc())
        .limit(limit)
        .fetch(EMAIL_MESSAGE.ID);
  }

  /**
   * WP-185 분류 일괄 대상 — INBOX · 본문 적재·검증 사본 · content 연결 · 분류 없음 · 분류 일괄 미시도. 읽음·수신 시각은 보지 않는다(전체
   * 메일). 같은 content 를 공유하는 사본은 content 당 대표 1통(가장 최근 사본)만 고른다 — 한 번 분류하면 모두 빠진다.
   *
   * <p>WP-1347: 실패·빈 결과로 재시도가 예약된 content 는 다음 시도 시각({@code ai_category_next_attempt_at})이 지나야 다시
   * 고른다. {@code ai_categorized_at} 을 NULL 로 되돌리는 경로는 시도 횟수({@code ai_category_attempts})도 0 으로 둔다 —
   * 그렇지 않으면 되돌린 메일이 남은 횟수만큼만 재시도되고 곧 다시 굳는다.
   */
  public List<Long> listUncategorizedIds(long accountId, int limit) {
    var ranked =
        dsl.select(
                EMAIL_MESSAGE.ID,
                EMAIL_MESSAGE.RECEIVED_AT,
                DSL.rowNumber()
                    .over(
                        DSL.partitionBy(EMAIL_MESSAGE.CONTENT_ID)
                            .orderBy(
                                EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(),
                                EMAIL_MESSAGE.ID.desc()))
                    .as("rn"))
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .join(EMAIL_CONTENT)
            .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(uncategorizedCondition())
            .asTable("r");
    return dsl.select(ranked.field(EMAIL_MESSAGE.ID))
        .from(ranked)
        .where(ranked.field("rn", Integer.class).eq(1))
        .orderBy(
            ranked.field(EMAIL_MESSAGE.RECEIVED_AT).desc().nullsLast(),
            ranked.field(EMAIL_MESSAGE.ID).desc())
        .limit(limit)
        .fetch(ranked.field(EMAIL_MESSAGE.ID));
  }

  /**
   * 분류 대기 메일의 공통 조건 — {@link #listUncategorizedIds} 와 {@link #countUncategorized} 가 같은 규칙을 쓰도록 한 곳에
   * 둔다 (INBOX · 본문 적재 완료 · 미분류 · 재시도 예약 시각이 없거나 지남). EMAIL_MESSAGE·EMAIL_FOLDER·EMAIL_CONTENT 가 조인된
   * 쿼리에서만 쓴다. 계정 조건은 호출부가 붙인다.
   */
  private static Condition uncategorizedCondition() {
    return EMAIL_FOLDER
        .NAME
        .eq("INBOX")
        .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
        .and(EMAIL_CONTENT.AI_CATEGORY.isNull())
        .and(EMAIL_CONTENT.AI_CATEGORIZED_AT.isNull())
        // WP-1347: 재시도 예약된 content 는 그 시각이 지난 뒤에만
        .and(
            EMAIL_CONTENT
                .AI_CATEGORY_NEXT_ATTEMPT_AT
                .isNull()
                .or(EMAIL_CONTENT.AI_CATEGORY_NEXT_ATTEMPT_AT.le(DSL.currentOffsetDateTime())));
  }

  /**
   * WP-1830 AI 처리 표본용 — 분류 대기 메일 수. {@link #listUncategorizedIds} 와 같은 행 조건에서 limit 만 뺀, 서로 다른
   * content 수다(같은 content 사본은 한 번 분류하면 모두 빠지므로 1로 센다). 분류기가 실제로 도는 계정의 메일만 센다 — {@code
   * MailCategoryBackfillScheduler} 는 동기화 대상(연결이 끊기지 않은) 계정만 돌고({@code findActiveForSync} 와 같은
   * {@code disabled_at IS NULL}), 워크스페이스 비서가 없으면 계정 {@code ai_enabled} 인 계정만 분류한다({@code
   * resolveSpec}). 그 밖의 계정 메일은 일꾼이 영원히 집지 않아 적체로 남으므로 세지 않는다. 개인 비서의 자격증명 유무는 SQL 로 알 수 없어 여기서는 보지
   * 않는다(이 경우만 약간 많이 센다). 호출자는 테넌트 범위 트랜잭션(RLS) 안에서 부른다.
   *
   * @param workspaceAssistantPresent 워크스페이스 공통 비서가 있는가 — 없으면 {@code ai_enabled} 계정만 센다
   */
  public int countUncategorized(boolean workspaceAssistantPresent) {
    Condition accountScope = EMAIL_ACCOUNT.DISABLED_AT.isNull();
    if (!workspaceAssistantPresent) {
      accountScope = accountScope.and(EMAIL_ACCOUNT.AI_ENABLED.isTrue());
    }
    Integer n =
        dsl.select(DSL.countDistinct(EMAIL_MESSAGE.CONTENT_ID))
            .from(EMAIL_MESSAGE)
            .join(EMAIL_ACCOUNT)
            .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .join(EMAIL_CONTENT)
            .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            .where(uncategorizedCondition())
            .and(accountScope)
            .fetchOne(0, Integer.class);
    return n == null ? 0 : n;
  }

  /** WP-185 분류 입력 — 대상 id 들의 제목·보낸사람·본문. 계정 범위로 한정하고(다른 계정 id 차단), 본문은 적재·검증 사본만 읽는다. */
  public List<ClassifyInput> findClassifyInputs(long accountId, List<Long> messageIds) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.CONTENT_ID,
            EMAIL_CONTENT.SUBJECT,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.FROM_NAME,
            EMAIL_CONTENT.BODY_TEXT,
            EMAIL_CONTENT.BODY_HTML,
            EMAIL_CONTENT.SNIPPET,
            EMAIL_CONTENT.AUTO_GENERATED)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.in(messageIds))
        .and(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
        .fetch(
            r ->
                new ClassifyInput(
                    r.get(EMAIL_MESSAGE.ID),
                    r.get(EMAIL_MESSAGE.CONTENT_ID),
                    r.get(EMAIL_CONTENT.SUBJECT),
                    r.get(EMAIL_MESSAGE.FROM_ADDRESS),
                    r.get(EMAIL_MESSAGE.FROM_NAME),
                    r.get(EMAIL_CONTENT.BODY_TEXT),
                    r.get(EMAIL_CONTENT.BODY_HTML),
                    r.get(EMAIL_CONTENT.SNIPPET),
                    Boolean.TRUE.equals(r.get(EMAIL_CONTENT.AUTO_GENERATED))));
  }

  /**
   * WP-185 분류 완료 기록 — 유효한 분류를 받은 사본의 content 에 시각을 남겨 다시 고르지 않는다. 적재·검증 사본만. 실패·빈 결과는 {@link
   * #recordCategoryFailure} 로 기록한다(WP-1347).
   */
  public int markCategorized(long messageId) {
    return dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.AI_CATEGORIZED_AT, OffsetDateTime.now())
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
        .and(EMAIL_CONTENT.AI_CATEGORIZED_AT.isNull())
        .execute();
  }

  /**
   * WP-1347 분류 실패(단건 호출 실패·빈 결과) 기록 — 그 사본의 content 시도 횟수를 1 늘린다. 새 횟수가 {@code retryDelays.size()}
   * 이하면 {@code now() + retryDelays[새 횟수 - 1]} 뒤 다시 고르도록 미루고, 넘으면 {@code ai_categorized_at} 을 남겨 더
   * 고르지 않는다(최종 실패). 예전처럼 첫 실패에 영구 제외하면 제공자 일시 장애 동안의 메일이 장애가 끝나도 미분류로 굳기 때문이다.
   *
   * <p>적재·검증 사본, 아직 분류 일괄이 끝나지 않은({@code ai_categorized_at IS NULL}) content 만 바꾼다. 동시 실행에서도 횟수가
   * 어긋나지 않도록 읽고 쓰기를 SQL 한 문장(CASE)으로 한다 — Postgres 는 SET 의 모든 식을 갱신 전 값으로 계산하므로 두 CASE 가 같은 새 횟수를
   * 본다.
   *
   * <p>WP-1363: 동시에 분류가 성공해 {@code ai_category} 가 찬 행은 건드리지 않는다.
   *
   * <p>시도 횟수는 계정별이 아니라 공유 email_content 행에 쌓이므로, 같은 본문을 공유하는 여러 계정의 실패가 합산된다(의도된 동작).
   *
   * @return 바뀐 content 행 수(0 이면 이미 최종 처리됐거나 대상이 아님)
   */
  public int recordCategoryFailure(long messageId, List<Duration> retryDelays) {
    Field<Integer> attempt = EMAIL_CONTENT.AI_CATEGORY_ATTEMPTS.cast(Integer.class).plus(1);
    Field<OffsetDateTime> now = DSL.currentOffsetDateTime();
    Field<OffsetDateTime> noTime = DSL.val((OffsetDateTime) null, EMAIL_CONTENT.AI_CATEGORIZED_AT);
    // 새 횟수 n 에 맞는 다음 시도 시각 — 간격(초) 배열의 n 번째. 배열을 넘으면 Postgres 가 NULL 을 돌려줘 최종 실패(더 고르지 않음)가 된다
    String delaySeconds =
        retryDelays.stream()
            .map(d -> Long.toString(d.toSeconds()))
            .collect(Collectors.joining(","));
    Field<OffsetDateTime> nextAt =
        DSL.field(
            "{0} + ((ARRAY[" + delaySeconds + "]::bigint[])[{1}] * interval '1 second')",
            OffsetDateTime.class,
            now,
            attempt);
    Field<OffsetDateTime> categorizedAt =
        DSL.when(attempt.gt(DSL.inline(retryDelays.size())), now).otherwise(noTime);
    return dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.AI_CATEGORY_ATTEMPTS, attempt.cast(Short.class))
        .set(EMAIL_CONTENT.AI_CATEGORY_NEXT_ATTEMPT_AT, nextAt)
        .set(EMAIL_CONTENT.AI_CATEGORIZED_AT, categorizedAt)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
        .and(EMAIL_CONTENT.AI_CATEGORIZED_AT.isNull())
        .and(EMAIL_CONTENT.AI_CATEGORY.isNull())
        .execute();
  }

  /** WP-185 분류 입력 행. */
  public record ClassifyInput(
      long messageId,
      Long contentId,
      String subject,
      String fromAddress,
      String fromName,
      String bodyText,
      String bodyHtml,
      String snippet,
      boolean autoGenerated) {}

  /**
   * WP-149 ④ 백필 대상 — INBOX 안읽음 중 개인 분석 미시도(ai_analyzed_at IS NULL) 최근 limit건(최신순). 동기화 후 ④ 패스와 AI 켬
   * 백필이 함께 쓴다. 읽은 메일은 선제 분석하지 않는다(판단 13 — 열람 시 요약 GET 이 온디맨드로 만든다).
   *
   * <p>배포 전 기준으로 분류된 메일(ai_needs_reply 있음 — 옛 false)은 제외한다(LLM 비용). 옛 true 는 V147 이 NULL 로 되돌려 여기서
   * 점진 판정된다. WP-130: 본문을 적재·검증한 사본만 고른다 — AI 켬 백필은 본문을 적재하지 않으므로 미적재 행이 상한 슬롯을 차지한 채 건너뛰어지지 않게 한다.
   * 미적재 새 메일의 ④ 는 본문 보충 직후(MailBackfillService → analyzeAfterLoad)가 맡는다.
   */
  public List<Long> listRecentUnreadUnanalyzedIds(long accountId, int limit) {
    return dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.NAME.eq("INBOX"))
        .and(EMAIL_MESSAGE.SEEN.isFalse())
        .and(EMAIL_MESSAGE.AI_ANALYZED_AT.isNull())
        .and(EMAIL_MESSAGE.AI_NEEDS_REPLY.isNull())
        .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
        .and(withinNeedsReplyWindow()) // 옛 메일까지 내려가지 않게 — 기간 밖은 회신필요로 세지 않는다
        .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(), EMAIL_MESSAGE.ID.desc())
        .limit(limit)
        .fetch(EMAIL_MESSAGE.ID);
  }

  /**
   * WP-151 새 기준 재분석 대상 — INBOX 안읽음 · 본문 적재·검증(fetched_at) · 새 흐름(④) 미분석(ai_analyzed_at IS NULL) 최근
   * limit건(최신순).
   *
   * <p>{@link #listRecentUnreadUnanalyzedIds} 와 달리 ai_needs_reply 조건이 없다 — 배포 전 기준으로 이미 분류된 행(옛 값)을
   * 새 기준으로 다시 판정하는 것이 목적이다. 이미 새 흐름으로 분석된 행은 빼서 상한 슬롯을 낭비하지 않는다. 미적재 행은 빼고 본문도 새로 적재하지
   * 않는다(IMAP/Graph 호출 비용 — 미적재 새 메일은 본문 보충 직후 analyzeAfterLoad 가 맡는다).
   *
   * <p>⚠️ "0→1" 전환 전용: WP-149 이전 행이 ai_analyzed_at NULL 이라는 사실에 기대므로, 판정 기준 버전을 2 로 올릴 때는
   * ai_analyzed_at 을 되돌리는 별도 경로가 필요하다.
   */
  public List<Long> listReanalysisTargetIds(long accountId, int limit) {
    return dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.NAME.eq("INBOX"))
        .and(EMAIL_MESSAGE.SEEN.isFalse())
        .and(EMAIL_MESSAGE.AI_ANALYZED_AT.isNull())
        .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
        .and(withinNeedsReplyWindow()) // 기간 밖은 회신필요로 세지 않으므로 다시 판정하지 않는다
        .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast(), EMAIL_MESSAGE.ID.desc())
        .limit(limit)
        .fetch(EMAIL_MESSAGE.ID);
  }

  /**
   * 본문 미적재 대상(account 별, 최근순). imap_uid 없는 로컬 보낸메일 제외.
   *
   * <p>IMAP 계정: imap_uid IS NOT NULL 조건으로 필터. Graph 계정: provider_message_id 가 있으므로 포함.
   *
   * <p>V97(per-envelope): 미적재 판정을 email_message.fetched_at IS NULL 기준으로 변경. content.body_fetched_at
   * 이 설정된 경우에도 이 envelope 의 fetched_at 이 NULL 이면 재적재 대상이 된다 — 같은 content 를 공유하는 두 번째 수신자도 자신의 첨부 행을
   * 생성할 수 있도록 보장한다(공유 콘텐츠 첨부 누락 회귀 수정).
   *
   * <p>WP-960: 서버 메일함(보관·사용자 폴더, role 있는 행) 메일은 제외한다 — 메일함 첫 동기화가 90일치를 넣으므로 백그라운드로 본문을 다 받으면 보관함
   * 전체를 내려받게 된다. 그 메일 본문은 열 때(온디맨드) 적재한다.
   */
  public List<BodyTarget> listMissingBody(long accountId, int limit) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_MESSAGE.IMAP_UID,
            EMAIL_FOLDER.NAME,
            EMAIL_MESSAGE.FETCHED_AT, // V97: per-envelope 마커로 전환
            EMAIL_MESSAGE.PROVIDER_MESSAGE_ID,
            EMAIL_MESSAGE.CONTENT_ID,
            EMAIL_FOLDER.SERVER_SENT) // WP-2393: 적재 직후 보낸 메일 할 일 추출 대상 판정
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.FETCHED_AT.isNull()) // V97: per-envelope 게이트
        .and(EMAIL_MESSAGE.IMAP_UID.isNotNull().or(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.isNotNull()))
        .and(EMAIL_FOLDER.ROLE.isNull()) // WP-960: 서버 메일함 메일은 온디맨드만
        .and(notAppSentCopy()) // 가려 보이지 않는 앱 발송본의 서버 사본은 본문을 받지 않는다(WP-950)
        .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc().nullsLast())
        .limit(limit)
        .fetch(this::toBodyTarget);
  }

  /**
   * 본문 미적재 건수(account 별). 진행률 total 산정용.
   *
   * <p>IMAP(imap_uid) 과 Graph(provider_message_id) 메시지를 모두 포함한다 — listMissingBody 와 동일 조건.
   *
   * <p>V97(per-envelope): email_message.fetched_at IS NULL 기준으로 전환(listMissingBody 와 일치). WP-960:
   * 서버 메일함 메일 제외도 같다.
   */
  public int countMissingBody(long accountId) {
    return dsl.fetchCount(
        dsl.select(EMAIL_MESSAGE.ID)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_FOLDER.ROLE.isNull()) // WP-960: 서버 메일함 메일은 온디맨드만
            .and(EMAIL_MESSAGE.FETCHED_AT.isNull()) // V97: per-envelope 게이트
            .and(
                EMAIL_MESSAGE
                    .IMAP_UID
                    .isNotNull()
                    .or(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.isNotNull()))
            .and(notAppSentCopy())); // listMissingBody 와 같은 조건(WP-950)
  }

  /**
   * 단건 본문 적재 대상 조회(account 기준 — 호출 측에서 소유 검증 선행).
   *
   * <p>V97(per-envelope): email_message.fetched_at 을 BodyTarget.bodyFetchedAt 으로 노출한다. content 는
   * contentId 조회용 LEFT JOIN 으로만 사용한다. fetched_at != null 이면 이 envelope 는 이미 적재됨.
   */
  public Optional<BodyTarget> findBodyTarget(long accountId, long messageId) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_MESSAGE.IMAP_UID,
            EMAIL_FOLDER.NAME,
            EMAIL_MESSAGE.FETCHED_AT, // V97: per-envelope 마커
            EMAIL_MESSAGE.PROVIDER_MESSAGE_ID,
            EMAIL_MESSAGE.CONTENT_ID,
            EMAIL_FOLDER.SERVER_SENT) // WP-2393: 적재 직후 보낸 메일 할 일 추출 대상 판정
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .fetchOptional(this::toBodyTarget);
  }

  /**
   * 단건 본문 적재 대상 조회(messageId 기준 + 소유 검증). EMAIL_ACCOUNT 조인으로 account.user_id = userId 인 경우만 반환한다(상세
   * 열람 OnDemand 적재용). 폴더명은 EMAIL_FOLDER 조인에서 얻는다.
   *
   * <p>V97(per-envelope): email_message.fetched_at 을 BodyTarget.bodyFetchedAt 으로 노출한다.
   */
  public Optional<BodyTarget> findBodyTargetForUser(long userId, long messageId) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_MESSAGE.IMAP_UID,
            EMAIL_FOLDER.NAME,
            EMAIL_MESSAGE.FETCHED_AT, // V97: per-envelope 마커
            EMAIL_MESSAGE.PROVIDER_MESSAGE_ID,
            EMAIL_MESSAGE.CONTENT_ID,
            EMAIL_FOLDER.SERVER_SENT) // WP-2393: 적재 직후 보낸 메일 할 일 추출 대상 판정
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .fetchOptional(this::toBodyTarget);
  }

  /**
   * Record → BodyTarget. imap_uid null→0L.
   *
   * <p>V97(per-envelope): bodyFetchedAt 은 email_message.fetched_at 으로 전환.
   * email_content.body_fetched_at 이 설정되어도 이 envelope 의 fetched_at 이 NULL 이면 재적재 대상이 된다.
   *
   * <p>PROVIDER_MESSAGE_ID: Graph 계정의 메시지 ID. IMAP 계정은 null.
   *
   * <p>contentId: email_message.content_id null→0L. 0 이면 로더가 false 반환(content 미연결 메시지 재시도 불가 방지).
   */
  private BodyTarget toBodyTarget(Record r) {
    Long uid = r.get(EMAIL_MESSAGE.IMAP_UID);
    // V97: 멱등 가드 기준을 email_message.fetched_at(per-envelope) 으로 전환
    OffsetDateTime fetched = r.get(EMAIL_MESSAGE.FETCHED_AT);
    Long contentId = r.get(EMAIL_MESSAGE.CONTENT_ID);
    return new BodyTarget(
        r.get(EMAIL_MESSAGE.ID),
        r.get(EMAIL_MESSAGE.ACCOUNT_ID),
        uid == null ? 0L : uid,
        r.get(EMAIL_FOLDER.NAME),
        fetched == null ? null : fetched.toInstant(),
        r.get(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID),
        contentId == null ? 0L : contentId,
        Boolean.TRUE.equals(r.get(EMAIL_FOLDER.SERVER_SENT))); // WP-2393
  }

  /**
   * #859 메일 행 배타 잠금(SELECT ... FOR UPDATE). 같은 메일을 대상으로 하는 확인-후-생성(메일→이슈 승격)을 트랜잭션 끝까지 직렬화한다. 소유권
   * 검증은 호출자가 먼저 한다.
   */
  public void lockById(long messageId) {
    dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .forUpdate()
        .fetch();
  }

  /**
   * AI 요약/답장용 컨텍스트(계정 ai_enabled·본인 이메일 + 메시지 본문/요약). 소유 검증 포함.
   *
   * <p>Task6: 제목·본문은 email_content LEFT JOIN 으로 읽는다. FROM_ADDRESS 는 envelope 잔존(봉투 속성).
   *
   * <p>슬라이스②: ai_summary 도 공유 email_content 에서 읽는다(N→1 dedup).
   *
   * <p>Task3(2-tier): personalSummary 는 envelope email_message.ai_personal_summary 에서 읽는다(사람별).
   */
  public Optional<AiContext> findAiContextByIdAndUser(long userId, long messageId) {
    return dsl.select(
            EMAIL_ACCOUNT.AI_ENABLED,
            EMAIL_ACCOUNT.EMAIL_ADDRESS,
            EMAIL_CONTENT.SUBJECT, // content 에서 읽음
            EMAIL_MESSAGE.FROM_ADDRESS,
            verified(EMAIL_CONTENT.BODY_TEXT), // content 에서 읽음
            verified(EMAIL_CONTENT.BODY_HTML), // content 에서 읽음
            verified(EMAIL_CONTENT.AI_SUMMARY), // 슬라이스②: 공통(객관적) 요약 — content 공유
            EMAIL_MESSAGE.AI_PERSONAL_SUMMARY, // Task3: 개인 요약 — envelope(사람별)
            EMAIL_CONTENT.AI_SUMMARIZED_AT, // #484: 공통 요약 시도 여부
            EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT, // #484: 개인 요약 시도 여부
            EMAIL_MESSAGE.ACCOUNT_ID) // WP-64: 계정 id
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .leftJoin(EMAIL_CONTENT) // 본문·제목·요약을 content 에서 읽기 위한 LEFT JOIN
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .fetchOptional(
            r ->
                new AiContext(
                    Boolean.TRUE.equals(r.get(EMAIL_ACCOUNT.AI_ENABLED)),
                    r.get(EMAIL_ACCOUNT.EMAIL_ADDRESS),
                    r.get(EMAIL_CONTENT.SUBJECT),
                    r.get(EMAIL_MESSAGE.FROM_ADDRESS),
                    r.get(EMAIL_CONTENT.BODY_TEXT),
                    r.get(EMAIL_CONTENT.BODY_HTML),
                    r.get(EMAIL_CONTENT.AI_SUMMARY), // 슬라이스②: content 출처
                    r.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY), // Task3: envelope 출처
                    r.get(EMAIL_CONTENT.AI_SUMMARIZED_AT) != null,
                    r.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT) != null,
                    r.get(EMAIL_MESSAGE.ACCOUNT_ID)));
  }

  /**
   * 메시지가 속한 스레드 전체(시간순) — 답장 초안 컨텍스트. 소유 검증 포함. 앱이 보낸 메일의 서버 보낸편지함 사본은 한 번만 넣는다(WP-950).
   *
   * <p>Task6: 스레드 멤버 본문은 email_content LEFT JOIN 으로 읽는다.
   */
  public List<MailAiMessages.ThreadMessage> findThreadByIdAndUser(long userId, long messageId) {
    String threadId =
        dsl.select(EMAIL_MESSAGE.THREAD_ID)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_ACCOUNT)
            .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
            .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
            .fetchOne(EMAIL_MESSAGE.THREAD_ID);
    if (threadId == null) {
      return List.of();
    }
    return dsl.select(
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.RECEIVED_AT,
            verified(EMAIL_CONTENT.BODY_TEXT), // content 에서 읽음
            verified(EMAIL_CONTENT.BODY_HTML)) // content 에서 읽음
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .join(EMAIL_FOLDER) // 서버 보낸편지함 사본 중복 제외(WP-950)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT) // 본문을 content 에서 읽기 위한 LEFT JOIN
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.THREAD_ID.eq(threadId))
        .and(notAppSentCopy())
        .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .orderBy(EMAIL_MESSAGE.RECEIVED_AT.asc().nullsFirst(), EMAIL_MESSAGE.ID.asc())
        .fetch(
            r ->
                new MailAiMessages.ThreadMessage(
                    r.get(EMAIL_MESSAGE.FROM_ADDRESS),
                    r.get(EMAIL_MESSAGE.RECEIVED_AT) == null
                        ? ""
                        : r.get(EMAIL_MESSAGE.RECEIVED_AT).toString(),
                    // HTML 전용 메일은 BODY_TEXT 가 비어 답장 초안이 본문 없이 호출되던 버그 — HTML 폴백으로 일원화.
                    MailBodyText.effectiveBody(
                        r.get(EMAIL_CONTENT.BODY_TEXT), r.get(EMAIL_CONTENT.BODY_HTML))));
  }

  /** AI 컨텍스트 행. summary=공통(객관적, content), personalSummary=개인(envelope). */
  public record AiContext(
      boolean aiEnabled,
      String selfAddress,
      String subject,
      String fromAddress,
      String bodyText,
      String bodyHtml,
      String summary,
      String personalSummary,
      // #484: 요약 '시도' 여부(summarized_at 존재). summary 가 null 이어도 true 면 LLM 이 빈 결과를 낸 것 → 재요약 금지.
      boolean summaryAttempted,
      boolean personalSummaryAttempted,
      // WP-64: 메시지가 속한 계정 id — resource.changed 발행(mail 계정 스코프)용
      long accountId) {}

  /** Task6: subject·snippet 은 email_content 에서 읽는다(LEFT JOIN 후 호출). */
  private EmailMessageSummary toSummary(Record r) {
    OffsetDateTime received = r.get(EMAIL_MESSAGE.RECEIVED_AT);
    return new EmailMessageSummary(
        r.get(EMAIL_MESSAGE.ID),
        r.get(EMAIL_MESSAGE.ACCOUNT_ID),
        r.get(EMAIL_MESSAGE.THREAD_ID),
        r.get(EMAIL_MESSAGE.FROM_ADDRESS),
        r.get(EMAIL_MESSAGE.FROM_NAME),
        r.get(EMAIL_CONTENT.SUBJECT), // content 에서 읽음
        r.get(EMAIL_CONTENT.SNIPPET), // content 에서 읽음
        received == null ? null : received.toInstant(),
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.SEEN)),
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.FLAGGED)), // WP-1741 별표
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.HAS_ATTACHMENT)),
        r.get(EFFECTIVE_CATEGORY, String.class), // WP-1341: 유효 분류
        // 회신필요 기간 밖의 true 는 false 로 내보낸다 — 웹·홈 우선순위가 aiNeedsReply 만 보고도 집계(needsReplyCondition)와 같게
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.AI_NEEDS_REPLY))
                && !isWithinNeedsReplyWindow(received)
            ? Boolean.FALSE
            : r.get(EMAIL_MESSAGE.AI_NEEDS_REPLY),
        Boolean.TRUE.equals(r.get("category_pending", Boolean.class)),
        Boolean.TRUE.equals(r.get("category_failed", Boolean.class)),
        null, // WP-1325 외부 메일 판정은 서비스가 일괄로 붙인다
        Boolean.TRUE.equals(r.get(CATEGORY_BY_ME, Boolean.class)), // WP-1341
        null, // WP-1742 원래 메일함 이름·id·역할 — 여러 메일함을 섞는 목록만 fetchSummaries 가 붙인다
        null,
        null,
        Boolean.TRUE.equals(r.get(EMAIL_CONTENT.CONFIDENTIAL)), // WP-2029
        null); // WP-2981 대화 요약 — 대화 묶음 목록만 listConversations 가 붙인다
  }

  /**
   * Record → EmailMessageDetail. 본문은 email_content 컬럼(Task5 이후: findDetailByIdAndUser 가 JOIN 으로
   * 읽어옴).
   */
  private EmailMessageDetail toDetail(Record r, List<EmailAttachmentMeta> attachments) {
    OffsetDateTime sent = r.get(EMAIL_MESSAGE.SENT_AT);
    OffsetDateTime received = r.get(EMAIL_MESSAGE.RECEIVED_AT);
    return new EmailMessageDetail(
        r.get(EMAIL_MESSAGE.ID),
        r.get(EMAIL_MESSAGE.THREAD_ID),
        r.get(EMAIL_MESSAGE.MESSAGE_ID),
        r.get(EMAIL_MESSAGE.FROM_ADDRESS),
        r.get(EMAIL_MESSAGE.FROM_NAME),
        r.get(EMAIL_MESSAGE.TO_ADDRESSES),
        r.get(EMAIL_MESSAGE.CC_ADDRESSES),
        r.get(EMAIL_MESSAGE.BCC_ADDRESSES),
        r.get(EMAIL_CONTENT.SUBJECT), // subject 는 email_content 에서 읽음(Task9)
        sent == null ? null : sent.toInstant(),
        received == null ? null : received.toInstant(),
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.SEEN)),
        Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.FLAGGED)), // WP-1741 별표
        r.get(EMAIL_CONTENT.BODY_TEXT),
        r.get(EMAIL_CONTENT.BODY_HTML),
        attachments,
        null,
        r.get(EFFECTIVE_CATEGORY, String.class),
        Boolean.TRUE.equals(r.get(CATEGORY_BY_ME, Boolean.class)),
        Boolean.TRUE.equals(r.get(EMAIL_CONTENT.SENT_BY_GENIA_WORKS)), // WP-1364
        Boolean.TRUE.equals(r.get(EMAIL_CONTENT.CONFIDENTIAL))); // WP-2029
  }

  /**
   * 현재 테넌트 ID 를 결정한다. 우선순위:
   *
   * <ol>
   *   <li>{@link TenantContext#get()} — 프로덕션/통합테스트에서 JwtAuthenticationFilter 가 설정한 값
   *   <li>현재 커넥션의 {@code app.tenant_id} GUC — 테스트 DB 의 {@code connection-init-sql} 로 세션 수준 고정
   * </ol>
   *
   * <p>두 경로 모두 실패하면 RLS fail-closed 방어를 위해 예외를 던진다.
   *
   * <p>같은 패키지의 MailPeopleRepository 도 사내 구성원 판정 테넌트로 쓴다(WP-150 — 같은 로직 복사 금지).
   */
  long requireTenantId() {
    Long id = TenantContext.get();
    if (id != null) return id;
    // 테스트 환경 fallback: 세션 수준 GUC(connection-init-sql)에서 읽음
    String raw = (String) dsl.fetchValue("SELECT current_setting('app.tenant_id', true)");
    if (raw == null || raw.isBlank()) {
      throw new IllegalStateException("app.tenant_id GUC 가 설정되지 않음 — sync 경로는 테넌트 tx 안에서 실행되어야 한다");
    }
    return Long.parseLong(raw);
  }

  private static OffsetDateTime toOffset(java.time.Instant instant) {
    return instant == null ? null : OffsetDateTime.ofInstant(instant, ZoneOffset.UTC);
  }

  /**
   * WP-149 분석 입력 컨텍스트 — ③ 원본 분석·④ 개인 분석·요약 상태 판정이 함께 쓴다. 소유 검증 포함(타인 메일이면 empty).
   *
   * <p>공유 content 의 본문 유래 값(본문·스니펫·AI 분류·요약)은 verified() 로 감싸 이 envelope 가 자기 사본을 적재·검증한 뒤에만 노출한다
   * (WP-130). 시도 시각·생략 표시는 상태 판정용이라 그대로 읽는다.
   */
  public Optional<AnalysisContext> findAnalysisContextByIdAndUser(long userId, long messageId) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_MESSAGE.CONTENT_ID,
            EMAIL_ACCOUNT.AI_ENABLED,
            EMAIL_FOLDER.NAME,
            EMAIL_MESSAGE.FETCHED_AT,
            EMAIL_MESSAGE.SEEN,
            EMAIL_CONTENT.SUBJECT,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.FROM_NAME,
            EMAIL_MESSAGE.TO_ADDRESSES,
            EMAIL_MESSAGE.CC_ADDRESSES,
            verified(EMAIL_CONTENT.BODY_TEXT),
            verified(EMAIL_CONTENT.BODY_HTML),
            verified(EMAIL_CONTENT.SNIPPET),
            EMAIL_CONTENT.AUTO_GENERATED,
            verified(EMAIL_CONTENT.AI_CATEGORY),
            verified(EMAIL_CONTENT.AI_SUMMARY),
            EMAIL_CONTENT.AI_SUMMARIZED_AT,
            EMAIL_CONTENT.AI_SUMMARY_SKIPPED,
            EMAIL_MESSAGE.AI_ANALYZED_AT,
            EMAIL_MESSAGE.AI_PERSONAL_SUMMARY,
            EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT,
            EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED,
            EMAIL_MESSAGE.RECEIVED_AT,
            EMAIL_MESSAGE.THREAD_ID, // WP-2391: 할 일 제안의 스레드 키
            EMAIL_FOLDER.SERVER_SENT, // WP-2393: 보낸 메일 판정(폴더 이름과 함께)
            EMAIL_MESSAGE.MESSAGE_ID, // WP-2393: Message-ID 헤더 — 서버 사본 중복 판정용
            EMAIL_MESSAGE.TODO_EXTRACTED_AT, // WP-2393: 할 일 추출 표시 — 이미 뽑았으면 다시 부르지 않는다
            EMAIL_MESSAGE.BCC_ADDRESSES, // WP-2393 리뷰 후속: 보낸 메일의 「나 말고 받는 사람」 판정에 숨은 참조도 넣는다
            effectiveCategoryField(), // WP-1341: ⑤ 규칙·개인 요약 생략이 읽는 유효 분류
            // WP-1346: 사내 발신 판정을 같은 조회에서 — 분석마다 판정용 트랜잭션을 따로 열지 않는다
            MailPeopleRepository.senderIsMemberField(EMAIL_MESSAGE.FROM_ADDRESS, requireTenantId())
                .as(SENDER_IS_MEMBER))
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .fetchOptional(
            r ->
                new AnalysisContext(
                    r.get(EMAIL_MESSAGE.ID),
                    r.get(EMAIL_MESSAGE.ACCOUNT_ID),
                    r.get(EMAIL_MESSAGE.CONTENT_ID),
                    Boolean.TRUE.equals(r.get(EMAIL_ACCOUNT.AI_ENABLED)),
                    r.get(EMAIL_FOLDER.NAME),
                    r.get(EMAIL_MESSAGE.FETCHED_AT) != null,
                    Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.SEEN)),
                    r.get(EMAIL_CONTENT.SUBJECT),
                    r.get(EMAIL_MESSAGE.FROM_ADDRESS),
                    r.get(EMAIL_MESSAGE.FROM_NAME),
                    r.get(EMAIL_MESSAGE.TO_ADDRESSES),
                    r.get(EMAIL_MESSAGE.CC_ADDRESSES),
                    r.get(EMAIL_CONTENT.BODY_TEXT),
                    r.get(EMAIL_CONTENT.BODY_HTML),
                    r.get(EMAIL_CONTENT.SNIPPET),
                    Boolean.TRUE.equals(r.get(EMAIL_CONTENT.AUTO_GENERATED)),
                    r.get(EMAIL_CONTENT.AI_CATEGORY),
                    r.get(EMAIL_CONTENT.AI_SUMMARY),
                    r.get(EMAIL_CONTENT.AI_SUMMARIZED_AT) != null,
                    Boolean.TRUE.equals(r.get(EMAIL_CONTENT.AI_SUMMARY_SKIPPED)),
                    r.get(EMAIL_MESSAGE.AI_ANALYZED_AT) != null,
                    r.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY),
                    r.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT) != null,
                    Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED)),
                    r.get(EMAIL_MESSAGE.RECEIVED_AT),
                    r.get(EFFECTIVE_CATEGORY, String.class),
                    Boolean.TRUE.equals(r.get(SENDER_IS_MEMBER, Boolean.class)),
                    r.get(EMAIL_MESSAGE.THREAD_ID),
                    EmailFolderRepository.isSentFolder(
                        r.get(EMAIL_FOLDER.NAME),
                        Boolean.TRUE.equals(r.get(EMAIL_FOLDER.SERVER_SENT))),
                    r.get(EMAIL_MESSAGE.MESSAGE_ID),
                    r.get(EMAIL_MESSAGE.TODO_EXTRACTED_AT) != null,
                    r.get(EMAIL_MESSAGE.BCC_ADDRESSES)));
  }

  /**
   * WP-2393 할 일 추출을 마쳤다고 표시한다. 아직 표시가 없을 때만 쓰는 조건부 UPDATE 라 동시·다중 인스턴스에서도 한 번만 성공한다. ④ 결과
   * 컬럼(ai_analyzed_at 등)은 건드리지 않는다.
   *
   * @return 이번 호출이 표시했으면 true
   */
  public boolean markTodoExtracted(long messageId) {
    return dsl.update(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.TODO_EXTRACTED_AT, OffsetDateTime.now())
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_MESSAGE.TODO_EXTRACTED_AT.isNull())
            .execute()
        > 0;
  }

  /**
   * WP-2393 할 일 추출의 모델 실패를 한 번 센다. 실패 수가 maxFailures 에 닿으면 추출 표시(todo_extracted_at)도 함께 찍어 백필 후보에서
   * 뺀다 — 늘 실패하는 메일(본문이 모델을 깨뜨리는 등)이 14일 동안 매 회차 호출·하루 상한을 깎지 않게. 이미 표시된 메일은 건드리지 않는다.
   *
   * @return 이번 호출로 표시까지 찍었으면 true
   */
  public boolean recordTodoExtractFailure(long messageId, int maxFailures) {
    Field<Short> next = EMAIL_MESSAGE.TODO_EXTRACT_FAILURES.plus((short) 1);
    Record1<OffsetDateTime> row =
        dsl.update(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.TODO_EXTRACT_FAILURES, next)
            .set(
                EMAIL_MESSAGE.TODO_EXTRACTED_AT,
                DSL.when(next.ge((short) maxFailures), DSL.currentOffsetDateTime())
                    .otherwise(EMAIL_MESSAGE.TODO_EXTRACTED_AT))
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_MESSAGE.TODO_EXTRACTED_AT.isNull())
            .returningResult(EMAIL_MESSAGE.TODO_EXTRACTED_AT)
            .fetchOne();
    return row != null && row.value1() != null;
  }

  /**
   * WP-2393 이 행이 「앱이 보낸 메일의 서버 사본」인지 — server_sent 폴더 행이고 같은 계정의 앱 발송 기록(LOCAL_SENT)에 같은 Message-ID
   * 가 있으면 true. 같은 메일을 두 번 뽑지 않으려고 백필이 사본을 건너뛰는 데 쓴다(비교식은 {@link #notAppSentCopy()} 와 같다).
   */
  public boolean isServerCopyOfAppSent(long messageId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
            .and(notAppSentCopy().not()));
  }

  /**
   * WP-2393 백필 후보 공통 조건 — AI 켠 계정, 적재 완료, 추출 전, since 이후, 받은편지함 또는 보낸 메일. 단 ④ 개인 분석이 곧 뽑을 받은 메일(안
   * 읽음·아직 미분석·최근 {@link #NEEDS_REPLY_WINDOW} 안 INBOX)은 뺀다 — 백필이 ④ 와 같은 메일을 두고 경쟁해 호출을 한 번 더 쓰지 않게.
   * 읽거나 창을 벗어나도 ④ 가 못 뽑았으면 그때 후보로 돌아온다. 할 일 제안 행이 이미 있는 메일도 뺀다 — todo_extracted_at 이 생기기 전(WP-2391)
   * ④ 가 이미 뽑은 메일을 다시 부르지 않게(WP-2393).
   */
  private static Condition todoBackfillCandidate(OffsetDateTime since) {
    Condition awaitingPersonalAnalysis =
        EMAIL_FOLDER
            .NAME
            .eq("INBOX")
            .and(EMAIL_FOLDER.SERVER_SENT.isFalse())
            .and(EMAIL_MESSAGE.SEEN.isFalse())
            .and(EMAIL_MESSAGE.AI_ANALYZED_AT.isNull())
            .and(EMAIL_MESSAGE.RECEIVED_AT.ge(OffsetDateTime.now().minus(NEEDS_REPLY_WINDOW)));
    return EMAIL_ACCOUNT
        .AI_ENABLED
        .isTrue()
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .and(EMAIL_MESSAGE.TODO_EXTRACTED_AT.isNull())
        .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
        .and(EMAIL_MESSAGE.RECEIVED_AT.ge(since))
        .and(
            EMAIL_FOLDER
                .NAME
                .eq("INBOX")
                .and(EMAIL_FOLDER.SERVER_SENT.isFalse())
                .or(EmailFolderRepository.sentFolderCondition()))
        .andNot(awaitingPersonalAnalysis)
        .andNotExists(
            DSL.selectOne()
                .from(MAIL_TODO_SUGGESTION)
                .where(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID.eq(EMAIL_MESSAGE.ID)));
  }

  /** WP-2393 그 사용자의 백필 후보 메일 id — 최신 수신순, 최대 limit 건. */
  public List<Long> listTodoBackfillIds(long userId, OffsetDateTime since, int limit) {
    return listTodoBackfillCandidates(userId, since, null, limit).stream()
        .map(TodoBackfillCandidate::id)
        .toList();
  }

  /**
   * WP-2393 백필 후보 한 쪽(page) — 최신순(받은 시각·id 내림차순)으로, after 가 있으면 그 후보 뒤(더 오래된 쪽)부터 가져온다. 한 회차 안에서
   * 건너뛴 후보(본문 대기·차단기 건너뜀 등)가 앞자리를 계속 차지해도 더 오래된 메일까지 넘어가게 하려는 키셋 페이지다(리뷰 후속).
   *
   * @param after 앞 쪽의 마지막 후보(처음이면 null)
   */
  public List<TodoBackfillCandidate> listTodoBackfillCandidates(
      long userId, OffsetDateTime since, TodoBackfillCandidate after, int limit) {
    Condition page =
        after == null
            ? DSL.noCondition()
            : DSL.row(EMAIL_MESSAGE.RECEIVED_AT, EMAIL_MESSAGE.ID)
                .lt(after.receivedAt(), after.id());
    return dsl.select(EMAIL_MESSAGE.ID, EMAIL_MESSAGE.RECEIVED_AT)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .where(EMAIL_ACCOUNT.USER_ID.eq(userId))
        .and(todoBackfillCandidate(since))
        .and(page)
        .orderBy(EMAIL_MESSAGE.RECEIVED_AT.desc(), EMAIL_MESSAGE.ID.desc())
        .limit(limit)
        .fetch(r -> new TodoBackfillCandidate(r.value1(), r.value2()));
  }

  /** WP-2393 백필 후보 하나 — id 와 키셋 페이지 기준인 받은 시각(후보 조건이 since 이후라 null 이 아니다). */
  public record TodoBackfillCandidate(long id, OffsetDateTime receivedAt) {}

  /**
   * WP-2393 현재 테넌트에서 since 이후 백필 후보가 하나라도 있는 사용자 id — since 는 호출부(스케줄러)가 최근 14일로 정한다. 오늘(KST) 호출 수가
   * 하루 상한 이상인 사용자는 뺀다 — 후보가 남아 있어도 서비스가 바로 0 을 돌려줄 사용자가 회차 슬롯을 차지하지 않게.
   *
   * @param today 하루 상한의 날짜(KST)
   * @param dailyCap 사용자당 하루 호출 상한
   */
  public List<Long> listTodoBackfillUserIds(OffsetDateTime since, LocalDate today, int dailyCap) {
    return dsl.selectDistinct(EMAIL_ACCOUNT.USER_ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .where(todoBackfillCandidate(since))
        .andNotExists(
            DSL.selectOne()
                .from(MAIL_TODO_BACKFILL_USAGE)
                .where(MAIL_TODO_BACKFILL_USAGE.USER_ID.eq(EMAIL_ACCOUNT.USER_ID))
                .and(MAIL_TODO_BACKFILL_USAGE.DAY.eq(today))
                .and(MAIL_TODO_BACKFILL_USAGE.CALLS.ge(dailyCap)))
        .orderBy(EMAIL_ACCOUNT.USER_ID)
        .fetch(EMAIL_ACCOUNT.USER_ID);
  }

  /**
   * WP-149 ③ 결과 저장 — 공유 content 에 분류·객관 요약·생략 표시·시도 시각을 기록한다. 원본별 1회라 시도 기록이 없을 때만 쓴다(조건부 UPDATE —
   * 동시·다중 인스턴스에서도 한 번만). 분류가 null(미지 값)이면 기존 값(④ 보충값)을 지우지 않는다.
   *
   * @return 이번 호출이 기록했으면 true(⑤ 형제 재계산 트리거)
   */
  public boolean saveContentAnalysis(
      long messageId, String category, String summary, boolean summarySkipped) {
    return dsl.update(EMAIL_CONTENT)
            .set(
                EMAIL_CONTENT.AI_CATEGORY,
                DSL.coalesce(
                    DSL.val(category, EMAIL_CONTENT.AI_CATEGORY), EMAIL_CONTENT.AI_CATEGORY))
            .set(EMAIL_CONTENT.AI_SUMMARY, blankToNull(summary))
            .set(EMAIL_CONTENT.AI_SUMMARY_SKIPPED, summarySkipped)
            .set(EMAIL_CONTENT.AI_SUMMARIZED_AT, OffsetDateTime.now())
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            // WP-130: 자기 사본을 적재·검증한 envelope 만 공유 분석을 쓴다
            .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
            .and(EMAIL_CONTENT.AI_SUMMARIZED_AT.isNull())
            .execute()
        > 0;
  }

  /** WP-149 온디맨드 강제 요약(공통 티어) — 생략 표시를 지우고 요약·시도 시각을 기록한다. 분류는 건드리지 않는다. */
  public void saveForcedContentSummary(long messageId, String summary) {
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.AI_SUMMARY, blankToNull(summary))
        .set(EMAIL_CONTENT.AI_SUMMARY_SKIPPED, false)
        .set(EMAIL_CONTENT.AI_SUMMARIZED_AT, OffsetDateTime.now())
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
        .execute();
  }

  /** WP-149 ⑤: content 를 공유하는 사본 중 ④ 원판정(raw)이 있는 것 — ③ 분류가 늦게 왔을 때 재계산 대상. */
  public List<Long> listAnalyzedSiblingIds(long contentId) {
    return dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.CONTENT_ID.eq(contentId))
        .and(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW.isNotNull())
        .fetch(EMAIL_MESSAGE.ID);
  }

  /**
   * WP-359: content 를 공유하는 모든 사본의 (소유자, 계정) — 분석 여부와 무관. 분류는 공유 원본에 저장되므로 아직 분석 안 된 사본의 "분류 전" 화면도
   * 무효화해야 해서 {@link #listAnalyzedSiblingIds} 와 따로 둔다.
   */
  public List<ContentOwner> listContentOwners(long contentId) {
    return dsl.selectDistinct(EMAIL_ACCOUNT.USER_ID, EMAIL_MESSAGE.ACCOUNT_ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .where(EMAIL_MESSAGE.CONTENT_ID.eq(contentId))
        .fetch(r -> new ContentOwner(r.value1(), r.value2()));
  }

  /** content 사본의 소유자·계정 — 메일 변경 알림 수신 단위. */
  public record ContentOwner(long userId, long accountId) {}

  /** WP-149 ⑤ 규칙 입력 행(소유자·보낸 사람·수신자·자동 발송·유효 분류(WP-1341)·raw). 형제 사본은 소유자가 달라 userId 를 함께 읽는다. */
  public Optional<RuleRow> findRuleRow(long messageId) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_ACCOUNT.USER_ID,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.TO_ADDRESSES,
            EMAIL_MESSAGE.CC_ADDRESSES,
            EMAIL_CONTENT.AUTO_GENERATED,
            effectiveCategoryField(), // WP-1341: ⑤ 는 유효 분류로 차단을 판정한다
            EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .fetchOptional(
            r ->
                new RuleRow(
                    r.get(EMAIL_MESSAGE.ID),
                    r.get(EMAIL_ACCOUNT.USER_ID),
                    r.get(EMAIL_MESSAGE.FROM_ADDRESS),
                    r.get(EMAIL_MESSAGE.TO_ADDRESSES),
                    r.get(EMAIL_MESSAGE.CC_ADDRESSES),
                    Boolean.TRUE.equals(r.get(EMAIL_CONTENT.AUTO_GENERATED)),
                    r.get(EFFECTIVE_CATEGORY, String.class),
                    r.get(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)));
  }

  /** WP-149 ⑤ 최종값 저장 — ai_needs_reply 는 회신필요 술어(needsReplyCondition)가 읽는 값이다. */
  public void updateFinalNeedsReply(long messageId, Boolean value) {
    // 값이 바뀔 때만 UPDATE — 재계산이 같은 값을 다시 쓰는 불필요한 쓰기(행 버전·WAL)를 피한다(NULL 안전 비교)
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.AI_NEEDS_REPLY, value)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_MESSAGE.AI_NEEDS_REPLY.isDistinctFrom(value))
        .execute();
  }

  /**
   * WP-149 분석 컨텍스트 행.
   *
   * @param contentId 공유 content id(레거시 envelope 는 null — 분석 불가)
   * @param fetched 이 envelope 가 자기 사본을 적재·검증했는지(아니면 본문 유래 값이 가려져 있다)
   * @param seen 읽음 여부 — 선제 분석(본문 적재 직후)은 안 읽은 메일만 한다(판단 13). 온디맨드 요약은 보지 않는다
   * @param contentAttempted ③ 시도 여부(content.ai_summarized_at — 생략해도 기록됨)
   * @param personalAnalyzed ④ 시도 여부(ai_analyzed_at)
   * @param personalAttempted 개인 요약 시도 여부(ai_personal_summarized_at)
   * @param contentCategory 검증된 공용 분류(원본) — ③·④ 보충이 "원본 분류가 비었는지" 볼 때
   * @param category 유효 분류(WP-1341 — 직접 &gt; 개인 비서 &gt; 공용) — ⑤ 규칙·개인 요약 생략 판정 입력
   * @param sent 보낸 메일 여부(WP-2393 — 앱 발송 기록 폴더(SENT)이거나 server_sent 폴더)
   * @param messageIdHeader Message-ID 헤더(WP-2393 — 앱 발송본의 서버 사본 중복 판정용)
   * @param todoExtracted 할 일 추출을 마쳤는지(WP-2393 — todo_extracted_at 이 있음, 다시 부르지 않는다)
   * @param senderIsMember 보낸 사람이 이 테넌트 사내 구성원인지(WP-1342 분류 신호·보정 — 같은 조회에서 EXISTS 로 판정, WP-1346)
   */
  public record AnalysisContext(
      long messageId,
      long accountId,
      Long contentId,
      boolean aiEnabled,
      String folderName,
      boolean fetched,
      boolean seen,
      String subject,
      String fromAddress,
      String fromName,
      String toAddresses,
      String ccAddresses,
      String bodyText,
      String bodyHtml,
      String snippet,
      boolean autoGenerated,
      String contentCategory,
      String contentSummary,
      boolean contentAttempted,
      boolean contentSummarySkipped,
      boolean personalAnalyzed,
      String personalSummary,
      boolean personalAttempted,
      boolean personalSummarySkipped,
      OffsetDateTime receivedAt,
      String category,
      boolean senderIsMember,
      String threadId,
      boolean sent,
      String messageIdHeader,
      boolean todoExtracted,
      String bccAddresses) {}

  /** WP-149 ⑤ 규칙 입력 행. raw 가 null 이면 ④ 미분석(또는 배포 전 분류) — 재계산하지 않는다. */
  public record RuleRow(
      long messageId,
      long userId,
      String fromAddress,
      String toAddresses,
      String ccAddresses,
      boolean autoGenerated,
      String category,
      Boolean raw) {}

  /**
   * WP-149 ④ 결과 저장 — LLM 원판정(raw)·시도 시각, 그리고 개인 요약(요청해 받았으면) 또는 생략 표시. 사본별 1회라 ai_analyzed_at 이 없을
   * 때만 쓴다(조건부 UPDATE).
   *
   * @param writePersonalSummary 개인 요약을 요청했고 형식이 맞았음 → 요약·시도 시각 기록(공백은 NULL, #484)
   * @param personalSummarySkipped 개인 비서가 있으나 생략 조건이라 요청하지 않음 → 생략 표시
   * @return 이번 호출이 기록했으면 true
   */
  public boolean savePersonalAnalysis(
      long messageId,
      boolean raw,
      boolean writePersonalSummary,
      String personalSummary,
      boolean personalSummarySkipped) {
    UpdateSetMoreStep<EmailMessageRecord> update =
        dsl.update(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW, raw)
            .set(EMAIL_MESSAGE.AI_ANALYZED_AT, OffsetDateTime.now());
    if (writePersonalSummary) {
      update =
          update
              .set(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY, blankToNull(personalSummary))
              .set(EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT, OffsetDateTime.now())
              .set(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED, false);
    } else if (personalSummarySkipped) {
      update = update.set(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED, true);
    }
    return update
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_MESSAGE.AI_ANALYZED_AT.isNull())
            .execute()
        > 0;
  }

  /**
   * WP-1341 개인 비서 분류 저장 — 이 사본의 ai_personal_category 만 쓴다. 사용자가 직접 바꾼 분류(user_category)는 건드리지
   * 않는다(유효 분류에서 직접 분류가 늘 먼저다). 값이 같으면 쓰지 않는다.
   *
   * @return 값이 바뀌었으면 true
   */
  public boolean savePersonalCategory(long messageId, String category) {
    return dsl.update(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.AI_PERSONAL_CATEGORY, category)
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_MESSAGE.AI_PERSONAL_CATEGORY.isDistinctFrom(category))
            .execute()
        > 0;
  }

  /**
   * WP-1341 분류 바꾸기 대상 상태 — 소유 검증 포함(타인·비활성 계정 메일이면 empty). 유효 분류는 목록·상세와 같은 식이다.
   *
   * @param aiEnabled 계정 AI 사용(학습 가능 조건)
   * @param category 지금 유효 분류(없으면 null)
   * @param categoryByMe 직접 바꾼 분류인지
   */
  public record CategoryState(
      long messageId, long accountId, boolean aiEnabled, String category, boolean categoryByMe) {}

  /** {@link CategoryState} 조회. */
  public Optional<CategoryState> findCategoryState(long userId, long messageId) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_ACCOUNT.AI_ENABLED,
            effectiveCategoryField(),
            categoryByMeField())
        .from(EMAIL_MESSAGE)
        .join(EMAIL_ACCOUNT)
        .on(EMAIL_ACCOUNT.ID.eq(EMAIL_MESSAGE.ACCOUNT_ID))
        .leftJoin(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .and(EMAIL_ACCOUNT.USER_ID.eq(userId))
        .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())
        .fetchOptional(
            r ->
                new CategoryState(
                    r.get(EMAIL_MESSAGE.ID),
                    r.get(EMAIL_MESSAGE.ACCOUNT_ID),
                    Boolean.TRUE.equals(r.get(EMAIL_ACCOUNT.AI_ENABLED)),
                    r.get(EFFECTIVE_CATEGORY, String.class),
                    Boolean.TRUE.equals(r.get(CATEGORY_BY_ME, Boolean.class))));
  }

  /**
   * WP-1341 직접 바꾼 분류 저장 — 이 사본의 user_category 만 쓴다(공유 원본 분류는 건드리지 않는다 — 동료에게 새면 안 된다). null 이면 지워
   * AI 분류로 되돌린다. 소유 검증은 호출자가 먼저 한다.
   */
  public void saveUserCategory(long messageId, String category) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.USER_CATEGORY, category)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .execute();
  }

  /** WP-149 개인 요약만 저장(열람 시 요약만 모드·"AI 요약" 강제 생성) — 생략 표시를 지운다. 공백은 NULL(#484). */
  public void savePersonalSummary(long messageId, String summary) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY, blankToNull(summary))
        .set(EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT, OffsetDateTime.now())
        .set(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED, false)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .execute();
  }

  /** WP-149 개인 요약 생략 표시만 남긴다(열람 시 요약만 모드에서 생략 조건일 때). */
  public void markPersonalSummarySkipped(long messageId) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED, true)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .execute();
  }

  /**
   * WP-149: 공통 비서가 없을 때 ④ 가 받은 분류로 공유 content 분류를 보충한다 — 비어 있을 때만(덮어쓰기 금지, 원자적 조건부 UPDATE). 자기 사본을
   * 적재·검증한 envelope 만 쓴다(WP-130).
   */
  public boolean fillContentCategoryIfEmpty(long messageId, String category) {
    return dsl.update(EMAIL_CONTENT)
            .set(EMAIL_CONTENT.AI_CATEGORY, category)
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ID.eq(messageId))
            .and(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            .and(EMAIL_MESSAGE.FETCHED_AT.isNotNull())
            .and(EMAIL_CONTENT.AI_CATEGORY.isNull())
            .execute()
        > 0;
  }

  // ===== WP-962 메일 옮기기(보관·메일함 이동·휴지통) =====

  /**
   * 옮길 메일 한 통의 현재 위치(WP-962).
   *
   * @param folderName email_folder.name — IMAP 은 폴더를 여는 이름, 로컬 보낸 기록은 {@code SENT}
   * @param folderRole 서버 폴더 역할(ARCHIVE·USER), INBOX·SENT 행이면 null
   * @param seenPushPending 로컬 읽음 변경이 아직 서버에 반영되지 않았는지(WP-187)
   * @param flagged 로컬 별표(WP-1741)
   * @param flaggedPushPending 로컬 별표 변경이 아직 서버에 반영되지 않았는지(WP-1741)
   * @param hasProviderAttachments Graph 첨부 id 를 저장한 첨부 행이 있는지 — 옮기면 첨부 id 도 바뀌어 다시 받아야 한다
   * @param folderUidValidity 지금 메일함에 기록된 IMAP UIDVALIDITY(아직 가져오지 않았으면 null) — 서버 값과 다르면 UID 를 믿을 수
   *     없다
   * @param originalFolderId 휴지통에 있는 메일의 원래 메일함 id(WP-1681 — 되살리기 목적지). 휴지통 밖이거나 다른 앱에서 지운 메일·원래
   *     메일함이 사라졌으면 null
   * @param serverSent 동기화한 서버 보낸편지함 행인지(WP-2625 — 앱 발송 기록 SENT 행과 구분한다)
   * @param sentAt 보낸 시각, 없으면 행을 만든 시각(WP-2625 — 보낸 직후 유예·동기화 창 판정용)
   */
  public record MoveSource(
      long messageId,
      long folderId,
      String folderName,
      String folderRole,
      Long imapUid,
      String providerMessageId,
      boolean seen,
      boolean seenPushPending,
      boolean flagged,
      boolean flaggedPushPending,
      boolean hasProviderAttachments,
      Long folderUidValidity,
      Long originalFolderId,
      boolean serverSent,
      OffsetDateTime sentAt) {}

  /** 계정의 메일들 현재 위치(WP-962). 다른 계정 메일·없는 id 는 빠진다 — 호출자가 개수로 404 를 판정한다. */
  public List<MoveSource> findMoveSources(long accountId, Collection<Long> messageIds) {
    return dsl.select(
            EMAIL_MESSAGE.ID,
            EMAIL_MESSAGE.FOLDER_ID,
            EMAIL_FOLDER.NAME,
            EMAIL_FOLDER.ROLE,
            EMAIL_MESSAGE.IMAP_UID,
            EMAIL_MESSAGE.PROVIDER_MESSAGE_ID,
            EMAIL_MESSAGE.SEEN,
            EMAIL_MESSAGE.SEEN_PUSH_PENDING,
            EMAIL_MESSAGE.FLAGGED,
            EMAIL_MESSAGE.FLAGGED_PUSH_PENDING,
            DSL.field(
                DSL.exists(
                    DSL.selectOne()
                        .from(EMAIL_ATTACHMENT)
                        .where(EMAIL_ATTACHMENT.MESSAGE_ID.eq(EMAIL_MESSAGE.ID))
                        .and(EMAIL_ATTACHMENT.PROVIDER_ATTACHMENT_ID.isNotNull()))),
            EMAIL_FOLDER.UID_VALIDITY,
            EMAIL_MESSAGE.ORIGINAL_FOLDER_ID,
            EMAIL_FOLDER.SERVER_SENT,
            SENT_OR_CREATED_AT)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.ID.in(messageIds))
        .orderBy(EMAIL_MESSAGE.ID)
        .fetch(
            r ->
                new MoveSource(
                    r.get(EMAIL_MESSAGE.ID),
                    r.get(EMAIL_MESSAGE.FOLDER_ID),
                    r.get(EMAIL_FOLDER.NAME),
                    r.get(EMAIL_FOLDER.ROLE),
                    r.get(EMAIL_MESSAGE.IMAP_UID),
                    r.get(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID),
                    Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.SEEN)),
                    Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.SEEN_PUSH_PENDING)),
                    Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.FLAGGED)),
                    Boolean.TRUE.equals(r.get(EMAIL_MESSAGE.FLAGGED_PUSH_PENDING)),
                    Boolean.TRUE.equals(r.get(10, Boolean.class)),
                    r.get(EMAIL_FOLDER.UID_VALIDITY),
                    r.get(EMAIL_MESSAGE.ORIGINAL_FOLDER_ID),
                    Boolean.TRUE.equals(r.get(EMAIL_FOLDER.SERVER_SENT)),
                    r.get(SENT_OR_CREATED_AT)));
  }

  /**
   * 서버 보낸편지함 사본을 가리던 앱 발송 기록(WP-2625) — {@link #findServerSentCopies} 의 거꾸로. 서버 사본이 지워지면 같은
   * Message-ID(꺾쇠 뺀 값)의 로컬 SENT 행도 함께 지워야 보낸편지함에 남지 않는다.
   *
   * @param serverSentMessageIds 서버 보낸편지함(server_sent) 행 id들
   * @return 같은 계정에서 그 사본들과 Message-ID 가 같은 앱 발송 기록(로컬 SENT 행) id들
   */
  public List<Long> findAppSentByServerCopy(long accountId, Collection<Long> serverSentMessageIds) {
    if (serverSentMessageIds.isEmpty()) {
      return List.of();
    }
    return dsl.select(APP_SENT.ID)
        .from(APP_SENT)
        .join(APP_SENT_FOLDER)
        .on(APP_SENT_FOLDER.ID.eq(APP_SENT.FOLDER_ID))
        .where(APP_SENT.ACCOUNT_ID.eq(accountId))
        .and(APP_SENT_FOLDER.NAME.eq(EmailFolderRepository.LOCAL_SENT))
        .and(APP_SENT_FOLDER.SERVER_SENT.isFalse())
        .and(APP_SENT.MESSAGE_ID.isNotNull())
        .and(
            MessageIds.bare(APP_SENT.MESSAGE_ID)
                .in(
                    DSL.select(MessageIds.bare(EMAIL_MESSAGE.MESSAGE_ID))
                        .from(EMAIL_MESSAGE)
                        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
                        .and(EMAIL_MESSAGE.ID.in(serverSentMessageIds))
                        .and(EMAIL_MESSAGE.MESSAGE_ID.isNotNull())))
        .orderBy(APP_SENT.ID)
        .fetch(APP_SENT.ID);
  }

  /**
   * 메일들의 Message-ID(꺾쇠 뺀 값, WP-2625 3회차 — 서버에서 Message-ID 로 찾기용). Message-ID 가 없는 메일은 빠진다.
   *
   * @return 메일 id → 꺾쇠 뺀 Message-ID
   */
  public Map<Long, String> findBareMessageIds(long accountId, Collection<Long> messageIds) {
    if (messageIds.isEmpty()) {
      return Map.of();
    }
    return dsl.select(EMAIL_MESSAGE.ID, MessageIds.bare(EMAIL_MESSAGE.MESSAGE_ID))
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_MESSAGE.ID.in(messageIds))
        .and(EMAIL_MESSAGE.MESSAGE_ID.isNotNull())
        .fetchMap(r -> r.value1(), r -> r.value2());
  }

  /**
   * 앱 발송 기록들의 서버 보낸편지함 사본 id 들(WP-2625 3회차 /simplify — {@link #findServerSentCopies} 의 묶음판, 같은 규칙:
   * 같은 계정 server_sent 메일함에서 꺾쇠 뺀 Message-ID 가 같은 행). 사본이 없는 기록은 빠진다.
   *
   * @return 앱 기록 id → 사본 id 들
   */
  public Map<Long, List<Long>> findServerSentCopyIds(
      long accountId, Collection<Long> localSentIds) {
    if (localSentIds.isEmpty()) {
      return Map.of();
    }
    return dsl.select(APP_SENT.ID, EMAIL_MESSAGE.ID)
        .from(APP_SENT)
        .join(EMAIL_MESSAGE)
        .on(EMAIL_MESSAGE.ACCOUNT_ID.eq(APP_SENT.ACCOUNT_ID))
        .and(MessageIds.bare(EMAIL_MESSAGE.MESSAGE_ID).eq(MessageIds.bare(APP_SENT.MESSAGE_ID)))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .where(APP_SENT.ACCOUNT_ID.eq(accountId))
        .and(APP_SENT.ID.in(localSentIds))
        .and(APP_SENT.MESSAGE_ID.isNotNull())
        .and(EMAIL_MESSAGE.MESSAGE_ID.isNotNull())
        .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
        .orderBy(EMAIL_MESSAGE.ID)
        .fetchGroups(APP_SENT.ID, EMAIL_MESSAGE.ID);
  }

  /**
   * 앱이 보낸 기록(로컬 SENT 행)의 서버 보낸편지함 사본들(WP-2625) — 같은 계정 server_sent 메일함에서 Message-ID(꺾쇠 뺀 값)가 같은 행
   * 모두(id 순). 앱의 IMAP APPEND 사본과 서버 자동 저장 사본처럼 한 메일에 사본이 여럿일 수 있다 — 하나만 옮기면 앱 기록이 가리던 나머지가 보낸편지함에
   * 나타나므로 모두 돌려준다(3회차 지적 1). 앱 기록에 Message-ID 가 없거나 사본을 아직 동기화하지 않았으면 빈 목록.
   */
  public List<MoveSource> findServerSentCopies(long accountId, long localSentMessageId) {
    List<Long> copyIds =
        dsl.select(EMAIL_MESSAGE.ID)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
            .and(EMAIL_MESSAGE.MESSAGE_ID.isNotNull())
            .and(
                MessageIds.bare(EMAIL_MESSAGE.MESSAGE_ID)
                    .eq(
                        DSL.select(MessageIds.bare(APP_SENT.MESSAGE_ID))
                            .from(APP_SENT)
                            .where(APP_SENT.ID.eq(localSentMessageId))
                            .and(APP_SENT.ACCOUNT_ID.eq(accountId))))
            .orderBy(EMAIL_MESSAGE.ID)
            .fetch(EMAIL_MESSAGE.ID);
    return copyIds.isEmpty() ? List.of() : findMoveSources(accountId, copyIds);
  }

  /**
   * 서버에서 옮긴 메일을 같은 행 그대로 새 메일함으로 옮긴다(WP-962). id·본문(content)·첨부 행·AI 판정이 그대로 남아 새 메일함에 바로 보이고 본문을
   * 다시 받지 않는다. 다음 동기화는 (account, folder, imap_uid)·(account, provider_message_id) 로 이미 있는 메일로 보고 넣지
   * 않는다.
   *
   * @param imapUid 새 메일함의 UID(IMAP) — Graph 면 null
   * @param providerMessageId 옮긴 뒤의 Graph 메시지 id — IMAP 이면 null
   * @param clearSeenPending 로컬 읽음을 옮기기 전에 서버에 반영했으면 true — 대기 표시를 푼다. false 면 대기를 남겨 재시도 배치가 새 위치로
   *     반영한다
   * @param clearFlaggedPending 로컬 별표를 옮기기 전에 서버에 반영했으면 true — 별표 대기 표시를 푼다(WP-1741, 읽음과 같다)
   * @param originalFolderId 휴지통으로 옮기면 옮기기 전 메일함 id(WP-1681 — 되살리기 목적지), 그 밖(휴지통에서 나가는 경우 포함)은 null
   *     로 지운다
   * @return 바뀐 행 수(0|1)
   */
  public int relocate(
      long messageId,
      long folderId,
      Long imapUid,
      String providerMessageId,
      boolean clearSeenPending,
      boolean clearFlaggedPending,
      Long originalFolderId) {
    var update =
        dsl.update(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
            .set(EMAIL_MESSAGE.IMAP_UID, imapUid)
            .set(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID, providerMessageId)
            .set(EMAIL_MESSAGE.ORIGINAL_FOLDER_ID, originalFolderId);
    if (clearSeenPending) {
      update =
          update
              .set(EMAIL_MESSAGE.SEEN_PUSH_PENDING, false)
              .set(EMAIL_MESSAGE.SEEN_PUSH_ATTEMPTS, 0)
              .setNull(EMAIL_MESSAGE.SEEN_PUSH_NEXT_AT);
    }
    if (clearFlaggedPending) {
      update =
          update
              .set(EMAIL_MESSAGE.FLAGGED_PUSH_PENDING, false)
              .set(EMAIL_MESSAGE.FLAGGED_PUSH_ATTEMPTS, 0)
              .setNull(EMAIL_MESSAGE.FLAGGED_PUSH_NEXT_AT);
    }
    return update.where(EMAIL_MESSAGE.ID.eq(messageId)).execute();
  }

  /**
   * 옮긴 자리에 이미 다른 행이 있는지(WP-962) — 옮기는 사이 대상 메일함 동기화가 먼저 넣었으면 같은 행을 둘 만들 수 없어 원래 행을 지운다. IMAP 은
   * (account, folder, uid), Graph 는 계정 안 provider id 로 본다(유니크 제약과 같은 범위).
   */
  public boolean existsAtDestination(
      long accountId, long folderId, Long imapUid, String providerMessageId) {
    Condition at =
        providerMessageId != null
            ? EMAIL_MESSAGE.PROVIDER_MESSAGE_ID.eq(providerMessageId)
            : EMAIL_MESSAGE.FOLDER_ID.eq(folderId).and(EMAIL_MESSAGE.IMAP_UID.eq(imapUid));
    return dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId).and(at));
  }

  /**
   * 메일 행들을 지운다(WP-962 — 휴지통으로 옮겼거나 새 위치를 모르는 메일). 다른 envelope 가 참조하지 않게 된 content 도 정리한다.
   *
   * @return 지운 행 수
   */
  public int deleteByIds(long accountId, Collection<Long> messageIds) {
    if (messageIds.isEmpty()) {
      return 0;
    }
    return deleteWithContentGc(
        EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId).and(EMAIL_MESSAGE.ID.in(messageIds)));
  }
}
