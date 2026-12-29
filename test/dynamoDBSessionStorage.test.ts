import assert from "node:assert/strict";
import { test } from "node:test";
import { createCookie, createSession } from "react-router";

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

const invalidIds: unknown[] = [
  "0123456789abcdeg",
  "0123456789abcde",
  "0123456789abcdef0",
  "../../etc/passwd",
  1234567890123456,
  ["0123456789abcdef"],
  { id: "0123456789abcdef" },
];

for (const invalidId of invalidIds) {
  const label = JSON.stringify(invalidId);

  test(`returns a new session for unsupported session id ${label}`, async () => {
    const ctx = setup();

    const session = await ctx.storage.getSession(await ctx.cookieFor(invalidId));

    assert.equal(session.id, "");
    assert.deepEqual(ctx.calls, []);
  });

  test(`stores committed data under a new session id for unsupported session id ${label}`, async () => {
    const ctx = setup();

    const setCookie = await ctx.storage.commitSession(createSession<Data>({ userId: "u1" }, invalidId as string));
    const newId = await ctx.idIn(setCookie);

    assert.match(newId, /^[0-9a-f]{16}$/);
    assert.deepEqual(ctx.calls, [{ command: "PutCommand", id: newId }]);
    assert.equal((await ctx.storage.getSession(setCookie.split(";")[0])).get("userId"), "u1");
  });

  test(`does not delete data for unsupported session id ${label}`, async () => {
    const ctx = setup();

    await ctx.storage.destroySession(createSession<Data>(undefined, invalidId as string));

    assert.deepEqual(ctx.calls, []);
  });
}
