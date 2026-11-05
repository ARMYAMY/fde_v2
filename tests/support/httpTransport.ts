import type { HttpBindings } from "@hono/node-server";

/** Model only the TCP peer in the in-process Hono adapter. Authentication,
 * context creation, JWT verification and database policy remain the real code.
 */
export function fixtureTransport(remoteAddress: string): HttpBindings {
  return { incoming: { socket: { remoteAddress } } } as unknown as HttpBindings;
}
