export const libraryBatchLimit = 20;
export type LibraryOperationState = "pending" | "saved" | "failed";
export type LibraryOperation = {
  operationId: string; state: LibraryOperationState;
  sourceDocumentId?: number; duplicate?: boolean;
};
