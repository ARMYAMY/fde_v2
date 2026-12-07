import { assertTestEnvironment } from "./environment";
assertTestEnvironment(process.env, process.cwd());
const [
  { createApp },
  { issueAccessToken },
  { getSqliteClient },
  { createTRPCProxyClient, httpBatchLink },
  { default: superjson },
] = await Promise.all([
  import("../../api/app"),
  import("../../api/services/authToken"),
  import("../../api/queries/connection"),
  import("@trpc/client"),
  import("superjson"),
]);
const app = createApp();
const token = await issueAccessToken(1, 0);
const api = createTRPCProxyClient<import("../../api/router").AppRouter>({
  links: [
    httpBatchLink({
      url: "http://fixture.invalid/api/trpc",
      transformer: superjson,
      headers: { Authorization: `Bearer ${token}` },
      fetch: async (url, init) => app.fetch(new Request(String(url), init)),
    }),
  ],
});
try {
  if (process.argv[2] === "write") {
    const form = new FormData();
    form.set(
      "file",
      new File(
        [
          new Uint8Array(
            Buffer.from(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
              "base64"
            )
          ),
        ],
        "restart.png",
        { type: "image/png" }
      )
    );
    form.set("draftId", "18300000-0000-4000-8000-000000000001");
    form.set("key", "18300000-0000-4000-8000-000000000002");
    const response = await app.request("/api/project-architecture/1/uploads", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    if (!response.ok) throw Error(await response.text());
    await api.project.saveArchitecture.mutate({
      projectId: 1,
      draftId: "18300000-0000-4000-8000-000000000001",
      operationId: "18300000-0000-4000-8000-000000000003",
      expectedVersion: 0,
      system: ["18300000-0000-4000-8000-000000000002"],
      business: [],
    });
  } else if (process.argv[2] !== "read") throw Error("Unknown fixture action");
  const saved = await api.project.getArchitecture.query({ projectId: 1 });
  const image = await app.request(
    `/api/project-architecture/1/images/${saved.system[0].id}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!image.ok) throw Error(await image.text());
  console.log(
    JSON.stringify({
      version: saved.version,
      names: saved.system.map(i => i.name),
      bytes: Array.from(new Uint8Array(await image.arrayBuffer())),
    })
  );
} finally {
  getSqliteClient().close();
}
