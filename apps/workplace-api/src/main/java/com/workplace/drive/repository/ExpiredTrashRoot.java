package com.workplace.drive.repository;

/** 만료 정리 후보 — 공간 잠금 순서를 정하려고 공간 id 를 함께 든다(WP-2551). 폴더·파일 레포가 같이 쓴다. */
public record ExpiredTrashRoot(long id, long spaceId) {}
