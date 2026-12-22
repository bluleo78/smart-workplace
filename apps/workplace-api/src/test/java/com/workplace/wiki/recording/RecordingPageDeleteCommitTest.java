package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.service.RecordingFileStorage;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 노트·공간 삭제가 롤백되면 녹음 파일이 남는지(WP-3232 Task 3, 회귀 고정) — 녹음 소리 파일은 삭제가 커밋된 뒤에만 지워져야 한다. 커밋되는 경우는 {@code
 * RecordingPipelineTest} 가 이미 본다.
 *
 * <p>{@code WikiSpaceDeleteCommitTest} 처럼 {@code @Transactional} 을 달지 않고, 삭제를 감싼 트랜잭션을 직접 롤백한다.
 */
class RecordingPageDeleteCommitTest extends IntegrationTestBase {

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired RecordingPolicyRepository policies;
  @Autowired WikiRecordingRepository recordings;
  @Autowired RecordingFileStorage files;

  private final List<Long> userIds = new ArrayList<>();
  private long owner;
  private long spaceId;
  private long rootId;
  private long childId;

  @BeforeEach
  void seed() {
    callInTenant(
        1L,
        () -> {
          owner = withMembership(TestFixtures.createHuman(baseDsl));
          userIds.add(owner);
          spaceId = spaceService.createTeamSpace(owner, "삭제-" + UUID.randomUUID()).id();
          rootId = pageService.create(owner, spaceId, new CreatePageRequest(null, "상위")).id();
          childId = pageService.create(owner, spaceId, new CreatePageRequest(rootId, "하위")).id();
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

  /** 하위 노트에 원본·변환한 소리가 있는 준비된 녹음을 넣는다. */
  private long readyOnChild() {
    return callInTenant(
        1L,
        () -> {
          long id = recordings.insertUploading(childId, owner, "회의.wav", 3);
          recordings.markConverting(id, store("audio/wav", ".wav"));
          recordings.insertSegment(id, store("audio/mp4", ".m4a"), 1000);
          recordings.markReady(id, "fake", false);
          return id;
        });
  }

  private long store(String mime, String suffix) {
    try {
      Path source = Files.createTempFile("page-delete-src-", suffix);
      Files.writeString(source, "audio");
      return files.store(owner, "회의" + suffix, mime, source);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  private List<Long> fileIds(long id) {
    return callInTenant(1L, () -> recordings.findFileIds(List.of(id)));
  }

  private List<Path> paths(List<Long> fileIds) {
    return callInTenant(1L, () -> fileIds.stream().map(f -> files.find(f).orElseThrow()).toList());
  }

  /** 테넌트 트랜잭션에서 삭제를 부르고 롤백한다. */
  private void deleteThenRollback(Runnable delete) {
    TenantContext.set(1L);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              st -> {
                delete.run();
                st.setRollbackOnly();
              });
    } finally {
      TenantContext.clear();
    }
  }

  private void assertKept(long id, List<Long> fileIds, List<Path> paths) {
    assertThat(callInTenant(1L, () -> baseDsl.fetchCount(WIKI_RECORDING, WIKI_RECORDING.ID.eq(id))))
        .isEqualTo(1);
    assertThat(callInTenant(1L, () -> baseDsl.fetchCount(FILE, FILE.ID.in(fileIds)))).isEqualTo(2);
    paths.forEach(p -> assertThat(p).exists());
  }

  @Test
  void 노트_삭제가_롤백되면_녹음_파일이_남는다() {
    long id = readyOnChild();
    List<Long> fileIds = fileIds(id);
    List<Path> paths = paths(fileIds);
    assertThat(paths).hasSize(2);

    deleteThenRollback(() -> pageService.delete(owner, rootId));

    assertKept(id, fileIds, paths);
  }

  @Test
  void 공간_삭제가_롤백되면_녹음_파일이_남는다() {
    long id = readyOnChild();
    List<Long> fileIds = fileIds(id);
    List<Path> paths = paths(fileIds);

    deleteThenRollback(() -> spaceService.deleteTeamSpace(owner, spaceId));

    assertKept(id, fileIds, paths);
  }
}
