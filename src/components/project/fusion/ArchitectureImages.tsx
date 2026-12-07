import { useEffect, useState } from "react";
import type { Diagram } from "./OverviewData";
import { readArchitectureImage } from "./OverviewMedia";
import { architectureImageUrl } from "./useArchitecture";

type PictureProps = {
  item: Diagram;
  file?: File;
  projectId: number;
  userId: number;
  remote?: boolean;
};

export function ArchitectureImage(props: PictureProps) {
  // Each immutable image/draft owns its resource state. Changing the resource
  // remounts the loader instead of resetting React state inside an effect.
  const identity = `${props.userId}:${props.projectId}:${props.item.id}:${props.remote && !props.file ? "remote" : "local"}:${props.file?.lastModified ?? ""}`;
  return <Picture key={identity} {...props} />;
}

function Picture({ item, file, projectId, userId, remote = false }: PictureProps) {
  const [localSource, setLocalSource] = useState("");
  const [failed, setFailed] = useState(false);
  const source = remote && !file
    ? architectureImageUrl(projectId, item.id)
    : localSource;
  useEffect(() => {
    if (remote && !file) return;
    let active = true;
    let objectUrl = "";
    void (async () => {
      try {
        const blob =
          file ?? (await readArchitectureImage(userId, projectId, item.id));
        if (active && blob) {
          objectUrl = URL.createObjectURL(blob);
          setLocalSource(objectUrl);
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
