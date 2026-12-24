package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.support.RowLockWaits;
import java.util.List;
import java.util.concurrent.Callable;
import org.jooq.Record;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;

/** 드라이브 쓰기가 잠금을 기다리는 사이 편집 권한을 잃는 경합 테스트의 공용 시드와 도우미(WP-3366). */
abstract class DrivePermissionRaceTestSupport extends DriveSpaceTransferTestSupport {

  @Autowired protected DriveSpaceRepository spaces;
  @Autowired protected DriveFolderRepository folderRepository;
  @Autowired protected DriveFileRepository fileRepository;

  /** 원본·대상 공간의 EDITOR — 쓰기를 요청하는 사람. */
  protected long editor;

  @BeforeEach
  void seedEditor() {
    editor = user();
    spaceService.addMember(owner, source, editor, "EDITOR");
    spaceService.addMember(owner, target, editor, "EDITOR");
  }

  /** change 를 하고 lock 을 쥔 채 멈춰, request 가 기다리는 것을 본 뒤 커밋하고 request 의 결과(값 또는 예외)를 돌려준다. */
  protected Object whileRequestWaits(Runnable lock, Runnable change, Callable<Object> request)
      throws Exception {
    return RowLockWaits.race(
        txManager,
        1L,
        () -> {
          change.run();
          lock.run();
        },
        request);
  }

  /** editor 를 공간 구성원에서 뺀다. */
  protected Runnable removeFrom(long spaceId) {
    return () -> spaceService.removeMember(owner, spaceId, editor);
  }

  /** editor 를 보기 권한으로 낮춘다. */
  protected Runnable downgradeIn(long spaceId) {
    return () -> spaceService.changeRole(owner, spaceId, editor, "VIEWER");
  }

  /** 원본 공간을 보관한다. */
  protected Runnable archiveSource() {
    return () -> spaces.setArchived(source, true);
  }

  /** 살아 있는 파일 행을 쥔다. */
  protected Runnable lockFile(long fileId) {
    return () -> fileRepository.lockActiveRow(fileId).orElseThrow();
  }

  /** 반환값 없는 요청 — 끝까지 가면 "done". */
  protected static Callable<Object> done(Runnable request) {
    return () -> {
      request.run();
      return "done";
    };
  }

  /** 요청이 lock 을 기다리는 사이 change 가 커밋되면 expected 로 거절되고, 두 공간의 폴더·파일이 그대로다. */
  protected void assertRejected(
      Runnable lock, Runnable change, Callable<Object> request, Class<?> expected)
      throws Exception {
    List<String> before = contents();

    Object result = whileRequestWaits(lock, change, request);

    assertThat(result).isInstanceOf(expected);
    assertThat(contents()).isEqualTo(before);
  }

  /** 두 공간의 폴더·파일 행(이름·위치·휴지통 여부). */
  protected List<String> contents() {
    return callInTenant(
        1L,
        () -> {
          List<String> rows =
              baseDsl
                  .select(
                      DRIVE_FOLDER.ID,
                      DRIVE_FOLDER.SPACE_ID,
                      DRIVE_FOLDER.PARENT_ID,
                      DRIVE_FOLDER.NAME,
                      DRIVE_FOLDER.TRASHED_AT)
                  .from(DRIVE_FOLDER)
                  .where(DRIVE_FOLDER.SPACE_ID.in(source, target))
                  .orderBy(DRIVE_FOLDER.ID)
                  .fetch(Record::toString);
          rows.addAll(
              baseDsl
                  .select(
                      DRIVE_FILE.ID,
                      DRIVE_FILE.SPACE_ID,
                      DRIVE_FILE.FOLDER_ID,
                      DRIVE_FILE.NAME,
                      DRIVE_FILE.TRASHED_AT)
                  .from(DRIVE_FILE)
                  .where(DRIVE_FILE.SPACE_ID.in(source, target))
                  .orderBy(DRIVE_FILE.ID)
                  .fetch(Record::toString));
          return rows;
        });
  }
}
