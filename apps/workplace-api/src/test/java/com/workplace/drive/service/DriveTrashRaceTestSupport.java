package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 휴지통 경합 테스트(WP-2547·WP-2551)의 공통 기반 — 사용자·공간 시드/정리와, 한쪽이 공간 잠금을 쥔 채 멈춘 사이 다른 쪽을 보내는 도우미, 상태 확인
 * 도우미를 모은다.
 */
abstract class DriveTrashRaceTestSupport extends IntegrationTestBase {

  @Autowired DriveFolderService folderService;
  @Autowired DriveTrashService trashService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileService fileService;
  @Autowired DriveBulkService bulkService;
  @Autowired DataSource dataSource;

  protected long ownerId;
  protected long spaceId;

  /** 팀 공간 이름 접두어 — 테스트별로 구분한다. */
  protected abstract String spacePrefix();

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    // WP-2730: 트랜잭션 밖(autocommit) 쓰기는 풀 커넥션의 남은 세션 GUC 로 RLS 가 걸리므로 테넌트 1 트랜잭션 안에서 넣는다.
    ownerId =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .insertInto(USER)
                    .set(USER.USERNAME, "tr_" + s)
                    .set(USER.PASSWORD, "pw")
                    .set(USER.NAME, "Tr" + s)
                    .set(USER.EMAIL, "tr_" + s + "@example.com")
                    .returning(USER.ID)
                    .fetchOne()
                    .getId());
    spaceId = spaceService.createTeamSpace(ownerId, spacePrefix() + s).id();
  }

  /**
   * 시드한 행을 지운다. (WP-2730: 테넌트 1 트랜잭션 안에서 지워, 풀 커넥션에 남은 다른 테넌트의 세션 GUC 에 RLS 가 속아 행이 남지 않게 한다. 두 번
   * 불러도 안전하다.)
   */
  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
          baseDsl
              .update(DRIVE_FOLDER)
              .setNull(DRIVE_FOLDER.PARENT_ID)
              .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
              .execute();
          baseDsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(spaceId)).execute();
          baseDsl
              .deleteFrom(DRIVE_SPACE_MEMBER)
              .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId))
              .execute();
          baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(ownerId)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(ownerId)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.eq(ownerId)).execute();
        });
    TenantContext.clear();
  }

  /**
   * 상태 확인 읽기를 테넌트 1 트랜잭션 안에서 한다(WP-2730). 트랜잭션 밖 baseDsl 읽기는 빌린 풀 커넥션의 세션 GUC(app.tenant_id)로 RLS 가
   * 걸려, 앞선 테스트가 다른 테넌트로 남긴 커넥션을 받으면 있는 행도 안 보인다(풀테스트의 fileExists 거짓 실패). 트랜잭션 시작 때 GUC 가 트랜잭션-로컬로
   * 주입되므로 세션 값과 무관해진다.
   */
  protected <T> T readInTenant(Supplier<T> read) {
    return callInTenant(1L, read);
  }

  /** 폴더가 휴지통에 있는지(삭제가 그대로 커밋됐는지) 본다. */
  protected boolean folderTrashed(long folderId) {
    return readInTenant(
        () ->
            baseDsl.fetchExists(
                baseDsl
                    .selectFrom(DRIVE_FOLDER)
                    .where(DRIVE_FOLDER.ID.eq(folderId))
                    .and(DRIVE_FOLDER.TRASHED_AT.isNotNull())));
  }

  /** 파일이 휴지통에 있는지 본다. */
  protected boolean fileTrashed(long id) {
    return readInTenant(
        () ->
            baseDsl.fetchExists(
                baseDsl
                    .selectFrom(DRIVE_FILE)
                    .where(DRIVE_FILE.ID.eq(id))
                    .and(DRIVE_FILE.TRASHED_AT.isNotNull())));
  }

  /**
   * 풀의 모든 커넥션의 세션 GUC(app.tenant_id)를 주어진 값으로 남긴다(WP-2730 재현·복원용). 다른 테스트가 세션 GUC 를 다른 테넌트로 남긴 상황을
   * 만든다. 풀 최대 크기만큼 커넥션을 한 스레드에서 한꺼번에 빌려 각각 set_config(..., false) 를 하므로, 풀 크기를 가정하지 않고 스레드·래치 대기 없이
   * 어느 커넥션을 받아도 같은 값이 된다(AgentWorkTestSupportTenantTest 와 같은 방식).
   */
  protected void pollutePoolSessionTenant(String tenantId) throws Exception {
    int poolSize = dataSource.unwrap(HikariDataSource.class).getMaximumPoolSize();
    List<Connection> held = new ArrayList<>();
    try {
      for (int i = 0; i < poolSize; i++) {
        Connection c = dataSource.getConnection();
        held.add(c);
        try (var st = c.prepareStatement("select set_config('app.tenant_id', ?, false)")) {
          st.setString(1, tenantId);
          st.execute();
        }
      }
    } finally {
      for (Connection c : held) {
        c.close();
      }
    }
  }

  /** 예외를 던질 수 있는 본문. */
  protected interface PollutedBody {
    void run() throws Exception;
  }

  /**
   * 풀의 모든 커넥션 세션 GUC 를 다른 테넌트(999)로 오염시킨 채 body 를 돌리고, 끝나면 늘 1 로 되돌린다. 오염 호출이 중간에 실패해 일부 커넥션만 바뀌었어도
   * 복원이 돌도록 오염도 try 안에 둔다. 앞선 실패가 있으면 복원 실패는 suppressed 로만 붙여 원래 실패가 보고되게 하고, 앞선 실패가 없을 때의 복원 실패는
   * 그대로 던진다 — 오염을 남겨 다음 테스트를 흔들지 않게.
   */
  protected void withPollutedSessionTenant(PollutedBody body) throws Exception {
    Throwable primary = null;
    try {
      pollutePoolSessionTenant("999");
      body.run();
    } catch (Exception | Error e) {
      primary = e;
      throw e;
    } finally {
      try {
        pollutePoolSessionTenant("1");
      } catch (Exception | Error restoreFailure) {
        if (primary == null) {
          throw restoreFailure;
        }
        primary.addSuppressed(restoreFailure);
      }
    }
  }

  protected long folder(Long parentId, String name) {
    return folderService.create(ownerId, spaceId, parentId, name).id();
  }

  /**
   * hold 를 트랜잭션 안에서 실행해 커밋 전에 멈춘 채 bAction 을 보내, B 가 잠금을 실제로 기다리는 것을 확인한 뒤 A 를 커밋시키고 B 의 결과(값 또는
   * 예외)를 돌려준다.
   */
  protected Object holdThenRun(Runnable hold, Runnable bAction) throws Exception {
    return RowLockWaits.race(
        txManager,
        1L,
        hold,
        () -> {
          bAction.run();
          return "done";
        });
  }

  /** 공간 루트에 파일을 올린 뒤 휴지통으로 보내고 그 id 를 돌려준다. */
  protected long uploadTrashed() throws Exception {
    long f =
        fileService
            .upload(
                ownerId,
                spaceId,
                null,
                new MockMultipartFile("file", "a.txt", "text/plain", "hello".getBytes()))
            .id();
    bulkService.bulkDelete(ownerId, spaceId, List.of(f), List.of());
    return f;
  }

  protected boolean folderExists(long id) {
    return readInTenant(
        () -> baseDsl.fetchExists(baseDsl.selectFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.ID.eq(id))));
  }

  protected boolean fileExists(long id) {
    return readInTenant(
        () -> baseDsl.fetchExists(baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(id))));
  }
}
