import { randomBytes } from "node:crypto";

/**
 * Collision-resistant id in the same shape as Prisma's `cuid()` default ("c" + 24 lowercase base36 chars),
 * for rows whose id must be known before they are inserted (e.g. the storage key of an upload).
 */
export function newId(): string {
  const time = Date.now().toString(36).padStart(9, "0").slice(-9);
  let rand = "";
  while (rand.length < 15) rand += randomBytes(8).readBigUInt64BE().toString(36);
  return `c${time}${rand.slice(0, 15)}`;
}
