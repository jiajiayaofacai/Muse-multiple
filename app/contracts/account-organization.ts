export interface AccountOrganizationDto {
  accountId: string;
  tags: string[];
  groupName: string | null;
  pinned: boolean;
  sortOrder: number;
}

export interface AccountOrganizationSnapshot {
  revision: number;
  entries: AccountOrganizationDto[];
}
