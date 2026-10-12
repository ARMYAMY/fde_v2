import { parseDocumentFile } from "../services/documentParser";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  input += chunk;
});
process.stdin.on("end", async () => {
  try {
    const { filePath } = JSON.parse(input) as { filePath: string };
    const result = await parseDocumentFile(filePath);
    process.stdout.write(JSON.stringify({ ok: true, result }));
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    );
    process.exitCode = 1;
  }
});
