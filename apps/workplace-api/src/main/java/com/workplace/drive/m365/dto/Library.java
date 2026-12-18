package com.workplace.drive.m365.dto;

/** SharePoint 문서 라이브러리(= Graph drive) 한 개 — driveId 로 이후 항목을 연다. */
public record Library(String driveId, String name, String webUrl) {}
