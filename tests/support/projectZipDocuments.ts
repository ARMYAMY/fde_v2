import { createZip } from "../../api/lib/minizip";
import * as XLSX from "xlsx";

// Synthetic documents only. Never inspect, convert or inflate a user's upload.
export function syntheticWorkbooks() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["ZIP fixture", 305]]), "Export");
  return {
    xls: Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "biff8" })),
    xlsx: Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" })),
  };
}

const schemas = "http://schemas.openxmlformats.org/";
const relationships = schemas + "officeDocument/2006/relationships";
const packageBase = schemas + "package/2006/";
const contentType = "application/vnd.openxmlformats-officedocument.";

function relationshipsXml(type: string, target: string) {
  return `<Relationships xmlns="${packageBase}relationships"><Relationship Id="rId1" Type="${relationships}/${type}" Target="${target}"/></Relationships>`;
}

function documentXml(path: string, type: string, body: string, slide?: string) {
  const types = `<Types xmlns="${packageBase}content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/${path}" ContentType="${contentType}${type}.main+xml"/>
    ${slide ? `<Override PartName="/ppt/slides/slide1.xml" ContentType="${contentType}presentationml.slide+xml"/>` : ""}
  </Types>`;
  const parts = [
    { name: "[Content_Types].xml", data: types },
    { name: "_rels/.rels", data: relationshipsXml("officeDocument", path) },
    { name: path, data: body },
  ];
  if (slide) parts.push(
    { name: "ppt/_rels/presentation.xml.rels", data: relationshipsXml("slide", "slides/slide1.xml") },
    { name: "ppt/slides/slide1.xml", data: slide }
  );
  return createZip(parts);
}

export function syntheticWordAndSlides() {
  const word = schemas + "wordprocessingml/2006/main";
  const ppt = schemas + "presentationml/2006/main";
  const drawing = schemas + "drawingml/2006/main";
  return {
    docx: documentXml("word/document.xml", "wordprocessingml.document",
      `<w:document xmlns:w="${word}"><w:body><w:p><w:r><w:t>ZIP fixture</w:t></w:r></w:p></w:body></w:document>`),
    pptx: documentXml("ppt/presentation.xml", "presentationml.presentation",
      `<p:presentation xmlns:p="${ppt}" xmlns:r="${relationships}">
        <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
        <p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>
      </p:presentation>`,
      `<p:sld xmlns:p="${ppt}" xmlns:a="${drawing}"><p:cSld name="ZIP fixture"><p:spTree>
        <p:nvGrpSpPr><p:cNvPr id="1" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="100000" y="100000"/><a:ext cx="5000000" cy="1000000"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>ZIP fixture</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld></p:sld>`),
  };
}
