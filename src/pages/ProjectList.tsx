import { useState } from "react";
import { Link } from "react-router";
import { Plus, Loader2, Search } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PlanEntrance } from "@/components/project/fusion/PlanEntrance";
import { CatalogRow } from "@/components/project/fusion/CatalogRow";
import {
  useProjectCatalog,
  useProjectSessionSync,
  presentationValues,
  type Presentation,
} from "@/components/project/fusion/catalog";
import { readProjectLocal } from "@/components/project/fusion/localState";
import "@/components/project/fusion/project.css";
import "@/components/project/fusion/ProjectShell.css";
import "@/components/project/fusion/ShellIntegration.css";

export default function ProjectList() {
  useProjectSessionSync();
  const { user } = useAuth();
  const [term, setTerm] = useState("");
  const [scope, setScope] = useState("all");
  const mine = scope === "mine";
  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const catalog = useProjectCatalog(
    user?.id,
    flags.data?.projectSpace === true
  );
  if (flags.isError)
    return (
      <p role="alert">
        项目空间加载失败。
        <Button variant="link" onClick={() => void flags.refetch()}>
          重试
        </Button>
      </p>
    );
  if (!flags.isLoading && !flags.data?.projectSpace)
    return <h1 className="py-20 text-center">项目空间尚未开放</h1>;
  const termLower = term.trim().toLocaleLowerCase();
  const removed = (id: number) =>
    user &&
    readProjectLocal<Presentation>(user.id, id, "presentation", {}).removedAt;
  const hasRemoved = catalog.data?.some(
    row => row.abilities.canManage && removed(row.project.id)
  );
  const filtered = (catalog.data ?? []).filter(detail => {
    const { project } = detail;
    if (
      !!removed(project.id) !== (scope === "removed") ||
      (scope === "removed" && !detail.abilities.canManage)
    )
      return false;
    if (
      !project.name.toLocaleLowerCase().includes(termLower) &&
      !project.code.toLocaleLowerCase().includes(termLower)
    )
      return false;
    if (!mine) return true;
    if (!user) return false;
    const shown = presentationValues(
      detail,
      readProjectLocal<Presentation>(user.id, project.id, "presentation", {})
    );
    return (
      shown.ownerId === user.id ||
      project.ownerUserId === user.id ||
      detail.members.some(member => member.userId === user.id)
    );
  });
  return (
    <section className="fusion fusion-catalog-page">
      <header className="p1-heading">
        <div>
          <h1>项目</h1>
        </div>
        <div className="p1-actions">
          <Button asChild>
            <Link to="/process-recording">
              从知识包创建或关联 <Plus size={15} />
            </Link>
          </Button>
        </div>
      </header>
      <div className="p1-list-toolbar">
        <label className="p1-search">
          <Search size={16} />
          <Input
            aria-label="搜索项目"
            placeholder="搜索项目名称或编号"
            value={term}
            onChange={event => setTerm(event.target.value)}
          />
        </label>
        <select
          className="p1-select"
          aria-label="项目列表范围"
          value={scope}
          onChange={event => setScope(event.target.value)}
        >
          <option value="all">全部项目</option>
          <option value="mine">我的项目</option>
          {hasRemoved && <option value="removed">本机已移除</option>}
        </select>
        {catalog.data && <span aria-live="polite">{filtered.length}项</span>}
      </div>
      <div className="p1-panel">
        {flags.isLoading || catalog.isLoading ? (
          <p className="fusion-empty" role="status">
            <Loader2 className="inline animate-spin" size={18} /> 加载项目中…
          </p>
        ) : catalog.isError ? (
          <p className="fusion-empty" role="alert">
            项目列表未能加载。
            <Button variant="link" onClick={() => void catalog.refetch()}>
              重试
            </Button>
          </p>
        ) : !filtered.length ? (
          <p className="fusion-empty">暂无符合条件的项目</p>
        ) : (
          <PlanEntrance
            role="table"
            aria-label="项目总览列表"
            className="p5-project-list p5-project-list-three-columns p5-project-list-people"
            items=".p5-project-list-row"
            motionKey={scope}
          >
            <div className="p5-project-list-head" role="row">
              {["项目 / 客户", "当前阶段", "项目负责人", "项目成员"].map(
                title => (
                  <span role="columnheader" key={title}>
                    {title}
                  </span>
                )
              )}
            </div>
            {filtered.map(detail =>
              scope === "removed" ? (
                <div role="row" key={detail.project.id}>
                  <div role="cell" className="p-3">
                    <Link
                      className="underline"
                      to={"/projects/" + detail.project.id}
                    >
                      {detail.project.name} · 查看并恢复
                    </Link>
                  </div>
                </div>
              ) : (
                <CatalogRow
                  key={detail.project.id}
                  detail={detail}
                  mine={mine}
                  userId={user!.id}
                />
              )
            )}
          </PlanEntrance>
        )}
      </div>
    </section>
  );
}
