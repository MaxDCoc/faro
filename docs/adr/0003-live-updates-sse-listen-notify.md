# ADR 0003: Live updates use Server-Sent Events, fed by Postgres LISTEN/NOTIFY

Status: accepted. Date: 2026-11-08.

## Context

The status page should change the moment a check is recorded or an incident opens, without every browser
polling. The worker that records the check and the API process that holds the browsers' connections are
**different processes** (possibly on different machines).

## Decision

```
worker --(same transaction as the result)--> pg_notify('faro_events', json)
                                                   |
API (one dedicated LISTEN connection per instance) <+
   |
   +--> SseHub --> every open GET /api/events response
```

- **SSE instead of WebSocket**: the traffic is one-way, SSE is plain HTTP, the browser's `EventSource`
  reconnects by itself, and it passes through nginx with `proxy_buffering off`.
- **NOTIFY inside the recording transaction**: Postgres delivers a notification only when the sender
  commits. A check that rolled back never reaches a browser.
- **The bus is the database we already run**: no Redis pub/sub, and several API instances all receive the
  same events because each one holds its own LISTEN connection.
- The stream sends a `hello` on connect, `check` and `incident` events, and a comment line every 15 seconds
  so proxies do not close idle connections and dead clients are noticed.

## Consequences

- NOTIFY is **not durable**: an API instance that is disconnected from Postgres misses events. The page
  therefore refetches `/api/status` when its stream reconnects and every 30 seconds anyway. Events make the
  page feel live; the periodic fetch keeps it correct.
- NOTIFY payloads are limited to 8000 bytes. Ours are about 200 bytes and carry ids, not documents.
- The listener reconnects with backoff (`packages/db/src/events.ts`). On shutdown the hub ends every stream
  first, because open SSE responses would otherwise keep `app.close()` waiting forever.
- Browsers keep at most about six HTTP/1.1 connections per origin; a status page that opens one stream is
  well inside that.
