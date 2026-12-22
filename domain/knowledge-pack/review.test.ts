import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { decideRound, type Review } from "./review";

const review:Review = {reviewId:"K7",version:1,scope:"both",customerGroupId:41,projectId:31,candidates:[
  {candidateKey:"A",kind:"customer",status:"pending"},
  {candidateKey:"B",kind:"commitment",status:"pending"},
  {candidateKey:"R",kind:"requirement",status:"pending"},
  {candidateKey:"T",kind:"task",status:"pending"},
  {candidateKey:"X",kind:"risk",status:"pending",version:0,conflict:true},
]};
const adopt = (candidateKey:string) => ({candidateKey,decision:"adopt"});
const round = (...decisions:unknown[]) => ({reviewId:"K7",expectedReviewVersion:1,requestId:randomUUID(),decisions});

it("preserves pending and deferred items and resumes only B",() => {
  const first = decideRound(review,round(adopt("A"),{candidateKey:"B",decision:"defer"},
    {...adopt("T"),requirementRef:{candidateKey:"R"}},adopt("R")),[]);
  expect(first.remaining).toEqual([{candidateKey:"B",status:"defer"},{candidateKey:"X",status:"pending"}]);
  const next:Review = {...review,version:2,candidates:review.candidates.map(c =>
    ({...c,status:first.decisions.find(d=>d.candidateKey===c.candidateKey)?.decision ?? c.status}))};
  const resume = {...round(adopt("B")),expectedReviewVersion:2};
  expect(decideRound(next,resume,[])).toMatchObject({customer:["B"],project:[],remaining:[{candidateKey:"X"}]});
  expect(() => decideRound(next,{...resume,decisions:[adopt("A")]},[])).toThrow();
  expect(() => decideRound(next,round(adopt("B")),[])).toThrow();
});

it("validates project-only subitems without requiring overview changes",() => {
  const task = {...adopt("T"),requirementRef:{id:101}};
  const row = {projectId:31,id:101,deleted:false,status:"in_progress"};
  expect(decideRound(review,round(task),[row]).project).toEqual(["T"]);
  for (const bad of [{deleted:true},{projectId:32},{status:"delivered"},{status:"proposed"}])
    expect(() => decideRound(review,round(task),[{...row,...bad}])).toThrow();
  for (const bad of [round(adopt("A"),adopt("A")),round({...adopt("X"),expectedVersion:0}),
    round({...adopt("T"),requirementRef:{candidateKey:"R"}}),round(adopt("T"))])
    expect(() => decideRound(review,bad,[])).toThrow();
  expect(decideRound(review,round({candidateKey:"X",decision:"reject",expectedVersion:0}),[]))
    .toMatchObject({customer:[],project:[]});
});
