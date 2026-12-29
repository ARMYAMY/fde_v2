import type { FactField } from "../../contracts/customerKnowledge";

type Fact = {key:string;field:FactField;value:string};
const text=(value:unknown)=>typeof value==="string" ? value.trim() : "";
function row(value:unknown):Record<string,unknown> {
  return value && typeof value==="object" && !Array.isArray(value) ? {...value} : {};
}

// Derive from the chosen visit fields, never interpret arbitrary model keys as archive fields.
export function visitFacts(data:object) {
  const record=row(data), facts:Fact[]=[];
  function add(field:FactField,value:string,index=0) {
    if (value && value.length<=5000) facts.push({key:"fact-"+field+"-"+index,field,value});
  }
  add("overview",text(record.customer_summary));
  const profile=row(record.customer_profile);
  const values=[["核心业务","core_business"],["关键约束","key_constraints"],["企业规模","size"],["地区","location"]]
    .map(([label,key])=>{
      const raw=profile[key];
      const value=Array.isArray(raw) ? raw.map(text).filter(Boolean).join("、") : text(raw);
      return value ? label+"："+value : "";
    }).filter(Boolean);
  add("profile",values.join("\n"));
  const groups=[
    ["pain","business_pain_points",["pain","impact"]],
    ["poc","priority_poc_scenarios",["name","goal"]],
    ["talk","talk_tracks",["script","scene"]],
    ["contact","stakeholders",["speaker","role"]],
  ] as const;
  for (const [field,key,props] of groups) {
    const entries=record[key];
    if (Array.isArray(entries)) entries.forEach((entry,i)=>{
      const item=row(entry);
      if (text(item[props[0]])) add(field,props.map(prop=>text(item[prop])).filter(Boolean).join(" · "),i);
    });
  }
  return facts;
}
