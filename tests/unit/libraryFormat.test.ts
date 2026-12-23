import { expect, it } from "vitest";
import { verifiedLibraryMime } from "../../api/core/project/libraryFormat";

const html = (source: string) =>
  verifiedLibraryMime("html", Buffer.from(source));
const script = (body: string) =>
  '<html><script type="text/javascript">' + body + "</script></html>";

it("recognizes raw ZIP constants in inline libraries, including a mixed JS backspace escape", () => {
  const source = script(
    String.raw`const escaped="PK\x03\x04";` +
      'const local="PK\x03\x04", central="PK\x01\x02", end="PK\x05\x06";' +
      "const locator='PK\x06\x07', descriptor='PK\x07\\b';"
  );
  expect(
    Array.from(source).filter(char => char.charCodeAt(0) < 32)
  ).toHaveLength(9);
  expect(html(source)).toBe("text/html");
  expect(
    html(
      "<!doctype html><SCRIPT>const end=`PK\x06\x06`;</SCRIPT>" +
        script('let descriptor="PK\x07\x08";')
    )
  ).toBe("text/html");
});

it("accepts the exact mixed ZIP local header only in HTML script strings", () => {
  const marker = "PK\x03\\x04";
  expect(Buffer.from(marker).toString("hex")).toBe("504b035c783034");
  const source = script('const local="' + marker + '";');
  for (const ext of ["txt", "md"]) {
    expect(verifiedLibraryMime(ext, Buffer.from(source))).toBeUndefined();
  }
  expect(html(source)).toBe("text/html");
});

it("accepts a ZIP64 locator with a raw 06 byte followed by literal backslash-x07", () => {
  const marker = "PK\x06\\x07";
  expect(Buffer.from(marker).toString("hex")).toBe("504b065c783037");
  const source = script('const locator="' + marker + '";');
  expect(html(source)).toBe("text/html");
  for (const ext of ["txt", "md"]) {
    expect(verifiedLibraryMime(ext, Buffer.from(source))).toBeUndefined();
  }
});

it("keeps literal escape sequences and ordinary text formats compatible", () => {
  expect(html(script(String.raw`const local="PK\x03\x04";`))).toBe("text/html");
  for (const ext of ["md", "txt"]) {
    for (const encoding of ["utf8", "utf16le"] as const) {
      const text = Buffer.from("\uFEFF# 原文\t\r\n\f", encoding);
      expect(verifiedLibraryMime(ext, text)).toBe(
        ext === "md" ? "text/markdown" : "text/plain"
      );
    }
    expect(
      verifiedLibraryMime(ext, Buffer.from(script('const x="PK\x03\x04"')))
    ).toBeUndefined();
  }
});

it.each([
  ["mixed header outside script", '<html><p>"PK\x03\\x04"</p></html>'],
  ["unclosed script with mixed header", '<html><script>"PK\x03\\x04"'],
  ["unquoted mixed header", script("PK\x03\\x04")],
  ["mismatched quotes around mixed header", script("\"PK\x03\\x04'")],
  ["wrong header escape", script('"PK\x03\\x05"')],
  ["truncated header escape", script('"PK\x03\\x0"')],
  ["extra byte in mixed header", script('"PK\x03\\x040"')],
  ["control after mixed header", script('"PK\x03\\x04";\x00')],
  ["mixed locator outside script", '<html><p>"PK\x06\\x07"</p></html>'],
  ["unquoted mixed locator", script("PK\x06\\x07")],
  ["truncated locator escape", script('"PK\x06\\x0"')],
  ["different escaped byte", script('"PK\x06\\x08"')],
  ["extra byte in locator", script('"PK\x06\\x070"')],
  ["NUL after mixed locator", script('"PK\x06\\x07";\x00')],
  ["no HTML markup", '<script>"PK\x03\x04"</script>'],
  ["ordinary body", '<html><body>"PK\x03\x04"</body></html>'],
  ["outside a completed script", script("") + '"PK\x03\x04"'],
  ["in an attribute", '<html><script data-test="PK\x03\x04"></script></html>'],
  ["in a different element", '<html><scripted>"PK\x03\x04"</scripted></html>'],
  ["unterminated script", '<html><script>"PK\x03\x04"'],
  ["not quoted", script("PK\x03\x04")],
  ["unrelated pair", script('"PK\x01\x07"')],
  ["embedded NUL", script('"PK\x03\x04"; "bad\x00"')],
  ["unrelated binary after a valid block", script('"PK\x05\x06"') + "\x1f"],
  ["truncated signature", script('"PK\x03"')],
  ["embedded archive bytes", script('"PK\x03\x04\x14\x00"')],
])("rejects %s", (_, source) => expect(html(source)).toBeUndefined());

it("rejects invalid UTF-8 even alongside a recognized ZIP signature", () => {
  const bytes = Buffer.concat([
    Buffer.from(script('"PK\x03\x04"')),
    Buffer.from([0xc3, 0x28]),
  ]);
  expect(verifiedLibraryMime("html", bytes)).toBeUndefined();
});
