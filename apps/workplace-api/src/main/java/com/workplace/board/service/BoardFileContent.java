package com.workplace.board.service;

import com.workplace.board.repository.BoardFileRepository;
import com.workplace.file.exception.FileBlobMissingException;
import com.workplace.file.storage.FileStore;
import java.nio.file.Path;

/** 내려줄 파일 — 저장소의 절대 경로와 응답 헤더에 쓸 값. */
public record BoardFileContent(Path path, String mimeType, String name, long sizeBytes) {

  /** 저장 값을 경로로 옮긴다. file 행은 있는데 저장소 객체가 없으면 404 다(스트리밍 도중의 500 대신). */
  static BoardFileContent of(long fileId, BoardFileRepository.StoredFile file, FileStore store) {
    if (!store.exists(file.storagePath())) {
      throw new FileBlobMissingException(fileId);
    }
    return new BoardFileContent(
        store.resolve(file.storagePath()), file.mimeType(), file.name(), file.sizeBytes());
  }
}
