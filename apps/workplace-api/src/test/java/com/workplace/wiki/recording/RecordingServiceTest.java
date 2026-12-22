package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreateHtmlPageRequest;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.engine.Utterance;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.service.RecordingFileStorage;
import com.workplace.wiki.recording.service.RecordingPlaybackService;
import com.workplace.wiki.recording.service.RecordingReclaimer;
import com.workplace.wiki.recording.service.RecordingService;
import com.workplace.wiki.recording.service.RecordingUploadService;
import com.workplace.wiki.service.WikiHtmlPageService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareAccess;
import com.workplace.wiki.service.WikiSpaceService;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.ObjectMapper;

/**
 * 녹음 보기·고치기·지우기(WP-3232 Task 1·3) HTTP 전 구간 — 목록·위치·전문 쪽·시작 시각·화자 이름·삭제와 권한, 감사 기록.
 *
 * <p>녹음 행과 발화는 저장소로 직접 넣는다(올리기·변환은 다른 테스트가 본다). 단계마다 커밋되도록 {@code @Transactional} 을 달지 않는다.
 */
@RecordApplicationEvents
class RecordingServiceTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwt;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiHtmlPageService htmlPageService;
  @Autowired RecordingPolicyRepository policies;
  @Autowired WikiRecordingRepository recordings;
  @Autowired ApplicationEvents events;
  @Autowired RecordingFileStorage files;
  @Autowired RecordingReclaimer reclaimer;
  @Autowired ObjectMapper om;

  private final List<Long> userIds = new ArrayList<>();
  private long owner;
  private long viewer;
  private long outsider;
  private long spaceId;
  private long pageId;

  @BeforeEach
  void seed() {
    callInTenant(
        1L,
        () -> {
          owner = human();
          viewer = human();
          outsider = human();
          spaceId = spaceService.createTeamSpace(owner, "녹음-" + UUID.randomUUID()).id();
          spaceService.addMember(owner, spaceId, viewer, "VIEWER");
          pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "회의")).id();
          policies.save(1L, new RecordingPolicy(true, 90));
          return null;
        });
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(false, 90));
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.eq(spaceId)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(baseDsl));
    userIds.add(id);
    return id;
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long userId) throws Exception {
    return mvc.perform(
        req.header(
            "Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L)));
  }

  /** 준비된 녹음을 넣는다 — 발화는 순번 1..count, 화자는 1·2 번을 번갈아. */
  private long ready(long page, int count, boolean diarized) {
    return callInTenant(
        1L,
        () -> {
          long id = recordings.insertUploading(page, owner, "a.wav", 100);
          recordings.markReady(id, "fake", diarized);
          List<Utterance> list =
              IntStream.rangeClosed(1, count)
                  .mapToObj(
                      i ->
                          new Utterance(
                              i, i * 1000L, i * 1000L + 900, diarized ? 1 + i % 2 : null, "말 " + i))
                  .toList();
          recordings.replaceTranscript(id, list);
          return id;
        });
  }

  private static MockHttpServletRequestBuilder json(
      MockHttpServletRequestBuilder req, String body) {
    return req.contentType(MediaType.APPLICATION_JSON).content(body);
  }

  private long recordingEvents() {
    return events.stream(ResourceChangedEvent.class)
        .filter(e -> e.resource().equals(WikiChangeNotifier.RESOURCE_WIKI_RECORDING))
        .count();
  }

  @Test
  void 목록은_usable_과_녹음을_준다() throws Exception {
    ready(pageId, 3, false);
    ready(pageId, 0, false);
    call(get("/api/v1/wiki/pages/{id}/recordings", pageId), viewer)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.usable").value(true))
        .andExpect(jsonPath("$.items.length()").value(2))
        .andExpect(jsonPath("$.items[?(@.utteranceCount == 3)]").exists())
        .andExpect(jsonPath("$.items[?(@.utteranceCount == 0)]").exists());

    callInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(false, 90));
          return null;
        });
    call(get("/api/v1/wiki/pages/{id}/recordings", pageId), viewer)
        .andExpect(jsonPath("$.usable").value(false))
        .andExpect(jsonPath("$.items.length()").value(2));
  }

  @Test
  void HTML_페이지의_목록은_비어_있다() throws Exception {
    long html =
        callInTenant(
            1L,
            () ->
                htmlPageService
                    .create(owner, spaceId, new CreateHtmlPageRequest(null, "문서", "<p>a</p>"))
                    .id());
    ready(html, 2, false);
    call(get("/api/v1/wiki/pages/{id}/recordings", html), owner)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(0));
  }

  @Test
  void 녹음_위치를_준다() throws Exception {
    long id = ready(pageId, 1, false);
    call(get("/api/v1/wiki/recordings/{id}", id), viewer)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.pageId").value(pageId))
        .andExpect(jsonPath("$.spaceId").value(spaceId));
  }

  @Test
  void 전문은_next_로_이어_받는다() throws Exception {
    long id = ready(pageId, 250, false);
    call(get("/api/v1/wiki/recordings/{id}/utterances", id), viewer)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(200))
        .andExpect(jsonPath("$.next").value(200));
    call(get("/api/v1/wiki/recordings/{id}/utterances?after=200", id), viewer)
        .andExpect(jsonPath("$.items.length()").value(50))
        .andExpect(jsonPath("$.items[0].seq").value(201))
        .andExpect(jsonPath("$.next").doesNotExist());
  }

  @Test
  void limit_은_500으로_자른다() throws Exception {
    long id = ready(pageId, 600, false);
    call(get("/api/v1/wiki/recordings/{id}/utterances?limit=1000", id), viewer)
        .andExpect(jsonPath("$.items.length()").value(500))
        .andExpect(jsonPath("$.next").value(500));
  }

  @Test
  void 시각을_고치면_확인된_것으로_바뀐다() throws Exception {
    long id = ready(pageId, 1, false);
    long before = recordingEvents();
    call(
            json(
                patch("/api/v1/wiki/recordings/{id}", id),
                "{\"startedAt\":\"2026-12-22T14:00:00+09:00\"}"),
            owner)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.startedAtConfirmed").value(true));
    var row = callInTenant(1L, () -> recordings.find(id).orElseThrow());
    assertThat(row.startedAt().toInstant())
        .isEqualTo(java.time.OffsetDateTime.parse("2026-12-22T14:00:00+09:00").toInstant());
    assertThat(row.startedAtConfirmed()).isTrue();
    assertThat(recordingEvents() - before).isEqualTo(1);
  }

  @Test
  void 화자_이름을_바꾸면_그_화자의_이름이_바뀐다() throws Exception {
    long id = ready(pageId, 4, true);
    call(
            json(put("/api/v1/wiki/recordings/{id}/speakers/{no}", id, 1), "{\"name\":\"  김민수 \"}"),
            owner)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.speakers.length()").value(1))
        .andExpect(jsonPath("$.speakers[0].no").value(1))
        .andExpect(jsonPath("$.speakers[0].name").value("김민수"));
    call(
            json(
                put("/api/v1/wiki/recordings/{id}/speakers/{no}", id, 1),
                "{\"name\":\"박지연\",\"userId\":" + viewer + "}"),
            owner)
        .andExpect(jsonPath("$.speakers.length()").value(1))
        .andExpect(jsonPath("$.speakers[0].name").value("박지연"))
        .andExpect(jsonPath("$.speakers[0].userId").value(viewer));
  }

  @Test
  void 소리가_지워진_실패_녹음은_다시_시도를_내지_않는다() throws Exception {
    long retryable = ready(pageId, 0, false);
    long purged = ready(pageId, 0, false);
    callInTenant(
        1L,
        () -> {
          recordings.markFailed(retryable, RecordingStatus.FAILED, "CONVERTING", "ENGINE_ERROR", 3);
          recordings.markFailed(purged, RecordingStatus.FAILED, "CONVERTING", "ENGINE_ERROR", 3);
          recordings.markAudioDeleted(purged);
          return null;
        });
    call(get("/api/v1/wiki/pages/{id}/recordings", pageId), viewer)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items[?(@.id == " + retryable + ")].canRetry").value(true))
        .andExpect(jsonPath("$.items[?(@.id == " + purged + ")].canRetry").value(false));
  }

  @Test
  void 화자_이름은_코드포인트로_센다() throws Exception {
    long id = ready(pageId, 4, true);
    String url = "/api/v1/wiki/recordings/{id}/speakers/{no}";
    // 이모지는 UTF-16 으로 2칸이지만 한 글자 — 45자(90칸)도 받는다.
    call(json(put(url, id, 1), "{\"name\":\"" + "😀".repeat(45) + "\"}"), owner)
        .andExpect(status().isOk());
    call(json(put(url, id, 1), "{\"name\":\"" + "😀".repeat(81) + "\"}"), owner)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 화자_이름은_1자에서_80자() throws Exception {
    long id = ready(pageId, 4, true);
    String url = "/api/v1/wiki/recordings/{id}/speakers/{no}";
    call(json(put(url, id, 1), "{\"name\":\" \"}"), owner).andExpect(status().isBadRequest());
    call(json(put(url, id, 1), "{\"name\":\"" + "가".repeat(81) + "\"}"), owner)
        .andExpect(status().isBadRequest());
    call(json(put(url, id, 1), "{\"name\":\"" + "가".repeat(80) + "\"}"), owner)
        .andExpect(status().isOk());
  }

  @Test
  void 구성원이_아닌_사용자는_화자에_붙일_수_없다() throws Exception {
    long id = ready(pageId, 4, true);
    // 멤버십이 없는 사용자 = 이 워크스페이스 밖 사용자.
    long foreign = TestFixtures.createHuman(baseDsl);
    userIds.add(foreign);
    String url = "/api/v1/wiki/recordings/{id}/speakers/{no}";
    call(json(put(url, id, 1), "{\"name\":\"가\",\"userId\":" + foreign + "}"), owner)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_INVALID_SPEAKER"));
    call(json(put(url, id, 1), "{\"name\":\"가\",\"userId\":999999999}"), owner)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_INVALID_SPEAKER"));
  }

  @Test
  void 없는_화자나_화자_구분_없는_녹음은_400() throws Exception {
    long diarized = ready(pageId, 4, true);
    long plain = ready(pageId, 4, false);
    String url = "/api/v1/wiki/recordings/{id}/speakers/{no}";
    call(json(put(url, diarized, 9), "{\"name\":\"가\"}"), owner)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_INVALID_SPEAKER"));
    call(json(put(url, plain, 1), "{\"name\":\"가\"}"), owner).andExpect(status().isBadRequest());
  }

  @Test
  void VIEWER는_고칠_수_없고_비멤버는_404() throws Exception {
    long id = ready(pageId, 4, true);
    call(
            json(
                patch("/api/v1/wiki/recordings/{id}", id),
                "{\"startedAt\":\"2026-12-22T14:00:00+09:00\"}"),
            viewer)
        .andExpect(status().isForbidden());
    call(json(put("/api/v1/wiki/recordings/{id}/speakers/{no}", id, 1), "{\"name\":\"가\"}"), viewer)
        .andExpect(status().isForbidden());
    call(get("/api/v1/wiki/pages/{id}/recordings", pageId), outsider)
        .andExpect(status().isNotFound());
    call(get("/api/v1/wiki/recordings/{id}/utterances", id), outsider)
        .andExpect(status().isNotFound());
    call(get("/api/v1/wiki/recordings/{id}/utterances", 999_999_999L), owner)
        .andExpect(status().isNotFound());
  }

  @Test
  void 공유_토큰으로는_볼_수_없다() throws Exception {
    String token = "rec-share-" + UUID.randomUUID();
    callInTenant(
        1L,
        () ->
            baseDsl
                .insertInto(WIKI_PAGE_SHARE)
                .set(WIKI_PAGE_SHARE.PAGE_ID, pageId)
                .set(WIKI_PAGE_SHARE.SPACE_ID, spaceId)
                .set(WIKI_PAGE_SHARE.TOKEN, token)
                .set(WIKI_PAGE_SHARE.AUDIENCE, "WORKSPACE")
                .set(WIKI_PAGE_SHARE.PERMISSION, "EDIT")
                .set(WIKI_PAGE_SHARE.INCLUDE_CHILDREN, false)
                .set(WIKI_PAGE_SHARE.CREATED_BY, owner)
                .execute());
    call(get("/api/v1/wiki/pages/{id}", pageId).header(WikiShareAccess.HEADER, token), outsider)
        .andExpect(status().isOk());
    call(
            get("/api/v1/wiki/pages/{id}/recordings", pageId).header(WikiShareAccess.HEADER, token),
            outsider)
        .andExpect(status().isNotFound());
  }

  @Test
  void HTML_페이지의_녹음은_고칠_수_없다() throws Exception {
    long html =
        callInTenant(
            1L,
            () ->
                htmlPageService
                    .create(owner, spaceId, new CreateHtmlPageRequest(null, "문서", "<p>a</p>"))
                    .id());
    long id = ready(html, 1, false);
    call(
            json(
                patch("/api/v1/wiki/recordings/{id}", id),
                "{\"startedAt\":\"2026-12-22T14:00:00+09:00\"}"),
            owner)
        .andExpect(status().isConflict());
  }

  @Test
  void 기능이_꺼져도_고칠_수_있다() throws Exception {
    long id = ready(pageId, 4, true);
    callInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(false, 90));
          return null;
        });
    call(
            json(
                patch("/api/v1/wiki/recordings/{id}", id),
                "{\"startedAt\":\"2026-12-22T14:00:00+09:00\"}"),
            owner)
        .andExpect(status().isOk());
    call(json(put("/api/v1/wiki/recordings/{id}/speakers/{no}", id, 1), "{\"name\":\"가\"}"), owner)
        .andExpect(status().isOk());
  }

  // ── 삭제·감사(Task 3) ───────────────────────────────────────────────────

  /** 원본·변환한 소리가 디스크에 있는 준비된 녹음. */
  private long readyWithAudio() {
    return callInTenant(
        1L,
        () -> {
          long id = recordings.insertUploading(pageId, owner, "a.wav", 3);
          recordings.markConverting(id, store("audio/wav", ".wav"));
          recordings.insertSegment(id, store("audio/mp4", ".m4a"), 1000);
          recordings.markReady(id, "fake", false);
          return id;
        });
  }

  private long store(String mime, String suffix) {
    try {
      Path source = Files.createTempFile("service-src-", suffix);
      Files.writeString(source, "audio");
      return files.store(owner, "a" + suffix, mime, source);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  private List<Path> audioPaths(long id) {
    return callInTenant(
        1L,
        () ->
            recordings.findFileIds(List.of(id)).stream()
                .map(f -> files.find(f).orElseThrow())
                .toList());
  }

  private int recordingRows(long id) {
    return callInTenant(1L, () -> baseDsl.fetchCount(WIKI_RECORDING, WIKI_RECORDING.ID.eq(id)));
  }

  private long deletedEvents() {
    return events.stream(ResourceChangedEvent.class)
        .filter(e -> e.resource().equals(WikiChangeNotifier.RESOURCE_WIKI_RECORDING))
        .filter(e -> e.op().equals(ResourceChangedEvent.OP_DELETED))
        .count();
  }

  @Test
  void 녹음을_지우면_파일은_커밋_뒤_지워진다() throws Exception {
    // 트랜잭션 안에서는 파일이 남고, 커밋된 뒤에 지워진다.
    long inTx = readyWithAudio();
    List<Path> inTxPaths = audioPaths(inTx);
    assertThat(inTxPaths).hasSize(2);
    callInTenant(
        1L,
        () -> {
          reclaimer.reclaimRecording(inTx);
          inTxPaths.forEach(p -> assertThat(p).exists());
          return null;
        });
    inTxPaths.forEach(p -> assertThat(p).doesNotExist());
    assertThat(recordingRows(inTx)).isZero();

    long id = readyWithAudio();
    List<Path> paths = audioPaths(id);
    long before = deletedEvents();
    call(delete("/api/v1/wiki/recordings/{id}", id), owner).andExpect(status().isNoContent());
    assertThat(recordingRows(id)).isZero();
    paths.forEach(p -> assertThat(p).doesNotExist());
    assertThat(deletedEvents() - before).isEqualTo(1);
  }

  @Test
  void 올리는_중인_녹음도_지운다() throws Exception {
    long id = callInTenant(1L, () -> recordings.insertUploading(pageId, owner, "a.wav", 100));
    Path part = files.partPath(1L, id);
    Files.createDirectories(part.getParent());
    Files.write(part, new byte[10]);
    call(delete("/api/v1/wiki/recordings/{id}", id), owner).andExpect(status().isNoContent());
    assertThat(recordingRows(id)).isZero();
    assertThat(part).doesNotExist();
  }

  @Test
  void VIEWER는_지울_수_없다() throws Exception {
    long id = readyWithAudio();
    call(delete("/api/v1/wiki/recordings/{id}", id), viewer).andExpect(status().isForbidden());
    call(delete("/api/v1/wiki/recordings/{id}", id), outsider).andExpect(status().isNotFound());
    assertThat(recordingRows(id)).isEqualTo(1);
    audioPaths(id).forEach(p -> assertThat(p).exists());
  }

  @Test
  void 감사_기록에_파일_이름과_내용이_없다() throws Exception {
    // 실제 경로로 올린다 — WAV 머리를 가진 소리, 이름은 회의 이름이 드러나는 것으로.
    byte[] sound = new byte[100];
    byte[] header = "RIFF....WAVEfmt ".getBytes(StandardCharsets.US_ASCII);
    System.arraycopy(header, 0, sound, 0, header.length);
    String started =
        call(
                json(
                    post("/api/v1/wiki/pages/{id}/recordings", pageId),
                    "{\"fileName\":\"비밀회의.mp3\",\"size\":" + sound.length + "}"),
                owner)
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    long id = om.readTree(started).get("id").asLong();
    call(
            put("/api/v1/wiki/recordings/{id}/chunks", id)
                .param("offset", "0")
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .content(sound),
            owner)
        .andExpect(status().isOk());
    call(post("/api/v1/wiki/recordings/{id}/complete", id), owner).andExpect(status().isOk());
    // 변환은 건너뛰고 전문까지 받은 것으로 둔다.
    callInTenant(
        1L,
        () -> {
          recordings.insertSegment(id, store("audio/mp4", ".m4a"), 1000);
          recordings.markReady(id, "fake", false);
          recordings.replaceTranscript(id, List.of(new Utterance(1, 0, 900, null, "기밀 안건")));
          return null;
        });

    call(post("/api/v1/wiki/recordings/{id}/playback-url", id), owner).andExpect(status().isOk());
    call(post("/api/v1/wiki/recordings/{id}/playback-url", id).param("download", "true"), owner)
        .andExpect(status().isOk());
    call(delete("/api/v1/wiki/recordings/{id}", id), owner).andExpect(status().isNoContent());

    var rows =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(AUDIT_LOG)
                    .where(AUDIT_LOG.USER_ID.eq(owner))
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(id)))
                    .fetch());
    assertThat(rows)
        .extracting(r -> r.getActionType())
        .containsExactlyInAnyOrder(
            RecordingUploadService.AUDIT_UPLOAD,
            RecordingPlaybackService.AUDIT_DOWNLOAD,
            RecordingService.AUDIT_DELETE);
    for (var r : rows) {
      String text =
          r.getDescription() + " " + (r.getMetadata() == null ? "" : r.getMetadata().data());
      assertThat(text).doesNotContain("비밀회의").doesNotContain("기밀");
    }
  }
}
