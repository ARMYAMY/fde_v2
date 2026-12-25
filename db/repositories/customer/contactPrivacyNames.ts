import { eq } from "drizzle-orm";
import { getDb } from "../../../api/queries/connection";
import { customers, stakeholders, visitSummaries, pocScenarios, painPoints, aiOpportunities, talkTracks, faqItems, riskItems, openQuestions } from "../../schema";

const childTables = { pocScenarios, painPoints, aiOpportunities, talkTracks, faqItems, riskItems, stakeholders, openQuestions };
export type ContactPrivacyChild = keyof typeof childTables;

export function contactChildRecord(kind: ContactPrivacyChild, recordId: number) {
  const table = childTables[kind];
  return getDb().select().from(table).where(eq(table.id, recordId)).get();
}

// Only explicit person fields supply identities; never infer a name from prose.
export function contactNamesIn(value: unknown): string[] {
  const names = new Set<string>();
  function visit(item: unknown, contact = false) {
    if (Array.isArray(item)) { item.forEach(row => visit(row, contact)); return; }
    if (!item || typeof item !== "object") return;
    const record = item as Record<string, unknown>;
    const primary = [record.speaker, record.person, record.decisionMakerName,
      ...(contact ? [record.fullName, record.name] : [])].find(field => typeof field === "string" && field.trim());
    if (typeof primary === "string") {
      const person = contact || typeof record.speaker === "string" || typeof record.person === "string";
      const aliases = [...(person ? [record.name] : []), record.fullName, record.nickname, record.alias, record.aliases].flatMap(field =>
        Array.isArray(field) ? field : [field]).filter((field): field is string => typeof field === "string" && !!field.trim() && field !== primary);
      names.add(aliases.length ? `${primary}（${aliases.join("、")}）` : primary.trim());
    }
    if (record.fieldKey === "contact" && typeof record.value === "string") {
      try { visit(JSON.parse(record.value), true); } catch { /* Opaque legacy contact text is suppressed at its public boundary. */ }
    }
    for (const [key, field] of Object.entries(record)) {
      visit(field, ["stakeholders", "contacts", "keyPeople", "attitudeChanges"].includes(key));
    }
  }
  visit(value);
  return [...names];
}

export function contactVisitIdentity(visitId: number) {
  return getDb().select({ groupId: customers.customerGroupId, data: customers.data, summary: customers.summary })
    .from(customers).where(eq(customers.id, visitId)).get();
}

export function contactSummaryNamesForVisit(visitId: number) {
  return getDb().select({ summary: visitSummaries.summaryJson }).from(visitSummaries)
    .where(eq(visitSummaries.customerId, visitId)).all().flatMap(row => contactNamesIn(row.summary));
}

export function contactNamesForGroup(groupId: number) {
  const db = getDb();
  const visits = db.select({ data: customers.data }).from(customers)
    .where(eq(customers.customerGroupId, groupId)).all();
  const people = db.select({ speaker: stakeholders.speaker }).from(stakeholders)
    .innerJoin(customers, eq(stakeholders.customerId, customers.id))
    .where(eq(customers.customerGroupId, groupId)).all();
  const summaries = db.select({ summary: visitSummaries.summaryJson }).from(visitSummaries)
    .innerJoin(customers, eq(visitSummaries.customerId, customers.id))
    .where(eq(customers.customerGroupId, groupId)).all();
  return [...new Set([...visits.flatMap(row => contactNamesIn(row.data)),
    ...summaries.flatMap(row => contactNamesIn(row.summary)),
    ...people.flatMap(row => row.speaker?.trim() ? [row.speaker.trim()] : [])])];
}
