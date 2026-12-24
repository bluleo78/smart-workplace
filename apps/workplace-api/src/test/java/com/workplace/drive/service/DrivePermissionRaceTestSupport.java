package com.workplace.drive.service;

import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.support.RowLockWaits;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;

/** 드라이브 쓰기가 잠금을 기다리는 사이 편집 권한을 잃는 경합 테스트의 공용 시드와 도우미(WP-3366). */
abstract class DrivePermissionRaceTestSupport extends DriveSpaceTransferTestSupport {

  @Autowired protected DriveSpaceRepository spaces;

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
}
