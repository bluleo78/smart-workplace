package com.workplace.mail;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.dto.ParsedMessage;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2981 대화 펼침 API — {@code GET /messages/{id}/conversation} 이 기준 메일과 같은 대화(account·thread_id)의
 * 메일을 「모든 메일함」 범위(휴지통·스팸 제외)·앱 발송본의 서버 사본 제외로 최신순 돌려주고, 행마다 원래 메일함(folderName·folderId·folderRole)을
 * 채우는지. 남의 메일·없는 메일은 404 인지.
 */
@Transactional
class MailConversationExpandTest extends ExternalClientMockedTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired EmailMessageRepository messageRepo;
  @Autowired EmailFolderRepository folderRepo;
  @Autowired AssistantResolver assistantResolver;

  /** 시각 기준점 — 메일마다 서로 다른 수신 시각을 주어 정렬 검증이 흔들리지 않게 한다. */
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

  /** 본문까지 받은 메일 한 통(Message-ID 지정) — 수신 시각 BASE + minutes 분 → envelope id. */
  private long mail(long accountId, long folderId, String threadId, String messageId, int minutes) {
    long nano = System.nanoTime();
    ParsedMessage msg =
        new ParsedMessage(
            nano,
            messageId,
            threadId,
            null,
            null,
            "alice@example.com",
            "앨리스",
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
        .set(EMAIL_MESSAGE.SEEN, true)
        .set(EMAIL_MESSAGE.RECEIVED_AT, BASE.plusSeconds(60L * minutes).atOffset(ZoneOffset.UTC))
        .where(EMAIL_MESSAGE.ID.eq(env))
        .execute();
    return env;
  }

  private long mail(long accountId, long folderId, String threadId, int minutes) {
    return mail(accountId, folderId, threadId, "m-" + System.nanoTime(), minutes);
  }

  private ResultActions call(String path, long userId, long messageId) throws Exception {
    ResultActions r =
        mvc.perform(
            get(path, messageId)
                .header(
                    "Authorization",
                    "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L)));
    TenantContext.set(1L);
    return r;
  }

  private ResultActions conversation(long userId, long messageId) throws Exception {
    return call("/api/v1/mail/messages/{m}/conversation", userId, messageId);
  }

  /** 받은편지함 + 보관 + 휴지통 + 앱 보낸편지함(SENT)을 가진 계정. [user, account, inbox, archive, trash, sent]. */
  private long[] mailboxWithFolders(String prefix) {
    long[] box = TestFixtures.seedMailbox(dsl, prefix + "-" + System.nanoTime() + "@test.local");
    long user = withMembership(box[0]);
    long archive =
        folderRepo
            .upsertServerFolder(box[1], "Archive", null, "Archive", "ARCHIVE", true, 0, 0, null)
            .orElseThrow();
    long trash =
        folderRepo
            .upsertServerFolder(box[1], "Trash", null, "Trash", "TRASH", true, 0, 0, null)
            .orElseThrow();
    long sent = folderRepo.ensureFolder(box[1], EmailFolderRepository.LOCAL_SENT).id();
    return new long[] {user, box[1], box[2], archive, trash, sent};
  }

  @Test
  void conversation_listsAllMailboxesNewestFirst() throws Exception {
    long[] b = mailboxWithFolders("exp-all");
    String t = "T-" + System.nanoTime();
    long in1 = mail(b[1], b[2], t, 10);
    long in2 = mail(b[1], b[3], t, 20); // 보관함
    long in3 = mail(b[1], b[2], t, 30);
    long sent = mail(b[1], b[5], t, 40);
    mail(b[1], b[2], "OTHER-" + System.nanoTime(), 50); // 다른 대화 — 섞이지 않는다

    // 기준 메일은 대화의 어느 메일이든 같은 결과
    conversation(b[0], in1)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(4)))
        .andExpect(jsonPath("$[*].id").value(contains((int) sent, (int) in3, (int) in2, (int) in1)))
        .andExpect(jsonPath("$[0].folderRole").value("SENT"))
        .andExpect(jsonPath("$[0].folderName").value("보낸편지함"))
        .andExpect(jsonPath("$[1].folderRole").value("INBOX"))
        .andExpect(jsonPath("$[2].folderRole").value("ARCHIVE"))
        .andExpect(jsonPath("$[3].folderRole").value("INBOX"))
        // 펼친 행은 대화 요약이 없다
        .andExpect(jsonPath("$[0].conversation").value(nullValue()));
  }

  @Test
  void conversation_excludesTrash() throws Exception {
    long[] b = mailboxWithFolders("exp-trash");
    String t = "T-" + System.nanoTime();
    long in1 = mail(b[1], b[2], t, 10);
    mail(b[1], b[2], t, 20);
    mail(b[1], b[2], t, 30);
    long trashed = mail(b[1], b[4], t, 40);

    conversation(b[0], in1)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(3)))
        .andExpect(jsonPath("$[?(@.id == " + trashed + ")]").isEmpty());
    // 기준 메일 자신이 휴지통에 있어도 조회는 되고 결과에는 휴지통 메일이 없다
    conversation(b[0], trashed).andExpect(status().isOk()).andExpect(jsonPath("$", hasSize(3)));
  }

  @Test
  void conversation_otherUsersMessage_404() throws Exception {
    long[] b = mailboxWithFolders("exp-mine");
    long[] other = mailboxWithFolders("exp-theirs");
    long theirs = mail(other[1], other[2], "T-" + System.nanoTime(), 10);

    conversation(b[0], theirs).andExpect(status().isNotFound());
  }

  @Test
  void conversation_missingMessage_404() throws Exception {
    long[] b = mailboxWithFolders("exp-missing");

    conversation(b[0], 999_999_999L).andExpect(status().isNotFound());
  }

  /** 비활성(disabled_at) 계정의 메일은 기준 메일로 쓸 수 없다 — 404. */
  @Test
  void conversation_disabledAccount_404() throws Exception {
    long[] b = mailboxWithFolders("exp-disabled");
    long in1 = mail(b[1], b[2], "T-" + System.nanoTime(), 10);
    dsl.update(EMAIL_ACCOUNT)
        .set(EMAIL_ACCOUNT.DISABLED_AT, OffsetDateTime.now())
        .where(EMAIL_ACCOUNT.ID.eq(b[1]))
        .execute();

    conversation(b[0], in1).andExpect(status().isNotFound());
  }

  /** 앱이 보낸 메일(로컬 SENT)과 같은 Message-ID 의 서버 보낸편지함 사본은 한 번만 — 펼침 목록·목록 messageCount 모두. */
  @Test
  void conversation_appSentCopy_countedOnce() throws Exception {
    long[] b = mailboxWithFolders("exp-copy");
    long serverSentFolder =
        folderRepo.ensureServerSentFolder(b[1], "Sent Items").orElseThrow().id();
    String t = "T-" + System.nanoTime();
    long in1 = mail(b[1], b[2], t, 10);
    long appSent = mail(b[1], b[5], t, "app-" + System.nanoTime() + "@example.com", 20);
    String appMessageId =
        dsl.select(EMAIL_MESSAGE.MESSAGE_ID)
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ID.eq(appSent))
            .fetchOne(EMAIL_MESSAGE.MESSAGE_ID);
    // 서버 사본 — Message-ID 에 꺾쇠가 붙어도 같은 메일로 본다(MessageIds.bare)
    long copy = mail(b[1], serverSentFolder, t, "<" + appMessageId + ">", 21);

    conversation(b[0], in1)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        .andExpect(jsonPath("$[0].id").value(appSent))
        .andExpect(jsonPath("$[1].id").value(in1))
        .andExpect(jsonPath("$[?(@.id == " + copy + ")]").isEmpty());

    // Task 2 목록의 대화 수도 같은 픽스처에서 사본을 한 번만 센다
    mvc.perform(
            get("/api/v1/mail/accounts/{a}/messages", b[1])
                .param("view", "conversation")
                .header(
                    "Authorization", "Bearer " + jwt.generateAccessToken(b[0], "u-" + b[0], 1L)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(1)))
        .andExpect(jsonPath("$[0].conversation.messageCount").value(2));
    TenantContext.set(1L);
  }
}
