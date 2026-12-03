# Wire fixtures

Captured from a live McMaster Avenue session on 2026-09-21 by navigating to each
route in an authenticated browser and saving the response body.

These are **real response shapes**, not invented ones. That is the point of them:
the integration tests assert against what D2L actually returned, so a crawler that
only works against a hand-written mock cannot pass.

## Anonymisation

The wire structure is byte-faithful. Three classes of field were rewritten, because
fixtures live in git and the originals identify a person:

- the submitting user's display name and `EntityId`
- submission file names, which embedded a MacID
- instructor MacIDs inside course `Code` values (`..._XXXX_2269` → `..._instr01_2269`)

Course names, org unit ids, module ids and topic ids are unchanged. They identify
course offerings rather than a person, and the ids have to stay consistent across
fixtures for the tests to mean anything.

## Files

| File | Route | Notes |
|---|---|---|
| `enrollments.json` | `lp/1.63/enrollments/myenrollments/?orgUnitTypeId=3` | Trimmed to 2 of 7 items. `PagingInfo.Bookmark` is real. |
| `content-root.json` | `le/1.99/{ou}/content/root/` | Trimmed to 2 of 6 modules. Note `Structure` holds depth-1 stubs only. |
| `module-structure.json` | `le/1.99/{ou}/content/modules/{id}/structure/` | One file topic (`TopicType` 1) and one link topic (`TopicType` 3). |
| `dropbox-folders.json` | `le/1.99/{ou}/dropbox/folders/` | Trimmed to 1 of 3. The `-1` counters are what a student sees. |
| `dropbox-submissions.json` | `.../folders/{id}/submissions/` | `Feedback` is `null` — see the caveat below. |
| `news.json` | `le/1.99/{ou}/news/` | Trimmed to 1 of 6, body shortened. Shape is intact. |
| `discussion-forums-not-authorized.json` | `le/1.99/{ou}/discussions/forums/` | A 403 body. This is a normal per-course outcome, not a failure. |

## Caveat on assignment feedback

No graded assignment existed in any enrolled course at capture time, so every
`Feedback` field observed was `null`. The submission shape is verified; the
**feedback** shape is not, and `assignment-feedback` stays unverified until a
graded item can be watched. Do not write a fixture for it by guessing.
