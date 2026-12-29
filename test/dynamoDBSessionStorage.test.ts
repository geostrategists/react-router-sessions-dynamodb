import assert from "node:assert/strict";
import { test } from "node:test";
import { createCookie } from "react-router";

import { createDynamoDBSessionStorage } from "../src/dynamoDBSessionStorage.ts";
import { createStubClient, IDX, TTL } from "./stubClient.ts";

type Data = { userId: string };

function setup() {
  const stub = createStubClient();
  const cookie = createCookie("__session", { secrets: ["secret"], maxAge: 60 });
  const storage = createDynamoDBSessionStorage<Data>({
    table: "sessions",
    idx: IDX,
    ttl: TTL,
    client: stub.client,
    cookie,
  });
  const cookieFor = (id: unknown) => cookie.serialize(id);
  const idIn = (setCookie: string) => cookie.parse(setCookie);
  return { ...stub, storage, cookieFor, idIn };
}

async function createStoredSession(ctx: ReturnType<typeof setup>) {
  const session = await ctx.storage.getSession();
  session.set("userId", "u1");
  const setCookie = await ctx.storage.commitSession(session);
  const id: string = await ctx.idIn(setCookie);
  return { id, cookieHeader: setCookie.split(";")[0] };
}

test("stores a session and reads it back without the key and TTL attributes", async () => {
  const ctx = setup();
  const { id, cookieHeader } = await createStoredSession(ctx);

  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(typeof ctx.items.get(id)?.[TTL], "number");

  const session = await ctx.storage.getSession(cookieHeader);
  assert.equal(session.id, id);
  assert.deepEqual(session.data, { userId: "u1" });
});

test("does not return a session whose TTL has passed but which DynamoDB has not deleted yet", async () => {
  const ctx = setup();
  const { id, cookieHeader } = await createStoredSession(ctx);
  ctx.items.get(id)![TTL] = Math.round(Date.now() / 1000) - 1;

  const session = await ctx.storage.getSession(cookieHeader);
  assert.deepEqual(session.data, {});
});
