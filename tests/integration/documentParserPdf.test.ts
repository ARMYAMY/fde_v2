import fs from "node:fs";
import path from "node:path";
import {randomUUID,createHash} from "node:crypto";
import {build} from "esbuild";
import {beforeAll,afterAll,describe,it,expect} from "vitest";
import {parseInChildProcess} from "../../api/services/documentParserProcess";
import {isInvalidPdfStructure} from "@contracts/documentParsing";

const directory=path.join(process.env.FDE_TEST_ROOT!,"pdf-parser-"+randomUUID());
const previous=process.env.PROJECT_DOCUMENT_PARSER_PATH;
beforeAll(async()=>{
  fs.mkdirSync(directory);
  const worker=path.join(directory,"parser.mjs");
  await build({entryPoints:["api/workers/documentParserChild.ts"],bundle:true,platform:"node",format:"esm",target:"node20",outfile:worker,external:["@napi-rs/canvas","@napi-rs/canvas-*","pdfjs-dist","tesseract.js","@tesseract.js-data/*"],banner:{js:"import{createRequire}from'node:module';const require=createRequire(import.meta.url);"}});
  process.env.PROJECT_DOCUMENT_PARSER_PATH=worker;
},30_000);
afterAll(()=>{if(previous===undefined)delete process.env.PROJECT_DOCUMENT_PARSER_PATH;else process.env.PROJECT_DOCUMENT_PARSER_PATH=previous;});

function file(name:string,content:string){const p=path.join(directory,name);fs.writeFileSync(p,content,{flag:"wx"});return p;}
function textPdf(text:string){
  const stream=`BT /F1 12 Tf 20 60 Td (${text}) Tj ET`;
  const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let result="%PDF-1.4\n";const offsets=[0];
  objects.forEach((object,index)=>{offsets.push(Buffer.byteLength(result));result+=`${index+1} 0 obj\n${object}\nendobj\n`;});
  const xref=Buffer.byteLength(result);
  result+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset=>String(offset).padStart(10,"0")+" 00000 n ").join("\n")}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return result;
}
describe("real offline PDF parser child",()=>{
  it("rejects a header-and-footer placeholder without damaging its original or losing the PDF error",async()=>{
    const p=file("invalid-fixture.pdf","%PDF-1.4\nsynthetic placeholder, no pages or objects\n%%EOF\n");
    const digest=()=>createHash("sha256").update(fs.readFileSync(p)).digest("hex"),before=digest();
    let failure:unknown;
    try{await parseInChildProcess(p);}catch(error){failure=error;}
    expect(isInvalidPdfStructure(failure)).toBe(true);
    expect(digest()).toBe(before);
  },25_000);
  it("extracts a valid text-layer PDF through the same child without invoking OCR or a model",async()=>{
    const text="Synthetic invoice contains safe fixture text only.";
    const result=await parseInChildProcess(file("valid-fixture.pdf",textPdf(text)));
    expect(result.parserType).toBe("pdf_text");expect(result.pageCount).toBe(1);
    expect(result.text).toContain(text);expect(result.requiresReview).toBe(false);
    expect(result.locators).toEqual([expect.objectContaining({kind:"pdf",page:1})]);
  },25_000);
});
