# SkyAnchor boundaries

This is a new sanitized source snapshot of a customized official client, not
an export of personal accounts or private development history. Public upstream
provenance is recorded in `scripts/skyanchor/upstream-provenance.json`.

Reading protocol, schema and application behavior are retained. Occurrence
identity includes repost and reply context, not URI alone. Local persistence is
bounded to 90 entries/1 MiB. New-history retrieval is bounded to 300 requests,
16 MiB and 90 seconds, yields every five pages, verifies moving heads and
requires three consecutive exact overlaps (or the entire smaller window).
Cancellation or incomplete history leaves the original window unchanged.

Private sync uses same-origin secure cookies, server-verified provider identity,
CSRF checks and D1 compare-and-swap revisions. Remote offers do not move the
viewport automatically. Profile places are bounded to 64 per owner, in addition
to Following; tombstones count toward the bound.
Local captures and deliberate reading scrolls are tracked before connection.
After a successful initial check with no shared place, a pending deliberate
scroll is automatically saved even without another scroll. Checks suspend
writes, retain pending captures and reschedule
the 750 ms debounce only after reconciliation; superseded read completions
cannot clear a newer offer or re-enable saving. Checks wait for an in-flight
write before observing its revision. A differing shared place requires an
explicit decision regardless of accepted revision or last-writer browser,
unless deliberate movement is pending against the unchanged accepted baseline.
Revision is a CAS base, not evidence that a restored local viewport matches.
Acknowledged shared state and a later deliberate unsent capture are journaled
locally per account/feed (32 KiB maximum). A cold process may continue that
pending save only when a fresh check returns the exact same acknowledged state
and revision, the visible occurrence/offset still matches the pending input,
and no historical sharing pause applies. Another writer, deletion, passive
movement or invalid metadata cannot authorize a write. No old revision-only
record is upgraded into sharing consent. Storage errors remain explicit.
Only actual occurrence/offset agreement permits the already-here caption.
Agreement uses the same one-CSS-pixel precision as restore settlement, not a
stricter fractional comparison that the browser's scrolling cannot satisfy.
An explicit historical sharing pause is independent of that comparison.
Passive captures, cold restores, layout and navigation do not authorize writes.
Reading-input ownership continues while scroll events remain contiguous, ending
at native scrollend or 250 ms quiescence. Held touch/native scrollbar contacts
have a 30-second inactivity bound. Hidden/blurred views, account/feed changes,
explicit preservation and restoration cancel ownership. Native scrollbar mouse
input is recognized only in measurable document gutters, including left-side
and horizontal gutters; overlay/browser-reserved edges are not guessed.
Tombstones preserve the local place and require explicit Save/Keep mine.
Confirmed adoption discards only this route entry's obsolete departure, not
the intentional Return checkpoint. Errors and paused source sharing are visible separately
from connection status. Shared timestamps come only from the server's `updated`
value; browser origin labels do not identify a physical device.

Private device names are account-scoped, NFC-normalized, 1-64 Unicode code
points / at most 256 UTF-8 bytes, without controls, invisible/format characters
or angle brackets. The website cannot read OS hostnames and stores no full
user-agent string. Generated browser/platform labels are approximate profile
labels, not hardware identity. Registration is bounded to 32 profiles without
eviction; legacy over-cap accounts retain all data and existing-profile access,
but the bounded device-list endpoint reports an explicit capacity error.
The registry explicitly distinguishes default labels from user renames. A
session with a generated family label can update only a default label, including
an existing backfilled Browser-ID label. Nameless legacy sessions do not change
labels; renames mark the label as user-owned regardless of its text.

Migration `0003_device_checkpoints.sql` is additive and backfills current
non-null places only, plus known place/session device IDs. It does not change
existing place/session/clock bytes. Saves and pruning share the existing
nonce-gated CAS transaction. Retention is the three most recently confirmed
distinct occurrence anchors per profile/feed; repeated offsets/context-neighbor
updates of an anchor replace its previous checkpoint. Revision/state/time
identity is frozen when chosen; an expired/replaced checkpoint fails, rather
than silently switching to a newer save. Only successful CAS writes enter history.
Metadata lists at most 32 profiles, history reads at most three 16-KiB states;
authenticated requests retain the 16-KiB body bound and existing origin/CSRF
checks. Client streamed response limits are 32 KiB metadata and 64 KiB history.

Historical Resume rechecks the selected record and current shared head before
retrieval, before placement and after settlement. It never accepts a historical
revision as a CAS base and never uploads the restored position. A durable local
pause survives cold reopen; intentional scrolling and Return cannot lift it.
Explicit Save/Keep mine rechecks its known shared revision, requiring a new
decision on drift and retaining ordinary CAS conflict protection. Latest-shared
Resume remains the default adoption path. Checks cannot move the viewport.
Deletion purges all history for the active feed in the tombstone transaction;
names and other feeds remain. Additive tombstone triggers also purge history
when the previous Worker writes a deletion during code rollback. Keep the new
tables/triggers when rolling back Worker code, and do not replay migrations.
An old Worker does not record new history, and new history UI must not be used
until the new API is restored. This is bounded recovery, not a full timeline
archive or guaranteed service retention.

Explicit remote Resume searches current Following/profile API history rather
than reconstructing a repost from its URI. Recovery permits 296 history pages
of at most 30 entries, reserves four current-post/reply revalidation requests,
and bounds the total to 16 MiB (conservative UTF-16 accounting) and 90 seconds.
Exhaustion, repeated cursors, oversized responses, deletion, moderation,
timeout or cancellation fail explicitly without accepting a remote revision.
The recovered page becomes the reading window, retaining its real API cursor.
When the target is its final surviving occurrence, one adjacent older page is
also revalidated so placement has older context when the service provides it.
All history, adjacent-page and post-revalidation calls share the 300-request,
16-MiB, 90-second bound; this is not a claim that every newer gap was loaded.
Cold cached windows revalidate immediately without a shallow head search.
Their first older-page request locates the exact cached tail in bounded current
history, appends the remainder of that page without skipping its boundary, then
continues with the actual service cursor. A missing tail or exhausted bound
fails explicitly, rather than pretending the cache is the end of the feed.
Existing Return and the original local window are not consumed by a failed
Resume. Successful exact placement must settle and persist locally before
revision acceptance. Resume does not upload the fetched place; a fresh remote
check gates subsequent automatic saves, preserving newer source revisions.
Large upward jumps that reach the top preserve their starting occurrence in a
separate account/feed-scoped local Undo checkpoint. This includes browser-owned
scroll-to-top movements that bypass application controls. Undo is offered
visibly and remains in Reading place after dismissal or cold reopen; the
existing intentional Return is not overwritten. Recovery uses current
post/moderation revalidation and exact bounded placement before consuming that
checkpoint. It neither restores excluded content nor grants cloud-sharing
intent. This protects the reproduced scroll sequence, not every possible
browser gesture or a claim about a physical iPhone's precise trigger.
Following also offers an explicit Go to latest posts when the complete newer
history cannot bridge within its existing bound. This obtains one fresh
moderated window and requires exact placement, without pretending to have read
the gap or publishing a receiving position. The actual departure is retained
in independent Undo even when an older intentional Return already exists.
Failed or empty latest responses preserve the old window and recovery keys.
Top-boundary elastic overshoot and viewport changes during a jump retain its
original recovery point. Touches on interactive controls outside the active
feed do not grant reading or cloud-sharing intent; a swipe starting on a
feed-card link remains reading input. Undo is the first action inside Reading place; a
sharing decision/error or historical pause is also labeled Not syncing outside
the panel, rather than relying only on a dot.
Private sync requests/session exchange have 15-second network deadlines;
the complete connect/renew operation has a 20-second deadline.
Foreground web SDK token renewal (including regional accounts first signed in
in this browser) also bounds its owning request and response body to 15 seconds.
This is separate from the already-merged cold-start recovery.

Telemetry delivery, remote experiment initialization and automatic update
delivery are disabled for the web export. Necessary provider API, media,
moderation and age-assurance requests remain. No production mock switch exists.
Cold-start recovery preserves saved accounts and reading windows; it does not
provide an uncached offline feed or bypass regional/age restrictions. A suspended
Home Screen app may cold-start rather than resume its old JavaScript process.

Only the static web/PWA export and its independently configured Worker are
supported distribution surfaces. Native signing/push and upstream Go/container
projects are retained source, not approved releases. Licensed notices must
remain. Restricted commissioned assets must not return through upstream updates.

Supplier advisories are not an audit-zero claim. The Zod backport and exact
build/native usage assessments require current installed-source evidence,
unchanged consumer inventories and fresh full release validation. Unknown
findings or drift fail closed. Regex publication scanning is only one review
layer, not proof of absence of private data.
