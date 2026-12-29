# AWS DynamoDB Session Storage for React Router

This package provides a session storage implementation for React Router that uses AWS DynamoDB to store session data.

## Installation

```bash
npm install @geostrategists/react-router-sessions-dynamodb
```

## Prerequisites

- An AWS account with DynamoDB access
- A DynamoDB table with a primary key (partition key) for storing session IDs
- **Important**: Time-to-Live (TTL) must be enabled on the DynamoDB table for automatic session expiration
  - Configure the TTL attribute in the DynamoDB table settings

## Usage

```typescript
import { createDynamoDBSessionStorage } from "~/lib/sessions";

// Create a session storage instance with environment variables
const sessionStorage = createDynamoDBSessionStorage({
  table: process.env.DYNAMODB_TABLE_NAME,
  idx: "_idx",
  cookie: {
    // Configure with environment variables
  },
});

// Extract session functions
const { getSession, commitSession, destroySession } = sessionStorage;

// Use in a loader
export async function loader({ request }) {
  const session = await getSession(request.headers.get("Cookie"));

  // Work with session data
  const userData = session.get("userData");

  // Return data with the session cookie
  return json(
    { userData },
    {
      headers: {
        "Set-Cookie": await commitSession(session),
      },
    },
  );
}
```

## Configuration Options

### DynamoDBSessionStorageOptions

- `table` (required): The name of the DynamoDB table to store sessions
- `idx` (required): The name of the attribute used to store the session ID
- `ttl` (optional): The name of the TTL attribute
- `client` (optional): A pre-configured DynamoDBDocumentClient instance
- `cookie` (optional): Cookie configuration options
  - `name`: Cookie name
  - `secrets`: Array of secrets for signing the cookie
  - `sameSite`: SameSite attribute
  - `path`: Cookie path
  - `maxAge`: Cookie max age in seconds
  - `httpOnly`: HttpOnly attribute
  - `secure`: Secure attribute
  - `domain`: Cookie domain
- `sessionMaxAge` (optional): The max age of table entries when no cookie maxAge is set
- `indexes` (optional): Global secondary indexes on the sessions table, keyed by the session-data attribute they index (the attribute must be the index's partition key). Required for `destroySessionsBy`.

### Deleting sessions by attribute

In addition to the standard `SessionStorage` functions, the returned storage exposes `destroySessionsBy(attribute, value)`, which deletes all sessions whose `attribute` equals `value` and returns the number of deleted sessions. This requires a global secondary index on the attribute, configured via `indexes`:

```typescript
const sessionStorage = createDynamoDBSessionStorage<SessionData, SessionFlashData, "familyId">({
  table: "sessions",
  idx: "_idx",
  indexes: { familyId: "familyId-index" },
});

// e.g. sign out all devices belonging to a revoked token family
await sessionStorage.destroySessionsBy("familyId", familyId);
```

The third type parameter defines the indexed attributes: the keys of `indexes` and the attributes accepted by `destroySessionsBy` are exactly the listed session-data keys, and the `value` parameter is typed as the corresponding field's type. It defaults to `never`, so `destroySessionsBy` is only callable when the indexed attributes are declared.

> [!NOTE]
> By default, react-router only sets session data to expire when the
> cookie has a maxAge (or expires date) set. When using session cookies,
> such an expiry time does not exist, and in theory, such cookies can be
> kept alive by the browser indefinitely.
>
> However, it can still be desired to let the session data in the table
> expire at some point in the near or distant future, which can be set
> with the `sessionMaxAge` property.

## DynamoDB Table Requirements

- Primary key: Must match the `idx` value
- TTL attribute: Must match the `ttl` value
- **Important**: TTL must be enabled on the table for automatic session expiration

## Expired and malformed sessions

- DynamoDB deletes expired items lazily. A session whose TTL has passed is treated as missing even while its item is still in the table.
- Session ids that this storage did not generate (anything other than 16 hex characters) are never sent to DynamoDB. Such a cookie yields a new, empty session, and committing it creates a record under a new id.
- A commit never re-creates a deleted session. If the record was removed after the session was read (for example by `destroySessionsBy` in another request), the write is dropped. A cookie whose record is gone yields a new, empty session, and committing it creates a record under a new id.

## Development

`pnpm test` runs the unit tests against an in-memory stub. The tests in `test/dynamoDBLocal.test.ts` need [DynamoDB Local](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.html) and are skipped unless `DYNAMODB_ENDPOINT` is set:

```sh
docker run --rm -p 8000:8000 amazon/dynamodb-local
DYNAMODB_ENDPOINT=http://localhost:8000 pnpm test
```
