# Cloud pictures above 8 KB: design note (2026-12-01, options only, nothing built)

**Superseded 2026-12-17**: a Claude cloud session now saves the picture from its own transcript (`CLOUD.md`, `cloud-attach.js`), up to 24 KB
of base64 and nothing retyped. The note below still describes Codex Cloud.

Today a picture goes into the message as base64, at most 8 KB (`CLOUD_PICTURE_MAX`), because the cloud session has to write the block
into a file itself and refused to retype 25 KB. That is enough for a layout, a colour or a big word, not for small print.

Constraint (owner): no way for the cloud VM to reach codebox, nothing exposed publicly, no use of the Claude sign-in token.

Options, none chosen:

1. **Keep 8 KB** (now). Safe, works. Blurry for text-heavy screenshots. Cheap improvement inside it: crop to the region that matters
   before sending (the user picks it), so the 8 KB covers less area at more detail.
2. **Several 8 KB tiles** of one large picture, each its own block (the session decodes them and views each). More tokens, same safety, more
   retyping by the session: a 4-tile picture is 32 KB written out by the model. Needs a test that a real session can do it.
3. **A short-lived public link** the VM downloads from (a signed URL on a public host). Fits any size, but it opens a door to codebox or to
   a public store: it is the owner's call (privacy of screenshots, an exposure, a possible new host or paid service). Not a plan.
4. **Through the repo** (commit the picture on the session's branch). Rejected: screenshots must never enter the repo, which is public.
5. **The Claude app attachment route** (an official image upload on the cloud session). Not offered by `claude -p --cloud` today (text only);
   re-check when the Claude program adds it. Any unofficial write route is a credentials floor item and refused.

Recommendation: stay on 1 with the crop, re-check 5 when the program changes, and bring 3 to the owner only if small-print screenshots become
a real need.
