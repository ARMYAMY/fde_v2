import { useEffect, useState } from "react";
import type { Diagram } from "./OverviewData";
import { readArchitectureImage } from "./OverviewMedia";
import { architectureImageUrl } from "./useArchitecture";

export function ArchitectureImage({
  item,
  file,
  projectId,
  userId,
  remote = false,
}: {
  item: Diagram;
  file?: File;
  projectId: number;
  userId: number;
  remote?: boolean;
}) {
  const [source, setSource] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    setSource("");
    setFailed(false);
    if (remote && !file) {
      setSource(architectureImageUrl(projectId, item.id));
      return;
    }
    void (async () => {
      try {
        const blob =
          file ?? (await readArchitectureImage(userId, projectId, item.id));
        if (active && blob) {
          objectUrl = URL.createObjectURL(blob);
          setSource(objectUrl);
        }
      } catch {
        if (active) setFailed(true);
      }
    })();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file, remote, item.id, userId, projectId]);
  return source && !failed ? (
    <img
      src={source}
      alt={item.name}
      onError={() => setFailed(true)}
      className="h-full max-h-[70vh] w-full object-contain"
    />
  ) : (
    <span className="text-sm text-zinc-500">
      {failed ? "图片暂时无法读取：" : ""}
      {item.name}
    </span>
  );
}
