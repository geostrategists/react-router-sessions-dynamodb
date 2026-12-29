import { CreateTableCommand, DeleteTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { createCookie } from "react-router";

import { createDynamoDBSessionStorage } from "../src/dynamoDBSessionStorage.ts";

// Runs against DynamoDB Local, e.g. `docker run -p 8000:8000 amazon/dynamodb-local`.
const endpoint = process.env.DYNAMODB_ENDPOINT;

const IDX = "_idx";
const TTL = "_ttl";
const FAMILY_INDEX = "byFamilyId";

type Data = { userId: string; familyId: string };

describe("against DynamoDB Local", { skip: endpoint ? false : "DYNAMODB_ENDPOINT is not set" }, () => {
  const table = `sessions-${randomUUID()}`;
  const dynamoDB = new DynamoDBClient({
    endpoint,
    region: "local",
    credentials: { accessKeyId: "local", secretAccessKey: "local" },
  });
  const client = DynamoDBDocumentClient.from(dynamoDB, { marshallOptions: { removeUndefinedValues: true } });
  const cookie = createCookie("__session", { secrets: ["secret"], maxAge: 60 });
  const storage = createDynamoDBSessionStorage<Data, Data, "familyId">({
    table,
    idx: IDX,
    ttl: TTL,
    client,
    cookie,
    indexes: { familyId: FAMILY_INDEX },
  });

  const getItem = async (id: string) =>
    (await client.send(new GetCommand({ TableName: table, Key: { [IDX]: id } }))).Item;
  const countItems = async () => (await client.send(new ScanCommand({ TableName: table, Select: "COUNT" }))).Count;

  async function createStoredSession(familyId = randomUUID()) {
    const session = await storage.getSession();
    session.set("userId", "u1");
    session.set("familyId", familyId);
    const setCookie = await storage.commitSession(session);
    const id: string = await cookie.parse(setCookie);
    return { id, familyId, cookieHeader: setCookie.split(";")[0] };
  }

  before(async () => {
    await dynamoDB.send(
      new CreateTableCommand({
        TableName: table,
        BillingMode: "PAY_PER_REQUEST",
        AttributeDefinitions: [
          { AttributeName: IDX, AttributeType: "S" },
          { AttributeName: "familyId", AttributeType: "S" },
        ],
        KeySchema: [{ AttributeName: IDX, KeyType: "HASH" }],
        GlobalSecondaryIndexes: [
          {
            IndexName: FAMILY_INDEX,
            KeySchema: [{ AttributeName: "familyId", KeyType: "HASH" }],
            Projection: { ProjectionType: "KEYS_ONLY" },
          },
        ],
      }),
    );
  });

  after(async () => {
    await dynamoDB.send(new DeleteTableCommand({ TableName: table }));
    dynamoDB.destroy();
  });

  test("stores a session, updates it under the same id and destroys it", async () => {
    const { id, cookieHeader } = await createStoredSession();
    assert.equal(typeof (await getItem(id))?.[TTL], "number");

    const session = await storage.getSession(cookieHeader);
    assert.equal(session.id, id);
    assert.equal(session.get("userId"), "u1");

    session.set("userId", "u2");
    assert.equal(await cookie.parse(await storage.commitSession(session)), id);
    assert.equal((await getItem(id))?.userId, "u2");

    await storage.destroySession(session);
    assert.equal(await getItem(id), undefined);
  });

  test("does not return a session whose TTL has passed while its item is still in the table", async () => {
    const { id, cookieHeader } = await createStoredSession();
    await client.send(
      new PutCommand({ TableName: table, Item: { ...(await getItem(id)), [TTL]: Math.round(Date.now() / 1000) - 1 } }),
    );

    assert.equal((await getItem(id))?.userId, "u1");
    assert.deepEqual((await storage.getSession(cookieHeader)).data, {});
  });

  test("DynamoDB rejects the keys that the session id check keeps away from it", async () => {
    for (const key of ["x".repeat(3000), "", 1234567890123456]) {
      await assert.rejects(client.send(new GetCommand({ TableName: table, Key: { [IDX]: key } })), {
        name: "ValidationException",
      });
      const session = await storage.getSession(await cookie.serialize(key));
      assert.equal(session.id, "");
    }
  });

  test("a commit does not re-create a session that destroySessionsBy deleted after it was read", async () => {
    const { id, familyId, cookieHeader } = await createStoredSession();
    const session = await storage.getSession(cookieHeader);

    assert.equal(await storage.destroySessionsBy("familyId", familyId), 1);
    session.set("userId", "u2");
    await storage.commitSession(session);

    assert.equal(await getItem(id), undefined);
  });

  test("a cookie whose record is gone yields a new session that is stored under a new id", async () => {
    const { id, familyId, cookieHeader } = await createStoredSession();
    await storage.destroySessionsBy("familyId", familyId);

    const session = await storage.getSession(cookieHeader);
    assert.equal(session.id, "");

    session.set("userId", "u2");
    const newId: string = await cookie.parse(await storage.commitSession(session));

    assert.notEqual(newId, id);
    assert.equal(await getItem(id), undefined);
    assert.equal((await getItem(newId))?.userId, "u2");
  });

  test("destroySessionsBy deletes every session of the indexed attribute and no other", async () => {
    const familyId = randomUUID();
    const sessions = await Promise.all(Array.from({ length: 30 }, () => createStoredSession(familyId)));
    const other = await createStoredSession();
    const countBefore = await countItems();

    assert.equal(await storage.destroySessionsBy("familyId", familyId), sessions.length);

    assert.equal(await countItems(), countBefore! - sessions.length);
    assert.equal(await getItem(sessions[0].id), undefined);
    assert.equal((await getItem(other.id))?.userId, "u1");
  });
});
