package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 공간을 넘는 이동·복사의 감사 로그(WP-3316) — 성공·거절이 남고, 같은 공간은 남지 않는다. */
class DriveSpaceTransferAuditTest extends DriveSpaceTransferTestSupport {

  private final ObjectMapper json = new ObjectMapper();

  /** 감사 행 하나. */
  private record Row(
      String action,
      String resource,
      String resourceId,
      String result,
      String error,
      JsonNode metadata) {}

  /** 그 사용자의 공간 이동·복사 감사 행(오래된 순). */
  private List<Row> rows(long userId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .selectFrom(AUDIT_LOG)
                .where(AUDIT_LOG.USER_ID.eq(userId))
                .and(AUDIT_LOG.ACTION_TYPE.startsWith("DRIVE_SPACE_"))
                .orderBy(AUDIT_LOG.ID)
                .fetch(
                    r ->
                        new Row(
                            r.getActionType(),
                            r.getResource(),
                            r.getResourceId(),
                            r.getResult(),
                            r.getErrorMessage(),
                            json.readTree(r.getMetadata().data()))));
  }

  private static List<Long> ids(JsonNode array) {
    return array.valueStream().map(JsonNode::asLong).toList();
  }

  private void member(long spaceId, long userId, String role) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .insertInto(DRIVE_SPACE_MEMBER)
                .set(DRIVE_SPACE_MEMBER.SPACE_ID, spaceId)
                .set(DRIVE_SPACE_MEMBER.USER_ID, userId)
                .set(DRIVE_SPACE_MEMBER.ROLE, role)
                .execute());
  }

  @Test
  void successAndRejectionAreRecorded() throws Exception {
    long moved = file(source, null, "m.txt");
    long copied = file(source, null, "c.txt");
    long folder = folder(source, null, "F");
    shareFile(moved, "EXTERNAL");

    transfers.bulkMove(owner, source, List.of(moved), List.of(), target, null, null);
    transfers.copyFile(owner, copied, target, null);
    transfers.copyFolder(owner, folder, target, null);
    // 대상에 같은 이름이 있어 이동이 늦게 거절된다 — 롤백돼도 거절 기록은 남는다.
    assertThatThrownBy(() -> transfers.moveFolder(owner, folder, target, null))
        .isInstanceOf(DriveDuplicateNameException.class);

    List<Row> rows = rows(owner);
    assertThat(rows)
        .extracting(Row::action, Row::result, Row::error)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple("DRIVE_SPACE_MOVE", "SUCCESS", null),
            org.assertj.core.groups.Tuple.tuple("DRIVE_SPACE_COPY", "SUCCESS", null),
            org.assertj.core.groups.Tuple.tuple("DRIVE_SPACE_COPY", "SUCCESS", null),
            org.assertj.core.groups.Tuple.tuple(
                "DRIVE_SPACE_MOVE", "FAILURE", "DriveDuplicateNameException"));
    assertThat(rows).allSatisfy(r -> assertThat(r.resource()).isEqualTo("drive"));
    assertThat(rows).extracting(Row::resourceId).containsOnly(String.valueOf(source));

    JsonNode move = rows.get(0).metadata();
    assertThat(move.get("sourceSpaceId").asLong()).isEqualTo(source);
    assertThat(move.get("targetSpaceId").asLong()).isEqualTo(target);
    assertThat(ids(move.get("fileIds"))).containsExactly(moved);
    assertThat(ids(move.get("folderIds"))).isEmpty();
    assertThat(move.get("revokedExternal").asInt()).isEqualTo(1);
    assertThat(move.get("revokedInternal").asInt()).isZero();
    assertThat(ids(rows.get(2).metadata().get("folderIds"))).containsExactly(folder);
    assertThat(folderPlace(folder).spaceId()).isEqualTo(source);
  }

  /** 감사 기록만으로 어디에 놓였고 무엇이 생겼는지 알 수 있어야 한다. */
  @Test
  void 대상_폴더와_복사로_생긴_항목이_남는다() throws Exception {
    long f = file(source, null, "c.txt");
    long d = folder(source, null, "F");
    long into = folder(target, null, "Into");

    long newFile = transfers.copyFile(owner, f, target, into).orElseThrow().id();
    long newFolder = transfers.copyFolder(owner, d, target, into).orElseThrow().id();
    transfers.moveFile(owner, f, target, null);

    List<Row> rows = rows(owner);
    assertThat(rows.get(0).metadata().get("targetFolderId").asLong()).isEqualTo(into);
    assertThat(ids(rows.get(0).metadata().get("createdFileIds"))).containsExactly(newFile);
    assertThat(rows.get(1).metadata().get("targetFolderId").asLong()).isEqualTo(into);
    assertThat(ids(rows.get(1).metadata().get("createdFolderIds"))).containsExactly(newFolder);
    // 루트로 옮기면 대상 폴더는 null 이고, 이동은 새 항목을 만들지 않는다.
    assertThat(rows.get(2).metadata().get("targetFolderId").isNull()).isTrue();
    assertThat(rows.get(2).metadata().has("createdFileIds")).isFalse();
  }

  @Test
  void 원본_권한에서_거절돼도_원본_공간으로_남는다() throws Exception {
    long viewer = user();
    member(source, viewer, "VIEWER");
    member(target, viewer, "EDITOR");
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    long stranger = user();

    assertThatThrownBy(() -> transfers.moveFile(viewer, f, target, null))
        .isInstanceOf(DriveForbiddenException.class);
    assertThatThrownBy(() -> transfers.copyFolder(viewer, d, target, null))
        .isInstanceOf(DriveForbiddenException.class);
    assertThatThrownBy(() -> transfers.copyFile(stranger, f, target, null))
        .isInstanceOf(DriveFileNotFoundException.class);

    assertThat(rows(viewer))
        .extracting(Row::action, Row::resourceId, Row::error)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple(
                "DRIVE_SPACE_MOVE", String.valueOf(source), "DriveForbiddenException"),
            org.assertj.core.groups.Tuple.tuple(
                "DRIVE_SPACE_COPY", String.valueOf(source), "DriveForbiddenException"));
    assertThat(rows(stranger)).extracting(Row::result).containsExactly("FAILURE");
  }

  @Test
  void 대상_권한_거절과_일괄_거절도_남는다() throws Exception {
    long editor = user();
    member(source, editor, "EDITOR");
    long f = file(source, null, "a.txt");

    assertThatThrownBy(() -> transfers.copyFile(editor, f, target, null))
        .isInstanceOf(DriveSpaceNotFoundException.class);
    assertThatThrownBy(
            () -> transfers.bulkMove(editor, source, List.of(f), List.of(), target, null, null))
        .isInstanceOf(DriveSpaceNotFoundException.class);

    assertThat(rows(editor))
        .extracting(Row::action, Row::result, Row::resourceId)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple(
                "DRIVE_SPACE_COPY", "FAILURE", String.valueOf(source)),
            org.assertj.core.groups.Tuple.tuple(
                "DRIVE_SPACE_MOVE", "FAILURE", String.valueOf(source)));
  }

  @Test
  void 같은_공간과_빈_선택은_남기지_않는다() throws Exception {
    long f = file(source, null, "a.txt");

    assertThat(transfers.moveFile(owner, f, source, null)).isEmpty();
    assertThat(transfers.copyFile(owner, f, null, null)).isEmpty();
    assertThat(transfers.bulkMove(owner, source, List.of(f), List.of(), source, null, null))
        .isEmpty();
    transfers.bulkMove(owner, source, List.of(), List.of(), target, null, null);

    assertThat(rows(owner)).isEmpty();
  }

  /** 감사 기록이 실패해도 호출자는 원래 거절 사유를 받는다. */
  @Test
  void 감사_기록_실패는_원래_예외를_바꾸지_않는다() {
    DriveSpaceTransferService service = mock(DriveSpaceTransferService.class);
    DriveSpaceTransferAudit audit = mock(DriveSpaceTransferAudit.class);
    DriveForbiddenException original = new DriveForbiddenException("거절");
    when(service.moveItems(anyLong(), anyLong(), any(), any(), anyLong(), isNull(), isNull()))
        .thenThrow(original);
    doThrow(new IllegalStateException("감사 실패")).when(audit).moveRejected(any(), any());

    assertThatThrownBy(
            () ->
                new DriveSpaceTransfers(service, audit)
                    .bulkMove(1L, 2L, List.of(3L), List.of(), 4L, null, null))
        .isSameAs(original);
    verify(audit).moveRejected(any(), any());
  }
}
