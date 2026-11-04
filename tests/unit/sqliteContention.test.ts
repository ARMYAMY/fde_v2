import {expect,it} from "vitest";
import {claimOrYieldOnBusy} from "../../api/services/sqliteContention";

it.each(["SQLITE_BUSY","SQLITE_BUSY_SNAPSHOT","SQLITE_BUSY_TIMEOUT"])("yields a lease claim for %s including wrapped driver errors",code=>{
  expect(claimOrYieldOnBusy(()=>{throw {cause:{code}};})).toBeNull();
});
it.each([null,"failure",{code:"SQLITE_IOERR"},{code:"SQLITE_CONSTRAINT_UNIQUE"},{code:"SQLITE_ERROR"}])("does not swallow a non-contention error %#",error=>{
  try {claimOrYieldOnBusy(()=>{throw error;});throw Error("Expected original error");}
  catch(actual){expect(actual).toBe(error);}
});
it("returns successful results and bounds cause traversal",()=>{
  expect(claimOrYieldOnBusy(()=>42)).toBe(42);
  const error:{cause?:unknown}={};error.cause=error;
  expect(()=>claimOrYieldOnBusy(()=>{throw error;})).toThrow();
});
