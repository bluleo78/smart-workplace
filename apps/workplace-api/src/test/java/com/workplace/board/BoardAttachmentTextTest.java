package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.department;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.join;
import static com.workplace.jooq.Tables.FILE_EXTRACTION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.board.service.BoardAttachmentExtractionBackfill;
import com.workplace.fileai.ExtractionProfile;
import com.workplace.fileai.dto.ViewImage;
import com.workplace.fileai.inbound.ExtractionBackfillSource;
import com.workplace.fileai.inbound.FileExtractionRequestedEvent;
import com.workplace.fileai.outbound.WorkerRenderClient;
import com.workplace.fileai.service.FileExtractionRowWriter;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.ExternalClientMockedTestBase;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jooq.Field;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.AbstractMockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 게시글 첨부의 추출 요청·백필·읽기(WP-3450) — 글 저장 때만 TEXT_ONLY 추출을 요청하고, /text·/view 는 내려받기와 같은 가드를 쓰는지 확인한다.
 * 클래스 트랜잭션 롤백이라 AFTER_COMMIT 워커 디스패치는 돌지 않는다.
 */
@Transactional
@RecordApplicationEvents
class BoardAttachmentTextTest extends ExternalClientMockedTestBase {

  private static final long TENANT = 1L;

  /** 매직바이트 판정만 통과하면 되는 PNG 앞부분. */
  private static final byte[] PNG = {
    (byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, 'I', 'H', 'D', 'R'
  };

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private BoardAttachmentExtractionBackfill backfill;
  @Autowired private FileExtractionRowWriter rowWriter;
  @Autowired private WorkerRenderClient worker;
  @Autowired private ApplicationEvents events;

  @Test
  void 글을_저장하면_새_첨부의_추출_행이_생긴다() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long file = staged(user, "a.txt");
    // 임시 업로드만으로는 추출하지 않는다 — 버려질 수 있는 파일에 비용을 쓰지 않는다.
    assertThat(rows(file)).isZero();

    write(user, boardId, List.of(file));

    assertThat(rows(file)).isEqualTo(1);
    assertThat(published())
        .singleElement()
        .satisfies(
            e -> {
              assertThat(e.fileId()).isEqualTo(file);
              assertThat(e.profile()).isEqualTo(ExtractionProfile.TEXT_ONLY);
            });
  }

  @Test
  void 이미_붙은_첨부는_다시_추출하지_않는다() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long old = staged(user, "old.txt");
    long postId = write(user, boardId, List.of(old));
    markDone(old, "옛 글자");
    long added = staged(user, "new.txt");
    events.clear();

    edit(user, postId, List.of(added, old), 0);

    assertThat(statusOf(old)).isEqualTo("DONE");
    assertThat(textOf(old)).isEqualTo("옛 글자");
    assertThat(rows(added)).isEqualTo(1);
    assertThat(published()).extracting(FileExtractionRequestedEvent::fileId).containsExactly(added);

    // 같은 목록으로 저장하거나 순서만 바꾸면 요청이 나가지 않는다.
    events.clear();
    edit(user, postId, List.of(added, old), 1);
    edit(user, postId, List.of(old, added), 1);
    assertThat(published()).isEmpty();
  }

  @Test
  void 백필은_추출_행이_없는_첨부만_돌려준다() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long missing = staged(user, "missing.txt");
    long extracted = staged(user, "extracted.txt");
    long removed = staged(user, "removed.txt");
    long postId = write(user, boardId, List.of(missing, extracted, removed));
    long deletedPostFile = staged(user, "deleted.txt");
    long deletedPost = write(user, boardId, List.of(deletedPostFile));
    edit(user, postId, List.of(missing, extracted), 0);
    deletePost(user, deletedPost);
    dropRows(missing, removed, deletedPostFile);

    assertThat(missingIds()).contains(missing).doesNotContain(extracted, removed, deletedPostFile);
  }

  @Test
  void 백필을_두_번_돌려도_다시_추출하지_않는다() throws Exception {
    long user = human(baseDsl);
    long file = staged(user, "a.txt");
    write(user, companyBoard(), List.of(file));
    dropRows(file);

    seedBackfill();
    assertThat(statusOf(file)).isEqualTo("PENDING");
    markDone(file, "글자");
    seedBackfill();

    assertThat(missingIds()).doesNotContain(file);
    assertThat(statusOf(file)).isEqualTo("DONE");
  }

  @Test
  void 글자를_구간으로_읽는다() throws Exception {
    long user = human(baseDsl);
    long file = staged(user, "a.txt");
    long postId = write(user, companyBoard(), List.of(file));
    markDone(file, "가나다라마바사");

    JsonNode slice = json(user, get(url(postId, file, "text") + "?offset=2&limit=3"), 200);

    assertThat(slice.get("status").asString()).isEqualTo("READY");
    assertThat(slice.get("text").asString()).isEqualTo("다라마");
    assertThat(slice.get("totalChars").asInt()).isEqualTo(7);
    assertThat(slice.get("nextOffset").asInt()).isEqualTo(5);
  }

  @Test
  void 추출_중이면_PENDING_그림이면_SKIPPED_IMAGE() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long text = staged(user, "a.txt");
    long image = uploaded(user, boardId, "a.png", "image/png", PNG);
    long postId = write(user, boardId, List.of(text, image));

    assertThat(json(user, get(url(postId, text, "text")), 200).get("status").asString())
        .isEqualTo("PENDING");
    JsonNode skipped = json(user, get(url(postId, image, "text")), 200);
    assertThat(skipped.get("status").asString()).isEqualTo("SKIPPED");
    assertThat(skipped.get("reasonCode").asString()).isEqualTo("IMAGE");
  }

  @Test
  void 첨부의_쪽_이미지를_돌려준다() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long file = uploaded(user, boardId, "a.pdf", "application/pdf", "%PDF-1.4".getBytes());
    long postId = write(user, boardId, List.of(file));
    when(worker.render(anyString(), eq("application/pdf"), eq(1), anyInt()))
        .thenReturn(new ViewImage(PNG, "image/png", 2));

    MockHttpServletResponse view = send(user, get(url(postId, file, "view") + "?page=1"));

    assertThat(view.getStatus()).isEqualTo(200);
    assertThat(view.getContentType()).isEqualTo("image/png");
    assertThat(view.getHeader("X-Page-Count")).isEqualTo("2");
    assertThat(view.getContentAsByteArray()).isEqualTo(PNG);
  }

  @Test
  void 읽을_수_없는_게시판은_글자와_쪽_이미지_모두_403() throws Exception {
    long member = human(baseDsl);
    long dept = department(baseDsl, "개발부", null);
    join(baseDsl, dept, member);
    long boardId = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, boardId, human(baseDsl));
    long file = staged(member, "a.txt");
    long postId = write(member, boardId, List.of(file));
    long outsider = human(baseDsl);

    assertRefused(outsider, postId, file, 403);
  }

  @Test
  void 다른_글의_첨부와_뺀_첨부와_지운_글은_모두_404() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long kept = staged(user, "kept.txt");
    long removed = staged(user, "removed.txt");
    long postId = write(user, boardId, List.of(kept, removed));
    long otherFile = staged(user, "other.txt");
    long otherPost = write(user, boardId, List.of(otherFile));

    assertRefused(user, postId, otherFile, 404);
    edit(user, postId, List.of(kept), 0);
    assertRefused(user, postId, removed, 404);
    deletePost(user, otherPost);
    assertRefused(user, otherPost, otherFile, 404);
  }

  /* ───────── 심기·확인 ───────── */

  /** 활성 관리자가 따로 있는 전사 게시판. */
  private long companyBoard() {
    long id = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  /** 실제 스테이징 API 로 올린 임시 텍스트 첨부. */
  private long staged(long userId, String name) throws Exception {
    return json(
            userId,
            body(post("/api/v1/staged-files/text"), Map.of("name", name, "content", "내용")),
            201)
        .get("fileId")
        .asLong();
  }

  /** 게시판 첨부 API 로 올린 파일 — 그림·PDF 처럼 형식이 중요한 경우에 쓴다. */
  private long uploaded(long userId, long boardId, String name, String mime, byte[] bytes)
      throws Exception {
    return json(
            userId,
            multipart("/api/v1/boards/" + boardId + "/attachments")
                .file(new MockMultipartFile("file", name, mime, bytes)),
            201)
        .get("fileId")
        .asLong();
  }

  private long write(long userId, long boardId, List<Long> files) throws Exception {
    return json(userId, body(post("/api/v1/boards/" + boardId + "/posts"), request(files)), 201)
        .get("id")
        .asLong();
  }

  private void edit(long userId, long postId, List<Long> files, long version) throws Exception {
    Map<String, Object> request = request(files);
    request.put("version", version);
    json(userId, body(put("/api/v1/board-posts/" + postId), request), 200);
  }

  private void deletePost(long userId, long postId) throws Exception {
    MockHttpServletResponse response = send(userId, delete("/api/v1/board-posts/" + postId));
    assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(204);
  }

  private static Map<String, Object> request(List<Long> files) {
    Map<String, Object> request = new LinkedHashMap<>();
    request.put("title", "글");
    request.put("body", "본문");
    request.put("attachmentFileIds", files);
    return request;
  }

  private static String url(long postId, long fileId, String tail) {
    return "/api/v1/board-posts/" + postId + "/attachments/" + fileId + "/" + tail;
  }

  /** /text 와 /view 가 같은 상태 코드로 거절하고 렌더 워커를 부르지 않는다. */
  private void assertRefused(long userId, long postId, long fileId, int status) throws Exception {
    for (String tail : List.of("text", "view")) {
      assertThat(send(userId, get(url(postId, fileId, tail))).getStatus())
          .as(tail)
          .isEqualTo(status);
    }
    verifyNoInteractions(worker);
  }

  private List<FileExtractionRequestedEvent> published() {
    return events.stream(FileExtractionRequestedEvent.class).toList();
  }

  private List<Long> missingIds() {
    return backfill.findMissing(100_000).stream()
        .map(ExtractionBackfillSource.Target::fileId)
        .toList();
  }

  /** 백필 스케줄러가 하는 시드 — 이 소스가 돌려준 대상에만 TEXT_ONLY 행을 만든다. */
  private void seedBackfill() {
    for (ExtractionBackfillSource.Target t : backfill.findMissing(100_000)) {
      rowWriter.write(t.fileId(), TENANT, t.mime(), ExtractionProfile.TEXT_ONLY);
    }
  }

  private int rows(long fileId) {
    return baseDsl.fetchCount(FILE_EXTRACTION, FILE_EXTRACTION.FILE_ID.eq(fileId));
  }

  private void dropRows(Long... fileIds) {
    baseDsl.deleteFrom(FILE_EXTRACTION).where(FILE_EXTRACTION.FILE_ID.in(fileIds)).execute();
  }

  private void markDone(long fileId, String text) {
    baseDsl
        .update(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.STATUS, "DONE")
        .set(FILE_EXTRACTION.EXTRACTED_TEXT, text)
        .set(FILE_EXTRACTION.CHAR_COUNT, text.codePointCount(0, text.length()))
        .where(FILE_EXTRACTION.FILE_ID.eq(fileId))
        .execute();
  }

  private String statusOf(long fileId) {
    return extraction(fileId, FILE_EXTRACTION.STATUS);
  }

  private String textOf(long fileId) {
    return extraction(fileId, FILE_EXTRACTION.EXTRACTED_TEXT);
  }

  /** 추출 행의 한 칸. */
  private <T> T extraction(long fileId, Field<T> column) {
    return baseDsl
        .select(column)
        .from(FILE_EXTRACTION)
        .where(FILE_EXTRACTION.FILE_ID.eq(fileId))
        .fetchOne(column);
  }

  /* ───────── 요청 ───────── */

  private AbstractMockHttpServletRequestBuilder<?> body(
      AbstractMockHttpServletRequestBuilder<?> request, Object body) throws Exception {
    return request
        .contentType(MediaType.APPLICATION_JSON)
        .content(objectMapper.writeValueAsString(body));
  }

  private MockHttpServletResponse send(
      long userId, AbstractMockHttpServletRequestBuilder<?> request) throws Exception {
    return mockMvc
        .perform(
            request.header(
                "Authorization",
                "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, TENANT)))
        .andReturn()
        .getResponse();
  }

  private JsonNode json(
      long userId, AbstractMockHttpServletRequestBuilder<?> request, int expectedStatus)
      throws Exception {
    MockHttpServletResponse response = send(userId, request);
    assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(expectedStatus);
    return objectMapper.readTree(response.getContentAsString(StandardCharsets.UTF_8));
  }
}
