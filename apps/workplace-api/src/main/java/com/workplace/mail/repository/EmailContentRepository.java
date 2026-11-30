package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.tables.EmailContent.EMAIL_CONTENT;

import com.workplace.file.api.InternalFileCategories;
import com.workplace.jooq.tables.EmailContent;
import com.workplace.jooq.tables.records.EmailContentRecord;
import com.workplace.mail.dto.ContentSource;
import com.workplace.mail.dto.ParsedMessage;
import com.workplace.mail.util.MailContentHash;
import com.workplace.mail.util.MessageIds;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.InsertSetMoreStep;
import org.jooq.UpdateSetMoreStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * email_content 접근 레포지터리.
 *
 * <p>테넌트 내 (message_id, 공유 지문) 단위로 find-or-create 를 제공하고(WP-130), 후속 본문 적재(lazy)는 {@code claimBody}
 * 로 첫 적재자만 기록한다. 모든 메서드는 호출자가 테넌트 GUC 가 주입된 트랜잭션 내에서 실행해야 한다 — RLS WITH CHECK 위반 방지.
 */
@Slf4j
@Repository
@RequiredArgsConstructor
public class EmailContentRepository {

  private final DSLContext dsl;

  /**
   * 공유 가능한 기존 content 를 찾거나, 없으면 헤더만으로 신규 생성해 id 를 반환한다.
   *
   * <p>WP-130: 공유 키 = (tenant_id, message_id, fingerprint). fingerprint 는 {@link
   * MailContentHash#fingerprint} — 수신 경로·발신자·Date·제목·[IMAP] 본문 구조. Message-ID 만 같은 위조 메일은 지문이 달라 별도
   * content 가 된다. message_id 가 없거나 지문을 만들 수 없으면(IMAP 구조 요약 실패) 공유하지 않고 항상 신규 생성한다.
   *
   * <p>동시 삽입 경쟁(race) 처리: {@code ON CONFLICT DO NOTHING} 이 충돌하면 returning 결과가 없으므로 재조회로 폴백한다.
   *
   * @param tenantId 현재 테넌트
   * @param m 파싱된 메시지(헤더 정보 사용, 본문은 사용하지 않음 — lazy 적재)
   * @param source 수신 경로(지문 재료 — 경로가 다르면 공유하지 않음)
   * @return email_content.id
   */
  public long findOrCreate(long tenantId, ParsedMessage m, ContentSource source) {
    String fingerprint = m.messageId() == null ? null : MailContentHash.fingerprint(source, m);

    // 공유 불가(message_id 또는 지문 없음) → 부분 유니크 인덱스 제외 대상이라 항상 신규 삽입
    if (fingerprint == null) {
      return createDedicated(tenantId, m);
    }

    Optional<Long> existing = findShared(tenantId, m.messageId(), fingerprint);
    if (existing.isPresent()) return existing.get();

    // 부분 유니크 인덱스(email_content_tenant_message_fp_uk) — 타겟 미지정 onConflictDoNothing 으로 경쟁 삽입 흡수
    insertContent(tenantId, m, fingerprint).onConflictDoNothing().execute();

    // 삽입 또는 기존 행 재조회 — 행을 찾지 못하면 RLS GUC 미설정 의심으로 명시적 예외
    return findShared(tenantId, m.messageId(), fingerprint)
        .orElseThrow(
            () ->
                new IllegalStateException(
                    "email_content find-or-create 재조회 실패: tenant/message_id/fingerprint 행을 찾지 못함 (RLS GUC 미설정 의심)"));
  }

  private Optional<Long> findShared(long tenantId, String messageId, String fingerprint) {
    return dsl.select(EMAIL_CONTENT.ID)
        .from(EMAIL_CONTENT)
        .where(EMAIL_CONTENT.TENANT_ID.eq(tenantId))
        .and(EMAIL_CONTENT.MESSAGE_ID.eq(messageId))
        .and(EMAIL_CONTENT.FINGERPRINT.eq(fingerprint))
        .fetchOptionalInto(Long.class);
  }

  private InsertSetMoreStep<EmailContentRecord> insertContent(
      long tenantId, ParsedMessage m, String fingerprint) {
    return dsl.insertInto(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.TENANT_ID, tenantId)
        .set(EMAIL_CONTENT.MESSAGE_ID, m.messageId())
        .set(EMAIL_CONTENT.FINGERPRINT, fingerprint)
        .set(EMAIL_CONTENT.SUBJECT, m.subject())
        .set(EMAIL_CONTENT.IN_REPLY_TO, m.inReplyTo())
        .set(EMAIL_CONTENT.MAIL_REFERENCES, m.references())
        .set(EMAIL_CONTENT.THREAD_ID, m.threadId());
  }

  /**
   * 아직 본문이 없는 content 에 한해 본문을 기록한다(첫 적재자 선점). WP-130: 공유 본문은 한 번 기록되면 다른 수신자의 적재로 덮어쓰지 않는다 — 덮어쓰기는
   * 위조 메일이 원본 수신자들의 본문을 바꾸는 경로였다.
   *
   * <p>조건부 UPDATE({@code body_fetched_at IS NULL})라 동시 적재 경쟁에서도 정확히 한 쪽만 true 를 받는다(행 잠금 후 재평가).
   *
   * @return true: 이번 호출이 본문을 기록함. false: 이미 다른 envelope 가 기록함(호출자가 해시 비교).
   */
  public boolean claimBody(long contentId, String bodyText, String bodyHtml, String snippet) {
    return setBody(bodyText, bodyHtml, snippet)
            .where(EMAIL_CONTENT.ID.eq(contentId))
            .and(EMAIL_CONTENT.BODY_FETCHED_AT.isNull())
            .execute()
        > 0;
  }

  /** 기록된 본문 해시. 본문 미적재 또는 해시 미계산이면 null. */
  public String findContentHash(long contentId) {
    return dsl.select(EMAIL_CONTENT.CONTENT_HASH)
        .from(EMAIL_CONTENT)
        .where(EMAIL_CONTENT.ID.eq(contentId))
        .fetchOneInto(String.class);
  }

  /**
   * 공유 content 에서 분리할 envelope 용 새 content 를 만든다(WP-130). 헤더(제목·스레드)만 복사하고 본문은 비운다. fingerprint 는
   * NULL 이라 다른 수신과 다시 공유되지 않는다.
   *
   * @return 새 email_content.id
   */
  public long forkHeaders(long contentId) {
    // 헤더 컬럼만 조회 — 원본 본문(대용량 가능)은 옮기지 않는다
    var src =
        dsl.select(
                EMAIL_CONTENT.TENANT_ID,
                EMAIL_CONTENT.MESSAGE_ID,
                EMAIL_CONTENT.SUBJECT,
                EMAIL_CONTENT.IN_REPLY_TO,
                EMAIL_CONTENT.MAIL_REFERENCES,
                EMAIL_CONTENT.THREAD_ID)
            .from(EMAIL_CONTENT)
            .where(EMAIL_CONTENT.ID.eq(contentId))
            .fetchSingle();
    return dsl.insertInto(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.TENANT_ID, src.value1())
        .set(EMAIL_CONTENT.MESSAGE_ID, src.value2())
        .set(EMAIL_CONTENT.SUBJECT, src.value3())
        .set(EMAIL_CONTENT.IN_REPLY_TO, src.value4())
        .set(EMAIL_CONTENT.MAIL_REFERENCES, src.value5())
        .set(EMAIL_CONTENT.THREAD_ID, src.value6())
        .returning(EMAIL_CONTENT.ID)
        .fetchOne()
        .get(EMAIL_CONTENT.ID);
  }

  /**
   * 공유하지 않는 전용 content 를 헤더만으로 만든다(보낸메일 행 — WP-130). 지문이 NULL 이라 어떤 수신과도 공유되지 않는다.
   *
   * @return 새 email_content.id
   */
  public long createDedicated(long tenantId, ParsedMessage m) {
    return insertContent(tenantId, m, null)
        .returning(EMAIL_CONTENT.ID)
        .fetchOne()
        .get(EMAIL_CONTENT.ID);
  }

  /**
   * 본문을 무조건 기록한다(덮어쓰기). 공유되지 않는 전용 content({@link #createDedicated})에만 쓴다 — 공유 가능한 content 에는
   * {@link #claimBody} 를 쓴다. content_hash 는 {@link MailContentHash#of} — V93 백필과 동일 알고리즘·구분자.
   */
  public void updateBody(long contentId, String bodyText, String bodyHtml, String snippet) {
    setBody(bodyText, bodyHtml, snippet).where(EMAIL_CONTENT.ID.eq(contentId)).execute();
  }

  /** 본문·snippet·해시·fetched_at 기록 단계(claimBody/updateBody 공통). */
  private UpdateSetMoreStep<EmailContentRecord> setBody(
      String bodyText, String bodyHtml, String snippet) {
    return dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.BODY_TEXT, bodyText)
        .set(EMAIL_CONTENT.BODY_HTML, bodyHtml)
        .set(EMAIL_CONTENT.SNIPPET, snippet)
        .set(EMAIL_CONTENT.CONTENT_HASH, MailContentHash.of(bodyText, bodyHtml))
        .set(EMAIL_CONTENT.BODY_FETCHED_AT, OffsetDateTime.now());
  }

  /**
   * 지정된 content id 중 더 이상 email_message 에서 참조하지 않는 고아 행을 삭제한다.
   *
   * <p>envelope 삭제 후 호출해 참조 카운트 기반 GC 를 수행한다. 같은 content 를 다른 envelope 가 여전히 참조하는 경우에는 삭제하지
   * 않는다(andNotExists 조건). 빈 컬렉션이 전달되면 DB 를 건드리지 않는다.
   *
   * @param contentIds GC 후보 content id 집합 (envelope 삭제 전 수집)
   */
  public void deleteOrphans(Collection<Long> contentIds) {
    if (contentIds == null || contentIds.isEmpty()) return;
    // 참조 0 인 content 만 삭제: notExists 서브쿼리로 살아있는 envelope 존재 여부를 체크한다.
    // 후보 id 는 배열 바인드 하나로 — 계정 purge 처럼 수만 건이어도 바인드 한도·jOOQ 값 인라인에 기대지 않는다(WP-2218).
    lockExpireAndDelete(EMAIL_CONTENT.ID.eq(DSL.any(contentIds.toArray(Long[]::new))));
  }

  /**
   * 현재 테넌트에서 어떤 email_message 도 참조하지 않는 content 를 최대 {@code batch} 건 삭제한다(MailContentGcSweeper 주기
   * GC). 삭제 전에 그 묶음에 딸린 추출 사본만 만료시킨다({@link #lockExpireAndDelete}).
   *
   * <p>한 문장이 고아 전체를 훑어 지우면 고아가 밀렸을 때 스케줄러 문장 제한(30초)에 걸려 매 회차 실패하므로, 대상 id 를 묶음 크기로 먼저 모아 그 id 만
   * 지운다(WP-2205). 모은 뒤 다시 참조된 content 는 삭제 조건에 고아 판정을 한 번 더 걸어 남긴다.
   *
   * @param batch 한 번에 지울 최대 건수(1 이상)
   * @return 고른 수 — 다음 묶음 여부 판단용. 고른 뒤 다시 참조돼 남은 행이 있어도 고른 수가 {@code batch} 면 반복을 이어 가야 고아가 남았는데 일찍
   *     멈추지 않는다. {@code batch} 미만이면 남은 고아가 없다고 보고 반복을 멈춘다. 실제 지운 수는 debug 로그로 남긴다
   */
  public int deleteAllOrphans(int batch) {
    List<Long> ids =
        dsl.select(EMAIL_CONTENT.ID)
            .from(EMAIL_CONTENT)
            .where(isOrphan())
            .limit(batch)
            .fetch(EMAIL_CONTENT.ID);
    if (ids.isEmpty()) return 0;
    int deleted = lockExpireAndDelete(EMAIL_CONTENT.ID.in(ids));
    log.debug("고아 email_content 묶음 처리 — 고른 {} 건 중 {} 건 삭제", ids.size(), deleted);
    return ids.size();
  }

  /** 살아있는 envelope(email_message)가 참조하지 않는 content. */
  private Condition isOrphan() {
    return DSL.notExists(
        dsl.selectOne().from(EMAIL_MESSAGE).where(EMAIL_MESSAGE.CONTENT_ID.eq(EMAIL_CONTENT.ID)));
  }

  /**
   * 후보 content 중 고아만 잠그고, 딸린 추출 사본(WP-358)을 만료시킨 뒤 지운다 — {@link #deleteOrphans}·{@link
   * #deleteAllOrphans} 가 함께 쓴다.
   *
   * <p>사본 만료: content 를 지우면 content_attachment 가 CASCADE 로 사라지고 extract_file_id 링크도 함께 사라져, 그대로 두면
   * 평문 사본 file 행과 추출 텍스트가 원본 메일과 무관하게 TTL 까지 남는다. 그래서 링크가 사라지기 전(같은 트랜잭션, DELETE 직전)에 만료시켜
   * FileCleanupService 가 다음 주기에 회수하게 한다. FileCleanupService 는 만료된 file 행을 FOR UPDATE 로 쥔 채 디스크를 지우고
   * DELETE(FK SET NULL 로 content_attachment 갱신)하므로, 여기서 그 행을 기다리면 첨부 행을 쥔 이 GC 와 교착한다. 그래서 만료할 사본은
   * 이미 만료된 행을 빼고 FOR NO KEY UPDATE SKIP LOCKED 로 골라(FileCleanup 이 쥔 행은 건너뛴다 — 어차피 지워지는 중이다) 그 id 만
   * 갱신한다. FOR UPDATE 가 아니라 FOR NO KEY UPDATE 인 것은, 사본을 FK 로 가리키는 행을 넣는 트랜잭션(보안 점검·추출 결과 등)의 FOR KEY
   * SHARE 와 부딪혀 살아 있는 사본을 건너뛰지 않게 하려는 것이다(FileCleanup 의 FOR UPDATE 와는 충돌하므로 건너뛰기는 그대로다). 시각은 DB 시각을
   * 쓴다 — 파드마다 다른 앱 시계 대신 한 기준으로 만료 여부를 본다.
   *
   * <p>잠금 순서는 email_content → content_attachment 다(WP-2220).
   *
   * <ol>
   *   <li>email_content(id 순 FOR UPDATE) — 예전 DELETE email_content 가 C 를 먼저 잠근 순서와 같다. 메일 동기화는
   *       dedup 으로 C 를 재사용해 email_message 를 넣어 C 에 키 공유를 쥔 뒤 첨부 삽입에서 content_attachment 행을 갱신하는데,
   *       GC 가 첨부 행을 먼저 잡으면 서로 기다려 교착한다. C 를 먼저 잠그면 GC 는 아무 첨부 행도 쥐지 않은 채 기다린다. 뒤 단계는 여기서 잠근 id 만
   *       다뤄, 그 사이 새로 고아가 된 content 를 첨부 행부터 잠그는 일이 없다.
   *   <li>content_attachment(id 순 FOR UPDATE) — ③(MailAttachmentTextService.ensureCopyWith) 은 같은 행을
   *       FOR KEY SHARE 로 잡고 사본을 저장·링크한다. 잠금이 없으면 만료 직후 ③ 이 새 사본을 링크해 그 사본이 만료되지 않은 채 링크만 CASCADE 로
   *       사라진다. FOR NO KEY UPDATE 는 FOR KEY SHARE 와 충돌하지 않아 직렬화가 안 되므로 반드시 FOR UPDATE 다.
   * </ol>
   *
   * <p>잠근 뒤 다시 참조된 content(잠그기 전 커밋된 envelope)는 뒤 문장마다 고아 판정을 다시 걸어 남긴다 — 잠금 동안에는 새 envelope 가 그
   * content 를 참조할 수 없다(FK 키 공유가 기다린다).
   *
   * @param candidates 후보 content 조건(고아 판정은 여기서 더한다)
   * @return 지운 content 수
   */
  private int lockExpireAndDelete(Condition candidates) {
    // 1) 지울 email_content 를 먼저 잠근다 — 예전 DELETE 와 같은 순서(동기화와 교착 방지)
    List<Long> locked =
        dsl.select(EMAIL_CONTENT.ID)
            .from(EMAIL_CONTENT)
            .where(candidates)
            .and(isOrphan())
            .orderBy(EMAIL_CONTENT.ID)
            .forUpdate()
            .fetch(EMAIL_CONTENT.ID);
    if (locked.isEmpty()) return 0;
    Condition target = EMAIL_CONTENT.ID.eq(DSL.any(locked.toArray(Long[]::new))).and(isOrphan());
    // 2) 그 다음 첨부 manifest 행을 잠가 ③ 의 사본 링크와 직렬화한다
    dsl.select(CONTENT_ATTACHMENT.ID)
        .from(CONTENT_ATTACHMENT)
        .join(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(CONTENT_ATTACHMENT.CONTENT_ID))
        .where(target)
        .orderBy(CONTENT_ATTACHMENT.ID)
        .forUpdate()
        .of(CONTENT_ATTACHMENT)
        .fetch();
    // 3a) 만료할 사본 file 행을 고른다 — 이미 만료된 행 제외, FileCleanup 이 FOR UPDATE 로 쥔 행만 건너뛴다(키 공유와는 충돌 없음)
    List<Long> copyIds =
        dsl.select(FILE.ID)
            .from(FILE)
            .where(FILE.CATEGORY.eq(InternalFileCategories.MAIL_EXTRACT))
            .and(FILE.EXPIRES_AT.isNull().or(FILE.EXPIRES_AT.gt(DSL.currentOffsetDateTime())))
            .and(
                FILE.ID.in(
                    dsl.select(CONTENT_ATTACHMENT.EXTRACT_FILE_ID)
                        .from(CONTENT_ATTACHMENT)
                        .join(EMAIL_CONTENT)
                        .on(EMAIL_CONTENT.ID.eq(CONTENT_ATTACHMENT.CONTENT_ID))
                        .where(target)
                        .and(CONTENT_ATTACHMENT.EXTRACT_FILE_ID.isNotNull())))
            .orderBy(FILE.ID)
            .forNoKeyUpdate()
            .skipLocked()
            .fetch(FILE.ID);
    // 3b) 고른 행만 DB 시각으로 만료(목록이 비면 건너뜀)
    if (!copyIds.isEmpty()) {
      dsl.update(FILE)
          .set(FILE.EXPIRES_AT, DSL.currentOffsetDateTime())
          .where(FILE.ID.in(copyIds))
          .execute();
    }
    // 4) 지운다(content_attachment 는 CASCADE)
    return dsl.deleteFrom(EMAIL_CONTENT).where(target).execute();
  }

  // ============================================================
  // 테스트 보조 메서드 (프로덕션 코드에서는 사용 금지)
  // ============================================================

  /** 테스트용: id 로 row 를 조회해 반환한다. */
  public ContentRow findByIdForTest(long id) {
    return dsl.select(
            EMAIL_CONTENT.BODY_TEXT, EMAIL_CONTENT.CONTENT_HASH, EMAIL_CONTENT.BODY_FETCHED_AT)
        .from(EMAIL_CONTENT)
        .where(EMAIL_CONTENT.ID.eq(id))
        .fetchOne(r -> new ContentRow(r.value1(), r.value2(), r.value3()));
  }

  /** 테스트용: id 로 row 를 삭제한다. */
  public void deleteByIdForTest(long id) {
    dsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(id)).execute();
  }

  /** 테스트 조회 결과 캐리어. */
  public record ContentRow(String bodyText, String contentHash, OffsetDateTime bodyFetchedAt) {}

  /**
   * WP-149 ②: 대량·자동 발송 원본으로 표시한다. 원본(content) 속성이라 공유 content 에 둔다. 수신자마다 헤더가 다를 수 있어(리스트 확장) 한
   * 번이라도 자동 발송으로 판정되면 true 로 남긴다(되돌리지 않음).
   *
   * @return true: 이번 호출로 false→true 가 바뀜(이미 판정된 사본의 ⑤ 를 다시 계산해야 함)
   */
  public boolean markAutoGenerated(long contentId) {
    return dsl.update(EMAIL_CONTENT)
            .set(EMAIL_CONTENT.AUTO_GENERATED, true)
            .where(EMAIL_CONTENT.ID.eq(contentId))
            .and(EMAIL_CONTENT.AUTO_GENERATED.isFalse())
            .execute()
        > 0;
  }

  /** WP-1364: 우리 앱(Gen:iA Works)이 보낸 메일로 표시한다(false→true 만, 되돌리지 않음). */
  public boolean markSentByGeniaWorks(long contentId) {
    return dsl.update(EMAIL_CONTENT)
            .set(EMAIL_CONTENT.SENT_BY_GENIA_WORKS, true)
            .where(EMAIL_CONTENT.ID.eq(contentId))
            .and(EMAIL_CONTENT.SENT_BY_GENIA_WORKS.isFalse())
            .execute()
        > 0;
  }

  /** WP-2029: 기밀로 보낸 메일의 보낸 사본(전용 content)에 기밀 표시를 세운다. */
  public boolean markConfidential(long contentId) {
    return dsl.update(EMAIL_CONTENT)
            .set(EMAIL_CONTENT.CONFIDENTIAL, true)
            .where(EMAIL_CONTENT.ID.eq(contentId))
            .and(EMAIL_CONTENT.CONFIDENTIAL.isFalse())
            .execute()
        > 0;
  }

  /**
   * 받은 사본 쪽 판정(본문 적재 때): 같은 테넌트에서 우리 앱이 보낸 사본과 Message-ID·보낸 사람이 같으면 이 content 도 표시한다(false→true
   * 만).
   *
   * <p>왜: Exchange Online 은 Graph 로 보낸 MIME 을 자기 형식으로 바꿔 다시 만들며 X-Mailer 를 지운다 — 받은 사본에서는 헤더로 판정할 수
   * 없다. Message-ID 는 그대로 남으므로 우리가 보낸 사본과 맞대 판정한다. 조건은 {@link #matchesOwnSent} 참고.
   */
  public boolean markSentByGeniaWorksIfOwnSent(long contentId) {
    var own = EMAIL_CONTENT.as("own");
    return dsl.update(EMAIL_CONTENT)
            .set(EMAIL_CONTENT.SENT_BY_GENIA_WORKS, true)
            .where(EMAIL_CONTENT.ID.eq(contentId))
            .and(EMAIL_CONTENT.SENT_BY_GENIA_WORKS.isFalse())
            .and(EMAIL_CONTENT.MESSAGE_ID.isNotNull())
            .andExists(DSL.selectOne().from(own).where(matchesOwnSent(own)))
            .execute()
        > 0;
  }

  /**
   * 보낸 사본 쪽 판정(보낸 사본 저장 직후): 이미 받아 둔 같은 메일의 사본들을 표시한다. 같은 테넌트 수신자의 본문 적재가 보낸 사본 커밋보다 먼저 끝나면 {@link
   * #markSentByGeniaWorksIfOwnSent} 가 짝을 못 찾고 다시 판정하지 않으므로, 반대 방향에서도 한 번 맞댄다.
   *
   * @param ownContentId 보낸 사본의 전용 content(표시돼 있고 envelope 가 저장된 뒤여야 한다)
   * @param messageId 보낸 메일의 Message-ID(꺾쇠 유무 무관)
   */
  public int markReceivedCopiesOfOwnSent(long ownContentId, String messageId) {
    if (messageId == null || messageId.isBlank()) {
      return 0;
    }
    String bare = MessageIds.bare(messageId);
    var own = EMAIL_CONTENT.as("own");
    return dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.SENT_BY_GENIA_WORKS, true)
        // 받은 사본은 지문이 있다 — (tenant_id, message_id, fingerprint) 유니크 인덱스로 찾는다(테넌트는 RLS 가 거른다)
        .where(EMAIL_CONTENT.MESSAGE_ID.in(bare, "<" + bare + ">"))
        .and(EMAIL_CONTENT.FINGERPRINT.isNotNull())
        .and(EMAIL_CONTENT.SENT_BY_GENIA_WORKS.isFalse())
        .andExists(
            DSL.selectOne().from(own).where(own.ID.eq(ownContentId)).and(matchesOwnSent(own)))
        .execute();
  }

  /**
   * {@code own} 이 바깥 EMAIL_CONTENT(받은 사본)의 「우리 앱이 보낸 사본」인지.
   *
   * <ul>
   *   <li>own 은 보낼 때 저장한 전용 content 만(표시됨 + 지문 없음 — {@link #createDedicated}). X-Mailer 위조로 표시된 받은
   *       사본이 기준이 돼 번지지 않게 한다.
   *   <li>Message-ID 는 꺾쇠를 떼고 비교한다 — 보낸 사본은 꺾쇠 없이, 동기화 사본은 꺾쇠를 붙여 저장한다(V287 부분 인덱스 식과 같아야 한다).
   *   <li>보낸 사람 주소도 같아야 한다 — Message-ID 만 알아낸 외부인이 같은 값을 넣어 보낸 위조 메일에 표식이 붙지 않게 한다.
   * </ul>
   */
  private static Condition matchesOwnSent(EmailContent own) {
    var ownEnv = EMAIL_MESSAGE.as("own_env");
    var copyEnv = EMAIL_MESSAGE.as("copy_env");
    return own.TENANT_ID
        .eq(EMAIL_CONTENT.TENANT_ID)
        .and(own.SENT_BY_GENIA_WORKS.isTrue())
        .and(own.FINGERPRINT.isNull())
        .and(own.MESSAGE_ID.isNotNull()) // V287 부분 인덱스 조건과 맞춰 둔다 — 지우면 인덱스를 못 탄다
        .and(MessageIds.bare(own.MESSAGE_ID).eq(MessageIds.bare(EMAIL_CONTENT.MESSAGE_ID)))
        .andExists(
            DSL.selectOne()
                .from(ownEnv)
                .join(copyEnv)
                .on(lowerTrim(copyEnv.FROM_ADDRESS).eq(lowerTrim(ownEnv.FROM_ADDRESS)))
                .where(ownEnv.CONTENT_ID.eq(own.ID))
                .and(copyEnv.CONTENT_ID.eq(EMAIL_CONTENT.ID)));
  }

  /** 주소 비교용 소문자·공백 제거. */
  private static Field<String> lowerTrim(Field<String> address) {
    return DSL.lower(DSL.trim(address));
  }

  /**
   * WP-149: 분석 결과 저장 직렬화용 행 잠금(SELECT … FOR UPDATE). ④ 저장이 ③ 분류 저장과 엇갈리면 서로의 결과를 못 보고 ⑤ 재계산을 놓칠 수
   * 있어, ④ 는 content 행을 잠근 뒤 raw 를 쓰고 그 시점의 분류로 ⑤ 를 계산한다(③ 의 UPDATE 도 같은 행 잠금을 잡는다). 트랜잭션 안에서 호출한다.
   */
  public void lockForAnalysis(long contentId) {
    dsl.select(EMAIL_CONTENT.ID)
        .from(EMAIL_CONTENT)
        .where(EMAIL_CONTENT.ID.eq(contentId))
        .forUpdate()
        .fetch();
  }
}
