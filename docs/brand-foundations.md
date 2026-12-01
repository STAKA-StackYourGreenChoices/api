# D4: brand schema and access contract (STA-25)

This branch builds on local D3 so account export/deletion also cover the new
records. Merge D3 before D4; D4 contains two additional commits. Run migrations
before deploying. No application, invitation, review or brand-portal endpoints
are introduced here: those belong to D5/T4.

The detailed `PLAN_api.md` and `PLAN_web.md` were not present in this workspace.
The following names and shapes implement the available v2 branch/issue plans
and are the handoff contract for downstream branches.

## Schema and migration

`20261201090000_brand_foundations` is one transactional migration. It adds:

| Model | Contract |
| --- | --- |
| Brand | `status` PENDING / ACTIVE / REJECTED / SUSPENDED; nullable `contactName`, `contactEmail`, `contactPhone`, `websiteUrl`; `updatedAt` |
| BrandMember | Unique `(brandId, userId)`; `role` OWNER / MEMBER; `createdAt` |
| BrandInvite | One `email` or `phone`, enforced by a database check; role; unique `tokenHash`; nullable `invitedById` and `acceptedById`; expiry, acceptance/revocation and creation timestamps |
| AuditLog | Nullable `actorId`/`brandId`; `action`, `entityType`, `entityId`, optional JSON `metadata`, `createdAt` |
| Product | `hidden`, default false; portal hide/unhide behavior comes in T4 |
| OwnershipClaim | Required `brandId`; nullable `decidedBy` SYSTEM / BRAND / ADMIN; optional one-to-one dispute |
| ClaimDispute | Unique `claimId`; `userId`, `reason`; status OPEN / UPHELD / OVERTURNED; optional resolver, resolution reason/time; timestamps |

Existing brands become ACTIVE without manufacturing memberships. New brand rows
default to PENDING; the existing admin catalog creation/import and seed paths
explicitly create ACTIVE brands until D5 retires those writes. Seeds do not
reactivate an existing suspended brand.

Existing claims inherit the product's brand. Pending claims have no decision
source; approved order matches become SYSTEM and other historical decisions
become ADMIN. Current receipt/order-match and legacy admin review writes populate
these fields. `reviewedById` remains the deciding person's reference; `decidedBy`
describes the authority, not a user ID. Claim `brandId` is the brand at submission.

Brand contacts are private. They are not added to public brand summaries or
`/auth/me`. Invitation tokens must be generated securely and stored only as hashes
by D5. Future endpoints must validate/normalize contact values, expiry and dispute
reason lengths. Audit metadata must exclude credentials, receipt contents and
unnecessary personal data. The real audit-writing service remains D5 work.

## Access guard

Import `BrandsModule` into modules using `BrandMemberGuard`. Brand route parameters
must be named `brandId`. The global JWT guard authenticates first. Use:

```ts
@Controller('brand/:brandId/products')
@UseGuards(BrandMemberGuard)
export class BrandProductsController {
  // Member routes accept both MEMBER and OWNER.
  @Post()
  @BrandRole(BrandMemberRole.OWNER)
  create() { /* scope every database query to the authorized brandId */ }
}
```

`@BrandRole(...)` also installs the guard, so it is safe to use on a route without
a class-level guard. Method role metadata overrides class metadata. MEMBER admits
both roles; OWNER admits only owners. Successful authorization attaches
`request.brandMembership` (`id`, `brandId`, `userId`, `role`).

- Unauthenticated: 401.
- No membership, unknown brand or inactive/deleted user: no brand access. An
  authenticated non-member receives 404 even when the brand is suspended.
- A member of a PENDING, REJECTED or SUSPENDED brand: 403.
- MEMBER on an OWNER route: 403.
- Platform ADMIN has no implicit bypass; admin tools use separate admin routes.

Membership/status is read on every request. Never trust a brand role from a JWT,
query or body. The guard does not authorize arbitrary product/claim IDs: downstream
services must filter those records by the authorized `brandId`, and recheck
membership/status inside sensitive write transactions if concurrent revocation
must prevent a write already in flight. Application status/resubmission routes
need their own applicant authorization; an inactive brand cannot use portal routes.

## `/auth/me`

The existing response adds a required `brands` array. Shoppers with no memberships
receive `[]`. Include all current memberships, including inactive brands, so the
client can show application/suspension status. No invitation grants membership.

```json
{
  "brands": [
    {
      "id": "brand UUID",
      "name": "Example brand",
      "status": "ACTIVE",
      "role": "OWNER",
      "logoUrl": null,
      "websiteUrl": "https://example.com"
    }
  ]
}
```

This addition is specific to `/auth/me`; clients should fetch it for the current
team list after sign-in. Login/refresh response shapes and platform user roles
remain compatible. OpenAPI describes the dedicated current-user DTO.

## D3 account lifecycle integration

Exports add `brandMemberships`, owner-visible `brandContacts`, invitation metadata,
the user's disputes and audit-event metadata. Claim exports include `brandId` and
`decidedBy`. Invitation token hashes, recipient contacts and arbitrary audit JSON
are excluded. Received invitations are matched only against verified contacts or
an existing acceptance relation.

Deletion removes memberships and associated sent/accepted invitations, plus
invitations addressed to verified contacts. It scrubs owned dispute text and
authored resolution text, clears actor references/audit JSON for the user's events,
and clears matching contacts on member brands. A departing sole owner also clears
the brand contacts and invitations and suspends an ACTIVE brand; a brand with
another active owner stays active. Brand rows are locked in a stable order to
serialize simultaneous owner departures. Business/catalog records and pseudonymous
claim/dispute/event references remain, subject to the retention policy documented
in [compliance.md](compliance.md).
