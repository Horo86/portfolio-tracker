"""Buckets of the sampled history reads (D-204): one bucket per sampled step, ending on the
sample day, so the latest stored day of a bucket is the value carried to that sample day.

- WEEK: Monday to Sunday. `julianday(day)` is the Julian date at midnight (an integer plus a
  half), so `julianday(day) + 0.5` is the Julian day number of `day` itself; Julian day 0 is
  a Monday, so dividing by 7 starts a bucket on each Monday and ends it on the Sunday the
  series samples (`engine.history.sample_days`). `- 0.5` would be one day early (Tuesday to
  Monday) and read Monday's close for a Sunday, a price of the future.
- MONTH: the calendar month (`YYYY-MM` of the stored ISO date), ending on the month end.
- DAY: every stored day; no bucket.
"""

from sqlalchemy import ColumnElement, Integer, cast, func

from portfolio_tracker.engine.history import Step


def bucket_of(day: ColumnElement, step: Step) -> ColumnElement:
    """The bucket of a stored date column for a WEEK or MONTH step."""
    if step is Step.WEEK:
        return cast(func.julianday(day) + 0.5, Integer) // 7
    if step is Step.MONTH:
        return func.substr(day, 1, 7)
    raise ValueError(f"no bucket for a {step} step")
