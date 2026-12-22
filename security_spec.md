# NordVärd Security Specification (Phase 0)

## 1. Data Invariants
- Every document under `/sites/{slug}` MUST have a URL-safe slug matching `^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$` equal to `resource.id` / path `slug`.
- Every `Site` document MUST have `ownerId` matching `request.auth.uid` on creation, and `ownerId` is immutable on update.
- Writes (create, update, delete) require a signed-in user with `request.auth.token.email_verified == true`.
- `isPublic` MUST be a boolean. Public `get` and `list` only expose documents where `isPublic == true` (or owned by `request.auth.uid`).
- No PII (email, phone, address) is stored in `/sites/{slug}`.
- `createdAt` and `updatedAt` are enforced against `request.time` (server timestamp). `createdAt` is immutable on update.
- `html` size is strictly bounded (`<= 750000` bytes/chars) to stay safely within Firestore's 1 MiB document limit.
- Only exact allowlisted keys are permitted on create (`hasAll` + `hasOnly`), and updates use named action branches with `affectedKeys().hasOnly(...)`.

## 2. Dirty Dozen Attack Payloads
1. **Unauthenticated Create**: Unauthenticated user calls `setDoc(doc(db, 'sites', 'evil-site'), ...)`. Expected: `PERMISSION_DENIED`.
2. **Unverified Email Create**: Signed-in user with `email_verified: false` creates `/sites/spoofed`. Expected: `PERMISSION_DENIED`.
3. **Owner Spoofing**: User A creates `/sites/site-a` with `ownerId: "user-b"`. Expected: `PERMISSION_DENIED`.
4. **Shadow/Ghost Field Injection**: User A creates `/sites/site-b` adding `isVerified: true` or `role: "admin"`. Expected: `PERMISSION_DENIED`.
5. **Slug Mismatch / Path Poisoning**: User A creates `/sites/INVALID_UPPERCASE!!!` or a 1.5 KB document ID. Expected: `PERMISSION_DENIED`.
6. **HTML Payload Exhaustion**: User A submits `html` exceeding 750,000 characters. Expected: `PERMISSION_DENIED`.
7. **Timestamp Forgery**: User A supplies a past/future client timestamp for `createdAt` instead of `serverTimestamp()`. Expected: `PERMISSION_DENIED`.
8. **Cross-Owner Edit**: User B updates `title` or `html` on User A's `/sites/site-a`. Expected: `PERMISSION_DENIED`.
9. **Immutable Field Mutation**: User A updates `ownerId` or `createdAt` on `/sites/site-a`. Expected: `PERMISSION_DENIED`.
10. **Cross-Owner Delete**: User B deletes User A's `/sites/site-a`. Expected: `PERMISSION_DENIED`.
11. **Private Site Read Leak**: Anonymous visitor or User B reads `/sites/private-site` where `isPublic == false`. Expected: `PERMISSION_DENIED`.
12. **Type Poisoning on Update**: User A updates `views` to `"hacked"` or `category` to `"Invalid"`. Expected: `PERMISSION_DENIED`.
