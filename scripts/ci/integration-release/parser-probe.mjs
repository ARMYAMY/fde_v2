// Built with the actual production child-process adapter. This is a diagnostic,
// not a replacement parser or test-only implementation of document parsing.
import { parseInChildProcess } from "../../../api/services/documentParserProcess.ts";
const result = await parseInChildProcess(process.argv[2]);
process.stdout.write(JSON.stringify(result));
