package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SEGMENT;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.head;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.service.RecordingFileStorage;
import com.workplace.wiki.recording.service.RecordingPlaybackService;
import com.workplace.wiki.recording.service.RecordingPlaybackTokens;
import com.workplace.wiki.recording.service.RecordingPlaybackTokens.Claims;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareAccess;
import com.workplace.wiki.service.WikiSpaceService;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.ObjectMapper;

/**
 * 녹음 재생·내려받기(WP-3232 Task 2) HTTP 전 구간 — 봉인 주소 발급 → 공개 경로의 Range·HEAD·내려받기와 매 요청 재확인(권한·테넌트·소리
 * 지움·공간 이동).
 *
 * <p>공개 요청에는 테넌트 컨텍스트가 없다는 실제 조건을 보려고 {@code @Transactional} 을 달지 않는다. 시드는 커밋하고 {@link #cleanup} 에서
 * 지운다.
 */
class RecordingPlaybackTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwt;
  @Autowired ObjectMapper objectMapper;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired RecordingPolicyRepository policies;
  @Autowired WikiRecordingRepository recordings;
  @Autowired RecordingFileStorage files;
  @Autowired RecordingPlaybackTokens tokens;

  /** 소리 본문 대역 — 바이트마다 값이 달라 범위 응답이 정확한 구간인지 비교할 수 있다. */
  private static final byte[] AUDIO = new byte[1024];

  static {
    for (int i = 0; i < AUDIO.length; i++) AUDIO[i] = (byte) (i % 251);
  }

  private final List<Long> userIds = new ArrayList<>();
  private final List<Long> spaceIds = new ArrayList<>();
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
          spaceId = spaceService.createTeamSpace(owner, "재생-" + UUID.randomUUID()).id();
          spaceIds.add(spaceId);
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
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.in(spaceIds)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
    spaceIds.clear();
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

  /** 소리가 있는 준비된 녹음 — 1KB 를 저장소에 넣고 첫 조각으로 묶는다. */
  private long readyWithAudio(String fileName) {
    return callInTenant(
        1L,
        () -> {
          long id = recordings.insertUploading(pageId, owner, "a.wav", AUDIO.length);
          recordings.markReady(id, "fake", false);
          recordings.insertSegment(id, storeAudio(fileName), 1000);
          return id;
        });
  }

  private long storeAudio(String fileName) {
    try {
      Path source = Files.createTempFile("playback-src-", ".m4a");
      Files.write(source, AUDIO);
      return files.store(owner, fileName, "audio/mp4", source);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  private long audioFileId(long recordingId) {
    return callInTenant(1L, () -> recordings.findAudioFileId(recordingId).orElseThrow());
  }

  /** 발급 API → 응답의 상대 경로. */
  private String issue(long caller, long recordingId, boolean download) throws Exception {
    String body =
        call(
                post("/api/v1/wiki/recordings/{id}/playback-url", recordingId)
                    .param("download", String.valueOf(download)),
                caller)
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.expiresAt").isNotEmpty())
            .andReturn()
            .getResponse()
            .getContentAsString();
    String url = objectMapper.readTree(body).get("url").asString();
    assertThat(url).startsWith(RecordingPlaybackService.PUBLIC_PATH);
    return url;
  }

  private String sealed(long tenantId, long recordingId, long fileId, Instant exp) {
    return RecordingPlaybackService.PUBLIC_PATH
        + tokens.seal(new Claims(tenantId, viewer, recordingId, fileId, false, exp));
  }

  private int downloadAudits(long recordingId) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq(RecordingPlaybackService.AUDIT_DOWNLOAD)
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(recordingId)))));
  }

  @Test
  void 재생은_범위_요청에_206() throws Exception {
    long id = readyWithAudio("회의.m4a");
    String url = issue(viewer, id, false);
    byte[] body =
        mvc.perform(get(url).header("Range", "bytes=0-99"))
            .andExpect(status().isPartialContent())
            .andExpect(header().string("Content-Range", "bytes 0-99/" + AUDIO.length))
            .andExpect(header().string("Content-Type", startsWith("audio/mp4")))
            .andExpect(header().string("X-Content-Type-Options", "nosniff"))
            .andExpect(header().string("Content-Security-Policy", "sandbox"))
            .andExpect(header().string("Cache-Control", containsString("no-store")))
            .andExpect(header().string("Cache-Control", containsString("private")))
            .andReturn()
            .getResponse()
            .getContentAsByteArray();
    assertThat(body).isEqualTo(Arrays.copyOfRange(AUDIO, 0, 100));

    byte[] full =
        mvc.perform(get(url))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsByteArray();
    assertThat(full).isEqualTo(AUDIO);
  }

  @Test
  void HEAD_도_200() throws Exception {
    long id = readyWithAudio("회의.m4a");
    String url = issue(viewer, id, false);
    MockHttpServletResponse res =
        mvc.perform(head(url))
            .andExpect(status().isOk())
            .andExpect(header().longValue("Content-Length", AUDIO.length))
            .andReturn()
            .getResponse();
    assertThat(res.getContentAsByteArray()).isEmpty();
  }

  @Test
  void 내려받기_주소는_attachment() throws Exception {
    long id = readyWithAudio("회의.m4a");
    mvc.perform(get(issue(viewer, id, true)))
        .andExpect(status().isOk())
        .andExpect(header().string("Content-Disposition", startsWith("attachment")));
    mvc.perform(get(issue(viewer, id, false)))
        .andExpect(status().isOk())
        .andExpect(header().string("Content-Disposition", startsWith("inline")));
  }

  @Test
  void 내려받기_이름은_RFC5987_로_싣는다() throws Exception {
    long id = readyWithAudio("회의 \"1차\".m4a");
    String disposition =
        mvc.perform(get(issue(viewer, id, true)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getHeader("Content-Disposition");
    assertThat(disposition)
        .startsWith("attachment")
        .contains("filename*=UTF-8''%ED%9A%8C%EC%9D%98%20%221%EC%B0%A8%22.m4a")
        .doesNotContain("\r")
        .doesNotContain("\n");
    // 따옴표는 이름 안에 생으로 들어가지 않는다 — filename="…" 의 앞뒤 따옴표 말고는 모두 인코딩되거나 이스케이프된다.
    String quoted = disposition.replaceAll("\\\\\"", "");
    long quotes = quoted.chars().filter(ch -> ch == '"').count();
    assertThat(quotes).as(disposition).isLessThanOrEqualTo(2);
  }

  @Test
  void 권한을_잃으면_재생_주소가_바로_404() throws Exception {
    long id = readyWithAudio("회의.m4a");
    String url = issue(viewer, id, false);
    mvc.perform(get(url)).andExpect(status().isOk());
    callInTenant(
        1L,
        () -> {
          spaceService.removeMember(owner, spaceId, viewer);
          return null;
        });
    mvc.perform(get(url)).andExpect(status().isNotFound());
  }

  @Test
  void 다른_테넌트_토큰은_404() throws Exception {
    long id = readyWithAudio("회의.m4a");
    long fileId = audioFileId(id);
    // 테넌트 행은 앱 계정이 지울 수 없어 남긴다(다른 테넌트 테스트와 같음 — 데이터 없는 빈 테넌트).
    long tenantB = TestFixtures.createTenant(baseDsl, "ACTIVE");
    Instant later = Instant.now().plusSeconds(600);
    // 같은 녹음 id·file id 라도 테넌트 B 로 봉인하면 B 의 RLS 아래에서는 녹음이 보이지 않는다.
    mvc.perform(get(sealed(tenantB, id, fileId, later))).andExpect(status().isNotFound());
    // 형식 확인 — 테넌트 1 로 봉인한 같은 값은 열린다.
    mvc.perform(get(sealed(1L, id, fileId, later))).andExpect(status().isOk());

    String url = issue(viewer, id, false);
    String token = url.substring(RecordingPlaybackService.PUBLIC_PATH.length());
    byte[] raw = Base64.getUrlDecoder().decode(token);
    raw[raw.length - 1] ^= 0x01;
    String flipped = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
    mvc.perform(get(RecordingPlaybackService.PUBLIC_PATH + flipped))
        .andExpect(status().isNotFound());

    mvc.perform(get(sealed(1L, id, fileId, Instant.now().minusSeconds(5))))
        .andExpect(status().isNotFound());
    mvc.perform(get(RecordingPlaybackService.PUBLIC_PATH + "not-a-token"))
        .andExpect(status().isNotFound());
  }

  @Test
  void 소리가_지워지면_404() throws Exception {
    long id = readyWithAudio("회의.m4a");
    String url = issue(viewer, id, false);
    callInTenant(
        1L,
        () -> {
          baseDsl
              .update(WIKI_RECORDING)
              .set(WIKI_RECORDING.AUDIO_DELETED_AT, DSL.currentOffsetDateTime())
              .where(WIKI_RECORDING.ID.eq(id))
              .execute();
          baseDsl
              .update(WIKI_RECORDING_SEGMENT)
              .setNull(WIKI_RECORDING_SEGMENT.FILE_ID)
              .where(WIKI_RECORDING_SEGMENT.RECORDING_ID.eq(id))
              .execute();
          return null;
        });
    mvc.perform(get(url)).andExpect(status().isNotFound());
    call(post("/api/v1/wiki/recordings/{id}/playback-url", id), viewer)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_AUDIO_DELETED"));
  }

  @Test
  void 변환이_끝나기_전엔_발급하지_않는다() throws Exception {
    long id =
        callInTenant(
            1L,
            () -> {
              long rid = recordings.insertUploading(pageId, owner, "a.wav", 3);
              recordings.markConverting(rid, storeAudio("a.wav"));
              return rid;
            });
    assertThat(callInTenant(1L, () -> recordings.find(id).orElseThrow().status()))
        .isEqualTo(RecordingStatus.CONVERTING);
    call(post("/api/v1/wiki/recordings/{id}/playback-url", id), viewer)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_NOT_READY"));
  }

  @Test
  void 공간을_옮기면_새_공간_권한을_따른다() throws Exception {
    long id = readyWithAudio("회의.m4a");
    String url = issue(viewer, id, false);
    long other =
        callInTenant(
            1L,
            () -> {
              long sid = spaceService.createTeamSpace(owner, "옮길곳-" + UUID.randomUUID()).id();
              spaceIds.add(sid);
              pageService.move(owner, pageId, new MovePageRequest(null, 0, sid));
              return sid;
            });
    mvc.perform(get(url)).andExpect(status().isNotFound());
    callInTenant(
        1L,
        () -> {
          spaceService.addMember(owner, other, viewer, "VIEWER");
          return null;
        });
    mvc.perform(get(url).header("Range", "bytes=0-9")).andExpect(status().isPartialContent());
  }

  @Test
  void 재생_발급은_감사하지_않고_내려받기만_한다() throws Exception {
    long id = readyWithAudio("회의.m4a");
    issue(viewer, id, false);
    assertThat(downloadAudits(id)).isZero();
    issue(viewer, id, true);
    assertThat(downloadAudits(id)).isEqualTo(1);
    // 감사에는 파일 이름을 남기지 않는다.
    String described =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(AUDIT_LOG.DESCRIPTION, AUDIT_LOG.METADATA)
                    .from(AUDIT_LOG)
                    .where(AUDIT_LOG.ACTION_TYPE.eq(RecordingPlaybackService.AUDIT_DOWNLOAD))
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(id)))
                    .fetchSingle(r -> r.value1() + " " + r.value2()));
    assertThat(described).doesNotContain("회의");
  }

  @Test
  void 공유_토큰으로는_발급하지_않는다() throws Exception {
    long id = readyWithAudio("회의.m4a");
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
    call(
            post("/api/v1/wiki/recordings/{id}/playback-url", id)
                .header(WikiShareAccess.HEADER, token),
            outsider)
        .andExpect(status().isNotFound());
  }

  @Test
  void 발급은_로그인이_필요하다() throws Exception {
    long id = readyWithAudio("회의.m4a");
    mvc.perform(post("/api/v1/wiki/recordings/{id}/playback-url", id))
        .andExpect(status().isUnauthorized());
  }

  @Test
  void 압축하지_않는다() throws Exception {
    long id = readyWithAudio("회의.m4a");
    String encoding =
        mvc.perform(get(issue(viewer, id, false)).header("Accept-Encoding", "gzip"))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getHeader("Content-Encoding");
    // 파일 응답 압축 막기 필터는 압축 대신 identity(압축 없음)를 답해 둔다 — gzip 이 아니어야 한다.
    assertThat(encoding).isIn(null, "identity");
  }
}
