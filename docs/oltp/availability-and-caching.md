# Availability and Caching

## Time Zones and Interval Boundaries

### Design Problem

Local schedules and dates must map to absolute appointment instants, including missing and repeated times (`RF5`, `I3`, `I4`).

### Design Decisions

Interpret dates and weekly schedules in the clinic time zone from the definitive snapshot. Assign each start to its local date. Include both requested dates and use actual zone transitions instead of fixed 24-hour days.

Schedule coverage includes the real instants that match the local weekday and minute bounds. Start is inclusive, end is exclusive, and minute 1440 is the next local midnight. Skip nonexistent times without shifting them. Include both occurrences of a repeated time and preserve gaps between covered intervals. Apply the same rules at midnight. An omitted date has no starts, while a calculation failure is an error.

For example, if 02:00 jumps to 03:00, a schedule of [02:30, 04:00) covers [03:00, 04:00). A repeated [01:30, 01:45) interval contributes two separate intervals.

Add the service duration as elapsed minutes to the absolute start. Apply half-open boundaries to appointments and blocks. Check complete coverage and every overlapping occupation across dates, including intervals beginning before the requested date. Use these rules for consultation, booking, and rescheduling.

## Professional Availability Calculation

### Design Problem

Independent schedule checks can miss coverage supplied by adjacent intervals. Occupation can overlap a candidate without beginning on its local date (`RF7`, `I1`, `I3`, `I4`).

### Design Decisions

1. Use the definitive PostgreSQL snapshot for validated eligibility, duration, time zone, schedules, blocks, and reserved appointments across all services
2. Expand the weekly schedule to cover complete candidates. Merge overlapping and adjacent schedule intervals. Merge occupied intervals separately, then subtract them from the schedule
3. For each free interval `[a, b)`, generate whole-UTC-minute starts `s` where `s >= a` and `s + duration <= b`. Retain starts on the requested local dates
4. Materialize complete daily units before applying the shared future-start filter

For example, a 30-minute service in a free interval from 09:00 to 10:00 has starts from 09:00 through 09:30, one minute apart.

TypeScript keeps interval logic reusable and testable. Merging intervals avoids repeating checks for every start. SQL range calculations would transfer less input but put more logic in specialized queries. Compare performance before preferring either on speed.

## Service Availability Across Date Ranges

### Design Problem

Combining independent professional queries can mix snapshots or omit professionals whose eligibility changed (`RF8`).

### Design Decisions

Use one definitive snapshot and reuse the professional calculation for eligible professionals. Accept up to 31 local dates inclusive. Reject longer ranges without truncation. No additional advance-booking horizon applies. The date limit is a resource setting and does not bound professional count or total response size.

Filter past starts before grouping. Include every requested date in ascending order, with an empty list when no starts remain. Include only professionals with starts, ordered by identifier. Sort starts by absolute instant and preserve distinct occurrences of repeated local times.

Identifier order remains stable as available times change. Complete the response in the definitive phase. A processing failure prevents a partial response.

## Cache Keys and Payload Format

### Design Problem

A cached unit needs an unambiguous scope, version, and format. Incompatible or malformed units must fall back to PostgreSQL (`I8`).

### Design Decisions

Store one JSON string per clinic, professional, service, local date, and exact source version. Use one payload format without a separate format version; handle incompatible format changes when needed.

```text
availability:<clinicId>:<professionalId>:<serviceId>:<localDate>:<version>
```

Use lowercase hyphenated UUIDs, `YYYY-MM-DD` dates, and canonical nonnegative decimal version strings. The payload repeats `clinicId`, `professionalId`, `serviceId`, `localDate`, and `version` from the key. It also requires `timeZone`, `durationMinutes`, and the complete unfiltered `starts` array. Store starts as sorted, distinct ISO UTC strings ending in `:00.000Z`. An empty array is a valid result. Cache no patient contact or clinical content.

Validate required fields and their types in one place. Match scope, time zone, duration, and the exact source version against the definitive snapshot. Each start must be a valid whole-minute UTC instant on the requested local date. Ignore additional fields and sort and deduplicate valid starts. Reject the entire unit on a field or start mismatch. Compare versions without lossy conversion.

Readable keys and explicit UTC starts favor inspection over hashes or compact ranges. The [cache protocol](transactions-and-concurrency.md#transaction-and-cache-coordination) controls when validated units may be used or published.

## Cache Lifetime and Resource Bounds

### Design Problem

Older versions remain after mutations. Retention and resource limits must allow fallback without truncating results.

### Design Decisions

- **Lifetime.** Publish each value and its 300-second TTL together. Reads leave the expiry unchanged. Republishing resets it. Old keys expire or are evicted without blocking domain writes
- **Size.** Limit each unit to 64 KiB of serialized UTF-8. Check before decoding and skip oversized publications. This limits unit decoding, while the lookup batch and response can be larger
- **Batches.** Read candidate keys in one batch outside SQL. Publish calculated units in one pipeline after definitive commit. Use the configured timeouts. There is no per-request key count or second lookup cycle. Calculate missing, rejected, or oversized units from PostgreSQL inputs without dropping results
- **Memory.** Start with a Redis eviction threshold of 128 MiB and `allkeys-lru`, with a 256 MiB container limit. Eviction may remove valid units and becomes a miss. The gap allows process overhead without guaranteeing sufficient headroom

These limits bound retention and individual cache work. Version validation determines freshness.

## PostgreSQL Availability Queries

### Design Problem

Repeated reads per professional and date inflate work and can mix snapshots. A missing prerequisite must remain distinguishable from an empty result.

### Design Decisions

Use parameterized batched queries under the definitive `REPEATABLE READ` snapshot.

- **AQ1.** Read clinic time zone, service duration and specialty, and exact availability version. Detect a missing version or inaccessible required resource
- **AQ2.** Read the definitive eligible set using the clinic, user, specialty, and association rules. For `RF7`, require the requested professional to qualify. For `RF8`, an empty eligible set gives empty dates
- **AQ3.** Read each required professional's complete weekly schedule once and reuse it across dates
- **AQ4 and AQ5.** Read full endpoints of same-clinic reserved appointments and blocks that overlap the required windows for their professional. Preserve intervals beginning before the search window

For each real interval on a requested date, build a search window from its first aligned start through its last aligned start plus the service duration. Skip intervals with no aligned start. Merge adjacent or overlapping windows per professional. Use an existence check with half-open overlap predicates so a row matching several windows appears only once.

Separate metadata from eligibility to make empty results explicit. Complete weeks simplify coverage across dates at the cost of reading some unused days. Verify plans under the actual operating profiles.
