package com.workplace.mail;

import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.dto.ParsedMessage;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.outbound.GraphBatchRequest;
import com.workplace.mail.outbound.GraphBatchResponse;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.service.GraphTokenService;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * WP-2981 메일 목록 대화 묶음 모드 — {@code GET /messages?view=conversation} 이 같은 대화(thread_id)를 지금 메일함의 최신
 * 메일 하나로 묶고, 대표 행의 conversation(수·참여자·안 읽음·지금 메일함 id 들)을 채우는지. view 가 없거나 휴지통·별표·검색이면 기존처럼 한
 * 통씩(conversation=null)인지, 커서 페이지에서 대화가 겹치지 않는지.
 */
@Transactional
class MailConversationListTest extends ExternalClientMockedTestBase {

  private static final ObjectMapper JSON = JsonMapper.builderWithJackson2Defaults().build();

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired EmailMessageRepository messageRepo;
  @Autowired EmailFolderRepository folderRepo;
  @Autowired AssistantResolver assistantResolver;
  @Autowired GraphApiClient graphApiClient;
  @Autowired GraphTokenService graphTokenService;

  /** 시각 기준점 — 메일마다 서로 다른 수신 시각을 주어 정렬·커서 검증이 흔들리지 않게 한다. */
  private static final Instant BASE = Instant.parse("2026-11-01T00:00:00Z");

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 본문까지 받은 메일 한 통을 folderId 에 넣는다(대화 threadId·보낸 사람·읽음·수신 시각 BASE + minutes 분) → envelope id. */
  private long mail(
      long accountId,
      long folderId,
      String threadId,
      String from,
      String fromName,
      boolean seen,
      int minutes) {
    long nano = System.nanoTime();
    ParsedMessage msg =
        new ParsedMessage(
            nano,
            "m-" + nano,
            threadId,
            null,
            null,
            from,
            fromName,
            null,
            null,
            "제목 " + nano,
            BASE,
            BASE,
            false,
            false,
            null,
            null,
            "스니펫",
            List.of());
    long env = messageRepo.insertIgnoreConflict(accountId, folderId, msg).orElseThrow();
    TestFixtures.markMailFetched(dsl, env);
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.SEEN, seen)
        .set(EMAIL_MESSAGE.RECEIVED_AT, BASE.plusSeconds(60L * minutes).atOffset(ZoneOffset.UTC))
        .where(EMAIL_MESSAGE.ID.eq(env))
        .execute();
    return env;
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long userId) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L));
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }

  private MockHttpServletRequestBuilder list(long accountId) {
    return get("/api/v1/mail/accounts/{a}/messages", accountId);
  }

  private MockHttpServletRequestBuilder conversations(long accountId) {
    return list(accountId).param("view", "conversation");
  }

  private String body(ResultActions r) throws Exception {
    return r.andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
  }

  /**
   * 받은편지함 + 보관 + 사용자 메일함 + 휴지통 + 앱 보낸편지함(SENT)을 가진 계정. [user, account, inbox, archive, user, trash,
   * sent].
   */
  private long[] mailboxWithFolders(String prefix) {
    long[] box = TestFixtures.seedMailbox(dsl, prefix + "-" + System.nanoTime() + "@test.local");
    long user = withMembership(box[0]);
    long archive =
        folderRepo
            .upsertServerFolder(box[1], "Archive", null, "Archive", "ARCHIVE", true, 0, 0, null)
            .orElseThrow();
    long project =
        folderRepo
            .upsertServerFolder(box[1], "INBOX/프로젝트", null, "프로젝트", "USER", true, 0, 0, null)
            .orElseThrow();
    long trash =
        folderRepo
            .upsertServerFolder(box[1], "Trash", null, "Trash", "TRASH", true, 0, 0, null)
            .orElseThrow();
    long sent = folderRepo.ensureFolder(box[1], EmailFolderRepository.LOCAL_SENT).id();
    return new long[] {user, box[1], box[2], archive, project, trash, sent};
  }

  /** 기본 픽스처 메일 id — T1 받은 3(오래된·중간·최신) + T1 보낸 1(가장 최신) + T2 받은 1. */
  private record Fixture(
      long[] box, String t1, String t2, long in1, long in2, long in3, long sent, long other) {}

  private Fixture fixture(String prefix) {
    long[] b = mailboxWithFolders(prefix);
    String t1 = "T1-" + System.nanoTime();
    String t2 = "T2-" + System.nanoTime();
    long in1 = mail(b[1], b[2], t1, "alice@example.com", "앨리스", true, 10);
    long in2 = mail(b[1], b[2], t1, "bob@example.com", "밥", true, 20);
    long in3 = mail(b[1], b[2], t1, "Alice@Example.com", "앨리스", true, 30);
    // 보낸편지함 메일 — 주소가 계정 주소와 달라도 보낸편지함 범위라 me
    long sent = mail(b[1], b[6], t1, "alias@example.com", "나", true, 40);
    long other = mail(b[1], b[2], t2, "carol@example.com", "캐럴", true, 5);
    return new Fixture(b, t1, t2, in1, in2, in3, sent, other);
  }

  @Test
  void conversationView_groupsThread() throws Exception {
    Fixture f = fixture("conv-group");

    call(conversations(f.box()[1]), f.box()[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        // 대표 = 받은편지함 최신(보낸 메일이 더 최신이어도 지금 메일함 기준)
        .andExpect(jsonPath("$[0].id").value(f.in3()))
        .andExpect(jsonPath("$[0].conversation.messageCount").value(4))
        .andExpect(jsonPath("$[0].conversation.unread").value(false))
        .andExpect(
            jsonPath("$[0].conversation.folderMessageIds")
                .value(contains((int) f.in3(), (int) f.in2(), (int) f.in1())))
        .andExpect(jsonPath("$[0].conversation.folderMessageTruncated").value(false))
        // 참여자 — 오래된 순, 주소 대소문자 무시 중복 제거
        .andExpect(jsonPath("$[0].conversation.participants", hasSize(3)))
        .andExpect(jsonPath("$[0].conversation.participants[0].address").value("alice@example.com"))
        .andExpect(jsonPath("$[0].conversation.participants[0].name").value("앨리스"))
        .andExpect(jsonPath("$[0].conversation.participants[0].me").value(false))
        .andExpect(jsonPath("$[0].conversation.participants[1].address").value("bob@example.com"))
        .andExpect(jsonPath("$[0].conversation.participants[2].address").value("alias@example.com"))
        .andExpect(jsonPath("$[0].conversation.participants[2].me").value(true))
        .andExpect(jsonPath("$[1].id").value(f.other()))
        .andExpect(jsonPath("$[1].conversation.messageCount").value(1))
        .andExpect(jsonPath("$[1].conversation.folderMessageIds").value(contains((int) f.other())));
  }

  @Test
  void conversationView_accountAddressIsMe() throws Exception {
    long[] b = mailboxWithFolders("conv-me");
    String address =
        dsl.select(com.workplace.jooq.Tables.EMAIL_ACCOUNT.EMAIL_ADDRESS)
            .from(com.workplace.jooq.Tables.EMAIL_ACCOUNT)
            .where(com.workplace.jooq.Tables.EMAIL_ACCOUNT.ID.eq(b[1]))
            .fetchOne(com.workplace.jooq.Tables.EMAIL_ACCOUNT.EMAIL_ADDRESS);
    String t = "T-" + System.nanoTime();
    mail(b[1], b[2], t, address.toUpperCase(), "나", true, 10); // 받은편지함이어도 계정 주소면 me
    mail(b[1], b[2], t, "x@example.com", "엑스", true, 20);

    call(conversations(b[1]), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].conversation.participants[0].me").value(true))
        .andExpect(jsonPath("$[0].conversation.participants[1].me").value(false));
  }

  @Test
  void messageView_unchanged() throws Exception {
    Fixture f = fixture("conv-msg");

    call(list(f.box()[1]), f.box()[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(4)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()))
        .andExpect(jsonPath("$[1].conversation").value(nullValue()))
        .andExpect(jsonPath("$[2].conversation").value(nullValue()))
        .andExpect(jsonPath("$[3].conversation").value(nullValue()));
  }

  @Test
  void conversationSetting_withoutViewParam_returnsMessages() throws Exception {
    Fixture f = fixture("conv-setting");
    call(
            put("/api/v1/mail/settings")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"listView\":\"CONVERSATION\"}"),
            f.box()[0])
        .andExpect(status().isOk());

    // 서버는 설정을 읽어 묶지 않는다 — 명시적 view 만 (MCP list_mail 호환)
    call(list(f.box()[1]), f.box()[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(4)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
  }

  @Test
  void conversationView_pagesWithoutDuplicates() throws Exception {
    long[] b = mailboxWithFolders("conv-page");
    String ta = "A-" + System.nanoTime();
    String tb = "B-" + System.nanoTime();
    String tc = "C-" + System.nanoTime();
    // 시각 교차 — A(10,40) B(20,50) C(30,60) → 대표 C(60) B(50) A(40)
    mail(b[1], b[2], ta, "a@example.com", null, true, 10);
    mail(b[1], b[2], tb, "b@example.com", null, true, 20);
    mail(b[1], b[2], tc, "c@example.com", null, true, 30);
    long a2 = mail(b[1], b[2], ta, "a@example.com", null, true, 40);
    long b2 = mail(b[1], b[2], tb, "b@example.com", null, true, 50);
    long c2 = mail(b[1], b[2], tc, "c@example.com", null, true, 60);

    String page1 = body(call(conversations(b[1]).param("limit", "2"), b[0]));
    List<Number> ids1 = JsonPath.read(page1, "$[*].id");
    assertThat(ids1.stream().map(Number::longValue).toList()).containsExactly(c2, b2);
    String lastAt = JsonPath.read(page1, "$[1].receivedAt");
    Number lastId = JsonPath.read(page1, "$[1].id");

    String page2 =
        body(
            call(
                conversations(b[1])
                    .param("limit", "2")
                    .param("beforeAt", lastAt)
                    .param("beforeId", lastId.toString()),
                b[0]));
    List<Number> ids2 = JsonPath.read(page2, "$[*].id");
    assertThat(ids2.stream().map(Number::longValue).toList()).containsExactly(a2);

    List<String> threads = new ArrayList<>(JsonPath.read(page1, "$[*].threadId"));
    threads.addAll(JsonPath.read(page2, "$[*].threadId"));
    assertThat(new HashSet<>(threads)).hasSize(threads.size()).hasSize(3);
  }

  @Test
  void conversationView_nullReceivedAt_pagesOnce() throws Exception {
    long[] b = mailboxWithFolders("conv-null");
    String tn = "N-" + System.nanoTime();
    String tm = "M-" + System.nanoTime();
    long n1 = mail(b[1], b[2], tn, "n@example.com", null, true, 10);
    long n2 = mail(b[1], b[2], tn, "n@example.com", null, true, 20);
    long m1 = mail(b[1], b[2], tm, "m@example.com", null, true, 5);
    dsl.update(EMAIL_MESSAGE)
        .setNull(EMAIL_MESSAGE.RECEIVED_AT)
        .where(EMAIL_MESSAGE.ID.in(n1, n2))
        .execute();

    String page1 = body(call(conversations(b[1]).param("limit", "1"), b[0]));
    List<Number> ids1 = JsonPath.read(page1, "$[*].id");
    assertThat(ids1.stream().map(Number::longValue).toList()).containsExactly(m1);

    String page2 =
        body(
            call(
                conversations(b[1])
                    .param("limit", "1")
                    .param("beforeAt", (String) JsonPath.read(page1, "$[0].receivedAt"))
                    .param("beforeId", Long.toString(m1)),
                b[0]));
    List<Number> ids2 = JsonPath.read(page2, "$[*].id");
    // 수신 시각이 없는 대화의 대표 = id 가 큰 쪽
    assertThat(ids2.stream().map(Number::longValue).toList()).containsExactly(n2);

    // 수신 시각 없는 행 뒤 — beforeAt 없이 beforeId 만. 같은 대화가 다시 나오지 않는다.
    String page3 =
        body(
            call(
                conversations(b[1]).param("limit", "1").param("beforeId", Long.toString(n2)),
                b[0]));
    List<Number> ids3 = JsonPath.read(page3, "$[*].id");
    assertThat(ids3).isEmpty();
  }

  @Test
  void conversationView_unreadOnly_onlyThreadsWithUnread() throws Exception {
    Fixture f = fixture("conv-unread");
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.SEEN, false)
        .where(EMAIL_MESSAGE.ID.eq(f.in2()))
        .execute();

    call(conversations(f.box()[1]).param("unread", "true"), f.box()[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(1)))
        // 대표 = 조건(안 읽음)에 맞는 최신
        .andExpect(jsonPath("$[0].id").value(f.in2()))
        .andExpect(jsonPath("$[0].conversation.unread").value(true))
        .andExpect(jsonPath("$[0].conversation.messageCount").value(4))
        // 지금 메일함 id 는 필터 없이 전부
        .andExpect(
            jsonPath("$[0].conversation.folderMessageIds")
                .value(contains((int) f.in3(), (int) f.in2(), (int) f.in1())));

    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.SEEN, true)
        .where(EMAIL_MESSAGE.ID.eq(f.in2()))
        .execute();
    call(conversations(f.box()[1]).param("unread", "true"), f.box()[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(0)));
    call(conversations(f.box()[1]), f.box()[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].conversation.unread").value(false));
  }

  @Test
  void conversationView_ignoredForTrashFlaggedSearch() throws Exception {
    Fixture f = fixture("conv-ignore");
    long[] b = f.box();
    mail(b[1], b[5], f.t1(), "alice@example.com", null, true, 50);
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.FLAGGED, true)
        .where(EMAIL_MESSAGE.ID.in(f.in1(), f.in2()))
        .execute();

    call(conversations(b[1]).param("folder", "TRASH"), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(1)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
    call(conversations(b[1]).param("flagged", "true"), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
    call(conversations(b[1]).param("query", "alice"), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
  }

  @Test
  void conversationView_trashFolderId_returnsMessages() throws Exception {
    long[] b = mailboxWithFolders("conv-trash-id");
    String t = "T-" + System.nanoTime();
    mail(b[1], b[5], t, "a@example.com", null, true, 10);
    mail(b[1], b[5], t, "a@example.com", null, true, 20);

    call(conversations(b[1]).param("folderId", Long.toString(b[5])), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
  }

  /** 역할은 USER 지만 표시 이름이 스팸·휴지통인 메일함은 대화 요약이 세지 않으므로(messageCount 0 방지) 한 통씩 돌려준다. */
  @Test
  void conversationView_trashNamedUserFolder_returnsMessages() throws Exception {
    long[] b = mailboxWithFolders("conv-junk-named");
    long junk =
        folderRepo
            .upsertServerFolder(b[1], "INBOX/Junk", null, "Junk", "USER", true, 0, 0, null)
            .orElseThrow();
    String t = "T-" + System.nanoTime();
    mail(b[1], junk, t, "a@example.com", null, true, 10);
    mail(b[1], junk, t, "a@example.com", null, true, 20);

    call(conversations(b[1]).param("folderId", Long.toString(junk)), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
  }

  /**
   * WP-2981 리뷰 후속 — 메일함을 이름(folder)으로 골라도 휴지통 역할·스팸/휴지통 이름 메일함은 한 통씩 돌려준다(folderId 경로와 같은 규칙). 묶으면
   * 대화 요약이 그 메일함을 세지 않아 messageCount 0 행이 나온다.
   */
  @Test
  void conversationView_trashOrJunkByFolderName_returnsMessages() throws Exception {
    long[] b = mailboxWithFolders("conv-junk-name");
    long junk =
        folderRepo
            .upsertServerFolder(b[1], "INBOX/Junk", null, "Junk", "USER", true, 0, 0, null)
            .orElseThrow();
    String t = "T-" + System.nanoTime();
    mail(b[1], junk, t, "a@example.com", null, true, 10);
    mail(b[1], junk, t, "a@example.com", null, true, 20);
    String u = "U-" + System.nanoTime();
    mail(b[1], b[5], u, "a@example.com", null, true, 10);
    mail(b[1], b[5], u, "a@example.com", null, true, 20);

    call(conversations(b[1]).param("folder", "INBOX/Junk"), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
    // 휴지통 역할 메일함을 서버 이름(Trash)으로 골라도 묶지 않는다.
    call(conversations(b[1]).param("folder", "Trash"), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
  }

  @Test
  void conversationView_archiveFolderId_groups() throws Exception {
    long[] b = mailboxWithFolders("conv-archive");
    String t = "T-" + System.nanoTime();
    long a1 = mail(b[1], b[3], t, "a@example.com", null, true, 10);
    long a2 = mail(b[1], b[3], t, "a@example.com", null, true, 20);

    call(conversations(b[1]).param("folderId", Long.toString(b[3])), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(1)))
        .andExpect(jsonPath("$[0].id").value(a2))
        .andExpect(jsonPath("$[0].conversation.messageCount").value(2))
        .andExpect(
            jsonPath("$[0].conversation.folderMessageIds").value(contains((int) a2, (int) a1)));
  }

  @Test
  void conversationView_excludesTrashFromCount() throws Exception {
    Fixture f = fixture("conv-trash-count");
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.FOLDER_ID, f.box()[5])
        .where(EMAIL_MESSAGE.ID.eq(f.in1()))
        .execute();

    call(conversations(f.box()[1]), f.box()[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(f.in3()))
        .andExpect(jsonPath("$[0].conversation.messageCount").value(3))
        .andExpect(
            jsonPath("$[0].conversation.folderMessageIds")
                .value(contains((int) f.in3(), (int) f.in2())));
  }

  @Test
  void conversationView_sameThreadIdOtherAccount_notMerged() throws Exception {
    Fixture f = fixture("conv-other");
    long[] other = mailboxWithFolders("conv-other-2");
    mail(other[1], other[2], f.t1(), "zed@example.com", null, false, 60);

    call(conversations(f.box()[1]), f.box()[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(f.in3()))
        .andExpect(jsonPath("$[0].conversation.messageCount").value(4))
        .andExpect(jsonPath("$[0].conversation.unread").value(false))
        .andExpect(jsonPath("$[0].conversation.participants", hasSize(3)));
  }

  @Test
  void folderMessageIds_moveToTrash_leavesSent() throws Exception {
    long user = withMembership(TestFixtures.createHuman(dsl));
    long acc = MailTestSupport.seedGraphAccount(dsl, user);
    long inbox = folderRepo.ensureFolder(acc, "INBOX").id();
    long trash =
        folderRepo
            .upsertServerFolder(
                acc, "deleteditems", null, "Deleted Items", "TRASH", true, 0, 0, null)
            .orElseThrow();
    long sentFolder = folderRepo.ensureFolder(acc, EmailFolderRepository.LOCAL_SENT).id();
    String t = "T-" + System.nanoTime();
    long in1 = mail(acc, inbox, t, "a@example.com", null, true, 10);
    long in2 = mail(acc, inbox, t, "b@example.com", null, true, 20);
    long in3 = mail(acc, inbox, t, "a@example.com", null, true, 30);
    long sent = mail(acc, sentFolder, t, "me@example.com", null, true, 40);
    for (long id : List.of(in1, in2, in3, sent)) {
      dsl.update(EMAIL_MESSAGE)
          .set(EMAIL_MESSAGE.PROVIDER_MESSAGE_ID, "G-" + id)
          .where(EMAIL_MESSAGE.ID.eq(id))
          .execute();
    }
    when(graphTokenService.getAccessToken(anyLong(), anyLong())).thenReturn("T");
    when(graphApiClient.batch(eq("T"), any()))
        .thenAnswer(
            inv -> {
              List<GraphBatchRequest> reqs = inv.getArgument(1);
              return reqs.stream()
                  .map(
                      r ->
                          new GraphBatchResponse(
                              r.id(), 201, JSON.createObjectNode().put("id", "N-" + r.id())))
                  .toList();
            });

    String page = body(call(conversations(acc), user));
    List<Number> ids = JsonPath.read(page, "$[0].conversation.folderMessageIds");
    String idList = String.join(",", ids.stream().map(Object::toString).toList());
    assertThat(ids.stream().map(Number::longValue).toList()).containsExactly(in3, in2, in1);

    call(
            post("/api/v1/mail/accounts/{a}/messages/move", acc)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"messageIds\":[" + idList + "],\"target\":{\"kind\":\"TRASH\"}}"),
            user)
        .andExpect(status().isOk());

    Set<Long> trashed =
        new HashSet<>(
            dsl.select(EMAIL_MESSAGE.ID)
                .from(EMAIL_MESSAGE)
                .where(EMAIL_MESSAGE.FOLDER_ID.eq(trash))
                .fetch(EMAIL_MESSAGE.ID));
    assertThat(trashed).containsExactlyInAnyOrder(in1, in2, in3);
    assertThat(
            dsl.select(EMAIL_MESSAGE.FOLDER_ID)
                .from(EMAIL_MESSAGE)
                .where(EMAIL_MESSAGE.ID.eq(sent))
                .fetchOne(EMAIL_MESSAGE.FOLDER_ID))
        .isEqualTo(sentFolder);
  }

  @Test
  void folderMessageIds_cappedAt200() throws Exception {
    long[] b = mailboxWithFolders("conv-cap");
    String t = "T-" + System.nanoTime();
    long newest = 0;
    for (int i = 0; i < 201; i++) {
      newest = mail(b[1], b[2], t, "a@example.com", null, true, i);
    }

    call(conversations(b[1]), b[0])
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(1)))
        .andExpect(jsonPath("$[0].conversation.messageCount").value(201))
        .andExpect(jsonPath("$[0].conversation.folderMessageIds", hasSize(200)))
        .andExpect(jsonPath("$[0].conversation.folderMessageIds[0]").value(newest))
        .andExpect(jsonPath("$[0].conversation.folderMessageTruncated").value(true));
  }
}
