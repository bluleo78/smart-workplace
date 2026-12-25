package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.FILE_EXTRACTION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import org.jooq.ExecuteContext;
import org.jooq.ExecuteListener;
import org.jooq.ExecuteListenerProvider;
import org.jooq.impl.DefaultExecuteListenerProvider;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.AbstractMockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 게시판 첨부 검색(WP-3451) — 게시판 목록·최근 글·통합 검색이 첨부의 이름과 추출 글자까지 찾고, 첨부로만 맞은 글에 맞은 첨부 하나를 싣는지 확인한다. 추출 워커는
 * 돌지 않으므로 추출 행을 직접 고친다.
 */
@Transactional
class BoardAttachmentSearchTest extends IntegrationTestBase {

  private static final long TENANT = 1L;

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;

  private long me;
  private long boardId;
  private String word;

  /** 테스트마다 고유한 검색어 — 다른 테스트 데이터와 섞이지 않게. */
  @BeforeEach
  void seed() {
    word = "zq" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    me = human(baseDsl);
    boardId = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, boardId, human(baseDsl));
  }

  @Test
  void 첨부_안에만_있는_말로_찾으면_이름과_발췌가_온다() throws Exception {
    long file = staged(me, "규정.txt");
    long postId = write("글", "본문", file);
    markDone(file, "가".repeat(50) + "\n 연차  " + word + " 뒤" + "나".repeat(300));

    for (JsonNode row : List.of(only(inBoard(word)), only(recent(word)), only(unified(word)))) {
      assertThat(row.get("id").asLong()).isEqualTo(postId);
      JsonNode matched = row.get("matchedAttachment");
      assertThat(matched.get("fileName").asString()).isEqualTo("규정.txt");
      String excerpt = matched.get("excerpt").asString();
      assertThat(excerpt).startsWith("…").endsWith("…").contains("연차 " + word);
      assertThat(excerpt).doesNotContain("\n", "  ");
      assertThat(excerpt.indexOf(word) - 1).isBetween(1, 8);
    }
    assertThat(only(unified(word)).get("excerpt").isNull()).isTrue();
  }

  @Test
  void 이름만_맞으면_발췌가_없다() throws Exception {
    long file = staged(me, word + ".txt");
    write("글", "본문", file);
    markDone(file, "글자 " + word);

    for (JsonNode row : List.of(only(inBoard(word)), only(recent(word)), only(unified(word)))) {
      assertThat(row.get("matchedAttachment").get("fileName").asString()).isEqualTo(word + ".txt");
      assertThat(row.get("matchedAttachment").get("excerpt").isNull()).isTrue();
    }
  }

  @Test
  void 추출_전_첨부는_이름으로만_찾는다() throws Exception {
    long pending = staged(me, word + "-pending.txt");
    long missing = staged(me, word + "-missing.txt");
    write("글", "본문", pending);
    write("글", "본문", missing);
    baseDsl.deleteFrom(FILE_EXTRACTION).where(FILE_EXTRACTION.FILE_ID.eq(missing)).execute();
    assertThat(
            baseDsl
                .select(FILE_EXTRACTION.EXTRACTED_TEXT)
                .from(FILE_EXTRACTION)
                .where(FILE_EXTRACTION.FILE_ID.eq(pending))
                .fetchSingle(FILE_EXTRACTION.EXTRACTED_TEXT))
        .isNull();

    assertThat(inBoard(word + "-pending")).hasSize(1);
    assertThat(inBoard(word + "-missing")).hasSize(1);
    // staged() 가 올린 파일의 내용은 word 라 추출이 끝나지 않았으면 내용으로는 안 나온다.
    assertThat(inBoard("내용" + word)).isEmpty();
    assertThat(unified("내용" + word)).isEmpty();
  }

  @Test
  void 제목_본문_작성자가_맞으면_첨부를_싣지_않는다() throws Exception {
    long byTitle = write("제목 " + word, "본문", staged(me, word + "1.txt"));
    long byBody = write("글", "본문 " + word, staged(me, word + "2.txt"));
    long author = human(baseDsl);
    baseDsl.update(USER).set(USER.NAME, "작성 " + word).where(USER.ID.eq(author)).execute();
    long byAuthor = writeAs(author, boardId, "글", "본문", List.of(staged(author, word + "3.txt")));

    for (List<JsonNode> rows : List.of(inBoard(word), recent(word), unified(word))) {
      assertThat(rows)
          .extracting(r -> r.get("id").asLong())
          .containsExactlyInAnyOrder(byTitle, byBody, byAuthor);
      assertThat(rows).allSatisfy(r -> assertThat(r.get("matchedAttachment").isNull()).isTrue());
    }
    JsonNode bodyHit =
        unified(word).stream()
            .filter(r -> r.get("id").asLong() == byBody)
            .findFirst()
            .orElseThrow();
    assertThat(bodyHit.get("excerpt").asString()).contains("본문 " + word);
  }

  @Test
  void 첨부_여럿이_맞아도_한_번만_나오고_이름이_먼저다() throws Exception {
    long content = staged(me, "content.txt");
    // id 순서와 첨부 순서를 어긋나게 올려, 고르는 기준이 position 임을 확인한다.
    long nameC = staged(me, word + "-c.txt");
    long nameB = staged(me, word + "-b.txt");
    write("글", "본문", content, nameB, nameC);
    markDone(content, word);

    JsonNode page = json(me, get(boardUrl()).param("q", word), 200);

    assertThat(page.get("totalElements").asLong()).isEqualTo(1);
    assertThat(only(list(page.get("content"))).get("matchedAttachment").get("fileName").asString())
        .isEqualTo(word + "-b.txt");

    String other = word + "x";
    long second = staged(me, "second.txt");
    long first = staged(me, "first.txt");
    write("글", "본문", first, second);
    markDone(second, other);
    markDone(first, other);

    assertThat(only(inBoard(other)).get("matchedAttachment").get("fileName").asString())
        .isEqualTo("first.txt");
  }

  @Test
  void 건수는_쪽을_나눠도_글_수다() throws Exception {
    for (int i = 0; i < 3; i++) {
      write("글", "본문", staged(me, word + "-a.txt"), staged(me, word + "-b.txt"));
    }

    for (String url : List.of(boardUrl(), "/api/v1/board-posts/recent")) {
      JsonNode page = json(me, get(url).param("q", word).param("size", "2"), 200);

      assertThat(page.get("content")).as(url).hasSize(2);
      assertThat(page.get("totalElements").asLong()).as(url).isEqualTo(3);
      assertThat(page.get("totalPages").asInt()).as(url).isEqualTo(2);
    }
  }

  @Test
  void 읽을_수_없는_게시판의_첨부는_드러나지_않는다() throws Exception {
    long closed = board(baseDsl, "비밀", "MEMBERS", null);
    admin(baseDsl, closed, human(baseDsl));
    long writer = human(baseDsl);
    member(baseDsl, closed, writer);
    long file = staged(writer, word + "-secret.txt");
    writeAs(writer, closed, "글", "본문", List.of(file));
    markDone(file, "비밀 " + word);

    JsonNode recent = json(me, get("/api/v1/board-posts/recent").param("q", word), 200);
    JsonNode unified = json(me, get("/api/v1/search/board-posts").param("q", word), 200);

    assertThat(recent.get("content")).isEmpty();
    assertThat(recent.get("totalElements").asLong()).isZero();
    assertThat(unified.get("items")).isEmpty();
    assertThat(recent.toString() + unified).doesNotContain("-secret.txt");
    json(me, get("/api/v1/boards/" + closed + "/posts").param("q", word), 403);
  }

  @Test
  void 첨부를_빼거나_글을_지우면_바로_빠진다() throws Exception {
    long removed = write("글", "본문", staged(me, word + "-removed.txt"));
    long deleted = write("글", "본문", staged(me, word + "-deleted.txt"));
    assertThat(inBoard(word)).hasSize(2);

    Map<String, Object> request = request("글", "본문", List.of());
    request.put("version", 0);
    json(me, body(put("/api/v1/board-posts/" + removed), request), 200);

    assertThat(inBoard(word)).extracting(r -> r.get("id").asLong()).containsExactly(deleted);

    assertThat(send(me, delete("/api/v1/board-posts/" + deleted)).getStatus()).isEqualTo(204);

    assertThat(inBoard(word)).isEmpty();
    assertThat(recent(word)).isEmpty();
    assertThat(unified(word)).isEmpty();
  }

  @Test
  void 와일드카드와_분해형_한글() throws Exception {
    long underscore = write("글", "본문", staged(me, word + "a_b.txt"));
    write("글", "본문", staged(me, word + "axb.txt"));

    assertThat(inBoard(word + "a_b"))
        .extracting(r -> r.get("id").asLong())
        .containsExactly(underscore);

    long korean = write("글", "본문", staged(me, word + "휴가.txt"));
    String decomposed = Normalizer.normalize(word + "휴가", Normalizer.Form.NFD);
    assertThat(decomposed).isNotEqualTo(word + "휴가");

    for (List<JsonNode> rows :
        List.of(inBoard(decomposed), recent(decomposed), unified(decomposed))) {
      assertThat(only(rows).get("id").asLong()).isEqualTo(korean);
      assertThat(only(rows).get("matchedAttachment").get("fileName").asString())
          .isEqualTo(word + "휴가.txt");
    }
  }

  @Test
  void 발췌는_글_맨_앞에서_맞고_글이_짧으면_말줄임표가_없다() throws Exception {
    assertThat(contentExcerpt(word + " 뒤", word)).isEqualTo(word + " 뒤");
  }

  @Test
  void 발췌는_뒤로만_더_있으면_끝에만_말줄임표를_붙인다() throws Exception {
    String excerpt = contentExcerpt(word + " " + "나".repeat(300), word);

    assertThat(excerpt).startsWith(word).endsWith("…");
  }

  @Test
  void 발췌는_대소문자가_다른_검색어로도_맞은_곳부터_자른다() throws Exception {
    String upper = word.toUpperCase(Locale.ROOT);
    assertThat(upper).isNotEqualTo(word);

    // 맞은 곳을 못 찾으면 창이 글 앞머리(긴 글자)에 머물러 맞은 말이 빠진다.
    String excerpt = contentExcerpt("가".repeat(300) + " " + word + " 뒤", upper);

    assertThat(excerpt).startsWith("…").contains(word);
  }

  @Test
  void 긴_글의_발췌는_말줄임표를_빼고_160자_이하다() throws Exception {
    String excerpt = contentExcerpt("가".repeat(300) + word + "나".repeat(300), word);

    assertThat(excerpt).startsWith("…").endsWith("…").contains(word);
    assertThat(excerpt.replace("…", "")).hasSizeLessThanOrEqualTo(160);
  }

  @Test
  void 첨부_조건은_글마다_돈다() throws Exception {
    // 게시판 하나만 찾아도 모든 게시판의 첨부 글자를 읽는 계획(hashed SubPlan)이 되면 안 된다.
    // 자료가 적으면 플래너의 선택이 흔들리므로, 이 트랜잭션에서만 색인을 꺼 글마다 도는 쪽을 비싸게 만든다.
    for (int i = 0; i < 3; i++) {
      write("글", "본문", staged(me, "규정" + i + ".txt"));
    }
    List<String> sqls = searchSqls(() -> assertThat(inBoard("규정")).hasSize(3));
    for (String off : List.of("indexscan", "indexonlyscan", "bitmapscan")) {
      baseDsl.execute("SET LOCAL enable_" + off + " = off");
    }

    String plan =
        String.join("\n", baseDsl.fetch("EXPLAIN " + sqls.get(0)).getValues(0, String.class));

    assertThat(plan).contains("extracted_text");
    // 첨부 조건은 hashed SubPlan 이면 노드 이름에 드러난다. 본 질의의 다른 EXISTS(작성자·첨부 유무)는 첨부 글자를 읽지 않아 상관없다.
    String attachmentSubPlan = subPlanReading(plan, "extracted_text");
    assertThat(plan).as(plan).doesNotContain("hashed " + attachmentSubPlan + ")");

    // 맞은 첨부를 고르는 둘째 질의도 첨부 조건을 이 글들의 첨부를 모은 뒤에만 건다.
    String picking =
        String.join("\n", baseDsl.fetch("EXPLAIN " + sqls.get(1)).getValues(0, String.class));
    assertThat(picking)
        .containsPattern("Subquery Scan on attached .*\\n\\s*Filter: .*extracted_text");
  }

  @Test
  void 쪽_표식에만_걸리는_검색어로는_찾지_않는다() throws Exception {
    // 작성자 이름에 숫자가 들면 작성자로 맞으므로 숫자 없는 이름으로 바꾼다.
    baseDsl.update(USER).set(USER.NAME, "작성자").where(USER.ID.eq(me)).execute();
    long file = staged(me, "규정.pdf.txt");
    write("글", "본문", file);
    markDone(file, "첫 장\n\n[페이지 2]\n\n둘째 장\n\n[페이지 13]\n\n[페이지 14]");

    for (String q : List.of("페이지", "페이지 2", "2", "[페이지 13]", "3]")) {
      assertThat(inBoard(q)).as(q).isEmpty();
    }
    assertThat(inBoard("둘째")).hasSize(1);
    // 같은 줄에 다른 글자가 있으면 표식이 아니다.
    markDone(file, "첫 장\n\n[페이지 2]\n\n[페이지 13] 참고");
    for (String q : List.of("페이지", "[페이지 13]", "3]")) {
      assertThat(inBoard(q)).as(q).hasSize(1);
    }
    assertThat(inBoard("2")).isEmpty();
  }

  @Test
  void 글자에_있는_페이지라는_말은_그_자리로_찾는다() throws Exception {
    String text = "첫 장\n\n[페이지 2]\n\n" + "가".repeat(100) + " 마지막 페이지 2 확인\n\n[페이지 3]\n\n끝";

    for (String q : List.of("페이지", "페이지 2")) {
      assertThat(contentExcerpt(text, q, board(baseDsl, "공지", "COMPANY", null)))
          .as(q)
          .isEqualTo("…가가가 마지막 페이지 2 확인 끝");
    }
  }

  @Test
  void 발췌에는_쪽_표식이_보이지_않는다() throws Exception {
    // 표식 바로 뒤의 말, 표식 바로 앞의 말, 뒤로 쪽이 이어지는 말, 앞이 표식뿐인 말
    assertThat(contentExcerpt("앞 장\n\n[페이지 2]\n\n" + word + " 뒤", word))
        .isEqualTo("앞 장 " + word + " 뒤");
    String next = word + "n";
    assertThat(contentExcerpt(next + "\n\n[페이지 2]\n\n[페이지 3]", next)).isEqualTo(next);
    String blank = word + "b";
    assertThat(contentExcerpt("[페이지 2]\n\n[페이지 3]\n\n" + blank, blank)).isEqualTo(blank);

    // 발췌 끝(160자)과 잘라 온 창의 끝이 표식의 어느 글자에 걸려도 반쪽이 남지 않는다.
    String many = word + "m";
    StringBuilder pages = new StringBuilder("가".repeat(500)).append("\n\n[페이지 2]\n\n").append(many);
    for (int no = 3; no < 90; no++) {
      pages.append("\n\n[페이지 ").append(no).append("]\n\n나");
    }
    String excerpt = contentExcerpt(pages.toString(), many);
    assertThat(excerpt).startsWith("…가가가가가가가 " + many + " 나 나").endsWith("…");
    assertThat(excerpt).doesNotContain("[", "]", "페", "지");
    assertThat(excerpt.replace("…", "")).hasSizeLessThanOrEqualTo(160);
  }

  @Test
  void 대소문자가_없는_검색어도_내용을_찾고_와일드카드는_글자_그대로다() throws Exception {
    assertThat(contentExcerpt("연차 규정 100% 적용", "정 100%")).isEqualTo("연차 규정 100% 적용");
    assertThat(inBoard("연_ 규정")).isEmpty();
  }

  @Test
  void 분해형으로_쓴_본문도_찾는다() throws Exception {
    String composed = word + " 휴가";
    String decomposed = Normalizer.normalize(composed, Normalizer.Form.NFD);
    assertThat(decomposed).isNotEqualTo(composed);
    long postId = write("글", "본문 " + decomposed);

    for (String q : List.of(composed, decomposed)) {
      for (List<JsonNode> rows : List.of(inBoard(q), recent(q), unified(q))) {
        assertThat(only(rows).get("id").asLong()).isEqualTo(postId);
      }
    }
    // 본문이 없는 요청은 지금처럼 검증이 거절한다.
    json(me, body(post(boardUrl()), request("글", null, List.of())), 400);
  }

  @Test
  void 본문의_주소는_분해형_그대로_두고_글자만_맞춘다() throws Exception {
    // 「휴가」는 분해형으로 넣어 합쳐져야 하고, 「@」는 분해형 그대로 남아야 하는 자리다.
    String expected =
        String.join(
            "\n",
            "휴가 [휴가](https://a.example/@(@).pdf)휴가 ![휴가](</files/@ 1.png>)",
            "[휴가]( /files/@ \"휴가\")휴가 (https://a.example/@)휴가 www.a.example/@ 휴가",
            // 주소가 링크 글자인 링크 바로 뒤의 말, 링크가 아닌 괄호 안의 말도 검색돼야 한다.
            "[https://a.example](https://a.example/@)휴가 [필독](휴가 안내)");
    String nfd = Normalizer.normalize("휴가", Normalizer.Form.NFD);

    long postId = write("글", expected.replace("휴가", nfd).replace("@", nfd));

    assertThat(stored(postId)).isEqualTo(expected.replace("@", nfd));
  }

  @Test
  void 예전에_분해형으로_저장된_글은_필독만_바꾸면_수정됨이_붙지_않는다() throws Exception {
    baseDsl.update(BOARD).set(BOARD.MUST_READ_ENABLED, true).where(BOARD.ID.eq(boardId)).execute();
    long postId = write("글", "본문");
    String nfd = Normalizer.normalize("휴가 안내", Normalizer.Form.NFD);
    baseDsl.update(BOARD_POST).set(BOARD_POST.BODY, nfd).where(BOARD_POST.ID.eq(postId)).execute();
    JsonNode before = json(me, get("/api/v1/board-posts/" + postId), 200);
    assertThat(before.get("body").asString()).isEqualTo(nfd);

    Map<String, Object> request = request("글", nfd, List.of());
    request.put("version", before.get("version").asLong());
    request.put("notice", Map.of("mustReadUntil", LocalDate.now().plusDays(7).toString()));
    JsonNode after = json(me, body(put("/api/v1/board-posts/" + postId), request), 200);
    assertThat(after.get("edited").asBoolean()).isFalse();
    assertThat(only(inBoard("휴가 안내")).get("id").asLong()).isEqualTo(postId);

    // 글자를 정말 고치면 붙는다.
    request.put("body", nfd + "!");
    request.put("version", after.get("version").asLong());
    assertThat(
            json(me, body(put("/api/v1/board-posts/" + postId), request), 200)
                .get("edited")
                .asBoolean())
        .isTrue();
  }

  /* ───────── 실행 계획 ───────── */

  /** 요청을 돌리는 동안 나간 문장 가운데 첨부 글자를 읽는 것(실행 순, 값까지 박은 SQL). */
  private List<String> searchSqls(Callable<?> request) throws Exception {
    List<String> sqls = new ArrayList<>();
    ExecuteListener listener =
        new ExecuteListener() {
          @Override
          public void executeStart(ExecuteContext ctx) {
            if (ctx.query() != null) sqls.add(baseDsl.renderInlined(ctx.query()));
          }
        };
    ExecuteListenerProvider[] before = baseDsl.configuration().executeListenerProviders();
    ExecuteListenerProvider[] with = Arrays.copyOf(before, before.length + 1);
    with[before.length] = new DefaultExecuteListenerProvider(listener);
    baseDsl.configuration().set(with);
    try {
      request.call();
    } finally {
      baseDsl.configuration().set(before);
    }
    return sqls.stream().filter(s -> s.contains("extracted_text")).toList();
  }

  /** 계획에서 그 열을 읽는 SubPlan 의 이름(「SubPlan 3」·「exists_2」 등). */
  private static String subPlanReading(String plan, String column) {
    String name = null;
    for (String line : plan.split("\n")) {
      String text = line.strip();
      if (text.startsWith("SubPlan ")) name = text;
      if (name != null && text.contains(column)) return name;
    }
    throw new AssertionError("첨부 글자를 읽는 SubPlan 이 없다:\n" + plan);
  }

  /* ───────── 심기 ───────── */

  /** 추출 글자가 text 인 첨부 하나를 단 글을 만들고, q 로 게시판을 찾아 받은 발췌를 준다. */
  private String contentExcerpt(String text, String q) throws Exception {
    return contentExcerpt(text, q, boardId);
  }

  /** {@link #contentExcerpt(String, String)} 를 정한 게시판에서 — 고유하지 않은 검색어를 여러 번 찾을 때. */
  private String contentExcerpt(String text, String q, long board) throws Exception {
    long file = staged(me, "규정.txt");
    writeAs(me, board, "글", "본문", List.of(file));
    markDone(file, text);
    JsonNode page = json(me, get("/api/v1/boards/" + board + "/posts").param("q", q), 200);
    return only(list(page.get("content"))).get("matchedAttachment").get("excerpt").asString();
  }

  /** 실제 스테이징 API 로 올린 임시 텍스트 첨부. */
  private long staged(long userId, String name) throws Exception {
    return json(
            userId,
            body(post("/api/v1/staged-files/text"), Map.of("name", name, "content", "내용" + word)),
            201)
        .get("fileId")
        .asLong();
  }

  private long write(String title, String body, Long... files) throws Exception {
    return writeAs(me, boardId, title, body, List.of(files));
  }

  private long writeAs(long userId, long board, String title, String body, List<Long> files)
      throws Exception {
    return json(
            userId,
            body(post("/api/v1/boards/" + board + "/posts"), request(title, body, files)),
            201)
        .get("id")
        .asLong();
  }

  private static Map<String, Object> request(String title, String body, List<Long> files) {
    Map<String, Object> request = new LinkedHashMap<>();
    request.put("title", title);
    request.put("body", body);
    request.put("attachmentFileIds", files);
    return request;
  }

  private String stored(long postId) {
    return baseDsl
        .select(BOARD_POST.BODY)
        .from(BOARD_POST)
        .where(BOARD_POST.ID.eq(postId))
        .fetchSingle(BOARD_POST.BODY);
  }

  private void markDone(long fileId, String text) {
    baseDsl
        .update(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.STATUS, "DONE")
        .set(FILE_EXTRACTION.EXTRACTED_TEXT, text)
        .where(FILE_EXTRACTION.FILE_ID.eq(fileId))
        .execute();
  }

  /* ───────── 요청 ───────── */

  private String boardUrl() {
    return "/api/v1/boards/" + boardId + "/posts";
  }

  private List<JsonNode> inBoard(String q) throws Exception {
    return list(json(me, get(boardUrl()).param("q", q), 200).get("content"));
  }

  private List<JsonNode> recent(String q) throws Exception {
    return list(json(me, get("/api/v1/board-posts/recent").param("q", q), 200).get("content"));
  }

  private List<JsonNode> unified(String q) throws Exception {
    return list(json(me, get("/api/v1/search/board-posts").param("q", q), 200).get("items"));
  }

  private static List<JsonNode> list(JsonNode array) {
    List<JsonNode> rows = new ArrayList<>();
    array.forEach(rows::add);
    return rows;
  }

  private static JsonNode only(List<JsonNode> rows) {
    assertThat(rows).hasSize(1);
    return rows.get(0);
  }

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
