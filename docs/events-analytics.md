# D6 events and analytics

POST `/events` accepts an owned `cardId`, type SCAN or SHARED, and channel direct,
whatsapp, instagram, facebook or other. Limit: 60/user/minute. Client events are
analytics only and must never authorize rewards or ownership.

POST `/public/events` accepts a public tag `slug`. Limit: 60/IP/minute. A verified
optional bearer token excludes the owner's own view. Anonymous visitors are
deduplicated per slug/day using an HMAC of the IP and UTC date; raw IPs are not
stored. NAT visitors share one count. Wardrobe slugs require T3's integration;
the service's `record(data, transaction?)` is the internal extension point.

GET `/me/impact`, `/me/activity` (latest 100), `/me/cards/:id/stats` expose only
owned records. Impact reports counts, not invented environmental savings.
Admin and brand analytics expose `/analytics/funnel`, `/channels` and
`/top-products`. Brand routes check membership and active status; top products
aggregate across cards belonging to the same product. Metrics currently cover
all retained history.

The hourly recovery poll rebuilds closed UTC days in EventDaily with idempotent
upserts, so each midnight becomes eligible on the next poll. Retain one API
instance for scheduled aggregation. Account exports exclude visitor hashes;
deletion erases raw owned events. Daily aggregates contain no user/visitor IDs.
Server domain handlers can record VERIFIED, CLAIM_SUBMITTED and other events via
the service; client requests cannot manufacture these trusted event types.
