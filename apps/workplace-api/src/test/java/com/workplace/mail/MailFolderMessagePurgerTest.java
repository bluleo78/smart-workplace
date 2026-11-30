package com.workplace.mail;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.tables.EmailContent.EMAIL_CONTENT;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.dto.ContentSource;
import com.workplace.mail.dto.ParsedMessage;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.service.MailFolderMessagePurger;
import com.workplace.support.IntegrationTestBase;
import com.workplace.user.dto.UserKind;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 폴더 메일 묶음 삭제기 통합 테스트(WP-2206) — 묶음 크기보다 큰 폴더를 비우고, 공유 content 는 마지막 참조가 사라질 때까지 남는지 본다.
 *
 * <p>데이터를 커밋한 뒤 AfterEach 에서 전량 정리한다({@link MailContentGcIntegrationTest} 와 같은 방식).
 */
class MailFolderMessagePurgerTest extends IntegrationTestBase {

  private static final long TENANT_ID = 1L;

  @Autowired private MailFolderMessagePurger purger;
  @Autowired private EmailContentRepository contentRepo;
  @Autowired private EmailMessageRepository messageRepo;
  @Autowired private DSLContext dsl;

  private final List<Long> userIds = new ArrayList<>();
  private final List<Long> accountIds = new ArrayList<>();
  private final List<Long> folderIds = new ArrayList<>();
  private final List<Long> contentIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    TenantContext.set(TENANT_ID);
  }

  @AfterEach
  void tearDown() {
    cleanupInTenant(
        TENANT_ID,
        () -> {
          for (Long fid : folderIds) {
            dsl.deleteFrom(EMAIL_MESSAGE).where(EMAIL_MESSAGE.FOLDER_ID.eq(fid)).execute();
          }
          for (Long fid : folderIds) {
            dsl.deleteFrom(EMAIL_FOLDER).where(EMAIL_FOLDER.ID.eq(fid)).execute();
          }
          for (Long aid : accountIds) {
            dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(aid)).execute();
          }
          for (Long cid : contentIds) {
            dsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(cid)).execute();
          }
        });
    for (Long uid : userIds) {
      dsl.deleteFrom(USER).where(USER.ID.eq(uid)).execute();
    }
    userIds.clear();
    accountIds.clear();
    folderIds.clear();
    contentIds.clear();
    TenantContext.clear();
  }

  // ---- 시드 헬퍼 ----

  private ParsedMessage msg(String messageId) {
    return new ParsedMessage(
        0L,
        messageId,
        messageId,
        null,
        null,
        "from@test.local",
        "From",
        "to@test.local",
        null,
        "subject-purge",
        null,
        null,
        false,
        false,
        null,
        null,
        null,
        List.of());
  }

  /** 계정 하나를 만든다. 트랜잭션 안에서 부른다. */
  private long insertAccount() {
    String suffix = String.valueOf(System.nanoTime());
    Long uid =
        dsl.insertInto(USER, USER.USERNAME, USER.NAME, USER.EMAIL, USER.PASSWORD, USER.KIND)
            .values(
                "purge-user-" + suffix,
                "Purge User",
                "purge-" + suffix + "@test.local",
                "pw",
                UserKind.HUMAN)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    userIds.add(uid);
    Long accId =
        dsl.insertInto(
                EMAIL_ACCOUNT,
                EMAIL_ACCOUNT.USER_ID,
                EMAIL_ACCOUNT.EMAIL_ADDRESS,
                EMAIL_ACCOUNT.TENANT_ID,
                EMAIL_ACCOUNT.AI_ENABLED)
            .values(uid, "purge-" + suffix + "@test.local", TENANT_ID, false)
            .returning(EMAIL_ACCOUNT.ID)
            .fetchOne()
            .getId();
    accountIds.add(accId);
    return accId;
  }

  private long insertFolder(long accountId, String name) {
    Long fid =
        dsl.insertInto(
                EMAIL_FOLDER, EMAIL_FOLDER.ACCOUNT_ID, EMAIL_FOLDER.NAME, EMAIL_FOLDER.TENANT_ID)
            .values(accountId, name, TENANT_ID)
            .returning(EMAIL_FOLDER.ID)
            .fetchOne()
            .getId();
    folderIds.add(fid);
    return fid;
  }

  private long insertContent(String key) {
    long cid =
        contentRepo.findOrCreate(TENANT_ID, msg("<purge-" + key + "@corp>"), ContentSource.GRAPH);
    contentIds.add(cid);
    return cid;
  }

  /** 메일 한 통을 넣는다. contentId 가 null 이면 content 없는 메일. */
  private void insertMessage(long accountId, long folderId, Long contentId, int seq) {
    String suffix = System.nanoTime() + "-" + seq;
    dsl.insertInto(
            EMAIL_MESSAGE,
            EMAIL_MESSAGE.ACCOUNT_ID,
            EMAIL_MESSAGE.FOLDER_ID,
            EMAIL_MESSAGE.THREAD_ID,
            EMAIL_MESSAGE.MESSAGE_ID,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_MESSAGE.SEEN,
            EMAIL_MESSAGE.HAS_ATTACHMENT,
            EMAIL_MESSAGE.CONTENT_ID,
            EMAIL_MESSAGE.TENANT_ID)
        .values(
            accountId,
            folderId,
            "<thread-purge-" + suffix + ">",
            "<purge-" + suffix + "@test.local>",
            "from@test.local",
            false,
            false,
            contentId,
            TENANT_ID)
        .execute();
  }

  private int countMessages(long folderId) {
    Integer n =
        new TransactionTemplate(txManager)
            .execute(status -> dsl.fetchCount(EMAIL_MESSAGE, EMAIL_MESSAGE.FOLDER_ID.eq(folderId)));
    return n == null ? 0 : n;
  }

  private boolean contentExists(long contentId) {
    Boolean exists =
        new TransactionTemplate(txManager)
            .execute(
                status ->
                    dsl.fetchExists(
                        dsl.selectOne().from(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(contentId))));
    return Boolean.TRUE.equals(exists);
  }

  // ---- 테스트 ----

  /** 묶음(2)보다 큰 폴더(5통)를 비운다. 다른 폴더가 참조하는 content 는 남고, 이 폴더만 쓰던 content 는 지워진다. */
  @Test
  void purgeInBatches_batchSmallerThanFolder_emptiesFolder_keepsSharedContentUntilLastRef() {
    long[] ids = new long[8]; // [account, folderA, folderB, X, Y, onlyA1, onlyA2, onlyA3]
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              long acc = insertAccount();
              long a = insertFolder(acc, "A");
              long b = insertFolder(acc, "B");
              long x = insertContent("x");
              long y = insertContent("y");
              long o1 = insertContent("o1");
              long o2 = insertContent("o2");
              long o3 = insertContent("o3");
              insertMessage(acc, a, x, 1); // X 공유(첫 메일)
              insertMessage(acc, a, o1, 2);
              insertMessage(acc, a, y, 3); // Y 는 폴더 B 도 참조
              insertMessage(acc, a, o2, 4);
              insertMessage(acc, a, x, 5); // X 공유(마지막 메일)
              insertMessage(acc, b, y, 6);
              ids[0] = acc;
              ids[1] = a;
              ids[2] = b;
              ids[3] = x;
              ids[4] = y;
              ids[5] = o1;
              ids[6] = o2;
              ids[7] = o3;
            });
    // o3 는 메일이 없는 고아라 이 테스트의 대상이 아니다 — 지워지지 않아야 한다(deleteOrphans 는 영향받은 id 만 본다).

    int deleted = purger.purgeInBatches(ids[0], ids[1], 2);

    assertThat(deleted).isEqualTo(5);
    assertThat(countMessages(ids[1])).isZero();
    assertThat(countMessages(ids[2])).isEqualTo(1);
    assertThat(contentExists(ids[3])).as("X 는 A 의 두 메일만 참조 — 사라진다").isFalse();
    assertThat(contentExists(ids[4])).as("Y 는 폴더 B 가 아직 참조 — 남는다").isTrue();
    assertThat(contentExists(ids[5])).as("A 전용 content").isFalse();
    assertThat(contentExists(ids[6])).as("A 전용 content").isFalse();
    assertThat(contentExists(ids[7])).as("o3 는 메일 없는 고아 — 이 폴더 삭제가 건드리지 않는다").isTrue();
  }

  /**
   * 같은 content 를 쓰는 두 메일이 서로 다른 묶음(크기 1)에 지워질 때, 첫 묶음 뒤에도 content 가 남고 마지막 묶음 뒤에야 사라진다. 폴더에 그 두 메일만
   * 두고 묶음 크기를 1 로 직접 호출해, 어느 메일이 먼저 지워지든 두 묶음으로 갈리게 만든다(결정적).
   */
  @Test
  void deleteByFolderBatch_sharedContentAcrossBatches_survivesUntilLastRef() {
    long[] ids = new long[3]; // [account, folder, x]
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              ids[0] = insertAccount();
              ids[1] = insertFolder(ids[0], "SHARED");
              ids[2] = insertContent("shared-x");
              insertMessage(ids[0], ids[1], ids[2], 1);
              insertMessage(ids[0], ids[1], ids[2], 2);
            });

    int first =
        new TransactionTemplate(txManager)
            .execute(status -> messageRepo.deleteByFolderBatch(ids[0], ids[1], 1));
    assertThat(first).isEqualTo(1);
    assertThat(contentExists(ids[2])).as("아직 다른 메일이 참조 — 남는다").isTrue();

    int second =
        new TransactionTemplate(txManager)
            .execute(status -> messageRepo.deleteByFolderBatch(ids[0], ids[1], 1));
    assertThat(second).isEqualTo(1);
    assertThat(contentExists(ids[2])).as("마지막 참조가 사라졌다 — 지워진다").isFalse();
  }

  @Test
  void purgeInBatches_emptyFolder_returnsZero() {
    long[] ids = new long[2];
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              ids[0] = insertAccount();
              ids[1] = insertFolder(ids[0], "EMPTY");
            });

    int deleted = purger.purgeInBatches(ids[0], ids[1], 2);

    assertThat(deleted).isZero();
  }

  /** content_id 가 null 인 메일도 지워지고, null 이 content 정리에 새어 들어가 오류를 내지 않는다. */
  @Test
  void purgeInBatches_nullContentId_deleted() {
    long[] ids = new long[2];
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              ids[0] = insertAccount();
              ids[1] = insertFolder(ids[0], "NULLC");
              insertMessage(ids[0], ids[1], null, 1);
              insertMessage(ids[0], ids[1], null, 2);
              insertMessage(ids[0], ids[1], null, 3);
            });

    int deleted = purger.purgeInBatches(ids[0], ids[1], 2);

    assertThat(deleted).isEqualTo(3);
    assertThat(countMessages(ids[1])).isZero();
  }
}
