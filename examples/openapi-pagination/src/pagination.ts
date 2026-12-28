export const byNextPage = ({ lastPage }: { lastPage: { nextPage?: number | null } }) =>
  lastPage.nextPage ?? null;
export const byNextCursor = ({ lastPage }: { lastPage: { nextCursor?: string | null } }) =>
  lastPage.nextCursor ?? null;
