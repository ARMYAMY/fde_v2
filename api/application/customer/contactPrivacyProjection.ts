import { DEFAULT_CONTACT_ANONYMOUS } from "@contracts/customerContactPrivacy";
import { TRPCError } from "@trpc/server";
import { createContactNameProjection, maskContactName } from "../../../domain/customer/contactPrivacy";
import { readContactPrivacy } from "../../../db/repositories/customer/contactPrivacy";
import { contactChildRecord, contactNamesForGroup, contactNamesIn, contactSummaryNamesForVisit, contactVisitIdentity } from "../../../db/repositories/customer/contactPrivacyNames";
import type { ContactPrivacyChild } from "../../../db/repositories/customer/contactPrivacyNames";

// Per-response cache only. A later request always sees the current disclosure setting.
// Call after existing resource authorization; this does not grant access to a customer.
export function createContactPrivacyProjection() {
  const groups = new Map<number, { anonymous: boolean; version: number; names: string[] }>();
  const visits = new Map<number, ReturnType<typeof contactVisitIdentity>>();
  const legacyNames = new Map<number, string[]>();
  function group(groupId: number) {
    if (!groups.has(groupId)) {
      const setting = readContactPrivacy(groupId);
      groups.set(groupId, { ...setting, names: setting.anonymous ? contactNamesForGroup(groupId) : [] });
    }
    return groups.get(groupId)!;
  }
  function project<T>(value: T, names: string[]): T {
    const projection = createContactNameProjection([...names, ...contactNamesIn(value)]);
    // Single-character names cannot be replaced in general prose, but their explicit
    // person fields must still follow the setting. JSON protocol identifiers stay intact.
    function personFields(item: unknown, contact = false): unknown {
      if (Array.isArray(item)) return item.map(row => personFields(row, contact));
      if (!item || typeof item !== "object" || item instanceof Date) return item;
      const record = item as Record<string, unknown>;
      const person = contact || typeof record.speaker === "string" || typeof record.person === "string";
      const primary = [record.speaker, record.person, record.fullName, record.name]
        .find(field => typeof field === "string" && field.trim());
      return Object.fromEntries(Object.entries(record).map(([key, field]) => {
        if ((["speaker", "person", "decisionMakerName"].includes(key) ||
            (person && ["name", "fullName", "nickname", "alias", "aliases"].includes(key)))) {
          const masked = typeof primary === "string" ? maskContactName(primary) : undefined;
          if (typeof field === "string") return [key, field ? masked ?? maskContactName(field) : field];
          if (Array.isArray(field)) return [key, field.map(alias => typeof alias === "string" ? masked ?? maskContactName(alias) : alias)];
        }
        const content = ["data", "summary", "brief", "delta"].includes(key)
          ? projection.projectContent(field) : field;
        if (record.fieldKey === "contact" && key === "value" && typeof content === "string") {
          try {
            const parsed: unknown = JSON.parse(content);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
                ["speaker", "name", "fullName"].some(name => typeof (parsed as Record<string, unknown>)[name] === "string")) {
              return [key, JSON.stringify(personFields(projection.projectContent(parsed), true))];
            }
          } catch { /* Opaque text has no reliable name/role boundary. */ }
          return [key, "联系人姓名已匿名"];
        }
        return [key, personFields(content, ["stakeholders", "contacts", "keyPeople", "attitudeChanges"].includes(key))];
      }));
    }
    const displayed = personFields(projection.project(value));
    function markCitation(original: unknown, copy: unknown) {
      if (Array.isArray(original) && Array.isArray(copy)) {
        original.forEach((row, index) => markCitation(row, copy[index]));
      } else if (original && copy && typeof original === "object" && typeof copy === "object") {
        const before = original as Record<string, unknown>, after = copy as Record<string, unknown>;
        if (typeof before.quote === "string" && typeof before.start === "number" && typeof before.end === "number" &&
            before.quote !== after.quote) after.anonymized = true;
        for (const key of Object.keys(before)) markCitation(before[key], after[key]);
      }
    }
    markCitation(value, displayed);
    return displayed as T;
  }
  return {
    stateForGroup(groupId: number) {
      const { anonymous, version } = group(groupId);
      return { anonymous, version };
    },
    forGroup<T>(groupId: number, value: T): T {
      const setting = group(groupId);
      return setting.anonymous ? project(value, setting.names) : value;
    },
    forVisit<T>(visitId: number, value: T): T {
      if (!visits.has(visitId)) visits.set(visitId, contactVisitIdentity(visitId));
      const identity = visits.get(visitId);
      if (!identity) return value;
      if (identity.groupId !== null) {
        const setting = group(identity.groupId);
        return setting.anonymous ? project(value, [...setting.names, ...contactNamesIn(identity.data)]) : value;
      }
      if (!DEFAULT_CONTACT_ANONYMOUS) return value;
      if (!legacyNames.has(visitId)) legacyNames.set(visitId, [...contactNamesIn(identity.data), ...contactSummaryNamesForVisit(visitId)]);
      return project(value, legacyNames.get(visitId)!);
    },
  };
}

export function projectVisitContacts<T>(visitId: number, value: T): T {
  return createContactPrivacyProjection().forVisit(visitId, value);
}

export function projectGroupContacts<T>(groupId: number, value: T): T {
  return createContactPrivacyProjection().forGroup(groupId, value);
}

// An anonymized edit form cannot be used as an authoritative replacement for
// the original contact. Reject this case rather than saving stars over a name.
export function assertUnmaskedContactWrite(visitId: number, value: unknown, before?: unknown) {
  const identity = contactVisitIdentity(visitId);
  if (!identity) return;
  const names = identity.groupId === null
    ? [...contactNamesIn(identity.data), ...contactSummaryNamesForVisit(visitId)] : contactNamesForGroup(identity.groupId);
  rejectMaskedWrite(names, value, before ?? { data: identity.data, summary: identity.summary });
}

function rejectMaskedWrite(names: string[], value: unknown, before?: unknown) {
  const masks = [...names, ...contactNamesIn(before)].filter(name => createContactNameProjection([name]).text(name) !== name)
    .map(maskContactName).filter(Boolean);
  if (masks.length) masks.push("匿名联系人");
  masks.push("联系人姓名已匿名");
  function containsMask(item: unknown, original: unknown, person = false): boolean {
    if (item === original) return false;
    if (typeof item === "string") return (person && /\*{2}|匿名联系人/.test(item)) || masks.some(mask => item.includes(mask));
    if (Array.isArray(item)) return item.some((field, index) => containsMask(field, Array.isArray(original) ? original[index] : undefined, person));
    if (!item || typeof item !== "object") return false;
    const record = item as Record<string, unknown>;
    const old = original && typeof original === "object" ? original as Record<string, unknown> : {};
    return Object.entries(record).some(([key, field]) => {
      if (key === "value" && record.fieldKey === "contact" && typeof field === "string" && field !== old.value) {
        try {
          const previous: unknown = typeof old.value === "string" ? JSON.parse(old.value) : undefined;
          if (containsMask(JSON.parse(field), previous, true)) return true;
        } catch { /* Opaque text is checked against its known display masks below. */ }
      }
      const nameField = ["speaker", "person", "decisionMakerName"].includes(key) ||
        (person && ["name", "fullName", "nickname", "alias", "aliases"].includes(key));
      const contactRows = ["stakeholders", "contacts", "keyPeople", "attitudeChanges"].includes(key);
      return containsMask(field, old[key], nameField || contactRows);
    });
  }
  // A stale anonymized form remains unsafe after another page disables anonymity.
  // Equal original fields, including genuinely masked legacy names, are preserved.
  if (containsMask(value, before)) throw new TRPCError({ code: "BAD_REQUEST",
    message: "匿名展示内容不能覆盖原始联系人资料，请由主档负责人关闭匿名后重新读取并编辑" });
}

export function assertUnmaskedGroupWrite(groupId: number, value: unknown, before?: unknown) {
  rejectMaskedWrite(contactNamesForGroup(groupId), value, before);
}

export function assertUnmaskedChildWrite(kind: ContactPrivacyChild, recordId: number, value: unknown) {
  const record = contactChildRecord(kind, recordId);
  if (record) assertUnmaskedContactWrite(record.customerId, value, record);
}
