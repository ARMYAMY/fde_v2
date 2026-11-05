import {EventEmitter} from "node:events";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
const spawnMock=vi.hoisted(()=>vi.fn());
vi.mock("node:child_process",()=>({spawn:spawnMock}));
import {parseInChildProcess} from "./documentParserProcess";
let child:any;
beforeEach(()=>{
 vi.useFakeTimers();child=new EventEmitter();
 child.stdout=Object.assign(new EventEmitter(),{setEncoding:vi.fn()});
 child.stderr=Object.assign(new EventEmitter(),{setEncoding:vi.fn()});
 child.stdin=Object.assign(new EventEmitter(),{end:vi.fn(),destroy:vi.fn()});
 child.kill=vi.fn(()=>true);spawnMock.mockReturnValue(child);
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.clearAllMocks();});
describe("parser subprocess containment",()=>{
 it("does not inherit model keys, signing keys, shell injection settings or arbitrary test variables",async()=>{
  vi.stubEnv("NODE_ENV","production");vi.stubEnv("APP_SECRET","synthetic");vi.stubEnv("LLM_API_KEY","synthetic");vi.stubEnv("NODE_OPTIONS","--inspect");vi.stubEnv("FDE_TEST_ROOT","synthetic");
  const result=parseInChildProcess("fixture.pdf"),options=spawnMock.mock.calls[0][2];
  for(const key of ["APP_SECRET","LLM_API_KEY","NODE_OPTIONS","FDE_TEST_ROOT"])expect(options.env[key]).toBeUndefined();
  child.stdout.emit("data",JSON.stringify({ok:true,result:{text:"synthetic"}}));child.emit("close",0);
  expect(await result).toEqual({text:"synthetic"});expect(vi.getTimerCount()).toBe(0);
 });
 it("kills oversized stderr and rejects deterministically",async()=>{
  const result=parseInChildProcess("fixture.pdf"),failure=expect(result).rejects.toThrow("DOCUMENT_PARSE_OUTPUT_LIMIT");
  child.stderr.emit("data","x".repeat(65_537));await failure;
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");expect(vi.getTimerCount()).toBe(0);
 });
 it("kills the timed out child, clears timers and handles a late stdin error",async()=>{
  const result=parseInChildProcess("fixture.pdf"),failure=expect(result).rejects.toThrow("DOCUMENT_PARSE_TIMEOUT");
  await vi.advanceTimersByTimeAsync(600_000);await failure;
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(()=>child.stdin.emit("error",Error("EPIPE"))).not.toThrow();
  child.emit("close",null);expect(vi.getTimerCount()).toBe(0);
 });
});
