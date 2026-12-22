package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_MINUTES_JOB;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_RECORDING_UTTERANCE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.support.IntegrationTestBase;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.engine.Utterance;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import java.time.Duration;
import java.time.OffsetDateTime;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.transaction.annotation.Transactional;

/** V424 녹음 표의 RLS 격리·선점·제약과 저장소 조회 — 테넌트 1 의 롤백 트랜잭션 안에서 돈다. */
@Transactional
class WikiRecordingRlsTest extends IntegrationTestBase {

  @Autowired private WikiRecordingRepository recordings;
  @Autowired private RecordingPolicyRepository policies;

  private long userId;

  /** 녹음이 매달릴 사용자·공간·페이지를 만들고 페이지 id 를 돌려준다. */
  private long seedPage() {
    String suffix = String.valueOf(System.nanoTime());
    userId =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, "rec-" + suffix)
            .set(USER.NAME, "녹음")
            .set(USER.EMAIL, "rec-" + suffix + "@example.com")
            .set(USER.KIND, "HUMAN")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    long spaceId =
        baseDsl
            .insertInto(WIKI_SPACE)
            .set(WIKI_SPACE.TYPE, "TEAM")
            .set(WIKI_SPACE.NAME, "녹음 공간 " + suffix)
            .set(WIKI_SPACE.OWNER_ID, userId)
            .set(WIKI_SPACE.TENANT_ID, 1L)
            .returning(WIKI_SPACE.ID)
            .fetchOne()
            .getId();
    return baseDsl
        .insertInto(WIKI_PAGE)
        .set(WIKI_PAGE.SPACE_ID, spaceId)
        .set(WIKI_PAGE.TITLE, "회의")
        .set(WIKI_PAGE.TENANT_ID, 1L)
        .returning(WIKI_PAGE.ID)
        .fetchOne()
        .getId();
  }

  /** tenant_id 는 DEFAULT(GUC)에 맡기고 녹음 한 건을 넣는다. */
  private long seedRecording(long pageId, RecordingStatus status, OffsetDateTime startedAt) {
    return baseDsl
        .insertInto(WIKI_RECORDING)
        .set(WIKI_RECORDING.PAGE_ID, pageId)
        .set(WIKI_RECORDING.CREATED_BY, userId)
        .set(WIKI_RECORDING.STARTED_AT, startedAt)
        .set(WIKI_RECORDING.STATUS, status.name())
        .set(WIKI_RECORDING.FILE_NAME, "meeting.mp3")
        .set(WIKI_RECORDING.TOTAL_BYTES, 10L)
        .returning(WIKI_RECORDING.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void 다른_테넌트의_녹음은_보이지_않는다() {
    long id = seedRecording(seedPage(), RecordingStatus.UPLOADING, dbNow());
    long other = ensureFixtureTenant("rls-wiki-recording");
    assertThat(recordings.find(id)).get().extracting(r -> r.tenantId()).isEqualTo(1L);

    useTenant(other);
    assertThat(recordings.find(id)).isEmpty();
  }

  @Test
  void claim_은_한_번만_성공한다() {
    long id = seedRecording(seedPage(), RecordingStatus.CONVERTING, dbNow());
    Duration lease = Duration.ofMinutes(5);

    assertThat(recordings.claim(id, RecordingStatus.TRANSCRIBING, lease)).isEmpty();
    assertThat(recordings.claim(id, RecordingStatus.CONVERTING, lease)).isPresent();
    assertThat(recordings.claim(id, RecordingStatus.CONVERTING, lease)).isEmpty();

    baseDsl
        .update(WIKI_RECORDING)
        .set(WIKI_RECORDING.LEASE_UNTIL, dbNow().minusSeconds(1))
        .where(WIKI_RECORDING.ID.eq(id))
        .execute();
    assertThat(recordings.claim(id, RecordingStatus.CONVERTING, lease)).isPresent();
  }

  @Test
  void 주울_녹음은_진행_중이면서_선점이_없거나_끝난_것이다() {
    long pageId = seedPage();
    long fresh = seedRecording(pageId, RecordingStatus.CONVERTING, dbNow());
    long expired = seedRecording(pageId, RecordingStatus.TRANSCRIBING, dbNow());
    long held = seedRecording(pageId, RecordingStatus.CONVERTING, dbNow());
    long ready = seedRecording(pageId, RecordingStatus.READY, dbNow());
    baseDsl
        .update(WIKI_RECORDING)
        .set(WIKI_RECORDING.LEASE_UNTIL, dbNow().minusMinutes(1))
        .where(WIKI_RECORDING.ID.eq(expired))
        .execute();
    recordings.claim(held, RecordingStatus.CONVERTING, Duration.ofMinutes(5));

    assertThat(recordings.findClaimable(1000)).contains(fresh, expired).doesNotContain(held, ready);
  }

  @Test
  void 페이지의_녹음은_시작_시각_순이고_잠금_조회가_된다() {
    long pageId = seedPage();
    long later = seedRecording(pageId, RecordingStatus.READY, dbNow());
    long earlier = seedRecording(pageId, RecordingStatus.READY, dbNow().minusHours(1));

    assertThat(recordings.findByPage(pageId))
        .extracting(r -> r.id())
        .containsExactly(earlier, later);
    assertThat(recordings.lock(later))
        .get()
        .extracting(r -> r.status())
        .isEqualTo(RecordingStatus.READY);
  }

  @Test
  void 전문은_준_순번_다음부터_순서대로_준다() {
    long id = seedRecording(seedPage(), RecordingStatus.READY, dbNow());
    for (int seq : new int[] {3, 1, 2}) {
      baseDsl
          .insertInto(WIKI_RECORDING_UTTERANCE)
          .set(WIKI_RECORDING_UTTERANCE.RECORDING_ID, id)
          .set(WIKI_RECORDING_UTTERANCE.SEQ, seq)
          .set(WIKI_RECORDING_UTTERANCE.START_MS, seq * 1000L)
          .set(WIKI_RECORDING_UTTERANCE.END_MS, seq * 1000L + 500)
          .set(WIKI_RECORDING_UTTERANCE.TEXT, "말 " + seq)
          .execute();
    }

    assertThat(recordings.findUtterances(id, 1, 10))
        .containsExactly(
            new Utterance(2, 2000, 2500, null, "말 2"), new Utterance(3, 3000, 3500, null, "말 3"));
    assertThat(recordings.findUtterances(id, 0, 1)).extracting(Utterance::seq).containsExactly(1);
  }

  @Test
  void 한_노트에_진행_중_회의록_작업은_하나다() {
    long pageId = seedPage();
    insertRunningJob(pageId);

    // 실패한 INSERT 는 트랜잭션을 중단시키므로 마지막 DB 동작이어야 한다.
    assertThatThrownBy(() -> insertRunningJob(pageId)).isInstanceOf(DuplicateKeyException.class);
  }

  /** 진행 중(RUNNING) 회의록 작업 한 건을 넣는다. */
  private void insertRunningJob(long pageId) {
    baseDsl
        .insertInto(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.PAGE_ID, pageId)
        .set(WIKI_MINUTES_JOB.REQUESTED_BY, userId)
        .set(WIKI_MINUTES_JOB.MODE, "FILL")
        .set(WIKI_MINUTES_JOB.STATUS, "RUNNING")
        .set(WIKI_MINUTES_JOB.RECORDING_IDS, new Long[] {1L})
        .execute();
  }

  @Test
  void 기본_정책은_꺼짐_90일이다() {
    assertThat(policies.find(1L)).isEqualTo(new RecordingPolicy(false, 90));
  }

  @Test
  void 정책을_저장하면_계속_보관도_그대로_읽힌다() {
    policies.save(1L, new RecordingPolicy(true, null));

    assertThat(policies.find(1L)).isEqualTo(new RecordingPolicy(true, null));
  }
}
