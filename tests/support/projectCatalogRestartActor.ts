import { once } from "node:events";
import { assertTestEnvironment } from "./environment";

// Verify the synthetic database and directories before importing application code.
assertTestEnvironment(process.env, process.cwd());
const [
  { createApp },
  { serve },
  { issueAccessToken },
  { getSqliteClient },
  { createTRPCProxyClient, httpBatchLink },
  { default: superjson },
] = await Promise.all([
  import("../../api/app"),
  import("@hono/node-server"),
  import("../../api/services/authToken"),
  import("../../api/queries/connection"),
  import("@trpc/client"),
  import("superjson"),
]);
const server = serve({
  fetch: createApp().fetch,
  hostname: "127.0.0.1",
  port: 0,
});
if (!server.listening) await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string")
  throw Error("Missing test listener");
const port = address.port;

async function client(userId: number) {
  const token = await issueAccessToken(userId, 0);
  return createTRPCProxyClient<import("../../api/router").AppRouter>({
    links: [
      httpBatchLink({
        url: `http://127.0.0.1:${port}/api/trpc`,
        transformer: superjson,
        headers: { Authorization: `Bearer ${token}` },
      }),
    ],
  });
}

try {
  const oldOwner = await client(1);
  const newOwner = await client(2);
  if (process.argv[2] === "write") {
    await oldOwner.project.transferOwner.mutate({
      projectId: 1,
      ownerUserId: 2,
      expectedVersion: 0,
    });
    await newOwner.project.changeStage.mutate({
      projectId: 1,
      stageId: 1,
      expectedVersion: 1,
      reason: "合成测试",
    });
    await newOwner.project.changeBlocked.mutate({
      projectId: 1,
      blocked: true,
      expectedVersion: 2,
      reason: "合成测试",
    });
    for (const field of ["background", "objective", "scope", "acceptance"] as const) {
      const current = await newOwner.project.get.query({projectId:1});
      await newOwner.project.update.mutate({
        projectId:1, expectedVersion:current.project.version, [field]:"重启验收-"+field,
      });
    }
    await newOwner.project.createKeyItem.mutate({projectId:1,key:"13900000-0000-4000-8000-000000000001",text:"重启事项一"});
    await newOwner.project.createKeyItem.mutate({projectId:1,key:"13900000-0000-4000-8000-000000000002",text:"重启事项二"});
    await newOwner.project.saveTechStack.mutate({
      projectId: 1, expectedVersion: 0, operationId: "18400000-0000-4000-8000-000000000010",
      rows: [
        { id: "18400000-0000-4000-8000-000000000002", item: "后端", selection: "Node", version: "24", purpose: "接口" },
        { id: "18400000-0000-4000-8000-000000000001", item: "数据库", selection: "", version: "", purpose: "" },
      ],
    });
  } else if (process.argv[2] !== "read") {
    throw Error("Unknown synthetic restart action");
  }
  const detail = await newOwner.project.get.query({ projectId: 1 });
  const previous = await oldOwner.project.get.query({ projectId: 1 });
  console.log(
    JSON.stringify({
      techStack: await oldOwner.project.getTechStack.query({ projectId: 1 }),
      keyItems: (await oldOwner.project.listKeyItems.query({projectId:1})).map(item=>item.text),
      overview: Object.fromEntries(["background", "objective", "scope", "acceptance"].map(field => [field, detail.project[field as "acceptance"]])),
      ownerUserId: detail.project.ownerUserId,
      stageId: detail.project.stageId,
      status: detail.project.status,
      isBlocked: detail.project.isBlocked,
      version: detail.project.version,
      canManage: detail.abilities.canManage,
      previousCanManage: previous.abilities.canManage,
      members: detail.members.map(member => member.userId).sort(),
    })
  );
} finally {
  await new Promise<void>((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve()))
  );
  getSqliteClient().close();
}
