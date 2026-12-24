# ECHO scaling decision guide

These are configuration limits of one Authority, not a tested customer count.
Before raising one, run the same workload before and after, and keep the change
only if more work completes without more failures or delayed background work.

## Limits to check first

- **Record search:** one search generation admits at most 8,192 approved items,
  128 permission segments, 4,096 bytes of text per item and 204,800 index
  postings (25 per item; approved items carry about 15 to 17). The
  [overview](overview.md#beta-limits-and-known-debt) says what happens past a
  limit. At about 9 items per approved meeting and 0.35 approved meetings per
  person per workday, a 10-person organization reaches 8,192 items in about a
  year and a 25-person one in about five months.
- **Record search cost:** a rebuild pauses the process for roughly 0.13 ms per
  item plus 9 ms per segment. At the full ceiling that measured about 2.5 s to
  build and 0.5 s to prewarm on an Apple-silicon laptop on October 31, 2026;
  expect roughly twice that on a `t4g.small`. The warm generation holds about
  10 KB per item in memory. Raise the
  [ceiling](../../packages/organization-retrieval/src/readable-search-engine-v1.ts)
  only with a new measurement; well beyond it, move the rebuild off the request
  thread or make it incremental.
- **Research and model calls:** 3 SDK sessions, at most 2 background, and
  6 model calls, at most 4 background
  ([limiter](../../services/organization-authority/src/composition/model-call-limiter-v1.ts)).
- **Meetings:** 3 processing lanes.
- **Host:** the staging template permits `t4g.nano`, `t4g.small` and
  `t4g.medium`.
