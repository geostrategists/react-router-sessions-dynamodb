import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

type Item = Record<string, unknown>;

export const IDX = "_idx";
export const TTL = "_ttl";

type Command = {
  constructor: { name: string };
  input: { Item?: Item; Key?: Item; ConditionExpression?: string; ConsistentRead?: boolean };
};

export interface StubClient {
  client: DynamoDBDocumentClient;
  items: Map<string, Item>;
  calls: { command: string; id: unknown }[];
  /** Ids whose latest write an eventually consistent read does not see yet. */
  lagging: Set<string>;
}

/** In-memory stand-in for the document client, covering the commands the storage sends for single items. */
export function createStubClient(): StubClient {
  const items = new Map<string, Item>();
  const calls: StubClient["calls"] = [];
  const lagging = new Set<string>();

  const client = {
    async send({ constructor: { name }, input }: Command) {
      const id = (input.Item ?? input.Key)?.[IDX] as string;
      calls.push({ command: name, id });
      switch (name) {
        case "PutCommand": {
          const condition = input.ConditionExpression;
          const exists = items.has(id);
          if (
            (condition?.startsWith("attribute_not_exists") && exists) ||
            (condition?.startsWith("attribute_exists") && !exists)
          ) {
            throw new ConditionalCheckFailedException({ message: "The conditional request failed", $metadata: {} });
          }
          items.set(id, { ...input.Item });
          return {};
        }
        case "GetCommand": {
          const item = lagging.has(id) && !input.ConsistentRead ? undefined : items.get(id);
          return { Item: item ? { ...item } : undefined };
        }
        case "DeleteCommand":
          items.delete(id);
          return {};
        default:
          throw new Error(`Unexpected command ${name}`);
      }
    },
  } as unknown as DynamoDBDocumentClient;

  return { client, items, calls, lagging };
}
