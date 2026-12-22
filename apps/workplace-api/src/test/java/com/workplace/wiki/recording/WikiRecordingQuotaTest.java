package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SEGMENT;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.service.DriveQuotaService;
import com.workplace.drive.service.DriveQuotaService.QuotaView;
import com.workplace.file.api.AttachmentBindingLookup;
import com.workplace.support.IntegrationTestBase;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 녹음 파일(조각·올린 원본)이 노트 용량에 들어가고 묶인 첨부로 판정되는지. */
@Transactional
class WikiRecordingQuotaTest extends IntegrationTestBase {

  @Autowired private DriveQuotaService quota;
  @Autowired private List<AttachmentBindingLookup> lookups;

  private long userId;

  /** 주어진 크기의 file 행을 만들고 id 를 돌려준다. */
  private long seedFile(long size) {
    String suffix = String.valueOf(System.nanoTime());
    return baseDsl
        .insertInto(FILE)
        .set(FILE.ORIGINAL_NAME, "rec.m4a")
        .set(FILE.STORED_NAME, "rec-" + suffix + ".m4a")
        .set(FILE.MIME_TYPE, "audio/mp4")
        .set(FILE.SIZE_BYTES, size)
        .set(FILE.STORAGE_PATH, "tenant-1/wiki/rec-" + suffix + ".m4a")
        .set(FILE.UPLOADED_BY, userId)
        .set(FILE.TENANT_ID, 1L)
        .returning(FILE.ID)
        .fetchOne()
        .getId();
  }

  /** 사용자·공간·페이지·녹음을 만들고 녹음 id 를 돌려준다. */
  private long seedRecording() {
    String suffix = String.valueOf(System.nanoTime());
    userId =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, "recq-" + suffix)
            .set(USER.NAME, "녹음 용량")
            .set(USER.EMAIL, "recq-" + suffix + "@example.com")
            .set(USER.KIND, "HUMAN")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    long spaceId =
        baseDsl
            .insertInto(WIKI_SPACE)
            .set(WIKI_SPACE.TYPE, "TEAM")
            .set(WIKI_SPACE.NAME, "용량 공간 " + suffix)
            .set(WIKI_SPACE.OWNER_ID, userId)
            .set(WIKI_SPACE.TENANT_ID, 1L)
            .returning(WIKI_SPACE.ID)
            .fetchOne()
            .getId();
    long pageId =
        baseDsl
            .insertInto(WIKI_PAGE)
            .set(WIKI_PAGE.SPACE_ID, spaceId)
            .set(WIKI_PAGE.TITLE, "회의")
            .set(WIKI_PAGE.TENANT_ID, 1L)
            .returning(WIKI_PAGE.ID)
            .fetchOne()
            .getId();
    return baseDsl
        .insertInto(WIKI_RECORDING)
        .set(WIKI_RECORDING.PAGE_ID, pageId)
        .set(WIKI_RECORDING.CREATED_BY, userId)
        .set(WIKI_RECORDING.STARTED_AT, dbNow())
        .set(WIKI_RECORDING.STATUS, "READY")
        .set(WIKI_RECORDING.FILE_NAME, "rec.mp3")
        .set(WIKI_RECORDING.TOTAL_BYTES, 5000L)
        .returning(WIKI_RECORDING.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void 녹음_파일은_노트_용량에_들어간다() {
    long recordingId = seedRecording();
    long before = quota.view().breakdown().wiki();
    long segmentFile = seedFile(5000);
    long sourceFile = seedFile(700);
    assertThat(quota.view().breakdown().wiki()).isEqualTo(before);

    baseDsl
        .insertInto(WIKI_RECORDING_SEGMENT)
        .set(WIKI_RECORDING_SEGMENT.RECORDING_ID, recordingId)
        .set(WIKI_RECORDING_SEGMENT.SEQ, 0)
        .set(WIKI_RECORDING_SEGMENT.OFFSET_MS, 0L)
        .set(WIKI_RECORDING_SEGMENT.DURATION_MS, 1000L)
        .set(WIKI_RECORDING_SEGMENT.FILE_ID, segmentFile)
        .execute();
    assertThat(quota.view().breakdown().wiki()).isEqualTo(before + 5000);

    baseDsl
        .update(WIKI_RECORDING)
        .set(WIKI_RECORDING.SOURCE_FILE_ID, sourceFile)
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
    QuotaView view = quota.view();
    assertThat(view.breakdown().wiki()).isEqualTo(before + 5700);
    assertThat(view.breakdown().total()).isEqualTo(view.usedBytes());

    // 두 file_id 열 모두 묶인 첨부로 판정돼야 다른 곳에 다시 묶이지 않는다.
    assertThat(boundAmong("wiki_recording_segment", segmentFile)).isTrue();
    assertThat(boundAmong("wiki_recording", sourceFile)).isTrue();
  }

  /** 그 바인딩 키의 조회가 파일을 묶인 것으로 보는지. */
  private boolean boundAmong(String bindingKey, long fileId) {
    return lookups.stream()
        .filter(l -> l.bindingKey().equals(bindingKey))
        .anyMatch(l -> l.boundAmong(List.of(fileId)).contains(fileId));
  }
}
