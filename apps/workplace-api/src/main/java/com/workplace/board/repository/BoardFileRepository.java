package com.workplace.board.repository;

import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_ATTACHMENT;
import static com.workplace.jooq.Tables.BOARD_POST_IMAGE;
import static com.workplace.jooq.Tables.FILE;

import com.workplace.board.dto.PostDetail;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Record1;
import org.jooq.Select;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 게시글 첨부·본문 그림 정션과 그 file 행.
 *
 * <p>파일 수명은 file.expires_at 으로만 다룬다 — 만료를 걸면 정리 스윕이 저장소 객체까지 지우고 정션은 CASCADE 로 사라진다. 정션만 먼저 지우면
 * file 이 영영 남으므로, 지울 때는 늘 만료를 먼저 건다.
 */
@Repository
@RequiredArgsConstructor
public class BoardFileRepository {

  private final DSLContext dsl;

  /** 내려줄 파일의 저장 값 — storagePath 는 저장소 상대 경로. */
  public record StoredFile(String name, String mimeType, long sizeBytes, String storagePath) {}

  /** 본문 그림의 소속. postId 가 null 이면 아직 글에 묶이지 않았다. */
  public record Image(long boardId, Long postId, Long uploadedBy, StoredFile file) {}

  /* ───────── 첨부 ───────── */

  /** 글의 첨부 id(보여 주는 순서). */
  public List<Long> attachmentIds(long postId) {
    return dsl.select(BOARD_POST_ATTACHMENT.FILE_ID)
        .from(BOARD_POST_ATTACHMENT)
        .where(BOARD_POST_ATTACHMENT.POST_ID.eq(postId))
        .orderBy(BOARD_POST_ATTACHMENT.POSITION)
        .fetch(BOARD_POST_ATTACHMENT.FILE_ID);
  }

  /** 글의 첨부(보여 주는 순서). */
  public List<PostDetail.Attachment> attachments(long postId) {
    return dsl.select(FILE.ID, FILE.ORIGINAL_NAME, FILE.MIME_TYPE, FILE.SIZE_BYTES)
        .from(BOARD_POST_ATTACHMENT)
        .join(FILE)
        .on(FILE.ID.eq(BOARD_POST_ATTACHMENT.FILE_ID))
        .where(BOARD_POST_ATTACHMENT.POST_ID.eq(postId))
        .orderBy(BOARD_POST_ATTACHMENT.POSITION)
        .fetch(r -> new PostDetail.Attachment(r.value1(), r.value2(), r.value3(), r.value4()));
  }

  /** 그 글에 붙은 파일이면 저장 값, 아니면 empty. */
  public Optional<StoredFile> findAttachment(long postId, long fileId) {
    return dsl.select(FILE.ORIGINAL_NAME, FILE.MIME_TYPE, FILE.SIZE_BYTES, FILE.STORAGE_PATH)
        .from(BOARD_POST_ATTACHMENT)
        .join(FILE)
        .on(FILE.ID.eq(BOARD_POST_ATTACHMENT.FILE_ID))
        .where(BOARD_POST_ATTACHMENT.POST_ID.eq(postId))
        .and(BOARD_POST_ATTACHMENT.FILE_ID.eq(fileId))
        .fetchOptional(r -> new StoredFile(r.value1(), r.value2(), r.value3(), r.value4()));
  }

  /** 첨부를 이 순서로 붙인다 — 이미 붙어 있던 것은 순서만 바꿔 붙인 사람·시각을 지킨다. */
  public void saveAttachments(long postId, List<Long> fileIds, long attachedBy) {
    for (int position = 0; position < fileIds.size(); position++) {
      dsl.insertInto(BOARD_POST_ATTACHMENT)
          .set(BOARD_POST_ATTACHMENT.FILE_ID, fileIds.get(position))
          .set(BOARD_POST_ATTACHMENT.POST_ID, postId)
          .set(BOARD_POST_ATTACHMENT.POSITION, position)
          .set(BOARD_POST_ATTACHMENT.ATTACHED_BY, attachedBy)
          .onConflict(BOARD_POST_ATTACHMENT.FILE_ID)
          .doUpdate()
          .set(BOARD_POST_ATTACHMENT.POSITION, position)
          .execute();
    }
  }

  /** 첨부를 뺀다 — 파일에 만료를 건 뒤 정션을 지운다. */
  public void removeAttachments(Collection<Long> fileIds) {
    if (fileIds.isEmpty()) {
      return;
    }
    expire(DSL.select(FILE.ID).from(FILE).where(FILE.ID.in(fileIds)));
    dsl.deleteFrom(BOARD_POST_ATTACHMENT)
        .where(BOARD_POST_ATTACHMENT.FILE_ID.in(fileIds))
        .execute();
  }

  /* ───────── 본문 그림 ───────── */

  /** 임시(만료 있음) 그림 file 행과 아직 어느 글에도 묶이지 않은 매핑을 만든다. */
  public long insertPendingImage(
      long boardId, long uploaderId, StoredFile file, OffsetDateTime expiresAt) {
    long fileId =
        dsl.insertInto(FILE)
            .set(FILE.ORIGINAL_NAME, file.name())
            // stored_name = 경로의 마지막 세그먼트(uuid.ext) — 코어 업로드와 같은 인바리언트
            .set(
                FILE.STORED_NAME,
                file.storagePath().substring(file.storagePath().lastIndexOf('/') + 1))
            .set(FILE.MIME_TYPE, file.mimeType())
            .set(FILE.SIZE_BYTES, file.sizeBytes())
            .set(FILE.CATEGORY, "IMAGE")
            .set(FILE.STORAGE_PATH, file.storagePath())
            .set(FILE.UPLOADED_BY, uploaderId)
            .set(FILE.CREATED_AT, OffsetDateTime.now())
            .set(FILE.EXPIRES_AT, expiresAt)
            .returning(FILE.ID)
            .fetchOne()
            .getId();
    linkPendingImage(boardId, uploaderId, fileId);
    return fileId;
  }

  /**
   * 임시 첨부를 게시판 그림으로 넘겨받는다(WP-3447) — 같은 file 행의 범주를 IMAGE 로, MIME 을 판정한 값으로 바꾸고 미연결 매핑을 단다. 만료는
   * 그대로라 글에 묶이지 않으면 정리 스윕이 지운다. 호출부가 클레임(내 임시 파일)을 확인한 같은 트랜잭션에서 부른다.
   */
  public void adoptStagedImage(long boardId, long uploaderId, long fileId, String mimeType) {
    dsl.update(FILE)
        .set(FILE.CATEGORY, "IMAGE")
        .set(FILE.MIME_TYPE, mimeType)
        .where(FILE.ID.eq(fileId))
        .execute();
    linkPendingImage(boardId, uploaderId, fileId);
  }

  /** 아직 어느 글에도 묶이지 않은 그림 매핑을 단다. */
  private void linkPendingImage(long boardId, long uploaderId, long fileId) {
    dsl.insertInto(BOARD_POST_IMAGE)
        .set(BOARD_POST_IMAGE.FILE_ID, fileId)
        .set(BOARD_POST_IMAGE.BOARD_ID, boardId)
        .set(BOARD_POST_IMAGE.UPLOADED_BY, uploaderId)
        .execute();
  }

  /** 그 사람이 이 게시판에 올려 두고 아직 글에 묶지 않은 그림 수. */
  public int countPendingImages(long boardId, long uploaderId) {
    return dsl.fetchCount(
        BOARD_POST_IMAGE,
        BOARD_POST_IMAGE
            .BOARD_ID
            .eq(boardId)
            .and(BOARD_POST_IMAGE.UPLOADED_BY.eq(uploaderId))
            .and(BOARD_POST_IMAGE.POST_ID.isNull()));
  }

  /** 그림 한 건. */
  public Optional<Image> findImage(long fileId) {
    return dsl.select(
            BOARD_POST_IMAGE.BOARD_ID,
            BOARD_POST_IMAGE.POST_ID,
            BOARD_POST_IMAGE.UPLOADED_BY,
            FILE.ORIGINAL_NAME,
            FILE.MIME_TYPE,
            FILE.SIZE_BYTES,
            FILE.STORAGE_PATH)
        .from(BOARD_POST_IMAGE)
        .join(FILE)
        .on(FILE.ID.eq(BOARD_POST_IMAGE.FILE_ID))
        .where(BOARD_POST_IMAGE.FILE_ID.eq(fileId))
        .fetchOptional(
            r ->
                new Image(
                    r.value1(),
                    r.value2(),
                    r.value3(),
                    new StoredFile(r.value4(), r.value5(), r.value6(), r.value7())));
  }

  /**
   * 본문이 가리키는 그림 중 「이 게시판에 내가 올린 미연결」·「이미 이 글 것」·「이 게시판의 다른 글에서 빠져 유예 중인 것」만 이 글에 묶고 만료를 푼다. 그 밖의 id
   * 는 조건에 걸려 아무 일도 없다. file 행을 먼저 잠가, 정리 스윕(SKIP LOCKED)이 묶는 중인 파일을 지우지 못하게 한다 — 본문에는 아무 id 나 적을 수
   * 있으므로 이 게시판 그림의 행만 잠근다.
   */
  public void bindImages(long boardId, long postId, long callerId, Collection<Long> fileIds) {
    if (fileIds.isEmpty()) {
      return;
    }
    dsl.select(FILE.ID)
        .from(FILE)
        .where(
            FILE.ID.in(
                DSL.select(BOARD_POST_IMAGE.FILE_ID)
                    .from(BOARD_POST_IMAGE)
                    .where(BOARD_POST_IMAGE.BOARD_ID.eq(boardId))
                    .and(BOARD_POST_IMAGE.FILE_ID.in(fileIds))))
        .orderBy(FILE.ID)
        .forUpdate()
        .fetch();
    Condition mine = BOARD_POST_IMAGE.POST_ID.eq(postId);
    Condition pending =
        BOARD_POST_IMAGE.POST_ID.isNull().and(BOARD_POST_IMAGE.UPLOADED_BY.eq(callerId));
    // 다른 글에서 잘라 낸 그림 — 만료가 걸려 있으면 그 글은 더 쓰지 않는다.
    Condition released =
        BOARD_POST_IMAGE
            .POST_ID
            .isNotNull()
            .and(
                DSL.exists(
                    DSL.selectOne()
                        .from(FILE)
                        .where(FILE.ID.eq(BOARD_POST_IMAGE.FILE_ID))
                        .and(FILE.EXPIRES_AT.isNotNull())));
    List<Long> bound =
        dsl.update(BOARD_POST_IMAGE)
            .set(BOARD_POST_IMAGE.POST_ID, postId)
            .where(BOARD_POST_IMAGE.FILE_ID.in(fileIds))
            .and(BOARD_POST_IMAGE.BOARD_ID.eq(boardId))
            .and(DSL.or(mine, pending, released))
            .returningResult(BOARD_POST_IMAGE.FILE_ID)
            .fetch(BOARD_POST_IMAGE.FILE_ID);
    if (!bound.isEmpty()) {
      dsl.update(FILE).setNull(FILE.EXPIRES_AT).where(FILE.ID.in(bound)).execute();
    }
  }

  /** 이 글에 묶인 그림 id(오름차순 — 파일 행을 잠그는 순서). */
  public List<Long> imageIds(long postId) {
    return dsl.select(BOARD_POST_IMAGE.FILE_ID)
        .from(BOARD_POST_IMAGE)
        .where(BOARD_POST_IMAGE.POST_ID.eq(postId))
        .orderBy(BOARD_POST_IMAGE.FILE_ID)
        .fetch(BOARD_POST_IMAGE.FILE_ID);
  }

  /** 본문이 bodyRegex 에 걸리는 같은 게시판의 다른 글 중 가장 먼저 쓴 것. */
  public Optional<Long> oldestOtherPostMatching(long boardId, long postId, String bodyRegex) {
    return dsl.select(BOARD_POST.ID)
        .from(BOARD_POST)
        .where(BOARD_POST.BOARD_ID.eq(boardId))
        .and(BOARD_POST.ID.ne(postId))
        .and(BOARD_POST.BODY.likeRegex(bodyRegex))
        .orderBy(BOARD_POST.CREATED_AT, BOARD_POST.ID)
        .limit(1)
        .fetchOptional(BOARD_POST.ID);
  }

  /** 그림을 다른 글의 것으로 옮기고 영구로 둔다. 정리 스윕과 같은 순서(file → 매핑)로 잠근다. */
  public void moveImage(long fileId, long postId) {
    dsl.update(FILE).setNull(FILE.EXPIRES_AT).where(FILE.ID.eq(fileId)).execute();
    dsl.update(BOARD_POST_IMAGE)
        .set(BOARD_POST_IMAGE.POST_ID, postId)
        .where(BOARD_POST_IMAGE.FILE_ID.eq(fileId))
        .execute();
  }

  /** 본문에서 빠진 이 글의 그림에 유예 만료를 건다. 이미 만료가 걸린 것은 두어 저장할 때마다 유예가 늘지 않게 한다. */
  public void expireImagesExcept(long postId, Collection<Long> keptIds, OffsetDateTime expiresAt) {
    dsl.update(FILE)
        .set(FILE.EXPIRES_AT, expiresAt)
        .where(
            FILE.ID.in(
                DSL.select(BOARD_POST_IMAGE.FILE_ID)
                    .from(BOARD_POST_IMAGE)
                    .where(BOARD_POST_IMAGE.POST_ID.eq(postId))
                    .and(BOARD_POST_IMAGE.FILE_ID.notIn(keptIds))))
        .and(FILE.EXPIRES_AT.isNull())
        .execute();
  }

  /* ───────── 삭제 ───────── */

  /** 글을 지우기 전에 — 첨부와 본문 그림을 지금 만료시킨다. */
  public void expireFilesOfPost(long postId) {
    expire(
        DSL.select(BOARD_POST_ATTACHMENT.FILE_ID)
            .from(BOARD_POST_ATTACHMENT)
            .where(BOARD_POST_ATTACHMENT.POST_ID.eq(postId))
            .union(
                DSL.select(BOARD_POST_IMAGE.FILE_ID)
                    .from(BOARD_POST_IMAGE)
                    .where(BOARD_POST_IMAGE.POST_ID.eq(postId))));
  }

  /**
   * 게시판을 지우기 전에 — 모든 글의 첨부와 이 게시판의 그림(미연결 포함)을 지금 만료시킨다. 글 행을 먼저 잠가, 그사이 다른 저장이 파일을 더 묶고 CASCADE 로
   * 정션만 사라지는 일을 막는다.
   */
  public void expireFilesOfBoard(long boardId) {
    dsl.select(BOARD_POST.ID)
        .from(BOARD_POST)
        .where(BOARD_POST.BOARD_ID.eq(boardId))
        .orderBy(BOARD_POST.ID)
        .forUpdate()
        .fetch();
    expire(
        DSL.select(BOARD_POST_ATTACHMENT.FILE_ID)
            .from(BOARD_POST_ATTACHMENT)
            .join(BOARD_POST)
            .on(BOARD_POST.ID.eq(BOARD_POST_ATTACHMENT.POST_ID))
            .where(BOARD_POST.BOARD_ID.eq(boardId))
            .union(
                DSL.select(BOARD_POST_IMAGE.FILE_ID)
                    .from(BOARD_POST_IMAGE)
                    .where(BOARD_POST_IMAGE.BOARD_ID.eq(boardId))));
  }

  /** 지금 만료 — 다음 정리 스윕이 저장소 객체와 file 행을 지운다. */
  private void expire(Select<Record1<Long>> fileIds) {
    dsl.update(FILE)
        .set(FILE.EXPIRES_AT, OffsetDateTime.now())
        .where(FILE.ID.in(fileIds))
        .execute();
  }
}
