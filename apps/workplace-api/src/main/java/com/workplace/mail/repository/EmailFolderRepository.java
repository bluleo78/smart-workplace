package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;

import com.workplace.global.util.NameOrder;
import com.workplace.mail.service.folder.FolderRole;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * email_folder jOOQ 리포지토리. INBOX·SENT 동기화 커서(UIDVALIDITY · last_seen_uid · Graph deltaLink)를 보관하고,
 * WP-960 부터는 서버 메일함 목록에서 고른 보관(ARCHIVE)·사용자(USER) 폴더도 저장한다. 서버 폴더 행은 role 이 있고, 기존 INBOX·SENT 행은
 * role 이 NULL 이다 — 서버 폴더용 쓰기·삭제는 모두 role 이 있는 행으로 한정해 INBOX·SENT 를 건드리지 않는다. 서버 보낸편지함을 동기화하는
 * 행(server_sent, WP-950)도 role 이 NULL 이며, 앱 발송 기록(SENT) 보기에 합쳐 보인다.
 */
@Repository
@RequiredArgsConstructor
public class EmailFolderRepository {

  private final DSLContext dsl;

  /** 폴더의 동기화 상태(증분 커서). uidValidity 는 아직 동기화 전이면 null. */
  public record FolderSyncState(long id, Long uidValidity, long lastSeenUid) {}

  /**
   * 계정의 폴더를 보장(없으면 생성)하고 현재 동기화 상태를 반환. INBOX 등 표준 폴더를 동기화 직전에 가져오는 용도. (account_id, name) 유니크라 동시
   * 호출에도 ON CONFLICT DO NOTHING 으로 안전하다.
   */
  public FolderSyncState ensureFolder(long accountId, String name) {
    dsl.insertInto(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.ACCOUNT_ID, accountId)
        .set(EMAIL_FOLDER.NAME, name)
        .onConflictDoNothing()
        .execute();
    return dsl.select(EMAIL_FOLDER.ID, EMAIL_FOLDER.UID_VALIDITY, EMAIL_FOLDER.LAST_SEEN_UID)
        .from(EMAIL_FOLDER)
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.NAME.eq(name))
        .fetchOne(
            r ->
                new FolderSyncState(
                    r.get(EMAIL_FOLDER.ID),
                    r.get(EMAIL_FOLDER.UID_VALIDITY),
                    r.get(EMAIL_FOLDER.LAST_SEEN_UID)));
  }

  /** 앱이 보낸 메일을 기록하는 로컬 폴더 이름(MailComposeService). 서버 보낸편지함 동기화 폴더와 이름이 겹치면 안 된다. */
  public static final String LOCAL_SENT = "SENT";

  /**
   * WP-2393 보낸 메일 폴더인지 — 앱 발송 기록 폴더({@link #LOCAL_SENT})이거나 서버 보낸편지함을 동기화하는 폴더(server_sent). 분석
   * 컨텍스트의 보낸 메일 판정·본문 적재 직후 훅의 대상 판정이 모두 이 한 기준을 쓴다. SQL 쪽 같은 기준은 {@link #sentFolderCondition()}.
   */
  public static boolean isSentFolder(String folderName, boolean serverSent) {
    return LOCAL_SENT.equals(folderName) || serverSent;
  }

  /** WP-2393 {@link #isSentFolder} 의 jOOQ 조건 — EMAIL_FOLDER 조인을 전제한다. */
  public static Condition sentFolderCondition() {
    return EMAIL_FOLDER.NAME.eq(LOCAL_SENT).or(EMAIL_FOLDER.SERVER_SENT.isTrue());
  }

  /**
   * 서버 보낸편지함을 동기화하는 폴더 행을 보장하고 동기화 상태를 반환한다(WP-950). 이름은 서버 폴더 이름 그대로라 본문·첨부·읽음 반영이 그 이름으로 서버 폴더를
   * 연다. 같은 이름의 행이 이미 있으면 보낸편지함 표시만 켠다. 보낸편지함이 다른 폴더로 바뀌었으면(이름 변경·SPECIAL-USE 표시 이동) 예전 행의 표시를 꺼
   * 보낸편지함 목록에 두 벌로 보이지 않게 한다 — 예전 행의 메일은 새 폴더 첫 동기화 범위로 다시 들어온다.
   *
   * <p>로컬 예약 이름(INBOX·SENT)과 같은 서버 폴더는 앱의 받은편지함·발송 기록과 섞이므로 empty — 호출자는 동기화를 건너뛴다. 같은 이름이 이미 서버
   * 메일함(role 이 있는 보관·사용자 폴더, WP-960)으로 저장돼 있어도 그 폴더와 섞이지 않게 empty 다(보낸편지함은 시스템 폴더라 보통 저장되지 않는다).
   */
  public Optional<FolderSyncState> ensureServerSentFolder(long accountId, String serverName) {
    if ("INBOX".equalsIgnoreCase(serverName) || LOCAL_SENT.equals(serverName)) {
      return Optional.empty();
    }
    dsl.insertInto(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.ACCOUNT_ID, accountId)
        .set(EMAIL_FOLDER.NAME, serverName)
        .set(EMAIL_FOLDER.SERVER_SENT, true)
        .onConflict(EMAIL_FOLDER.ACCOUNT_ID, EMAIL_FOLDER.NAME)
        .doUpdate()
        .set(EMAIL_FOLDER.SERVER_SENT, true)
        // 이미 표시된 행은 다시 쓰지 않고(동기화마다 불필요한 행 갱신 방지), 서버 메일함 행(role)은 보낸편지함으로 바꾸지 않는다(WP-960)
        .where(EMAIL_FOLDER.SERVER_SENT.isFalse().and(EMAIL_FOLDER.ROLE.isNull()))
        .execute();
    Boolean marked =
        dsl.select(EMAIL_FOLDER.SERVER_SENT)
            .from(EMAIL_FOLDER)
            .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
            .and(EMAIL_FOLDER.NAME.eq(serverName))
            .fetchOne(EMAIL_FOLDER.SERVER_SENT);
    if (!Boolean.TRUE.equals(marked)) {
      return Optional.empty();
    }
    dsl.update(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.SERVER_SENT, false)
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
        .and(EMAIL_FOLDER.NAME.ne(serverName))
        .execute();
    return Optional.of(ensureFolder(accountId, serverName));
  }

  /** 계정에서 보낸편지함 표시(server_sent)가 있는 폴더 행 id들(WP-2625 3회차 — 사라진 보낸편지함 정리 대상). */
  public List<Long> findServerSentFolderIds(long accountId) {
    return dsl.select(EMAIL_FOLDER.ID)
        .from(EMAIL_FOLDER)
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
        .fetch(EMAIL_FOLDER.ID);
  }

  /**
   * 계정의 server_sent 표시를 모두 끄고 그 행의 동기화 커서·경계를 비운다(WP-2625 — 알던 서버 보낸편지함 폴더가 사라지고 다시 찾아도 없을 때, 삭제의
   * 사전 동기화만 부른다). 메일은 호출자가 먼저 지운다 — 커서를 비우는 까닭은 같은 이름의 폴더가 다시 생겼을 때 옛 커서로 증분해 지운 메일을 건너뛰지 않고 첫 동기화로
   * 다시 받게 하려는 것이다.
   */
  public int clearServerSent(long accountId) {
    return dsl.update(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.SERVER_SENT, false)
        .setNull(EMAIL_FOLDER.UID_VALIDITY)
        .set(EMAIL_FOLDER.LAST_SEEN_UID, 0L)
        .setNull(EMAIL_FOLDER.SYNCED_SINCE)
        .set(EMAIL_FOLDER.UPDATED_AT, OffsetDateTime.now())
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
        .execute();
  }

  /** 지난 동기화에서 찾은 서버 보낸편지함 이름(WP-950) — 폴더 탐지가 전체 목록(LIST)보다 먼저 확인한다. 없으면 empty. */
  public Optional<String> findServerSentName(long accountId) {
    return dsl.select(EMAIL_FOLDER.NAME)
        .from(EMAIL_FOLDER)
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
        .fetchOptional(EMAIL_FOLDER.NAME);
  }

  /**
   * Graph 증분 커서({@code @odata.deltaLink}) 조회. IMAP 폴더에는 null 이 저장되므로 empty 를 반환한다.
   *
   * <p>WP-1741: {@code graph_delta_link} 만 읽는다. 옛 {@code delta_link} 커서는 flag 없는 $select 로
   * 발급돼(deltaLink 는 처음 요청의 $select 를 이어 간다) 그 커서로는 별표가 오지 않는다 — 읽지 않아 모든 Graph 메일함이 flag 를 담은 초기
   * delta 로 한 번 다시 시작한다(V310 주석: 롤링 배포 중 옛 파드가 옛 컬럼에 다시 적어도 영향이 없다).
   *
   * @param folderId 대상 폴더 id
   * @return deltaLink Optional — 없으면 empty(첫 동기화 또는 IMAP 폴더)
   */
  public Optional<String> getDeltaLink(long folderId) {
    String link =
        dsl.select(EMAIL_FOLDER.GRAPH_DELTA_LINK)
            .from(EMAIL_FOLDER)
            .where(EMAIL_FOLDER.ID.eq(folderId))
            .fetchOne(EMAIL_FOLDER.GRAPH_DELTA_LINK);
    return Optional.ofNullable(link);
  }

  /**
   * Graph 증분 커서({@code @odata.deltaLink}) 저장. 동기화 마지막 페이지에서 수신한 deltaLink 를 보관해 다음 동기화 시 시작점으로
   * 사용한다.
   *
   * <p>WP-1741: {@code graph_delta_link} 에 적는다({@link #getDeltaLink} 참고).
   *
   * @param folderId 대상 폴더 id
   * @param deltaLink 저장할 deltaLink URL
   */
  public void setDeltaLink(long folderId, String deltaLink) {
    dsl.update(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.GRAPH_DELTA_LINK, deltaLink)
        .set(EMAIL_FOLDER.UPDATED_AT, OffsetDateTime.now())
        .where(EMAIL_FOLDER.ID.eq(folderId))
        .execute();
  }

  /** 동기화 커서 갱신(UIDVALIDITY · 마지막 동기화 UID · updated_at). */
  public void updateSyncState(long folderId, long uidValidity, long lastSeenUid) {
    dsl.update(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.UID_VALIDITY, uidValidity)
        .set(EMAIL_FOLDER.LAST_SEEN_UID, lastSeenUid)
        .set(EMAIL_FOLDER.UPDATED_AT, OffsetDateTime.now())
        .where(EMAIL_FOLDER.ID.eq(folderId))
        .execute();
  }

  /**
   * 아직 한 번도 가져오지 않은 메일함(UIDVALIDITY 미기록)에 서버가 옮기기 응답(COPYUID)으로 알려 준 UIDVALIDITY 를 적고, 적힌 값을
   * 돌려준다(WP-1681 — 가져오기 전 휴지통으로 지운 메일의 행을 지키기 위해). 이미 값이 있으면(그 사이 동기화가 적음) 바꾸지 않고 그 값을 돌려준다. 증분
   * 커서(last_seen_uid)· 경계(synced_since)는 건드리지 않는다 — 뒤의 첫 동기화가 첫 동기화 범위로 받고 같은 UID 는 유니크로 다시 넣지 않는다.
   */
  public Long adoptUidValidity(long folderId, long uidValidity) {
    dsl.update(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.UID_VALIDITY, uidValidity)
        .set(EMAIL_FOLDER.UPDATED_AT, OffsetDateTime.now())
        .where(EMAIL_FOLDER.ID.eq(folderId))
        .and(EMAIL_FOLDER.UID_VALIDITY.isNull())
        .execute();
    return dsl.select(EMAIL_FOLDER.UID_VALIDITY)
        .from(EMAIL_FOLDER)
        .where(EMAIL_FOLDER.ID.eq(folderId))
        .fetchOne(EMAIL_FOLDER.UID_VALIDITY);
  }

  /**
   * 저장된 서버 폴더(role 있는 행) 한 개(WP-960).
   *
   * @param name 계정 안 유니크 키(IMAP 전체 경로 / Graph 폴더 id)
   * @param parentId 보이는 부모 폴더 id(최상위면 null)
   */
  public record ServerFolderRow(
      long id,
      String name,
      String displayName,
      Long parentId,
      String role,
      boolean selectable,
      Integer serverUnread,
      Integer serverTotal,
      OffsetDateTime syncedSince,
      OffsetDateTime folderSyncedAt) {}

  /**
   * 계정의 서버 폴더(ARCHIVE·USER) 목록. 보관 먼저, 그다음 표시 이름의 한글 먼저 이름순({@link NameOrder}) — 목록 갱신 전후 비교의 기준.
   * 사이드바는 숫자를 크기순으로 보이려고 화면에서 다시 정렬한다.
   */
  public List<ServerFolderRow> listServerFolders(long accountId) {
    return dsl.select(
            EMAIL_FOLDER.ID,
            EMAIL_FOLDER.NAME,
            EMAIL_FOLDER.DISPLAY_NAME,
            EMAIL_FOLDER.PARENT_ID,
            EMAIL_FOLDER.ROLE,
            EMAIL_FOLDER.SELECTABLE,
            EMAIL_FOLDER.SERVER_UNREAD,
            EMAIL_FOLDER.SERVER_TOTAL,
            EMAIL_FOLDER.SYNCED_SINCE,
            EMAIL_FOLDER.FOLDER_SYNCED_AT)
        .from(EMAIL_FOLDER)
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.ROLE.isNotNull())
        .orderBy(
            DSL.when(EMAIL_FOLDER.ROLE.eq("ARCHIVE"), 0).otherwise(1),
            NameOrder.key(EMAIL_FOLDER.DISPLAY_NAME).asc(),
            EMAIL_FOLDER.ID)
        .fetch(
            r ->
                new ServerFolderRow(
                    r.get(EMAIL_FOLDER.ID),
                    r.get(EMAIL_FOLDER.NAME),
                    r.get(EMAIL_FOLDER.DISPLAY_NAME),
                    r.get(EMAIL_FOLDER.PARENT_ID),
                    r.get(EMAIL_FOLDER.ROLE),
                    r.get(EMAIL_FOLDER.SELECTABLE),
                    r.get(EMAIL_FOLDER.SERVER_UNREAD),
                    r.get(EMAIL_FOLDER.SERVER_TOTAL),
                    r.get(EMAIL_FOLDER.SYNCED_SINCE),
                    r.get(EMAIL_FOLDER.FOLDER_SYNCED_AT)));
  }

  /**
   * 서버 폴더 한 개를 넣거나 갱신하고 행 id 를 돌려준다(WP-960). (account_id, name) 이 이미 있으면 표시·역할·개수·listed_at 을 갱신한다.
   * 개수가 null(서버에서 못 받음)이면 이전 값을 유지한다. 같은 이름의 role 없는 행(INBOX·SENT)과 겹치면 갱신하지 않고 empty — 기존 행을 서버
   * 폴더로 바꾸지 않는다. 동기화 커서·synced_since·parent_id 는 건드리지 않는다.
   */
  public Optional<Long> upsertServerFolder(
      long accountId,
      String name,
      String remoteId,
      String displayName,
      String role,
      boolean selectable,
      Integer serverUnread,
      Integer serverTotal,
      OffsetDateTime listedAt) {
    return dsl.insertInto(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.ACCOUNT_ID, accountId)
        .set(EMAIL_FOLDER.NAME, name)
        .set(EMAIL_FOLDER.REMOTE_ID, remoteId)
        .set(EMAIL_FOLDER.DISPLAY_NAME, displayName)
        .set(EMAIL_FOLDER.ROLE, role)
        .set(EMAIL_FOLDER.SELECTABLE, selectable)
        .set(EMAIL_FOLDER.SERVER_UNREAD, serverUnread)
        .set(EMAIL_FOLDER.SERVER_TOTAL, serverTotal)
        .set(EMAIL_FOLDER.LISTED_AT, listedAt)
        .onConflict(EMAIL_FOLDER.ACCOUNT_ID, EMAIL_FOLDER.NAME)
        .doUpdate()
        .set(EMAIL_FOLDER.REMOTE_ID, DSL.excluded(EMAIL_FOLDER.REMOTE_ID))
        .set(EMAIL_FOLDER.DISPLAY_NAME, DSL.excluded(EMAIL_FOLDER.DISPLAY_NAME))
        .set(EMAIL_FOLDER.ROLE, DSL.excluded(EMAIL_FOLDER.ROLE))
        .set(EMAIL_FOLDER.SELECTABLE, DSL.excluded(EMAIL_FOLDER.SELECTABLE))
        .set(
            EMAIL_FOLDER.SERVER_UNREAD,
            DSL.coalesce(DSL.excluded(EMAIL_FOLDER.SERVER_UNREAD), EMAIL_FOLDER.SERVER_UNREAD))
        .set(
            EMAIL_FOLDER.SERVER_TOTAL,
            DSL.coalesce(DSL.excluded(EMAIL_FOLDER.SERVER_TOTAL), EMAIL_FOLDER.SERVER_TOTAL))
        .set(EMAIL_FOLDER.LISTED_AT, DSL.excluded(EMAIL_FOLDER.LISTED_AT))
        .where(EMAIL_FOLDER.ROLE.isNotNull())
        .returningResult(EMAIL_FOLDER.ID)
        .fetchOptional()
        .map(r -> r.value1());
  }

  /** 서버 폴더의 보이는 부모를 바꾼다(WP-960). 서버 폴더(role 있는 행)만 대상이다. */
  public void setParent(long folderId, Long parentId) {
    dsl.update(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.PARENT_ID, parentId)
        .where(EMAIL_FOLDER.ID.eq(folderId))
        .and(EMAIL_FOLDER.ROLE.isNotNull())
        .and(EMAIL_FOLDER.PARENT_ID.isDistinctFrom(parentId))
        .execute();
  }

  /** 계정 INBOX 행에 서버 식별자를 기록한다(WP-960). 행이 없으면 만들지 않는다. 값이 같으면 쓰지 않는다. */
  public void setInboxRemoteId(long accountId, String remoteId) {
    dsl.update(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.REMOTE_ID, remoteId)
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.NAME.eq("INBOX"))
        .and(EMAIL_FOLDER.REMOTE_ID.isDistinctFrom(remoteId))
        .execute();
  }

  /**
   * 서버 폴더 행들을 지운다(WP-960 — 서버에서 사라진 폴더). role 있는 행만 지워 INBOX·SENT 는 절대 대상이 아니다. 메일은 호출자가 먼저 {@link
   * com.workplace.mail.service.MailFolderMessagePurger} 로 지운다(본문 GC 포함).
   */
  public int deleteServerFolders(long accountId, Collection<Long> folderIds) {
    if (folderIds.isEmpty()) {
      return 0;
    }
    return dsl.deleteFrom(EMAIL_FOLDER)
        .where(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_FOLDER.ID.in(folderIds))
        .and(EMAIL_FOLDER.ROLE.isNotNull())
        .execute();
  }

  /**
   * 메일함별 동기화 대상(WP-960 Pass B) — 폴더 정체(이름·서버 식별자·역할)와 동기화 커서·경계.
   *
   * @param name email_folder.name — IMAP 은 서버 전체 경로(폴더를 여는 이름), Graph 는 폴더 id
   * @param displayName 화면에 보이는 폴더 이름(없으면 null) — 휴지통·스팸 이름 판별에 쓴다(WP-2981)
   * @param remoteId 서버 식별자(Graph 폴더 id / IMAP 전체 경로)
   * @param role ARCHIVE·USER, 기존 INBOX·SENT 행이면 null
   * @param uidValidity IMAP UIDVALIDITY — 아직 가져오지 않았으면 null
   * @param lastSeenUid IMAP 증분 커서
   * @param syncedSince 가져온 가장 오래된 수신일 경계(아직 안 가져왔으면 null)
   * @param folderSyncedAt 마지막으로 가져온 시각
   * @param serverSent 서버 보낸편지함 행인지(WP-950 — 휴지통에서 되살릴 때 role 없이도 받는 곳이 된다, WP-2625)
   */
  public record FolderTarget(
      long id,
      String name,
      String displayName,
      String remoteId,
      String role,
      boolean selectable,
      Long uidValidity,
      long lastSeenUid,
      OffsetDateTime syncedSince,
      OffsetDateTime folderSyncedAt,
      boolean serverSent) {

    /** IMAP 증분 동기화 커서 부분만(기존 INBOX 경로와 같은 표현). */
    public FolderSyncState syncState() {
      return new FolderSyncState(id, uidValidity, lastSeenUid);
    }

    /** 경계만 바꾼 사본(WP-965 — 저장된 경계가 없을 때 호출자가 정한 경계를 담는다). */
    public FolderTarget withSyncedSince(OffsetDateTime since) {
      return new FolderTarget(
          id,
          name,
          displayName,
          remoteId,
          role,
          selectable,
          uidValidity,
          lastSeenUid,
          since,
          folderSyncedAt,
          serverSent);
    }
  }

  /** 계정의 폴더 한 개를 동기화 대상으로 읽는다(WP-960). 다른 계정의 폴더면 empty. */
  public Optional<FolderTarget> findTarget(long accountId, long folderId) {
    return selectTarget(EMAIL_FOLDER.ID.eq(folderId).and(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId)));
  }

  /** 계정의 폴더 한 개를 이름으로 읽는다(WP-2981 — 이름으로 고른 메일함의 역할·표시 이름 확인). 없으면 empty. */
  public Optional<FolderTarget> findTargetByName(long accountId, String name) {
    return selectTarget(EMAIL_FOLDER.NAME.eq(name).and(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId)));
  }

  /**
   * 받은편지함·서버 보낸편지함의 동기화 대상(WP-965 — 이전 메일 더 가져오기). folder 가 INBOX 면 받은편지함 행, SENT 면 동기화한 서버 보낸편지함
   * 행(server_sent, WP-950 — 앱 발송 기록 SENT 행이 아니다). 아직 동기화하지 않아 행이 없으면 empty.
   */
  public Optional<FolderTarget> findMailboxTarget(long accountId, String folder) {
    org.jooq.Condition which =
        LOCAL_SENT.equals(folder)
            ? EMAIL_FOLDER.SERVER_SENT.isTrue()
            : EMAIL_FOLDER
                .NAME
                .eq("INBOX")
                .and(EMAIL_FOLDER.SERVER_SENT.isFalse())
                .and(EMAIL_FOLDER.ROLE.isNull());
    return selectTarget(EMAIL_FOLDER.ACCOUNT_ID.eq(accountId).and(which));
  }

  /** 폴더 행을 만든 시각(WP-965 — 첫 동기화 범위의 기준). 없는 폴더면 empty. */
  public Optional<OffsetDateTime> createdAt(long folderId) {
    return dsl.select(EMAIL_FOLDER.CREATED_AT)
        .from(EMAIL_FOLDER)
        .where(EMAIL_FOLDER.ID.eq(folderId))
        .fetchOptional(EMAIL_FOLDER.CREATED_AT);
  }

  /**
   * 계정의 보관 메일함(WP-962 — 「보관」으로 옮길 곳). 서버는 계정당 하나를 주지만 둘 이상이면 id 가 작은 것 — 사이드바(목록 첫 ARCHIVE)와 같은
   * 메일함이 되도록 목록 순서(보관 먼저 → 이름순 → id)를 따른다.
   */
  public Optional<FolderTarget> findArchive(long accountId) {
    return listServerFolders(accountId).stream()
        .filter(r -> "ARCHIVE".equals(r.role()))
        .findFirst()
        .flatMap(r -> findTarget(accountId, r.id()));
  }

  /**
   * 계정의 휴지통 메일함(WP-1681 — 「삭제」로 옮길 곳이자 휴지통 보기 대상). 휴지통 행은 계정당 하나(부분 유니크 인덱스 uq_email_folder_trash)라
   * 고를 것이 없다. 아직 목록 갱신 전이거나 서버에 휴지통이 없으면 empty.
   */
  public Optional<FolderTarget> findTrash(long accountId) {
    return selectTarget(
        EMAIL_FOLDER.ACCOUNT_ID.eq(accountId).and(EMAIL_FOLDER.ROLE.eq(FolderRole.TRASH.name())));
  }

  /**
   * 휴지통 행 중 keepName 이 아닌 것을 사용자 메일함(USER)으로 내린다(WP-1681 — 휴지통으로 고른 폴더가 바뀔 때 계정당 하나 제약을 지키며 새 휴지통을
   * 넣기 위해). keepName 이 null 이면 휴지통 행 전부. 목록 반영 트랜잭션 안에서 부르고, 내린 행은 같은 반영이 역할을 다시 쓰거나 지운다.
   */
  public void demoteTrashExcept(long accountId, String keepName) {
    org.jooq.Condition which =
        EMAIL_FOLDER.ACCOUNT_ID.eq(accountId).and(EMAIL_FOLDER.ROLE.eq(FolderRole.TRASH.name()));
    if (keepName != null) {
      which = which.and(EMAIL_FOLDER.NAME.ne(keepName));
    }
    dsl.update(EMAIL_FOLDER).set(EMAIL_FOLDER.ROLE, FolderRole.USER.name()).where(which).execute();
  }

  private Optional<FolderTarget> selectTarget(org.jooq.Condition where) {
    return dsl.select(
            EMAIL_FOLDER.ID,
            EMAIL_FOLDER.NAME,
            EMAIL_FOLDER.DISPLAY_NAME,
            EMAIL_FOLDER.REMOTE_ID,
            EMAIL_FOLDER.ROLE,
            EMAIL_FOLDER.SELECTABLE,
            EMAIL_FOLDER.UID_VALIDITY,
            EMAIL_FOLDER.LAST_SEEN_UID,
            EMAIL_FOLDER.SYNCED_SINCE,
            EMAIL_FOLDER.FOLDER_SYNCED_AT,
            EMAIL_FOLDER.SERVER_SENT)
        .from(EMAIL_FOLDER)
        .where(where)
        .fetchOptional(
            r ->
                new FolderTarget(
                    r.get(EMAIL_FOLDER.ID),
                    r.get(EMAIL_FOLDER.NAME),
                    r.get(EMAIL_FOLDER.DISPLAY_NAME),
                    r.get(EMAIL_FOLDER.REMOTE_ID),
                    r.get(EMAIL_FOLDER.ROLE),
                    r.get(EMAIL_FOLDER.SELECTABLE),
                    r.get(EMAIL_FOLDER.UID_VALIDITY),
                    r.get(EMAIL_FOLDER.LAST_SEEN_UID),
                    r.get(EMAIL_FOLDER.SYNCED_SINCE),
                    r.get(EMAIL_FOLDER.FOLDER_SYNCED_AT),
                    Boolean.TRUE.equals(r.get(EMAIL_FOLDER.SERVER_SENT))));
  }

  /**
   * 메일함을 가져온 기록(WP-960) — folder_synced_at 을 갱신하고, syncedSince 가 있으면 가져온 가장 오래된 경계도 바꾼다(첫 동기화·이전 메일
   * 더 가져오기). null 이면 경계는 그대로(증분 동기화).
   */
  public void markFolderSynced(long folderId, OffsetDateTime syncedSince, OffsetDateTime syncedAt) {
    var update = dsl.update(EMAIL_FOLDER).set(EMAIL_FOLDER.FOLDER_SYNCED_AT, syncedAt);
    if (syncedSince != null) {
      update = update.set(EMAIL_FOLDER.SYNCED_SINCE, syncedSince);
    }
    update.where(EMAIL_FOLDER.ID.eq(folderId)).execute();
  }

  /**
   * 앱에서 읽음/안읽음을 바꾼 메일의 서버 폴더 안 읽은 수를 맞춘다(WP-960) — 다음 목록 갱신 전까지 사이드바 배지가 맞도록. 서버 폴더(role 있는 행)만,
   * 개수를 아는(NULL 아님) 행만 바꾸며 0 아래로 내려가지 않는다. INBOX·SENT 메일은 대상이 아니다.
   *
   * @param messageIds 이번에 실제로 읽음 상태가 바뀐 메일
   * @param delta 메일 한 통당 증감(읽음 처리 -1, 안읽음 처리 +1)
   */
  public void adjustServerUnread(Collection<Long> messageIds, int delta) {
    if (messageIds.isEmpty()) {
      return;
    }
    var counts =
        dsl.select(EMAIL_MESSAGE.FOLDER_ID, DSL.count())
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ID.in(messageIds))
            .groupBy(EMAIL_MESSAGE.FOLDER_ID)
            .fetch();
    for (var c : counts) {
      int change = delta * c.value2();
      dsl.update(EMAIL_FOLDER)
          .set(
              EMAIL_FOLDER.SERVER_UNREAD,
              DSL.greatest(EMAIL_FOLDER.SERVER_UNREAD.plus(change), DSL.inline(0)))
          .where(EMAIL_FOLDER.ID.eq(c.value1()))
          .and(EMAIL_FOLDER.ROLE.isNotNull())
          .and(EMAIL_FOLDER.SERVER_UNREAD.isNotNull())
          .execute();
    }
  }
}
