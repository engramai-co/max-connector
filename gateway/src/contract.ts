/**
 * The contract as exported from the Python models in ../python. Never edit the
 * JSON in ../contract by hand: run `max-connector export`.
 */
import { Validator, type Schema } from "@cfworker/json-schema";

import errorCatalogue from "../../contract/errors.json";
import factsSchema from "../../contract/facts.schema.json";
import linkContract from "../../contract/link.json";
import toolCatalogue from "../../contract/tools.json";

export const SCOPES = ["portfolio.read", "memory.read", "memory.draft", "amounts.read"] as const;
export type Scope = (typeof SCOPES)[number];
export type Disclosure = "ratios" | "amounts";

export function validScopes(value: unknown): value is Scope[] {
  return Array.isArray(value) && value.every((scope) => SCOPES.includes(scope));
}

/** What one agent may see, as the user chose on Max Connect. */
export interface Grant {
  agent: string;
  agent_name: string;
  scopes: Scope[];
  disclosure: Disclosure;
}

export interface ToolDescription {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; [key: string]: unknown };
  annotations: { readOnlyHint: boolean; [key: string]: unknown };
  _meta: Record<string, string>;
}

export interface Localized {
  en: string;
  zh: string;
}

export const LINK = linkContract;
export const SCOPE_META = "co.engramai/scope";
export const TOOLS = toolCatalogue.tools as ToolDescription[];

const scopes = new Map(TOOLS.map((tool) => [tool.name, tool._meta[SCOPE_META] as Scope]));
const writes = new Set(TOOLS.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name));

export function toolScope(name: string): Scope | undefined {
  return scopes.get(name);
}

export function isWrite(name: string): boolean {
  return writes.has(name);
}

/** Amounts need both the grant's choice and the scope that allows it. */
export function effectiveDisclosure(grant: Pick<Grant, "scopes" | "disclosure">): Disclosure {
  return grant.disclosure === "amounts" && grant.scopes.includes("portfolio.read") && grant.scopes.includes("amounts.read")
    ? "amounts"
    : "ratios";
}

const packs = new Validator(factsSchema as unknown as Schema, "2020-12", false);

/**
 * A pack is passed on only if it matches the schema, which encodes the
 * disclosure rule, answers the tool that was called, and has the precision
 * this agent was granted.
 */
export function acceptablePack(pack: unknown, tool: string, grant: Grant): boolean {
  if (!packs.validate(pack).valid) return false;
  const { tool: answered, disclosure } = pack as { tool?: unknown; disclosure?: unknown };
  return answered === tool && disclosure === effectiveDisclosure(grant);
}

const messages = errorCatalogue.errors as Record<string, Localized>;

export function errorCode(code: unknown): string {
  return typeof code === "string" && Object.hasOwn(messages, code) ? code : "internal_error";
}

/** The one sentence an error shows, in English and Chinese. */
export function describe(code: string, values: Record<string, string> = {}): Localized {
  const template = messages[errorCode(code)] as Localized;
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "unknown");
  return { en: fill(template.en), zh: fill(template.zh) };
}
