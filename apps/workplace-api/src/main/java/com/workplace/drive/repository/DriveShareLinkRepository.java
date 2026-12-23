package com.workplace.drive.repository;

import static com.workplace.jooq.Tables.DRIVE_SHARE_LINK;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;

import com.workplace.drive.dto.LinkCount;
import com.workplace.drive.service.DriveShareTarget;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.SelectConditionStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** drive_share_link 접근. 관리는 RLS 컨텍스트, 공개 resolve 는 SECURITY DEFINER 함수. */
@Repository
@RequiredArgsConstructor
public class DriveShareLinkRepository {
  private final DSLContext dsl;

  /**
   * 링크 삽입. 대상은 driveFileId·driveFolderId 중 정확히 하나만 non-null 이어야 한다(WP-1538) — 호출부 책임이고, 어기면 DB
   * CHECK (ck_drive_share_link_target)가 최종 방어한다.
   */
  public long insert(
      Long driveFileId,
      Long driveFolderId,
      long spaceId,
      String tokenHash,
      String tokenEncrypted,
      String audience,
      String passwordHash,
      OffsetDateTime expiresAt,
      long createdBy) {
    return dsl.insertInto(DRIVE_SHARE_LINK)
        .set(DRIVE_SHARE_LINK.DRIVE_FILE_ID, driveFileId)
        .set(DRIVE_SHARE_LINK.DRIVE_FOLDER_ID, driveFolderId)
        .set(DRIVE_SHARE_LINK.SPACE_ID, spaceId)
        .set(DRIVE_SHARE_LINK.TOKEN_HASH, tokenHash)
        .set(DRIVE_SHARE_LINK.TOKEN_ENCRYPTED, tokenEncrypted)
        .set(DRIVE_SHARE_LINK.AUDIENCE, audience)
        .set(DRIVE_SHARE_LINK.PASSWORD_HASH, passwordHash)
        .set(DRIVE_SHARE_LINK.EXPIRES_AT, expiresAt)
        .set(DRIVE_SHARE_LINK.CREATED_BY, createdBy)
        .returning(DRIVE_SHARE_LINK.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 링크 한 줄(관리 화면용) — 응답에 필요한 칸과, 서비스가 토큰을 되살리고 검증하는 데 쓰는 암호문·해시를 납작하게 담는다. tokenEncrypted 는 AES-GCM
   * 암호문(WP-1528 이전 링크는 null) — 복호화·응답 조립은 서비스가 한다. active 는 DB 시계(now())로 판정한 「지금 쓸 수 있음」.
   */
  public record ShareLinkRow(
      long id,
      String audience,
      boolean hasPassword,
      OffsetDateTime expiresAt,
      boolean revoked,
      boolean active,
      OffsetDateTime createdAt,
      long createdBy,
      String createdByName,
      String tokenEncrypted,
      String tokenHash) {}

  /**
   * 한 파일의 활성+폐기 링크 목록(최신순, 같은 시각이면 id 내림차순 — 한 트랜잭션에서 만든 링크도 순서가 흔들리지 않게). 만든 사람 이름(USER left join,
   * 삭제돼 없으면 null)과 토큰 암호문·해시를 포함한다.
   */
  public List<ShareLinkRow> listByFile(long driveFileId) {
    return selectRows(DRIVE_SHARE_LINK.DRIVE_FILE_ID.eq(driveFileId))
        .orderBy(DRIVE_SHARE_LINK.CREATED_AT.desc(), DRIVE_SHARE_LINK.ID.desc())
        .fetch(DriveShareLinkRepository::toRow);
  }

  /** 한 폴더의 활성+폐기 링크 목록(WP-1538) — {@link #listByFile} 과 같은 정렬(최신순, 같은 시각이면 id 내림차순). */
  public List<ShareLinkRow> listByFolder(long driveFolderId) {
    return selectRows(DRIVE_SHARE_LINK.DRIVE_FOLDER_ID.eq(driveFolderId))
        .orderBy(DRIVE_SHARE_LINK.CREATED_AT.desc(), DRIVE_SHARE_LINK.ID.desc())
        .fetch(DriveShareLinkRepository::toRow);
  }

  /** 링크 한 줄 — 생성 직후 목록과 같은 모양으로 돌려주려고 쓴다(WP-1528). */
  public Optional<ShareLinkRow> findRow(long linkId) {
    return selectRows(DRIVE_SHARE_LINK.ID.eq(linkId))
        .fetchOptional(DriveShareLinkRepository::toRow);
  }

  /**
   * 「지금 쓸 수 있음」 조건 — 폐기되지 않았고 만료 전. DB 시계(now())로 판정해 클라이언트 시계와 무관한 서버 기준이 된다. 공유받은 항목 목록(WP-1539,
   * {@link DriveShareLinkVisitRepository})도 같은 조건을 쓴다.
   */
  static final Condition ACTIVE_CONDITION =
      DRIVE_SHARE_LINK
          .REVOKED_AT
          .isNull()
          .and(
              DRIVE_SHARE_LINK
                  .EXPIRES_AT
                  .isNull()
                  .or(DRIVE_SHARE_LINK.EXPIRES_AT.gt(DSL.currentOffsetDateTime())));

  /** {@link #ACTIVE_CONDITION} 을 select 칸으로. */
  private static final Field<Boolean> ACTIVE = DSL.field(ACTIVE_CONDITION);

  /** 목록·한 줄 조회가 함께 쓰는 SELECT — 만든 사람 이름은 USER left join. */
  private SelectConditionStep<? extends Record> selectRows(Condition where) {
    return dsl.select(
            DRIVE_SHARE_LINK.ID,
            DRIVE_SHARE_LINK.AUDIENCE,
            DRIVE_SHARE_LINK.PASSWORD_HASH,
            DRIVE_SHARE_LINK.EXPIRES_AT,
            DRIVE_SHARE_LINK.REVOKED_AT,
            ACTIVE,
            DRIVE_SHARE_LINK.CREATED_AT,
            DRIVE_SHARE_LINK.CREATED_BY,
            USER.NAME,
            DRIVE_SHARE_LINK.TOKEN_ENCRYPTED,
            DRIVE_SHARE_LINK.TOKEN_HASH)
        .from(DRIVE_SHARE_LINK)
        .leftJoin(USER)
        .on(USER.ID.eq(DRIVE_SHARE_LINK.CREATED_BY))
        .where(where);
  }

  /** SELECT 한 줄 → ShareLinkRow. 비밀번호 해시는 「있음」 여부로만 옮긴다. */
  private static ShareLinkRow toRow(Record r) {
    return new ShareLinkRow(
        r.get(DRIVE_SHARE_LINK.ID),
        r.get(DRIVE_SHARE_LINK.AUDIENCE),
        r.get(DRIVE_SHARE_LINK.PASSWORD_HASH) != null,
        r.get(DRIVE_SHARE_LINK.EXPIRES_AT),
        r.get(DRIVE_SHARE_LINK.REVOKED_AT) != null,
        Boolean.TRUE.equals(r.get(ACTIVE)),
        r.get(DRIVE_SHARE_LINK.CREATED_AT),
        r.get(DRIVE_SHARE_LINK.CREATED_BY),
        r.get(USER.NAME),
        r.get(DRIVE_SHARE_LINK.TOKEN_ENCRYPTED),
        r.get(DRIVE_SHARE_LINK.TOKEN_HASH));
  }

  /** 폐기 권한 검증용 — 활성(미폐기) 링크의 space_id. */
  public Optional<Long> findSpaceIdOfActive(long linkId) {
    return dsl.select(DRIVE_SHARE_LINK.SPACE_ID)
        .from(DRIVE_SHARE_LINK)
        .where(DRIVE_SHARE_LINK.ID.eq(linkId))
        .and(DRIVE_SHARE_LINK.REVOKED_AT.isNull())
        .fetchOptional(DRIVE_SHARE_LINK.SPACE_ID);
  }

  /**
   * 폐기(soft). 영향 행 수 반환(0=대상없음/이미폐기 → 멱등). 폐기 시각은 DB 시계(now())로 찍는다 — 목록의 active 판정과 같은 시계를 써서 앱
   * 서버·DB 시계 차이로 판정이 어긋나지 않게 한다.
   */
  public int revoke(long linkId) {
    return dsl.update(DRIVE_SHARE_LINK)
        .set(DRIVE_SHARE_LINK.REVOKED_AT, DSL.currentOffsetDateTime())
        .where(DRIVE_SHARE_LINK.ID.eq(linkId))
        .and(DRIVE_SHARE_LINK.REVOKED_AT.isNull())
        .execute();
  }

  /** 파일들·폴더들에 걸린 링크 — 링크 대상은 파일·폴더 중 하나라 겹쳐 세지 않는다. */
  private static Condition targets(Collection<Long> fileIds, Collection<Long> folderIds) {
    return DRIVE_SHARE_LINK
        .DRIVE_FILE_ID
        .in(fileIds)
        .or(DRIVE_SHARE_LINK.DRIVE_FOLDER_ID.in(folderIds));
  }

  /** 대상들에 걸린 지금 쓸 수 있는 링크 수(WP-3316). */
  public LinkCount countActive(Collection<Long> fileIds, Collection<Long> folderIds) {
    if (fileIds.isEmpty() && folderIds.isEmpty()) return new LinkCount(0, 0);
    return toCount(
        dsl.select(DRIVE_SHARE_LINK.AUDIENCE)
            .from(DRIVE_SHARE_LINK)
            .where(targets(fileIds, folderIds))
            .and(ACTIVE_CONDITION)
            .fetch(DRIVE_SHARE_LINK.AUDIENCE));
  }

  /**
   * 공간을 옮긴 대상의 링크를 폐기하고 모든 링크 행의 space_id 를 대상 공간으로 바꾼다(WP-3316). 만료된 것도 폐기하되, 돌려주는 수는 폐기 전에 쓸 수 있던
   * 것만이다. 행을 잠근 채 세어 센 것과 폐기한 것이 어긋나지 않는다.
   */
  public LinkCount revokeAndRebind(
      Collection<Long> fileIds, Collection<Long> folderIds, long targetSpaceId) {
    if (fileIds.isEmpty() && folderIds.isEmpty()) return new LinkCount(0, 0);
    var rows =
        dsl.select(DRIVE_SHARE_LINK.AUDIENCE, ACTIVE)
            .from(DRIVE_SHARE_LINK)
            .where(targets(fileIds, folderIds))
            .orderBy(DRIVE_SHARE_LINK.ID)
            .forUpdate()
            .fetch();
    dsl.update(DRIVE_SHARE_LINK)
        .set(DRIVE_SHARE_LINK.SPACE_ID, targetSpaceId)
        // 이미 폐기한 링크의 폐기 시각은 보존한다.
        .set(
            DRIVE_SHARE_LINK.REVOKED_AT,
            DSL.coalesce(DRIVE_SHARE_LINK.REVOKED_AT, DSL.currentOffsetDateTime()))
        .where(targets(fileIds, folderIds))
        .execute();
    return toCount(
        rows.stream().filter(r -> Boolean.TRUE.equals(r.value2())).map(r -> r.value1()).toList());
  }

  /** 링크마다의 공개 범위 목록을 외부·사내 링크 수로 센다. */
  private static LinkCount toCount(List<String> audiences) {
    int external = (int) audiences.stream().filter("EXTERNAL"::equals).count();
    return new LinkCount(external, audiences.size() - external);
  }

  /** 공개 resolve — SECURITY DEFINER 함수 호출(컨텍스트/ RLS 무관). */
  public Optional<ResolvedLink> resolve(String tokenHash) {
    var r =
        dsl.resultQuery(
                "SELECT tenant_id, drive_file_id, drive_folder_id, password_hash, audience, expires_at, revoked_at"
                    + " FROM drive_share_link_resolve(?)",
                tokenHash)
            .fetchOne();
    return r == null
        ? Optional.empty()
        : Optional.of(
            new ResolvedLink(
                r.get("tenant_id", Long.class),
                r.get("drive_file_id", Long.class),
                r.get("drive_folder_id", Long.class),
                r.get("password_hash", String.class),
                r.get("audience", String.class),
                r.get("expires_at", OffsetDateTime.class),
                r.get("revoked_at", OffsetDateTime.class)));
  }

  /**
   * 링크 id·만든 사람 id·이름(WP-1227 「공유한 사람」, WP-1539 공유받은 항목 기록 대상 판정) — 공유 정보 조회가 한 번에 읽는다. RLS 컨텍스트(링크
   * 워크스페이스)·트랜잭션 안에서 부른다. resolve 함수는 id·created_by 를 돌려주지 않아(함수를 바꾸면 DROP·마이그레이션이 필요) 테넌트 범위 조회로
   * 읽는다. 만든 사람이 지워졌으면 이름만 null(USER left join).
   */
  public Optional<LinkCreator> findCreator(String tokenHash) {
    return dsl.select(DRIVE_SHARE_LINK.ID, DRIVE_SHARE_LINK.CREATED_BY, USER.NAME)
        .from(DRIVE_SHARE_LINK)
        .leftJoin(USER)
        .on(USER.ID.eq(DRIVE_SHARE_LINK.CREATED_BY))
        .where(DRIVE_SHARE_LINK.TOKEN_HASH.eq(tokenHash))
        .fetchOptional(
            r ->
                new LinkCreator(
                    r.get(DRIVE_SHARE_LINK.ID),
                    r.get(DRIVE_SHARE_LINK.CREATED_BY),
                    r.get(USER.NAME)));
  }

  /** 링크 id, 만든 사람 id, 만든 사람 이름(알 수 없으면 null). */
  public record LinkCreator(long id, long createdBy, String name) {}

  /** 공유 화면에 보일 파일 형식·크기(WP-1227). core file id 기준, RLS 컨텍스트·트랜잭션 안에서 부른다. */
  public Optional<FileMeta> findFileMeta(long coreFileId) {
    return dsl.select(FILE.MIME_TYPE, FILE.SIZE_BYTES)
        .from(FILE)
        .where(FILE.ID.eq(coreFileId))
        .fetchOptional(r -> new FileMeta(r.get(FILE.MIME_TYPE), r.get(FILE.SIZE_BYTES)));
  }

  /** 공유 정보용 파일 형식·크기. */
  public record FileMeta(String mimeType, long sizeBytes) {}

  /**
   * 공개 resolve 결과(RLS 우회로 읽은 최소 필드). 파일 링크면 driveFileId, 폴더 링크면 driveFolderId 만 채워진다(WP-1538, 정확히
   * 하나).
   */
  public record ResolvedLink(
      long tenantId,
      Long driveFileId,
      Long driveFolderId,
      String passwordHash,
      String audience,
      OffsetDateTime expiresAt,
      OffsetDateTime revokedAt) {
    /** 링크 대상 종류 — 폴더 id 가 있으면 FOLDER, 아니면 FILE. */
    public DriveShareTarget target() {
      return driveFolderId != null ? DriveShareTarget.FOLDER : DriveShareTarget.FILE;
    }
  }
}
