import { it,expect } from "vitest";
import { candidateKey } from "./candidate";

it("separates frozen results, domains and stable candidate IDs",() => {
  const a = candidateKey("R","customer","contact","A");
  expect(a).toBe(candidateKey("R","customer","contact","A"));
  expect(a).not.toBe(candidateKey("R","project","contact","A"));
  expect(a).not.toBe(candidateKey("R","customer","contact","B"));
  expect(a).not.toBe(candidateKey("R2","customer","contact","A"));
  expect(() => candidateKey("R","customer","contact"," ")).toThrow();
});
