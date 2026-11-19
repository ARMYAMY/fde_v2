import { describe, expect, it } from "vitest";
import {
  PERMISSIONS,
  buildContractAbility,
  buildQuoteAbility,
  canApproveQuote,
  canFinalizeContract,
  canReadQuote,
  hasDomainReadAll,
  type QuoteProjectContext,
  type QuoteResource,
} from "./quoteAccessPolicy";

const ADMIN = { id: 1, role: "admin" };
const OWNER = { id: 2, role: "user" };
const MEMBER = { id: 3, role: "user" };
const STRANGER = { id: 4, role: "user" };
const APPROVER = { id: 5, role: "user" };

const QUOTE: QuoteResource = { ownerUserId: OWNER.id, projectId: null };
const PROJECT_QUOTE: QuoteResource = { ownerUserId: OWNER.id, projectId: 10 };

function projectContext(
  accessLevel: string,
  membership: { role: string; canViewConfidential: number } | null,
  ownerUserId = 99,
): QuoteProjectContext {
  return { project: { ownerUserId, accessLevel }, membership };
}

const NO_GRANTS = new Set<string>();
const QUOTE_APPROVER = new Set<string>([PERMISSIONS.quoteApprove]);
const CONTRACT_APPROVER = new Set<string>([PERMISSIONS.contractFinalize]);

describe("quote access policy", () => {
  it("lets admins manage quotes and contracts", () => {
    const quoteAbility = buildQuoteAbility(ADMIN, QUOTE, null, NO_GRANTS);
    expect(quoteAbility.can("read", "Quote")).toBe(true);
    expect(quoteAbility.can("update", "Quote")).toBe(true);
    expect(quoteAbility.can("approve", "Quote")).toBe(true);
    expect(buildContractAbility(ADMIN, QUOTE, null, NO_GRANTS).can("finalize", "Contract")).toBe(true);
  });

  it("lets the owner read and edit the quote but not approve it", () => {
    const ability = buildQuoteAbility(OWNER, QUOTE, null, NO_GRANTS);
    expect(ability.can("read", "Quote")).toBe(true);
    expect(ability.can("update", "Quote")).toBe(true);
    expect(ability.can("delete", "Quote")).toBe(true);
    expect(ability.can("export", "Quote")).toBe(true);
    expect(ability.can("approve", "Quote")).toBe(false);
  });

  it("lets any signed-in user read project-less quotes but keeps editing to the owner", () => {
    expect(canReadQuote(STRANGER, QUOTE, null, NO_GRANTS)).toBe(true);
    expect(buildQuoteAbility(STRANGER, QUOTE, null, NO_GRANTS).can("update", "Quote")).toBe(false);
    expect(buildQuoteAbility(STRANGER, QUOTE, null, NO_GRANTS).can("delete", "Quote")).toBe(false);
    expect(canReadQuote(OWNER, QUOTE, null, NO_GRANTS)).toBe(true);
  });

  it("uses the project rules for internal projects", () => {
    expect(canReadQuote(STRANGER, PROJECT_QUOTE, projectContext("internal", null), NO_GRANTS)).toBe(true);
    expect(buildQuoteAbility(STRANGER, PROJECT_QUOTE, projectContext("internal", null), NO_GRANTS).can("update", "Quote")).toBe(false);
  });

  it("requires active membership for restricted projects", () => {
    expect(canReadQuote(STRANGER, PROJECT_QUOTE, projectContext("restricted", null), NO_GRANTS)).toBe(false);
    expect(canReadQuote(MEMBER, PROJECT_QUOTE, projectContext("restricted", { role: "fde", canViewConfidential: 0 }), NO_GRANTS)).toBe(true);
  });

  it("requires owner or confidential clearance for confidential projects", () => {
    expect(canReadQuote(MEMBER, PROJECT_QUOTE, projectContext("confidential", { role: "fde", canViewConfidential: 0 }), NO_GRANTS)).toBe(false);
    expect(canReadQuote(MEMBER, PROJECT_QUOTE, projectContext("confidential", { role: "fde", canViewConfidential: 1 }), NO_GRANTS)).toBe(true);
    expect(canReadQuote(MEMBER, PROJECT_QUOTE, projectContext("confidential", { role: "owner", canViewConfidential: 0 }), NO_GRANTS)).toBe(true);
  });

  it("keeps observers read-only", () => {
    const ability = buildQuoteAbility(MEMBER, PROJECT_QUOTE, projectContext("restricted", { role: "observer", canViewConfidential: 0 }), NO_GRANTS);
    expect(ability.can("read", "Quote")).toBe(true);
    expect(ability.can("update", "Quote")).toBe(false);
  });

  it("gives granted approvers domain-wide read and approve rights only", () => {
    expect(hasDomainReadAll(QUOTE_APPROVER)).toBe(true);
    const ability = buildQuoteAbility(APPROVER, QUOTE, null, QUOTE_APPROVER);
    expect(ability.can("read", "Quote")).toBe(true);
    expect(ability.can("approve", "Quote")).toBe(true);
    expect(ability.can("update", "Quote")).toBe(false);
    expect(canApproveQuote(APPROVER, QUOTE_APPROVER)).toBe(true);
    expect(canApproveQuote(OWNER, NO_GRANTS)).toBe(false);
  });

  it("lets contract approvers read and finalize any contract without edit rights", () => {
    const ability = buildContractAbility(APPROVER, QUOTE, null, CONTRACT_APPROVER);
    expect(ability.can("read", "Contract")).toBe(true);
    expect(ability.can("finalize", "Contract")).toBe(true);
    expect(ability.can("sign", "Contract")).toBe(true);
    expect(ability.can("update", "Contract")).toBe(false);
    expect(canFinalizeContract(APPROVER, QUOTE, null, CONTRACT_APPROVER)).toBe(true);
    expect(canFinalizeContract(STRANGER, QUOTE, null, NO_GRANTS)).toBe(false);
  });

  it("lets the quote owner finalize the contract", () => {
    expect(buildContractAbility(OWNER, QUOTE, null, NO_GRANTS).can("finalize", "Contract")).toBe(true);
  });
});
