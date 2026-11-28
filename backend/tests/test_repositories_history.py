"""The sampled reads of the history routes (D-204): `prices.sampled_closes` and
`fx.sampled_rates` give, on every sample day of every step, the same price, date and source as
the whole series (`prices.price_series`, `fx.rates_for`). Invented ISINs, symbols, prices and
rates only."""

import random
from datetime import date, timedelta
from decimal import Decimal

import pytest
from helpers import fake_isin
from sqlalchemy.orm import Session
from test_repositories_marketdata import active_listing, asset, user

from portfolio_tracker.db import models
from portfolio_tracker.engine.history import Step, sample_days, years_before
from portfolio_tracker.engine.valuation import FxRates, PriceHistory
from portfolio_tracker.marketdata.base import Rate
from portfolio_tracker.repositories import fx, instruments, prices
from portfolio_tracker.repositories.instruments import StoredClose

END = date(2026, 12, 2)  # a Wednesday: the valuation day is not a bucket end
FIRST = date(2019, 1, 1)
MONDAY_AFTER_SUNDAY = date(2026, 11, 30)  # the close right after the sampled Sunday 29 Nov
GAP = {date(2026, 3, 2) + timedelta(days=i) for i in range(9)}  # 9 days without a close
# The end of a bucket without closes: Thursday and Friday of a week, the last days of October.
BUCKET_END_GAP = {date(2026, 11, 19), date(2026, 11, 20), date(2026, 10, 29), date(2026, 10, 30)}
SUNDAY_CLOSE = date(2026, 6, 14)  # a close on a sampled Sunday itself, then one on the Monday
TRADE_DAYS = {date(2020, 5, 6), date(2024, 2, 7), date(2026, 3, 11), date(2026, 11, 30)}


def _days(first: date, last: date):
    day = first
    while day <= last:
        yield day
        day += timedelta(days=1)


def _series(seed: int) -> dict[date, Decimal]:
    """Weekday closes with a few null days, the gaps above, a Sunday and a Monday close, and a
    close after the valuation day (it must never be read)."""
    rng = random.Random(seed)
    closes = {}
    for day in _days(FIRST, END + timedelta(days=1)):
        if day.weekday() >= 5 or day in GAP or day in BUCKET_END_GAP or rng.random() < 0.05:
            continue
        closes[day] = Decimal(rng.randint(5000, 15000)) / 100
    closes[SUNDAY_CLOSE] = Decimal("123.45")
    closes[SUNDAY_CLOSE + timedelta(days=1)] = Decimal("124.50")
    closes[MONDAY_AFTER_SUNDAY] = Decimal("999.99")  # far from the others: a wrong read shows
    return closes


@pytest.fixture
def world(db_session: Session) -> dict:
    """Alice: an ETF (EUR), a pence share fed by a GBP listing (rescaled), a share whose
    listing is in another currency (mismatched: no provider close), and a shared (owner-less)
    asset row. Bob: his own asset of the ETF's instrument, and manual prices on it and on the
    shared row."""
    alice, bob = user(db_session, "alice"), user(db_session, "bob")
    etf = asset(db_session, alice, isin=fake_isin(501))
    pence = asset(db_session, alice, isin=fake_isin(502), currency="GBP",
                  unit="MINOR_CURRENCY_UNIT", asset_type="STOCK")  # fmt: skip
    usd = asset(db_session, alice, isin=fake_isin(503), currency="USD", asset_type="STOCK")
    bobs = asset(db_session, bob, isin=fake_isin(501))
    shared = models.Asset(name="Shared Fund", asset_type="ETF", quote_currency="EUR",
                          quote_unit="CURRENCY", isin=None, owner_id=None)  # fmt: skip
    db_session.add(shared)
    db_session.flush()
    feeds = [(etf, "EUR", 11), (pence, "GBP", 12), (usd, "EUR", 13)]
    for row, listing_currency, seed in feeds:
        instrument = instruments.get_or_create_instrument(db_session, row.isin, row.quote_currency)
        instruments.link_asset(db_session, row.id, instrument.id)
        listing = active_listing(db_session, instrument, currency=listing_currency)
        closes = [StoredClose(d, c) for d, c in _series(seed).items()]
        instruments.store_closes(db_session, listing.id, closes)
    instruments.link_asset(db_session, bobs.id, etf.instrument_id)

    def manual(owner, row, day: date, close: str) -> None:
        prices.upsert_manual_price(db_session, owner.id, row.id, day, Decimal(close))

    manual(alice, etf, date(2026, 5, 6), "77.00")  # the same day as a provider close: it wins
    manual(alice, etf, date(2026, 3, 7), "70.00")  # alone inside the gap
    manual(alice, etf, date(2026, 11, 19), "71.00")  # in the bucket-end gap
    manual(alice, etf, date(2020, 5, 6), "60.00")  # on a trade day long before any start
    manual(alice, etf, date(2023, 12, 29), "65.00")  # a carry-in for a start in January 2024
    manual(alice, shared, date(2026, 1, 9), "50.00")
    manual(bob, shared, date(2026, 1, 12), "500.00")  # Bob's: never Alice's
    manual(bob, shared, date(2026, 11, 29), "501.00")
    manual(bob, bobs, date(2026, 11, 29), "502.00")
    manual(bob, etf, date(2026, 11, 29), "503.00")  # a row of Bob's on Alice's asset id
    db_session.flush()
    ids = {etf.id, pence.id, usd.id, shared.id}
    return {"alice": alice, "bob": bob, "ids": ids, "etf": etf, "pence": pence, "usd": usd,
            "shared": shared, "bobs": bobs}  # fmt: skip


def _history(series: prices.PriceSeries) -> PriceHistory:
    return PriceHistory(series.closes, series.manual_days)


def _read(history: PriceHistory, day: date):
    found = history.on_or_before(day)
    return found, found is not None and history.is_manual(found[0])


def _checked_days(start: date, step: Step) -> list[date]:
    """The sample days of a series starting on `start` and of every later start with the same
    step: every day for DAY, every Sunday for WEEK, every month end for MONTH; and the end."""
    days = [d for d in _days(start, END)]
    if step is Step.WEEK:
        days = [d for d in days if d.weekday() == 6]
    elif step is Step.MONTH:
        days = [d for d in days if (d + timedelta(days=1)).day == 1]
    return [*days, END, *sample_days(start, END)[1]]


STARTS = [
    pytest.param(END - timedelta(days=40), Step.DAY, id="DAY"),
    pytest.param(date(2026, 3, 7), Step.DAY, id="DAY-starting-in-a-gap"),
    pytest.param(years_before(END, 1), Step.DAY, id="DAY-1Y"),
    pytest.param(years_before(END, 3), Step.WEEK, id="WEEK-3Y"),
    pytest.param(date(2024, 1, 1), Step.WEEK, id="WEEK-carried-manual"),
    pytest.param(years_before(END, 5), Step.WEEK, id="WEEK-5Y"),
    pytest.param(date(2020, 2, 15), Step.MONTH, id="MONTH"),
    pytest.param(FIRST - timedelta(days=30), Step.MONTH, id="MONTH-before-the-first-close"),
]


@pytest.mark.parametrize(("start", "step"), STARTS)
def test_sampled_closes_read_what_the_whole_series_reads(
    db_session: Session, world, start: date, step: Step
) -> None:
    alice, ids = world["alice"], world["ids"]
    assert sample_days(start, END)[0] is step
    full = prices.price_series(db_session, alice.id, ids)
    sampled = prices.sampled_closes(
        db_session, alice.id, ids, start=start, end=END, step=step, trade_days=TRADE_DAYS
    )
    assert set(sampled) == ids
    for asset_id in ids:
        whole, few = _history(full[asset_id]), _history(sampled[asset_id])
        assert sampled[asset_id].mismatch == full[asset_id].mismatch
        assert sampled[asset_id].exchange == full[asset_id].exchange
        for day in _checked_days(start, step):
            assert _read(few, day) == _read(whole, day), (asset_id, day)
        for day in TRADE_DAYS:  # the detected note reads the close of the trade day itself
            assert _read(few, day) == _read(whole, day), (asset_id, day)
    if step is not Step.DAY:  # far fewer rows than the whole series
        assert len(sampled[world["etf"].id].closes) < len(full[world["etf"].id].closes) / 3


def test_a_sunday_never_reads_the_close_of_the_monday_after_it(db_session: Session, world):
    """The weekly bucket runs Monday to Sunday (`sampling.bucket_of`): Sunday 29 November
    reads Friday 27, never Monday 30 (a price of the future)."""
    etf = world["etf"]
    sampled = prices.sampled_closes(
        db_session, world["alice"].id, {etf.id}, start=years_before(END, 3), end=END,
        step=Step.WEEK,
    )  # fmt: skip
    found = _history(sampled[etf.id]).on_or_before(date(2026, 11, 29))
    assert found is not None and found[0] == date(2026, 11, 27)
    assert (
        Decimal("999.99") not in sampled[etf.id].closes.values()
    )  # Monday is not its bucket's last
    assert date(2026, 12, 3) not in sampled[etf.id].closes  # after the valuation day


def test_only_the_owners_manual_prices_are_read(db_session: Session, world) -> None:
    """D-116: Bob's manual prices, on the shared row and even on a row of Alice's asset id,
    never reach Alice; Alice's never reach Bob, and Bob's own asset reads its listing."""
    alice, bob, shared, etf = world["alice"], world["bob"], world["shared"], world["etf"]
    for step, start in ((Step.DAY, END - timedelta(days=40)), (Step.WEEK, years_before(END, 3))):
        mine = prices.sampled_closes(
            db_session, alice.id, {shared.id, etf.id}, start=start, end=END, step=step
        )
        assert Decimal("500.00") not in mine[shared.id].closes.values()
        assert Decimal("501.00") not in mine[shared.id].closes.values()
        assert Decimal("503.00") not in mine[etf.id].closes.values()
        assert date(2026, 11, 29) not in mine[etf.id].manual_days
        theirs = prices.sampled_closes(
            db_session, bob.id, {shared.id, etf.id, world["bobs"].id}, start=start, end=END,
            step=step,
        )  # fmt: skip
        # Alice's asset feeds only Alice: Bob reads his own row on that id and nothing else
        assert theirs[etf.id].closes == {date(2026, 11, 29): Decimal("503.00")}
        assert Decimal("50.00") not in theirs[shared.id].closes.values()
        assert theirs[world["bobs"].id].closes[date(2026, 11, 29)] == Decimal("502.00")


def test_the_carry_in_is_the_latest_price_before_the_start(db_session: Session, world) -> None:
    etf, alice = world["etf"], world["alice"]
    sampled = prices.sampled_closes(
        db_session, alice.id, {etf.id}, start=date(2024, 1, 1), end=END, step=Step.WEEK
    )
    before = [d for d in sampled[etf.id].closes if d < date(2024, 1, 1)]
    assert before == [date(2023, 12, 29)]  # the manual price of that Friday wins its day
    assert date(2023, 12, 29) in sampled[etf.id].manual_days


def test_feeding_listings_name_the_engine_and_the_mark(db_session: Session, world) -> None:
    alice, etf = world["alice"], world["etf"]
    found = prices.feeding_listings(db_session, alice.id, world["ids"])
    # the mismatched listing feeds nothing; the shared row has no listing
    assert set(found) == {etf.id, world["pence"].id}
    assert found[etf.id] == prices.FeedingListing("alpha", None)
    assert prices.feeding_listings(db_session, world["bob"].id, {etf.id}) == {}  # not his


# --- rates ------------------------------------------------------------------------------


@pytest.fixture
def rates(db_session: Session) -> None:
    """USD from 2019 with gaps, GBP from a Tuesday in the middle of 2025, CHF none."""
    rng = random.Random(7)
    usd = [
        Rate(d, "USD", Decimal(rng.randint(9000, 12000)) / 10000)
        for d in _days(FIRST, END + timedelta(days=1))
        if d.weekday() < 5 and d not in GAP and d not in BUCKET_END_GAP and rng.random() > 0.05
    ]
    usd.append(Rate(MONDAY_AFTER_SUNDAY, "USD", Decimal("9.9999")))
    gbp = [
        Rate(d, "GBP", Decimal("0.85")) for d in _days(date(2025, 6, 10), END) if d.weekday() < 5
    ]
    fx.store_rates(db_session, usd + gbp, "test")
    db_session.flush()


@pytest.mark.parametrize(("start", "step"), STARTS)
def test_sampled_rates_read_what_every_rate_reads(
    db_session: Session, rates, start: date, step: Step
) -> None:
    codes = {"USD", "GBP", "CHF"}
    whole = FxRates(fx.rates_for(db_session, codes))
    few = FxRates(fx.sampled_rates(db_session, codes, start=start, end=END, step=step))
    for code in codes:
        assert few.first_rate_date(code) == whole.first_rate_date(code), code
        for day in _checked_days(start, step):
            assert few.rate_date(code, day) == whole.rate_date(code, day), (code, day)
            assert few.rate(code, day) == whole.rate(code, day), (code, day)
    assert whole.first_rate_date("GBP") == date(2025, 6, 10)
    assert whole.first_rate_date("CHF") is None
