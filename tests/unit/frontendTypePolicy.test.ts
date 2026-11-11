import {describe,it,expect} from "vitest";
import {compareTypeIssues,typeIssueKey,type TypeIssue} from "../../scripts/ci/frontend-type-policy";
const issue:TypeIssue={file:"src/Example.tsx",code:2322,message:"Type 'string' is not assignable to type 'number'.",sourceLine:"  const value: number = text;"};
describe("frontend type debt regression policy",()=>{
  it("ignores only literal-union print order while still detecting changed members",()=>{
    const old={...issue,message:'Type string is not assignable to type "normal" | "key".'};
    expect(compareTypeIssues([old],[{...old,message:'Type string is not assignable to type "key" | "normal".'}]).added).toEqual([]);
    expect(compareTypeIssues([old],[{...old,message:'Type string is not assignable to type "key" | "other".'}]).added).toHaveLength(1);
  });
  it("accepts unchanged debt and whitespace-only diagnostic formatting",()=>{
    expect(compareTypeIssues([issue],[{...issue,message:"Type 'string' is not\nassignable to type 'number'.",sourceLine:issue.sourceLine.trim()}])).toEqual({added:[],resolvedCount:0});
  });
  it("rejects replacing an old error with a different error even when totals stay equal",()=>{
    const changed={...issue,message:"A different type error"};
    expect(compareTypeIssues([issue],[changed])).toEqual({added:[changed],resolvedCount:1});
  });
  it("counts duplicate fingerprints so another identical error cannot hide behind one allowance",()=>{
    expect(compareTypeIssues([issue],[issue,issue])).toEqual({added:[issue],resolvedCount:0});
  });
  it("permits fixing debt and handles an initially clean frontend",()=>{
    expect(compareTypeIssues([issue],[])).toEqual({added:[],resolvedCount:1});
    expect(compareTypeIssues([],[])).toEqual({added:[],resolvedCount:0});
    expect(compareTypeIssues([],[issue]).added).toEqual([issue]);
  });
  it("binds debt to its source location and code rather than accepting error-count ceilings",()=>{
    for(const changed of [{...issue,file:"src/Other.tsx"},{...issue,sourceLine:"const other: number = text;"},{...issue,code:9999}])expect(typeIssueKey(changed)).not.toBe(typeIssueKey(issue));
    expect(typeIssueKey({...issue,file:"src\\Example.tsx"})).toBe(typeIssueKey(issue));
  });
});
