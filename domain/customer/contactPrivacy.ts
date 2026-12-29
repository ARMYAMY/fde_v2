const COMPOUND_SURNAMES = new Set(
  "欧阳 司马 上官 诸葛 夏侯 皇甫 尉迟 公孙 慕容 司徒 司空 令狐 宇文 长孙 南宫 东方 西门 独孤 端木 赫连 澹台 钟离 申屠 闻人 万俟 第五 百里 呼延 轩辕 拓跋".split(" "),
);
const INNER_BRACKETS = /[（(【[]([^（）()【】[\]]*)[）)】\]]/g;
const ALIAS_SEPARATOR = /[、,，;；/|｜]+/;

function nameParts(value: string) {
  const aliases: string[] = [];
  let primary = value.trim();
  for (;;) {
    const next = primary.replace(INNER_BRACKETS, (_match, alias: string) => {
      aliases.push(...alias.split(ALIAS_SEPARATOR));
      return "";
    });
    if (next === primary) break;
    primary = next;
  }
  const [name, ...otherNames] = primary.split(ALIAS_SEPARATOR);
  return { primary: name.trim(), aliases: [...aliases, ...otherNames] };
}

export function maskContactName(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const primary = nameParts(trimmed).primary;
  const characters = Array.from(primary);
  if (!characters.length) return "匿名联系人";
  const pair = characters.slice(0, 2).join("");
  return `${COMPOUND_SURNAMES.has(pair) ? pair : characters[0]}**`;
}

function canonicalName(value: string) {
  return value.replace(/\s+/g, "").replace(/[（(【[]/g, "(")
    .replace(/[）)】\]]/g, ")").replace(/[、,，;；/|｜]/g, ",");
}

function namePattern(value: string) {
  return value.trim().split(/(\s+|[（）()【】[\]、,，;；/|｜])/).map(part => {
    if (/^\s+$/.test(part)) return "\\s*";
    if (/^[（(【[]$/.test(part)) return "\\s*[（(【\\[]\\s*";
    if (/^[）)】\]]$/.test(part)) return "\\s*[）)】\\]]";
    if (ALIAS_SEPARATOR.test(part)) return "\\s*[、,，;；/|｜]\\s*";
    return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("");
}

function stableField(key: string) {
  return /^(?:id|ids|key|keys|slug|url|href|token|hash|fingerprint|version|customerName|customerGroupName|normalizedName)$/i.test(key)
    || /(?:Id|Ids|Key|Keys|Token|Hash|Version)$/.test(key)
    || /_(?:id|ids|key|keys|token|hash|version)$/.test(key);
}

/** Known names only; unknown people and single-character aliases need explicit name fields. */
export function createContactNameProjection(names: readonly string[]): {
  text(value: string): string;
  project<T>(value: T): T;
  projectContent<T>(value: T): T;
} {
  const replacements = new Map<string, { spellings: Set<string>; masked: string }>();
  for (const name of names) {
    const masked = maskContactName(name);
    const { primary, aliases } = nameParts(name);
    for (const known of [name, primary, ...aliases]) {
      const key = canonicalName(known);
      if (Array.from(key).length < 2) continue;
      const existing = replacements.get(key);
      const spellings = existing?.spellings ?? new Set<string>();
      spellings.add(known);
      replacements.set(key, { spellings, masked: existing && existing.masked !== masked ? "匿名联系人" : masked });
    }
  }
  const entries = [...replacements.entries()].sort(([left], [right]) => right.length - left.length);
  const pattern = entries.length ? new RegExp(entries.flatMap(([, entry]) => [...entry.spellings].map(namePattern)).join("|"), "g") : null;
  function text(value: string) {
    return pattern ? value.replace(pattern, match => replacements.get(canonicalName(match))!.masked) : value;
  }
  function copy(value: unknown, redact: boolean, preserveProtocol: boolean): unknown {
    if (typeof value === "string") return redact ? text(value) : value;
    if (value instanceof Date) return value;
    if (Array.isArray(value)) return value.map(item => copy(item, redact, preserveProtocol));
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const customerIdentity = (typeof record.id === "number" && typeof record.slug === "string")
        || ("industry" in record && "summary" in record)
        || typeof record.normalizedName === "string" || Array.isArray(record.visits);
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
        copy(item, redact && (!preserveProtocol || !(stableField(key) || (key === "name" && customerIdentity))), preserveProtocol),
      ]));
    }
    return value;
  }
  return {
    text,
    project: <T>(value: T): T => copy(value, true, true) as T,
    projectContent: <T>(value: T): T => copy(value, true, false) as T,
  };
}
