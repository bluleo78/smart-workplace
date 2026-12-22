package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.department;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.join;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_ATTACHMENT;
import static com.workplace.jooq.Tables.BOARD_POST_IMAGE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.board.exception.BoardForbiddenException;
import com.workplace.board.service.BoardAttachmentService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.AbstractMockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 게시글 첨부·본문 그림의 연결·조회 권한·파일 해제(만료)(WP-3158)를 실제 보안 체인·DB·RLS·저장소로 확인한다. */
@Transactional
class BoardFileApiTest extends IntegrationTestBase {

  private static final long TENANT = 1L;

  /** 매직바이트 판정만 통과하면 되는 PNG 앞부분. */
  private static final byte[] PNG = {
    (byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, 'I', 'H', 'D', 'R'
  };

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private BoardAttachmentService attachmentService;

  /* ───────── 첨부 ───────── */

  @Test
  void attach_download_and_list_flag() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    // 게시판 전용 임시 업로드 → 글 저장까지 한 번에 확인한다.
    JsonNode uploaded =
        json(
            user,
            attachmentUpload(boardId, "회의록.txt", "내용입니다".getBytes(StandardCharsets.UTF_8)),
            201);
    long file = uploaded.get("fileId").asLong();
    assertThat(uploaded.get("name").asString()).isEqualTo("회의록.txt");
    assertThat(uploaded.get("mimeType").asString()).startsWith("text/");
    assertThat(uploaded.get("sizeBytes").asLong()).isPositive();
    assertThat(expiresAt(file)).isAfter(OffsetDateTime.now());

    long id = write(user, boardId, "글", "본문", List.of(file));

    JsonNode attachments = detail(user, id).get("attachments");
    assertThat(attachments).hasSize(1);
    assertThat(attachments.get(0).get("fileId").asLong()).isEqualTo(file);
    assertThat(attachments.get(0).get("name").asString()).isEqualTo("회의록.txt");
    assertThat(attachments.get(0).get("mimeType").asString()).startsWith("text/");
    assertThat(attachments.get(0).get("sizeBytes").asLong()).isPositive();
    assertThat(expiresAt(file)).isNull();
    write(user, boardId, "첨부 없는 글", "본문", null);
    JsonNode rows = json(user, get(posts(boardId)), 200).get("content");
    assertThat(rows.get(0).get("hasAttachment").asBoolean()).isFalse();
    assertThat(rows.get(1).get("hasAttachment").asBoolean()).isTrue();

    MockHttpServletResponse download = send(user, get(content(id, file)));

    assertThat(download.getStatus()).isEqualTo(200);
    assertThat(download.getContentAsString(StandardCharsets.UTF_8)).isEqualTo("내용입니다");
    assertThat(download.getHeader("Content-Disposition")).startsWith("attachment");
    assertThat(download.getHeader("Content-Security-Policy")).isEqualTo("sandbox");
  }

  @Test
  void attachment_upload_needs_read_and_is_capped_at_25mb() throws Exception {
    long member = human(baseDsl);
    long dept = department(baseDsl, "개발부", null);
    join(baseDsl, dept, member);
    long boardId = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, boardId, human(baseDsl));
    // 관리자만 쓰는 게시판이 돼도 자기 글을 고치며 파일을 더할 수 있게 읽기 권한이면 올린다.
    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(boardId)).execute();
    byte[] one = {1};

    json(member, attachmentUpload(boardId, "a.bin", one), 201);
    JsonNode over =
        json(member, attachmentUpload(boardId, "big.bin", new byte[25 * 1024 * 1024 + 1]), 400);
    assertThat(over.get("message").asString()).contains("25MB");
    json(member, multipart("/api/v1/boards/" + boardId + "/attachments"), 400);
    json(human(baseDsl), attachmentUpload(boardId, "a.bin", one), 403);
    json(member, attachmentUpload(999_999_999L, "a.bin", one), 404);
  }

  @Test
  void more_than_20_attachments_400() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    List<Long> files = new ArrayList<>();
    for (int i = 0; i < 21; i++) {
      files.add(staged(user, i + ".txt", "x"));
    }

    send(user, post(posts(boardId)), request("글", "본문", files), 400);
    // 중복은 접은 뒤에 센다.
    List<Long> twenty = new ArrayList<>(files.subList(0, 20));
    twenty.add(files.get(0));
    long id = write(user, boardId, "글", "본문", twenty);

    assertThat(attachmentIds(user, id)).containsExactlyElementsOf(files.subList(0, 20));
  }

  @Test
  void cannot_claim_others_or_already_bound_file() throws Exception {
    long user = human(baseDsl);
    long other = human(baseDsl);
    long boardId = companyBoard("공지");
    long others = staged(other, "남.txt", "x");
    long mine = staged(user, "내.txt", "x");
    write(user, boardId, "첫 글", "본문", List.of(mine));

    send(user, post(posts(boardId)), request("글", "본문", List.of(others)), 400);
    send(user, post(posts(boardId)), request("글", "본문", List.of(mine)), 400);
    send(user, post(posts(boardId)), request("글", "본문", List.of(999_999_999L)), 400);
    List<Long> withNull = new ArrayList<>();
    withNull.add(null);
    send(user, post(posts(boardId)), request("글", "본문", withNull), 400);

    assertThat(bound(others)).isFalse();
    assertThat(expiresAt(others)).isNotNull();
  }

  @Test
  void removing_attachment_expires_file() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long kept = staged(user, "남김.txt", "x");
    long removed = staged(user, "뺌.txt", "x");
    long id = write(user, boardId, "글", "본문", List.of(kept, removed));

    JsonNode saved = json(user, put(one(id)), edit("글", "본문", List.of(kept), 0), 200);

    // 첨부만 바뀌어도 수정이다.
    assertThat(saved.get("version").asLong()).isEqualTo(1);
    assertThat(saved.get("edited").asBoolean()).isTrue();
    assertThat(expired(removed)).isTrue();
    assertThat(bound(removed)).isFalse();
    assertThat(expiresAt(kept)).isNull();
    assertThat(send(user, get(content(id, removed))).getStatus()).isEqualTo(404);
  }

  @Test
  void update_keeps_listed_files_in_order() throws Exception {
    long author = human(baseDsl);
    long boardAdmin = human(baseDsl);
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, boardId, boardAdmin);
    long a = staged(author, "a.txt", "x");
    long b = staged(author, "b.txt", "x");
    long id = write(author, boardId, "글", "본문", List.of(a, b));
    long c = staged(boardAdmin, "c.txt", "x");

    // 관리자는 글쓴이의 파일을 남긴 채 자기 파일을 더하고 순서를 바꾼다.
    json(boardAdmin, put(one(id)), edit("글", "본문", List.of(c, b, a), 0), 200);

    assertThat(attachmentIds(author, id)).containsExactly(c, b, a);
    // 첨부 목록을 보내지 않으면 그대로 둔다.
    json(author, put(one(id)), edit("새 제목", "본문", null, 1), 200);
    assertThat(attachmentIds(author, id)).containsExactly(c, b, a);
    assertThat(expiresAt(a)).isNull();
    // 빈 목록은 모두 뺀다.
    json(author, put(one(id)), edit("새 제목", "본문", List.of(), 2), 200);
    assertThat(attachmentIds(author, id)).isEmpty();
  }

  @Test
  void unchanged_save_keeps_version_and_stale_version_binds_nothing() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long a = staged(user, "a.txt", "x");
    long id = write(user, boardId, "글", "본문", List.of(a));
    updatedAt(id, "2020-01-01T00:00:00Z");

    JsonNode same = json(user, put(one(id)), edit("글", "본문", List.of(a, a), 0), 200);

    assertThat(same.get("version").asLong()).isZero();
    assertThat(same.get("edited").asBoolean()).isFalse();
    assertThat(OffsetDateTime.parse(same.get("updatedAt").asString()))
        .isEqualTo(OffsetDateTime.parse("2020-01-01T00:00:00Z"));
    long shown = uploadImage(user, boardId);

    long b = staged(user, "b.txt", "x");
    send(user, put(one(id)), edit("글", "본문", List.of(b), 7), 409);
    send(user, put(one(id)), edit("글", "본문", List.of(a), 7), 409);
    send(user, put(one(id)), edit("글", ref(boardId, shown), null, 7), 409);
    assertThat(postOfImage(shown)).isNull();
    assertThat(expiresAt(shown)).isNotNull();
    assertThat(bound(b)).isFalse();
    assertThat(expiresAt(b)).isNotNull();
    assertThat(expiresAt(a)).isNull();
  }

  @Test
  void attachment_out_of_scope_403_unbound_404() throws Exception {
    long user = human(baseDsl);
    long dept = department(baseDsl, "개발부", null);
    join(baseDsl, dept, user);
    long boardId = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, boardId, human(baseDsl));
    long file = staged(user, "a.txt", "x");
    long id = write(user, boardId, "글", "본문", List.of(file));
    long otherPost = write(user, boardId, "다른 글", "본문", null);

    assertThat(send(user, get(content(otherPost, file))).getStatus()).isEqualTo(404);
    assertThat(send(user, get(content(id, staged(user, "b.txt", "x")))).getStatus()).isEqualTo(404);
    assertThat(send(user, get(content(999_999_999L, file))).getStatus()).isEqualTo(404);

    leave(dept, user);

    assertThat(send(user, get(content(id, file))).getStatus()).isEqualTo(403);
    // 내려받기 서비스도 스스로 권한을 본다 — 다른 호출자가 확인을 빠뜨려도 새지 않는다.
    assertThatThrownBy(() -> attachmentService.load(user, id, file))
        .isInstanceOf(BoardForbiddenException.class);
  }

  /* ───────── 본문 그림 ───────── */

  @Test
  void pending_image_visible_only_to_uploader() throws Exception {
    long user = human(baseDsl);
    long other = human(baseDsl);
    long dept = department(baseDsl, "개발부", null);
    join(baseDsl, dept, user);
    join(baseDsl, dept, other);
    long boardId = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, boardId, human(baseDsl));

    JsonNode uploaded = json(user, imageUpload(boardId, "a.png", PNG), 201);

    long file = uploaded.get("fileId").asLong();
    String url = uploaded.get("url").asString();
    assertThat(url).isEqualTo("/api/v1/boards/" + boardId + "/images/" + file);
    assertThat(uploaded.get("name").asString()).isEqualTo("a.png");
    assertThat(expiresAt(file)).isAfter(OffsetDateTime.now());
    MockHttpServletResponse mine = send(user, get(url));
    assertThat(mine.getStatus()).isEqualTo(200);
    assertThat(mine.getContentType()).isEqualTo("image/png");
    assertThat(mine.getContentAsByteArray()).isEqualTo(PNG);
    assertThat(mine.getHeader("Content-Disposition")).startsWith("inline");
    assertThat(mine.getHeader("Content-Security-Policy")).isEqualTo("sandbox");
    assertThat(send(other, get(url)).getStatus()).isEqualTo(403);

    assertThat(send(user, get(image(boardId, 999_999_999L))).getStatus()).isEqualTo(404);

    leave(dept, user);

    assertThat(send(user, get(url)).getStatus()).isEqualTo(403);
    // 볼 수 없는 게시판에서는 그 그림이 있는지도 알 수 없다.
    assertThat(send(user, get(image(boardId, 999_999_999L))).getStatus()).isEqualTo(403);
  }

  @Test
  void saved_image_visible_to_readers_and_permanent() throws Exception {
    long user = human(baseDsl);
    long reader = human(baseDsl);
    long boardId = companyBoard("공지");
    long file = uploadImage(user, boardId);

    write(user, boardId, "글", ref(boardId, file), null);

    assertThat(expiresAt(file)).isNull();
    assertThat(send(reader, get(image(boardId, file))).getStatus()).isEqualTo(200);
  }

  @Test
  void image_of_other_board_not_bound() throws Exception {
    long user = human(baseDsl);
    long other = human(baseDsl);
    long boardId = companyBoard("공지");
    long another = companyBoard("자유");
    long elsewhere = uploadImage(user, another);
    long others = uploadImage(other, boardId);

    // 다른 게시판의 그림은 그 게시판 주소로 적어도, 이 게시판 주소로 적어도 묶이지 않는다. 남의 미연결 그림도 같다.
    write(
        user,
        boardId,
        "글",
        ref(another, elsewhere) + ref(boardId, elsewhere) + ref(boardId, others),
        null);

    for (long file : new long[] {elsewhere, others}) {
      assertThat(postOfImage(file)).isNull();
      assertThat(expiresAt(file)).isNotNull();
    }
    assertThat(send(user, get(image(boardId, elsewhere))).getStatus()).isEqualTo(404);
  }

  @Test
  void image_removed_from_body_gets_grace_then_rebinds_when_restored() throws Exception {
    long user = human(baseDsl);
    long reader = human(baseDsl);
    long boardId = companyBoard("공지");
    long file = uploadImage(user, boardId);
    long id = write(user, boardId, "글", ref(boardId, file), null);

    json(user, put(one(id)), edit("글", "그림 없음", null, 0), 200);

    OffsetDateTime grace = expiresAt(file);
    assertThat(grace).isAfter(OffsetDateTime.now().plusHours(167));
    assertThat(grace).isBefore(OffsetDateTime.now().plusHours(169));
    assertThat(postOfImage(file)).isEqualTo(id);
    assertThat(send(reader, get(image(boardId, file))).getStatus()).isEqualTo(200);
    // 다음 저장이 유예를 늘리지 않는다.
    json(user, put(one(id)), edit("글", "여전히 없음", null, 1), 200);
    assertThat(expiresAt(file)).isEqualTo(grace);

    json(user, put(one(id)), edit("글", ref(boardId, file), null, 2), 200);

    assertThat(expiresAt(file)).isNull();
  }

  @Test
  void non_image_or_over_10mb_rejected() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    byte[] big = new byte[10 * 1024 * 1024 + 1];
    System.arraycopy(PNG, 0, big, 0, PNG.length);

    json(user, imageUpload(boardId, "x.png", "<html></html>".getBytes()), 400);
    json(user, imageUpload(boardId, "big.png", big), 400);
    json(user, imageUpload(boardId, "empty.png", new byte[0]), 400);
  }

  @Test
  void pending_image_cap_per_user_and_board_409() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    for (int i = 0; i < 50; i++) {
      uploadImage(user, boardId);
    }

    json(user, imageUpload(boardId, "51.png", PNG), 409);
    uploadImage(user, companyBoard("자유"));
  }

  @Test
  void image_upload_requires_write() throws Exception {
    long member = human(baseDsl);
    long boardAdmin = human(baseDsl);
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, boardId, boardAdmin);
    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(boardId)).execute();

    json(member, imageUpload(boardId, "a.png", PNG), 403);
    json(boardAdmin, imageUpload(boardId, "a.png", PNG), 201);
    json(member, imageUpload(999_999_999L, "a.png", PNG), 404);
  }

  /* ───────── 다른 글에 다시 쓴 그림 ───────── */

  @Test
  void copied_image_survives_deleting_original_post() throws Exception {
    long user = human(baseDsl);
    long reader = human(baseDsl);
    long boardId = companyBoard("공지");
    long file = uploadImage(user, boardId);
    long original = write(user, boardId, "지난 공지", ref(boardId, file), null);
    long copy = write(user, boardId, "새 공지", ref(boardId, file), null);

    assertThat(send(user, delete(one(original))).getStatus()).isEqualTo(204);

    assertThat(postOfImage(file)).isEqualTo(copy);
    assertThat(expiresAt(file)).isNull();
    assertThat(send(reader, get(image(boardId, file))).getStatus()).isEqualTo(200);
    // 마지막으로 쓰던 글까지 지우면 그때 만료한다.
    assertThat(send(user, delete(one(copy))).getStatus()).isEqualTo(204);
    assertThat(expired(file)).isTrue();
  }

  @Test
  void image_cut_from_one_post_and_pasted_into_another_is_taken_over() throws Exception {
    long user = human(baseDsl);
    long other = human(baseDsl);
    long boardId = companyBoard("공지");
    long file = uploadImage(user, boardId);
    long from = write(user, boardId, "원본", ref(boardId, file), null);
    json(user, put(one(from)), edit("원본", "잘라 냄", null, 0), 200);
    assertThat(expiresAt(file)).isNotNull();

    // 올린 사람이 아니어도 같은 게시판의 유예 중인 그림은 넘겨받는다.
    long to = write(other, boardId, "붙여 넣은 글", ref(boardId, file), null);

    assertThat(postOfImage(file)).isEqualTo(to);
    assertThat(expiresAt(file)).isNull();
  }

  @Test
  void image_dropped_by_owner_moves_to_oldest_post_still_using_it() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long file = uploadImage(user, boardId);
    long owner = write(user, boardId, "가", ref(boardId, file), null);
    long older = write(user, boardId, "나", ref(boardId, file), null);
    long newer = write(user, boardId, "다", ref(boardId, file), null);
    createdAt(older, "2021-01-01T00:00:00Z");
    createdAt(newer, "2022-01-01T00:00:00Z");

    json(user, put(one(owner)), edit("가", "뺐다", null, 0), 200);

    assertThat(postOfImage(file)).isEqualTo(older);
    assertThat(expiresAt(file)).isNull();
    assertThat(send(user, delete(one(older))).getStatus()).isEqualTo(204);
    assertThat(postOfImage(file)).isEqualTo(newer);
    assertThat(expiresAt(file)).isNull();
  }

  @Test
  void longer_id_or_other_board_does_not_keep_image() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long another = companyBoard("자유");
    long file = uploadImage(user, boardId);
    long id = write(user, boardId, "글", ref(boardId, file), null);
    // id 가 앞부분만 같은 주소, 다른 게시판 글이 적은 주소는 쓰는 것으로 치지 않는다.
    write(user, boardId, "비슷한 주소", "![x](" + image(boardId, file) + "0)", null);
    write(user, another, "다른 게시판", ref(boardId, file) + ref(another, file), null);

    assertThat(send(user, delete(one(id))).getStatus()).isEqualTo(204);

    assertThat(expired(file)).isTrue();
  }

  @Test
  void other_board_post_does_not_take_over_image_in_grace() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long another = companyBoard("자유");
    long file = uploadImage(user, boardId);
    long id = write(user, boardId, "글", ref(boardId, file), null);
    json(user, put(one(id)), edit("글", "뺐다", null, 0), 200);
    OffsetDateTime grace = expiresAt(file);

    write(user, another, "다른 게시판", ref(boardId, file) + ref(another, file), null);

    assertThat(postOfImage(file)).isEqualTo(id);
    assertThat(expiresAt(file)).isEqualTo(grace);
  }

  /** 본문에 아무 id 나 적어도 이 게시판 그림이 아닌 파일은 잠그지 않는다 — 남이 그 파일 행을 쥐고 있어도 저장이 기다리지 않는다. */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void saving_body_does_not_lock_unrelated_files() throws Exception {
    long[] seeded = seedCommitted("잠금 범위");
    long user = seeded[0];
    long boardId = seeded[1];
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
      long unrelated = staged(user, "a.txt", "x");
      try (Connection other = RowLockWaits.ownerConnection()) {
        other.setAutoCommit(false);
        lockRow(other, "select id from file where id = ? for update", unrelated);
        Future<Long> saving =
            pool.submit(() -> write(user, boardId, "글", ref(boardId, unrelated), null));
        try {
          saving.get(20, TimeUnit.SECONDS);
        } finally {
          other.rollback();
        }
      }
    } finally {
      pool.shutdownNow();
      removeCommitted(user, boardId);
    }
  }

  /** 원본 글 삭제와 그 그림을 복사한 새 글 저장이 겹쳐도 — 삭제는 게시판 행에서 줄을 서 새 글을 보고 그림을 넘긴다. */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void deleting_original_waits_for_a_concurrent_post_and_keeps_its_image() throws Exception {
    long[] seeded = seedCommitted("그림 경합");
    long user = seeded[0];
    long boardId = seeded[1];
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
      long file = uploadImage(user, boardId);
      long original = write(user, boardId, "원본", ref(boardId, file), null);
      try (Connection other = RowLockWaits.ownerConnection()) {
        other.setAutoCommit(false);
        lockRow(other, "select id from board where id = ? for no key update", boardId);
        Future<Integer> deleting = pool.submit(() -> send(user, delete(one(original))).getStatus());
        RowLockWaits.awaitLockWaiter(deleting);
        long copy;
        try (PreparedStatement ps =
            other.prepareStatement(
                "insert into board_post (tenant_id, board_id, post_no, title, body, author_id)"
                    + " values (?, ?, 1000, '사본', ?, ?) returning id")) {
          ps.setLong(1, TENANT);
          ps.setLong(2, boardId);
          ps.setString(3, ref(boardId, file));
          ps.setLong(4, user);
          try (var rs = ps.executeQuery()) {
            rs.next();
            copy = rs.getLong(1);
          }
        }
        other.commit();

        assertThat(deleting.get(30, TimeUnit.SECONDS)).isEqualTo(204);
        long expected = copy;
        runInCommitted(
            () -> {
              assertThat(postOfImage(file)).isEqualTo(expected);
              assertThat(expiresAt(file)).isNull();
            });
      }
    } finally {
      pool.shutdownNow();
      removeCommitted(user, boardId);
    }
  }

  private long[] seedCommitted(String name) {
    return callInTenant(
        TENANT,
        () -> {
          long user = human(baseDsl);
          long id = board(baseDsl, name, "COMPANY", null);
          admin(baseDsl, id, user);
          return new long[] {user, id};
        });
  }

  private void runInCommitted(Runnable checks) {
    callInTenant(
        TENANT,
        () -> {
          checks.run();
          return true;
        });
  }

  private void removeCommitted(long user, long boardId) {
    cleanupInTenant(
        TENANT,
        () -> {
          baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(user)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.eq(user)).execute();
        });
  }

  private static void lockRow(Connection connection, String sql, long id) throws Exception {
    try (PreparedStatement ps = connection.prepareStatement(sql)) {
      ps.setLong(1, id);
      ps.executeQuery().close();
    }
  }

  private void createdAt(long postId, String at) {
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.CREATED_AT, OffsetDateTime.parse(at))
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  /* ───────── 삭제 ───────── */

  @Test
  void delete_post_expires_attachments_and_images() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long attached = staged(user, "a.txt", "x");
    long shown = uploadImage(user, boardId);
    long id = write(user, boardId, "글", ref(boardId, shown), List.of(attached));
    long survivor = staged(user, "b.txt", "x");
    write(user, boardId, "남는 글", "본문", List.of(survivor));

    assertThat(send(user, delete(one(id))).getStatus()).isEqualTo(204);

    assertThat(expired(attached)).isTrue();
    assertThat(expired(shown)).isTrue();
    assertThat(expiresAt(survivor)).isNull();
  }

  @Test
  void delete_board_expires_all_files_including_pending() throws Exception {
    long user = human(baseDsl);
    long boardId = board(baseDsl, "지울 게시판", "COMPANY", null);
    admin(baseDsl, boardId, user);
    long attached = staged(user, "a.txt", "x");
    long shown = uploadImage(user, boardId);
    long pending = uploadImage(user, boardId);
    write(user, boardId, "글", ref(boardId, shown), List.of(attached));
    long elsewhere = uploadImage(user, companyBoard("자유"));
    OffsetDateTime elsewhereExpiry = expiresAt(elsewhere);

    send(user, delete("/api/v1/boards/" + boardId), Map.of("confirmName", "지울 게시판"), 204);

    for (long file : new long[] {attached, shown, pending}) {
      assertThat(expired(file)).isTrue();
    }
    assertThat(expiresAt(elsewhere)).isEqualTo(elsewhereExpiry);
  }

  /** 권한 확인과 저장 사이에 글이 지워지면 충돌(409)이 아니라 없음(404)이다. */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void post_deleted_while_saving_returns_404() throws Exception {
    long[] seeded =
        callInTenant(
            TENANT,
            () -> {
              long user = human(baseDsl);
              long id = board(baseDsl, "경합", "COMPANY", null);
              admin(baseDsl, id, user);
              return new long[] {user, id};
            });
    long user = seeded[0];
    long boardId = seeded[1];
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
      long postId = write(user, boardId, "글", "본문", null);
      try (Connection other = RowLockWaits.ownerConnection()) {
        other.setAutoCommit(false);
        try (PreparedStatement ps = other.prepareStatement("delete from board_post where id = ?")) {
          ps.setLong(1, postId);
          ps.executeUpdate();
        }
        Future<Integer> saving =
            pool.submit(
                () ->
                    send(
                            user,
                            put(one(postId))
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                    objectMapper.writeValueAsString(edit("늦은 수정", "본문", null, 0))))
                        .getStatus());
        RowLockWaits.awaitLockWaiter(saving);
        other.commit();

        assertThat(saving.get(30, TimeUnit.SECONDS)).isEqualTo(404);
      }
    } finally {
      pool.shutdownNow();
      cleanupInTenant(
          TENANT,
          () -> {
            baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.eq(user)).execute();
          });
    }
  }

  /** 권한 확인과 그림 저장 사이에 게시판이 지워지면 외래 키 위반(500)이 아니라 없음(404)이다. */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void board_deleted_while_uploading_image_returns_404() throws Exception {
    long[] seeded = seedCommitted("그림 올리기 경합");
    long user = seeded[0];
    long boardId = seeded[1];
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try (Connection other = RowLockWaits.ownerConnection()) {
      other.setAutoCommit(false);
      try (PreparedStatement ps = other.prepareStatement("delete from board where id = ?")) {
        ps.setLong(1, boardId);
        ps.executeUpdate();
      }
      Future<Integer> uploading =
          pool.submit(() -> send(user, imageUpload(boardId, "a.png", PNG)).getStatus());
      RowLockWaits.awaitLockWaiter(uploading);
      other.commit();

      assertThat(uploading.get(30, TimeUnit.SECONDS)).isEqualTo(404);
    } finally {
      pool.shutdownNow();
      removeCommitted(user, boardId);
    }
  }

  /** 관리 권한이 없는 설정 저장·삭제는 게시판 행을 기다리지도 잠그지도 않고 403 이다. */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void forbidden_settings_save_and_delete_do_not_wait_for_the_board_row() throws Exception {
    long[] seeded = seedCommitted("잠금 순서");
    long boardId = seeded[1];
    long outsider = callInTenant(TENANT, () -> human(baseDsl));
    Map<String, Object> settings =
        Map.of(
            "name",
            "바꿈",
            "scope",
            "COMPANY",
            "writePolicy",
            "ALL",
            "commentsEnabled",
            true,
            "version",
            0);
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try (Connection other = RowLockWaits.ownerConnection()) {
      other.setAutoCommit(false);
      lockRow(other, "select id from board where id = ? for update", boardId);
      String url = "/api/v1/boards/" + boardId;
      Future<?> refused =
          pool.submit(
              () -> {
                send(outsider, put(url), settings, 403);
                send(outsider, delete(url), Map.of("confirmName", "잠금 순서"), 403);
                return null;
              });

      refused.get(10, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
      removeCommitted(seeded[0], boardId);
      cleanupInTenant(TENANT, () -> baseDsl.deleteFrom(USER).where(USER.ID.eq(outsider)).execute());
    }
  }

  /* ───────── 심기 ───────── */

  /** 활성 관리자가 따로 있는 전사 게시판. */
  private long companyBoard(String name) {
    long id = board(baseDsl, name, "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  private void leave(long groupId, long userId) {
    baseDsl
        .deleteFrom(USER_GROUP_MEMBER)
        .where(USER_GROUP_MEMBER.GROUP_ID.eq(groupId))
        .and(USER_GROUP_MEMBER.TARGET_ID.eq(userId))
        .execute();
  }

  /** 실제 스테이징 API 로 올린 임시 첨부. */
  private long staged(long userId, String name, String text) throws Exception {
    return json(
            userId, post("/api/v1/staged-files/text"), Map.of("name", name, "content", text), 201)
        .get("fileId")
        .asLong();
  }

  private long uploadImage(long userId, long boardId) throws Exception {
    return json(userId, imageUpload(boardId, "a.png", PNG), 201).get("fileId").asLong();
  }

  /* ───────── 확인 ───────── */

  private OffsetDateTime expiresAt(long fileId) {
    return baseDsl
        .select(FILE.EXPIRES_AT)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchSingle()
        .value1();
  }

  /** 정리 스윕이 지금 지울 수 있는 상태인가. */
  private boolean expired(long fileId) {
    OffsetDateTime at = expiresAt(fileId);
    return at != null && !at.isAfter(OffsetDateTime.now());
  }

  private boolean bound(long fileId) {
    return baseDsl.fetchExists(BOARD_POST_ATTACHMENT, BOARD_POST_ATTACHMENT.FILE_ID.eq(fileId));
  }

  private Long postOfImage(long fileId) {
    return baseDsl
        .select(BOARD_POST_IMAGE.POST_ID)
        .from(BOARD_POST_IMAGE)
        .where(BOARD_POST_IMAGE.FILE_ID.eq(fileId))
        .fetchSingle()
        .value1();
  }

  private void updatedAt(long postId, String at) {
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.UPDATED_AT, OffsetDateTime.parse(at))
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  private List<Long> attachmentIds(long userId, long postId) throws Exception {
    List<Long> ids = new ArrayList<>();
    detail(userId, postId).get("attachments").forEach(a -> ids.add(a.get("fileId").asLong()));
    return ids;
  }

  /* ───────── 요청 ───────── */

  private static String posts(long boardId) {
    return "/api/v1/boards/" + boardId + "/posts";
  }

  private static String one(long postId) {
    return "/api/v1/board-posts/" + postId;
  }

  private static String content(long postId, long fileId) {
    return one(postId) + "/attachments/" + fileId + "/content";
  }

  private static String image(long boardId, long fileId) {
    return "/api/v1/boards/" + boardId + "/images/" + fileId;
  }

  private static String ref(long boardId, long fileId) {
    return "![그림](" + image(boardId, fileId) + ")\n";
  }

  private static AbstractMockHttpServletRequestBuilder<?> attachmentUpload(
      long boardId, String name, byte[] bytes) {
    return multipart("/api/v1/boards/" + boardId + "/attachments")
        .file(new MockMultipartFile("file", name, null, bytes));
  }

  private static AbstractMockHttpServletRequestBuilder<?> imageUpload(
      long boardId, String name, byte[] bytes) {
    return multipart("/api/v1/boards/" + boardId + "/images")
        .file(new MockMultipartFile("file", name, "image/png", bytes));
  }

  private static Map<String, Object> request(String title, String text, List<Long> files) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("title", title);
    body.put("body", text);
    if (files != null) {
      body.put("attachmentFileIds", files);
    }
    return body;
  }

  private static Map<String, Object> edit(
      String title, String text, List<Long> files, long version) {
    Map<String, Object> body = request(title, text, files);
    body.put("version", version);
    return body;
  }

  private long write(long userId, long boardId, String title, String text, List<Long> files)
      throws Exception {
    return json(userId, post(posts(boardId)), request(title, text, files), 201).get("id").asLong();
  }

  private JsonNode detail(long userId, long postId) throws Exception {
    return json(userId, get(one(postId)), 200);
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

  private void send(
      long userId,
      AbstractMockHttpServletRequestBuilder<?> request,
      Object body,
      int expectedStatus)
      throws Exception {
    var response =
        send(
            userId,
            request
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)));
    assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(expectedStatus);
  }

  private JsonNode json(
      long userId, AbstractMockHttpServletRequestBuilder<?> request, int expectedStatus)
      throws Exception {
    var response = send(userId, request);
    assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(expectedStatus);
    return objectMapper.readTree(response.getContentAsString(StandardCharsets.UTF_8));
  }

  private JsonNode json(
      long userId,
      AbstractMockHttpServletRequestBuilder<?> request,
      Object body,
      int expectedStatus)
      throws Exception {
    return json(
        userId,
        request
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(body)),
        expectedStatus);
  }
}
