package com.workplace.fileai;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.FILE_EXTRACTION;

import com.workplace.jooq.tables.records.FileExtractionRecord;
import com.workplace.support.IntegrationTestBase;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.List;
import org.assertj.core.api.SoftAssertions;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;

/**
 * V388(WP-2655) — 표·머리글·그룹 도형 글자가 빠진 채 추출된 DOCX·PPTX 행을 새 추출기로 다시 처리하도록 PENDING 으로 되돌리는 데이터 정리.
 *
 * <p>빈 DB 에서 마이그레이션이 돌아 대상이 없으므로 옛 상태 행을 시드한 뒤 같은 SQL 파일을 런타임 롤로 다시 실행한다(V184 관례, inRollbackTx 로
 * 롤백). DOCX·PPTX 의 추출 완료·요약 실패·빈 텍스트 행만 되돌리고, 다른 mime·메일 사본·진행 중·확정 SKIPPED 사유 행은 그대로여야 하며 두 번 돌려도
 * 같아야 한다.
 */
class DocxPptxReextractMigrationTest extends IntegrationTestBase {

  private static final long TENANT = 1L;
  private static final String MIGRATION = "db/migration/V388__reextract_docx_pptx_tables.sql";
  private static final String DOCX =
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  private static final String PPTX =
      "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  private static final String XLSX =
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  @Autowired DSLContext dsl;

  /** 현재 시나리오의 업로더 — inRollbackTx 안에서 시드하고 함께 롤백된다. */
  private Long userId;

  @Test
  void 추출된_DOCX_PPTX_행은_PENDING_으로_돌아간다() {
    inRollbackTx(
        soft -> {
          userId = createAgentUser("v388");
          long docxDone = seed("a.docx", DOCX, "DOCUMENT", "DONE", null, "FULL");
          long pptxDone = seed("b.pptx", PPTX, "DOCUMENT", "DONE", null, "FULL");
          long textReady = seed("c.docx", DOCX, "DOCUMENT", "TEXT_READY", null, "FULL");
          // 요약 상한 소진 FAILED — 텍스트는 있으나 표 글자가 빠졌다.
          long failed = seed("d.pptx", PPTX, "DOCUMENT", "FAILED", "summary-error", "FULL");
          // 표만 있는 문서는 예전엔 빈 텍스트로 굳었다.
          long empty = seed("e.docx", DOCX, "DOCUMENT", "SKIPPED", "empty", "FULL");
          long emptyText =
              seed("f.pptx", PPTX, "DOCUMENT", "SKIPPED", "empty-text:DONE", "TEXT_ONLY");
          long nullError = seed("g.docx", DOCX, "DOCUMENT", "SKIPPED", null, "FULL");
          // category null = 레거시 행 — IS DISTINCT FROM 이 NULL 도 대상으로 잡는지 확인.
          long legacy = seed("h.docx", DOCX, null, "DONE", null, "TEXT_ONLY");

          // 요약 뒤 만들어진 옛 임베딩 — 재큐 때 비워져야 새 임베딩이 덮인다(applyEmbedResult 는 embedding IS NULL 만 갱신).
          setEmbedding(docxDone);
          soft.assertThat(hasEmbedding(docxDone)).isTrue();

          runMigration();

          soft.assertThat(hasEmbedding(docxDone)).as("embedding cleared").isFalse();
          for (long id :
              List.of(docxDone, pptxDone, textReady, failed, empty, emptyText, nullError, legacy)) {
            assertRequeued(soft, row(id));
          }
        });
  }

  @Test
  void 대상이_아닌_행은_그대로_둔다() {
    inRollbackTx(
        soft -> {
          userId = createAgentUser("v388");
          // 다른 mime — XLSX·PDF·레거시 doc 는 이번 추출기 수정과 무관.
          long xlsx = seed("x.xlsx", XLSX, "DOCUMENT", "DONE", null, "FULL");
          long pdf = seed("y.pdf", "application/pdf", "DOCUMENT", "DONE", null, "FULL");
          long doc = seed("z.doc", "application/msword", "DOCUMENT", "DONE", null, "FULL");
          // 메일 평문 사본은 바이너리가 지워져 재추출하면 FileNotFound.
          long mailCopy = seed("m.docx", DOCX, "MAIL_EXTRACT", "DONE", null, "TEXT_ONLY");
          // 이미 대기·진행 중인 행은 건드리지 않는다(lease 보존).
          long pending = seed("p.docx", DOCX, "DOCUMENT", "PENDING", null, "FULL");
          long extracting = seed("q.pptx", PPTX, "DOCUMENT", "EXTRACTING", null, "FULL");
          long summarizing = seed("r.docx", DOCX, "DOCUMENT", "SUMMARIZING", null, "FULL");
          // 추출기 개선과 무관하게 같은 결과가 나오는 확정 SKIPPED 사유.
          long oversize = seed("s.docx", DOCX, "DOCUMENT", "SKIPPED", "oversize", "FULL");
          long extractError =
              seed("t.pptx", PPTX, "DOCUMENT", "SKIPPED", "extract-error:x", "FULL");
          long image = seed("u.docx", DOCX, "DOCUMENT", "SKIPPED", "image:x", "FULL");
          long nonExtractable =
              seed("v.docx", DOCX, "DOCUMENT", "SKIPPED", "non-extractable:OTHER", "FULL");

          runMigration();

          for (long id :
              List.of(
                  xlsx,
                  pdf,
                  doc,
                  mailCopy,
                  pending,
                  extracting,
                  summarizing,
                  oversize,
                  extractError,
                  image,
                  nonExtractable)) {
            FileExtractionRecord r = row(id);
            soft.assertThat(r.getAttempts()).as("attempts of %d", id).isEqualTo(2);
            soft.assertThat(r.getLeasedUntil()).as("lease of %d", id).isNotNull();
          }
          soft.assertThat(row(xlsx).getStatus()).isEqualTo("DONE");
          soft.assertThat(row(pdf).getStatus()).isEqualTo("DONE");
          soft.assertThat(row(doc).getStatus()).isEqualTo("DONE");
          soft.assertThat(row(mailCopy).getStatus()).isEqualTo("DONE");
          soft.assertThat(row(pending).getStatus()).isEqualTo("PENDING");
          soft.assertThat(row(extracting).getStatus()).isEqualTo("EXTRACTING");
          soft.assertThat(row(summarizing).getStatus()).isEqualTo("SUMMARIZING");
          soft.assertThat(row(oversize).getError()).isEqualTo("oversize");
          soft.assertThat(row(extractError).getError()).isEqualTo("extract-error:x");
          soft.assertThat(row(image).getError()).isEqualTo("image:x");
          soft.assertThat(row(nonExtractable).getError()).isEqualTo("non-extractable:OTHER");
        });
  }

  @Test
  void 두_번_실행해도_결과가_같다() {
    inRollbackTx(
        soft -> {
          userId = createAgentUser("v388");
          long done = seed("a.docx", DOCX, "DOCUMENT", "DONE", null, "FULL");
          long oversize = seed("b.docx", DOCX, "DOCUMENT", "SKIPPED", "oversize", "FULL");

          runMigration();
          runMigration();

          assertRequeued(soft, row(done));
          soft.assertThat(row(oversize).getStatus()).isEqualTo("SKIPPED");
          soft.assertThat(row(oversize).getError()).isEqualTo("oversize");
        });
  }

  // ── 헬퍼 ──

  /** 1024차원 더미 벡터를 채운다(V110 embedding vector(1024)). */
  private void setEmbedding(long fileId) {
    dsl.execute(
        "UPDATE file_extraction SET embedding = array_fill(0.1::real, ARRAY[1024])::vector"
            + " WHERE file_id = ?",
        fileId);
  }

  /** embedding 이 NULL 이 아닌지. */
  private boolean hasEmbedding(long fileId) {
    return dsl.fetchOne(
            "SELECT embedding IS NOT NULL FROM file_extraction WHERE file_id = ?", fileId)
        .get(0, Boolean.class);
  }

  /** 재큐된 행 — PENDING·사유/리스 비움·시도 횟수 0. */
  private static void assertRequeued(SoftAssertions soft, FileExtractionRecord r) {
    soft.assertThat(r.getStatus()).isEqualTo("PENDING");
    soft.assertThat(r.getError()).isNull();
    soft.assertThat(r.getAttempts()).isZero();
    soft.assertThat(r.getLeasedUntil()).isNull();
  }

  /** 마이그레이션 SQL 을 현재 트랜잭션(런타임 롤·테넌트 1 GUC)에서 다시 실행한다. */
  private void runMigration() {
    try {
      dsl.execute(new ClassPathResource(MIGRATION).getContentAsString(StandardCharsets.UTF_8));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** 옛 상태 흉내 — file 행과 추출 행(시도 2회·리스 잡힌 채로 굳은 값까지 채운다). */
  private long seed(
      String name, String mime, String category, String status, String error, String profile) {
    String suffix = String.valueOf(System.nanoTime());
    long id =
        dsl.insertInto(FILE)
            .set(FILE.ORIGINAL_NAME, name)
            .set(FILE.STORED_NAME, "f-" + suffix)
            .set(FILE.MIME_TYPE, mime)
            .set(FILE.CATEGORY, category)
            .set(FILE.SIZE_BYTES, 10L)
            .set(FILE.STORAGE_PATH, "x/f-" + suffix)
            .set(FILE.UPLOADED_BY, userId)
            .returning(FILE.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.FILE_ID, id)
        .set(FILE_EXTRACTION.STATUS, status)
        .set(FILE_EXTRACTION.ERROR, error)
        .set(FILE_EXTRACTION.PROFILE, profile)
        .set(FILE_EXTRACTION.ATTEMPTS, 2)
        .set(FILE_EXTRACTION.LEASED_UNTIL, OffsetDateTime.now())
        .set(FILE_EXTRACTION.TENANT_ID, TENANT)
        .execute();
    return id;
  }

  /** 추출 행을 한 번에 읽는다. */
  private FileExtractionRecord row(long fileId) {
    return dsl.fetchOne(FILE_EXTRACTION, FILE_EXTRACTION.FILE_ID.eq(fileId));
  }
}
