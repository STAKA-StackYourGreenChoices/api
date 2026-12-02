# D8 reward points

GET `/me/points` returns the current balance (after expiring overdue credits) and
latest 100 ledger entries. Admins GET `/admin/reward-rules`, PATCH
`/admin/reward-rules/:key` and POST
`/admin/users/:id/points` with integer amount, reason and UUID requestId. The same
adjustment request ID cannot apply twice or be reused with different content.
Rule changes and manual adjustments are audited.

Migration defaults: PIECE_VERIFIED=10, FIRST_SHARE=5, WARDROBE_SHARED=5,
TEN_VIEWS=1, PHONE_VERIFIED=5; each rule defaults to a 100-point daily cap. These are
configurable product defaults, not environmental impact claims. Caps count all
positive rule earnings for the user/brand UTC day, even after reversal. Actions
that hit the cap are recorded with zero points and cannot be retried tomorrow.

Earning hooks run on order/admin verification, first card share, verified phone
sign-in/linking, and each ten deduplicated public card views. A recovery scan of
verified cards and existing share links runs with the hourly expiry job, repairing
awards interrupted after the domain transaction committed. This also makes existing
verified cards and shares eligible once after rollout. Phone verification is paid
once per account; card verification/share once per card. Re-sharing a revoked tag
does not award again. Client analytics events never award points.

T3's wardrobe implementation is not merged: its trusted handler must call
`PointsService.wardrobeShared(userId, shareId, transaction?)`. T4 can call
`pieceVerified(userId, productId)` after commit, or `earn` in its transaction, and
`reverse(entryId, reason)` when overturning an award. T6 can use
`spend(userId, amount, idempotencyKey, transaction)` in the same transaction as
voucher allocation. Never call these trusted methods directly from client input
without validating the business action.

All balance changes serialize on the user row. Credits expire after twelve months;
debits consume earliest-expiring credits first. Expiry removes only unspent points.
Reversals are idempotent and recover the full non-expired original award, including
already-spent points, so balances can become negative. Redemption then remains
blocked until sufficient new points exist. Expired amounts are not deducted twice.
Ledger sums equal the stored balance; do not update balances outside this service.

The expiry worker processes up to 100 due users per hourly run; reads, earnings and
spends also expire that user's due credits transactionally. Monitor overdue credits
and scale the worker cadence if the backlog grows. Exports include ledger history;
account deletion removes entries and resets the tombstone balance to zero.
