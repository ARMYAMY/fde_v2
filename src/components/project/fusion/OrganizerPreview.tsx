import { useCallback, useMemo } from "react";
import { MaterialPreview } from "./LibraryDocuments";
import type { Material } from "./LibraryData";
import { readProjectMedia } from "./OverviewMedia";

export function OrganizerUploadPreview({
  file,
  userId,
  projectId,
  onClose,
}: {
  file: { id: string; name: string; previewContent?: string };
  userId: number;
  projectId: number;
  onClose: () => void;
}) {
  const loadBlob = useCallback(
    () => readProjectMedia(userId, projectId, file.id),
    [userId, projectId, file.id]
  );
  const item: Material = useMemo(
    () => ({
      id: file.id,
      name: file.name,
      stage: "",
      uploader: "",
      createdAt: "",
      size: null,
      ...(file.previewContent
        ? {
            local: {
              id: file.id,
              name: file.name,
              size: 0,
              mime: "",
              uploader: "",
              createdAt: "",
              previewContent: file.previewContent,
            },
          }
        : {}),
    }),
    [file.id, file.name, file.previewContent]
  );
  return (
    <MaterialPreview
      userId={userId}
      projectId={projectId}
      item={item}
      allowRaw
      onClose={onClose}
      loadBlob={loadBlob}
    />
  );
}
