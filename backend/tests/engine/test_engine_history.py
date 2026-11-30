"""The history engine: sampling, F, stale, the start, the price chart (§13, D-203).

Invented data only.
"""

import itertools
from datetime import date, timedelta
from uuid import uuid4

import pytest
from factories import assets_by_id, bond, buy, d, deposit, dividend, etf, sell, split, stock_gbx

from portfolio_tracker.engine.history import (
    DateRange,
    HistoryAccount,
    LineStyle,
    MarkerKind,
    PointKind,
    PriceSource,
    Segment,
    SplitFactor,
    Step,
    account_history,
    asset_price_history,
    portfolio_history,
    sample_days,
    split_factors,
    trade_price_comparable,
    years_before,
)
from portfolio_tracker.engine.ledger import replay
from portfolio_tracker.engine.model import Asset, AssetType, QuoteUnit, SplitRatio
from portfolio_tracker.engine.valuation import FxRates, PriceHistory
from portfolio_tracker.marketdata.units import Rescale, compatible


def _account(*txs, currency: str = "EUR") -> HistoryAccount:  # type: ignore[no-untyped-def]
    return HistoryAccount(uuid4(), currency, tuple(txs))


def _days(start: date, end: date) -> list[date]:
    return [start + timedelta(days=i) for i in range((end - start).days + 1)]


# Sampling ---------------------------------------------------------------------------------


def test_up_to_one_year_every_day_is_a_point() -> None:
    step, days = sample_days(date(2025, 11, 28), date(2026, 11, 28))
    assert step is Step.DAY and len(days) == 366
    step, days = sample_days(date(2023, 11, 28), date(2024, 11, 28))  # across 29 Feb 2024
    assert step is Step.DAY and len(days) == 367
    assert days == tuple(_days(date(2023, 11, 28), date(2024, 11, 28)))


def test_366_days_without_a_29_february_are_more_than_a_year() -> None:
    step, days = sample_days(date(2025, 11, 27), date(2026, 11, 28))
    assert step is Step.WEEK
    assert all(day.weekday() == 6 for day in days[:-1])  # Sundays, then the valuation day
    assert days[0] == date(2025, 11, 30) and days[-1] == date(2026, 11, 28)


def test_a_valuation_day_on_a_sunday_is_not_counted_twice() -> None:
    _, days = sample_days(date(2025, 1, 1), date(2026, 11, 29))  # a Sunday
    assert days[-1] == date(2026, 11, 29) and days[-2] == date(2026, 11, 22)


def test_five_years_are_weekly_and_one_day_more_is_monthly() -> None:
    step, days = sample_days(date(2021, 11, 28), date(2026, 11, 28))
    assert step is Step.WEEK and len(days) <= 262
    step, days = sample_days(date(2021, 11, 27), date(2026, 11, 28))
    assert step is Step.MONTH
    assert days[0] == date(2021, 11, 30) and days[-1] == date(2026, 11, 28)
    assert date(2024, 2, 29) in days and date(2023, 2, 28) in days
    assert len(days) == 61


def test_a_long_history_has_one_point_per_month() -> None:
    step, days = sample_days(date(1996, 3, 15), date(2026, 11, 28))
    assert step is Step.MONTH
    assert days[0] == date(1996, 3, 31) and days[-2] == date(2026, 10, 31)
    assert len(days) == 30 * 12 + 8 + 1  # Mar 1996 to Oct 2026, then the valuation day


def test_a_single_day_and_a_start_after_the_end() -> None:
    assert sample_days(date(2026, 5, 1), date(2026, 5, 1)) == (Step.DAY, (date(2026, 5, 1),))
    with pytest.raises(ValueError):
        sample_days(date(2026, 5, 2), date(2026, 5, 1))


def test_one_year_before_29_february_is_28_february() -> None:
    assert years_before(date(2024, 2, 29), 1) == date(2023, 2, 28)
    assert years_before(date(2026, 11, 28), 5) == date(2021, 11, 28)


def test_split_factors_count_only_the_splits_after_each_day() -> None:
    splits = [
        (date(2026, 7, 1), SplitRatio(d(3), d(1))),
        (date(2026, 6, 1), SplitRatio(d(2), d(1))),
    ]
    days = [date(2026, 5, 31), date(2026, 6, 1), date(2026, 6, 15), date(2026, 7, 1)]
    factors = split_factors(splits, days)
    assert [(f.new, f.old) for f in factors] == [(6, 1), (3, 1), (3, 1), (1, 1)]
    assert factors[-1].is_one
    assert SplitFactor(d(2), d(3)).quantity_today(d(10)) == d("6.66666667")
    assert SplitFactor(d(2), d(1)).price_today(d(100)) == d(50)


# Value over time: stale, estimated, the start ------------------------------------------------

MON = date(2026, 6, 1)


def test_a_null_day_and_a_six_day_gap_are_not_stale_a_seven_day_gap_is() -> None:
    a = etf()
    account = _account(buy(a, MON, "1", "100"))
    closes = {MON: d(100), MON + timedelta(3): d(101), MON + timedelta(9): d(102)}  # 3, 6 days
    closes[MON + timedelta(16)] = d(103)  # 7 days
    history = account_history(
        account,
        assets_by_id(a),
        {a.id: PriceHistory(closes)},
        FxRates({}),
        start=None,
        valuation_day=MON + timedelta(16),
    )
    assert history.stale == (DateRange(MON + timedelta(15), MON + timedelta(15)),)
    assert [p.day for p in history.points if p.stale] == [MON + timedelta(15)]
    assert history.estimated == ()


def test_manual_prices_and_positions_at_cost_are_estimated_never_stale() -> None:
    a, b = etf(), etf()
    account = _account(buy(a, MON, "1", "100"), buy(b, MON, "1", "50"))
    prices = {a.id: PriceHistory({MON: d(100)}, {MON})}  # a manual price, b no price at all
    history = account_history(
        account,
        assets_by_id(a, b),
        prices,
        FxRates({}),
        start=None,
        valuation_day=MON + timedelta(30),
    )
    assert history.stale == () and not any(p.stale for p in history.points)
    assert set(history.estimated) == {a.id, b.id}
    assert history.points[-1].securities == d(150)


def test_a_stale_rate_marks_its_days() -> None:
    usd = etf("USD")
    account = _account(buy(usd, MON, "1", "100"))
    fx = FxRates({"USD": {MON: d("1.25")}})
    history = account_history(
        account,
        assets_by_id(usd),
        {usd.id: PriceHistory({day: d(125) for day in _days(MON, MON + timedelta(8))})},
        fx,
        start=None,
        valuation_day=MON + timedelta(8),
    )
    assert history.stale == (DateRange(MON + timedelta(6), MON + timedelta(8)),)


def test_the_start_moves_to_the_first_rate_of_a_needed_currency() -> None:
    usd = etf("USD")
    account = _account(deposit(MON, "500"), buy(usd, MON, "1", "100"))
    fx = FxRates({"USD": {MON + timedelta(4): d("1.25")}})
    history = account_history(
        account,
        assets_by_id(usd),
        {},
        fx,
        start=MON - timedelta(30),
        valuation_day=MON + timedelta(9),
    )
    assert history.points[0].day == MON + timedelta(4)
    assert history.start_currency == "USD" and not history.partial


def test_no_rate_is_needed_within_one_currency_or_for_eur() -> None:
    a = etf()
    account = _account(buy(a, MON, "1", "100"))
    history = portfolio_history(
        [account], assets_by_id(a), {}, FxRates({}), "EUR", start=None, valuation_day=MON
    )
    assert [p.day for p in history.points] == [MON]
    assert history.start_currency is None and not history.partial
    gbp = etf("GBP")
    alone = _account(buy(gbp, MON, "1", "100"), currency="GBP")
    history = portfolio_history(
        [alone], assets_by_id(gbp), {}, FxRates({}), "GBP", start=None, valuation_day=MON
    )
    assert history.unavailable_currencies == () and not history.partial


def test_a_currency_without_any_rate_is_left_out_and_does_not_move_the_start() -> None:
    a, g = etf(), etf("GBP")
    eur = _account(deposit(MON + timedelta(5), "100"), buy(a, MON + timedelta(5), "1", "100"))
    gbp = _account(deposit(MON, "70"), buy(g, MON, "1", "70"), currency="GBP")
    history = portfolio_history(
        [eur, gbp],
        assets_by_id(a, g),
        {},
        FxRates({}),
        "EUR",
        start=None,
        valuation_day=MON + timedelta(9),
    )
    assert history.points[0].day == MON + timedelta(5)  # GBP's first transaction does not count
    assert history.unavailable_currencies == ("GBP",) and history.partial
    assert all(p.partial for p in history.points)
    assert history.points[-1].securities == d(100)


def test_a_position_quoted_without_any_rate_makes_the_points_partial() -> None:
    a, usd = etf(), etf("USD")
    account = _account(buy(a, MON, "1", "100"), buy(usd, MON, "1", "80"))
    history = account_history(
        account,
        assets_by_id(a, usd),
        {usd.id: PriceHistory({MON: d(90)})},  # priced, but no rate to convert it
        FxRates({}),
        start=None,
        valuation_day=MON + timedelta(2),
    )
    last = history.points[-1]
    assert history.unavailable_currencies == ("USD",) and history.partial and last.partial
    assert (last.securities, last.valued_cost, last.invested_capital) == (d(100), d(100), d(180))
    # The gap between the two lines is on the cost counted, as the summary's (D-206, D-64).
    assert last.unrealized == d(0)


def test_nothing_in_scope_gives_no_points_and_a_purchase_on_the_valuation_day_one() -> None:
    history = portfolio_history(
        [_account()], {}, {}, FxRates({}), "EUR", start=None, valuation_day=MON
    )
    assert history.points == () and not history.partial
    a = etf()
    one = account_history(
        _account(buy(a, MON, "1", "100")),
        assets_by_id(a),
        {},
        FxRates({}),
        start=None,
        valuation_day=MON,
    )
    assert [(p.day, p.securities) for p in one.points] == [(MON, d(100))]


def test_the_engine_changes_no_current_figure() -> None:
    """The last point is the summary's own valuation: same replay, same prices, F = 1."""
    a = etf()
    txs = [buy(a, MON, "10", "1000"), split(a, MON + timedelta(10), "2", "1")]
    prices = {a.id: PriceHistory({MON: d(50), MON + timedelta(12): d(55)})}
    history = account_history(
        _account(*txs),
        assets_by_id(a),
        prices,
        FxRates({}),
        start=None,
        valuation_day=MON + timedelta(12),
    )
    assert history.points[-1].securities == 20 * d(55)
    assert history.points[0].securities == d(1000)  # 10 x 2 x 50: in today's units (§8)
    assert replay(txs).positions[a.id].quantity == 20


# The price chart ------------------------------------------------------------------------


def _chart(asset, accounts, prices, end, start=None):  # type: ignore[no-untyped-def]
    return asset_price_history(asset, accounts, prices, start=start, valuation_day=end)


def test_segments_null_day_christmas_gap_and_a_stale_gap() -> None:
    a = etf()
    account = _account(buy(a, date(2026, 12, 17), "1", "100"))
    closes = {
        date(2026, 12, 17): d(100),  # Thursday
        date(2026, 12, 21): d(101),  # Monday: a null Friday
        date(2026, 12, 24): d(102),
        date(2026, 12, 30): d(103),  # 6 days: not stale
        date(2027, 1, 6): d(104),  # 7 days: stale on 5 January
    }
    chart = _chart(a, [account], PriceHistory(closes), date(2027, 1, 6))
    assert [s.style for s in chart.segments] == [LineStyle.SOLID] * 3 + [LineStyle.DASHED]
    assert chart.stale == (DateRange(date(2027, 1, 5), date(2027, 1, 5)),)
    friday = next(p for p in chart.days if p.day == date(2026, 12, 18))
    assert (friday.price, friday.price_day, friday.source) == (
        d(100),
        date(2026, 12, 17),
        PriceSource.PROVIDER,
    )
    assert next(p for p in chart.days if p.day == date(2027, 1, 5)).source is PriceSource.STALE


def test_a_manual_only_series_is_dashed_with_a_flat_tail() -> None:
    a = etf()
    account = _account(buy(a, date(2026, 3, 1), "1", "10"))
    prices = PriceHistory(
        {date(2026, 3, 10): d(10), date(2026, 4, 20): d(11)}, {date(2026, 3, 10), date(2026, 4, 20)}
    )
    chart = _chart(a, [account], prices, date(2026, 5, 1))
    assert [p.kind for p in chart.points] == [PointKind.MANUAL, PointKind.MANUAL]
    assert chart.segments == (
        Segment(date(2026, 3, 10), date(2026, 4, 20), LineStyle.DASHED),
        Segment(date(2026, 4, 20), date(2026, 5, 1), LineStyle.DASHED, flat=True),
    )
    assert chart.stale == ()
    assert {p.source for p in chart.days if p.price is not None} == {PriceSource.MANUAL}


def test_nothing_before_the_first_price_while_the_average_cost_is_drawn() -> None:
    a = etf()
    account = _account(buy(a, date(2026, 2, 1), "4", "100", unit_price=d(25)))
    chart = _chart(a, [account], PriceHistory({date(2026, 3, 1): d(30)}), date(2026, 3, 2))
    february = [p for p in chart.days if p.day < date(2026, 3, 1)]
    assert {(p.price, p.source) for p in february} == {(None, PriceSource.NONE)}
    assert all(p.pmc == d(25) for p in chart.days)
    assert chart.points == (chart.points[0],) and chart.points[0].day == date(2026, 3, 1)
    assert chart.segments == ()  # one point, a fresh close: no tail
    assert [(m.kind, m.price) for m in chart.markers] == [(MarkerKind.BUY, d(25))]


def test_the_tail_follows_a_stale_close_but_not_a_fresh_one() -> None:
    a = etf()
    account = _account(buy(a, date(2026, 10, 1), "1", "10"))
    prices = PriceHistory({date(2026, 10, 1): d(10), date(2026, 10, 10): d(11)})
    stale = _chart(a, [account], prices, date(2026, 11, 28))
    assert stale.segments[-1] == Segment(
        date(2026, 10, 10), date(2026, 11, 28), LineStyle.DASHED, True
    )
    assert stale.stale == (
        DateRange(date(2026, 10, 7), date(2026, 10, 9)),  # 9 days from 1 to 10 October
        DateRange(date(2026, 10, 16), date(2026, 11, 28)),
    )
    fresh = _chart(a, [account], prices, date(2026, 10, 12))  # two days later: no tail
    assert [s.flat for s in fresh.segments] == [False]


def test_a_price_before_the_range_enters_the_line_from_the_left() -> None:
    a = etf()
    account = _account(buy(a, date(2025, 1, 1), "1", "10"))
    prices = PriceHistory({date(2026, 5, 29): d(10), date(2026, 6, 2): d(11)})
    chart = _chart(a, [account], prices, date(2026, 6, 3), start=date(2026, 6, 1))
    assert [p.day for p in chart.points] == [date(2026, 5, 29), date(2026, 6, 2)]
    assert chart.days[0].price == d(10) and chart.segments[0].style is LineStyle.SOLID


def test_weekly_segments_read_the_sample_days() -> None:
    a = etf()
    account = _account(buy(a, date(2024, 1, 1), "1", "10"))
    weekdays = [day for day in _days(date(2024, 1, 1), date(2026, 1, 1)) if day.weekday() < 5]
    gap = (date(2025, 3, 1), date(2025, 3, 21))  # three weeks without a close
    closes = {day: d(10) for day in weekdays if not gap[0] <= day <= gap[1]}
    chart = _chart(a, [account], PriceHistory(closes), date(2026, 1, 1))
    assert chart.step is Step.WEEK
    dashed = [s for s in chart.segments if s.style is LineStyle.DASHED]
    # the last close before the gap (Fri 28 Feb) to the next weekly point (Fri 28 Mar); the
    # Sundays 9, 16 and 23 March carry a close more than 5 days old
    assert dashed == [Segment(date(2025, 2, 28), date(2025, 3, 28), LineStyle.DASHED)]
    assert chart.stale == (DateRange(date(2025, 3, 9), date(2025, 3, 23)),)


def test_every_trade_from_the_range_start_has_its_marker_on_a_weekly_or_monthly_series() -> None:
    # MAX starts on the first purchase, a Wednesday: the first sample day is the Sunday after,
    # yet the purchase, and a dividend before that Sunday, are markers (D-203 (8))
    a = etf()
    account = _account(
        buy(a, date(2025, 1, 8), "2", "200", unit_price=d(100)),
        dividend(a, date(2025, 1, 10), "3"),
        split(a, date(2025, 3, 5), "2", "1"),
    )
    for valuation_day, step in ((date(2026, 11, 28), Step.WEEK), (date(2031, 2, 1), Step.MONTH)):
        chart = _chart(a, [account], PriceHistory({date(2025, 1, 6): d(99)}), valuation_day)
        assert chart.step is step and chart.days[0].day > date(2025, 1, 10)
        assert [(m.day, m.kind, m.price) for m in chart.markers] == [
            (date(2025, 1, 8), MarkerKind.BUY, d(50)),
            (date(2025, 1, 10), MarkerKind.INCOME, None),
            (date(2025, 3, 5), MarkerKind.SPLIT, None),
        ]
    # a range that starts later still leaves out the trades before it
    later = _chart(
        a,
        [account],
        PriceHistory({date(2025, 1, 6): d(99)}),
        date(2026, 11, 28),
        start=date(2025, 1, 9),
    )
    assert [m.kind for m in later.markers] == [MarkerKind.INCOME, MarkerKind.SPLIT]


def test_a_split_converts_the_average_cost_the_markers_and_a_manual_price() -> None:
    a = etf()
    account = _account(
        buy(a, date(2026, 3, 2), "10", "1000", unit_price=d(100)),
        split(a, date(2026, 4, 15), "2", "1"),
    )
    prices = PriceHistory({date(2026, 3, 31): d(120)}, {date(2026, 3, 31)})
    chart = _chart(a, [account], prices, date(2026, 4, 30))
    assert {p.pmc for p in chart.days} == {d(50)}
    assert chart.points == (chart.points[0],) and chart.points[0].price == d(60)
    assert chart.days[-1].price == d(60)
    assert [(m.kind, m.price) for m in chart.markers] == [
        (MarkerKind.BUY, d(50)),
        (MarkerKind.SPLIT, None),
    ]
    assert chart.markers[1].ratio == SplitRatio(d(2), d(1))


def test_trade_prices_are_markers_only() -> None:
    a = etf()
    closes = PriceHistory({date(2026, 3, 2): d(100), date(2026, 3, 5): d(101)})

    def chart(unit_price: str):  # type: ignore[no-untyped-def]
        account = _account(buy(a, date(2026, 3, 3), "1", "100", unit_price=d(unit_price)))
        return _chart(a, [account], closes, date(2026, 3, 6))

    low, high = chart("90"), chart("140")
    assert (low.points, low.segments, low.days) == (high.points, high.segments, high.days)
    assert (low.markers[0].price, high.markers[0].price) == (d(90), d(140))


def test_no_marker_price_and_no_average_cost_in_another_currency() -> None:
    usd = etf("USD")
    account = _account(
        buy(usd, MON, "2", "160", unit_price=d(100)), dividend(usd, MON + timedelta(1), "3")
    )
    chart = _chart(usd, [account], PriceHistory({MON: d(100)}), MON + timedelta(2))
    assert chart.pmc_unavailable == ("EUR",) and {p.pmc for p in chart.days} == {None}
    assert [(m.kind, m.price) for m in chart.markers] == [
        (MarkerKind.BUY, None),
        (MarkerKind.INCOME, None),
    ]


def test_the_average_cost_of_two_accounts_is_weighted_in_today_units() -> None:
    a = etf()
    first = _account(buy(a, MON, "10", "1000"), split(a, MON + timedelta(5), "2", "1"))
    second = _account(buy(a, MON + timedelta(6), "20", "1200"))
    chart = _chart(a, [first, second], PriceHistory({MON: d(50)}), MON + timedelta(7))
    assert chart.days[0].pmc == d(50)  # 1000 / (10 x 2)
    assert chart.days[5].pmc == d(50)  # the split day: 1000 / 20
    assert chart.days[6].pmc == d(55)  # 2200 / (20 + 20)


def test_a_bond_average_cost_is_in_percent_of_nominal() -> None:
    b = bond()
    chart = _chart(
        b, [_account(buy(b, MON, "5000", "4875", "5"))], PriceHistory({MON: d("98.2")}), MON
    )
    assert chart.days[0].pmc == d("97.6")


def test_no_transaction_in_view_gives_the_price_line_only() -> None:
    a = etf()
    chart = _chart(a, [_account()], PriceHistory({MON: d(10)}), MON + timedelta(2), start=MON)
    assert len(chart.points) == 1 and chart.markers == () and not chart.adjusted_suspect
    assert {p.pmc for p in chart.days} == {None}


# The value of the position on the price chart (D-209) --------------------------------------


def test_the_value_starts_with_the_first_purchase_and_is_zero_once_sold() -> None:
    a = etf()
    account = _account(
        buy(a, MON + timedelta(1), "4", "400", unit_price=d(100)),
        sell(a, MON + timedelta(3), "4", "440"),
    )
    closes = PriceHistory({MON: d(100), MON + timedelta(1): d(100), MON + timedelta(2): d(110)})
    chart = _chart(a, [account], closes, MON + timedelta(4), start=MON)
    assert chart.value_currency == "EUR" and chart.value_unavailable == ()
    rows = [(p.quantity, p.value, p.value_partial) for p in chart.days]
    assert rows == [
        (None, None, False),  # nothing held yet: no value, the line starts later
        (d(4), d(400), False),
        (d(4), d(440), False),
        (d(0), d(0), False),  # sold out: the summary's 0
        (d(0), d(0), False),
    ]


def test_with_no_price_the_value_is_the_cost_as_in_the_totals() -> None:
    a = etf()
    account = _account(buy(a, MON, "4", "100", "1"))
    chart = _chart(a, [account], PriceHistory({MON + timedelta(1): d(30)}), MON + timedelta(1))
    assert (chart.days[0].source, chart.days[0].value) == (PriceSource.NONE, d(101))
    assert chart.days[1].value == d(120)


def test_a_manual_price_before_a_split_values_the_position_in_today_units() -> None:
    a = etf()
    account = _account(
        buy(a, date(2026, 3, 2), "10", "1000"), split(a, date(2026, 4, 15), "2", "1")
    )
    manual = PriceHistory({date(2026, 3, 31): d(120)}, {date(2026, 3, 31)})
    chart = _chart(a, [account], manual, date(2026, 4, 30))
    by_day = {p.day: p for p in chart.days}
    before, after = by_day[date(2026, 3, 31)], by_day[date(2026, 4, 30)]
    assert (before.quantity, before.price, before.value) == (d(20), d(60), d(1200))  # E14
    assert (after.quantity, after.price, after.value) == (d(20), d(60), d(1200))


def test_a_bond_and_a_pence_price_give_an_amount() -> None:
    b = bond()
    chart = _chart(
        b, [_account(buy(b, MON, "5000", "4875", "5"))], PriceHistory({MON: d("98.2")}), MON
    )
    assert (chart.days[0].quantity, chart.days[0].value) == (d(5000), d(4910))
    g = stock_gbx()
    chart = _chart(
        g,
        [_account(buy(g, MON, "100", "240"), currency="GBP")],
        PriceHistory({MON: d(250)}),
        MON,
    )
    assert chart.days[0].value == d(250)  # 100 x 250 pence


def test_another_currency_is_converted_each_day_and_partial_without_a_rate() -> None:
    usd = etf("USD")
    account = _account(buy(usd, MON, "10", "800"))
    closes = PriceHistory({MON: d(100)})
    rates = FxRates({"USD": {MON + timedelta(1): d("1.25")}})
    chart = asset_price_history(
        usd, [account], closes, fx=rates, start=None, valuation_day=MON + timedelta(1)
    )
    assert chart.value_currency == "EUR"
    assert [(p.value, p.value_partial) for p in chart.days] == [
        (None, True),  # no rate yet: not invented
        (d(800), False),  # 1000 USD / 1.25
    ]
    assert chart.value_unavailable == ()
    without = _chart(usd, [account], closes, MON + timedelta(1))
    assert without.value_unavailable == ("USD",)
    assert {(p.value, p.value_partial) for p in without.days} == {(None, True)}


def test_two_accounts_in_two_currencies_sum_in_the_reporting_currency() -> None:
    a = etf()
    euro = _account(buy(a, MON, "10", "1000"))
    dollar = _account(buy(a, MON, "5", "625"), currency="USD")
    rates = FxRates({"USD": {MON: d("1.25")}, "GBP": {MON: d("0.8")}})
    chart = asset_price_history(
        a,
        [euro, dollar],
        PriceHistory({MON: d(100)}),
        fx=rates,
        value_currency="EUR",
        start=None,
        valuation_day=MON,
    )
    assert (chart.days[0].quantity, chart.days[0].value) == (d(15), d(1500))  # 1000 + 625 / 1.25
    in_pounds = asset_price_history(
        a,
        [euro, dollar],
        PriceHistory({MON: d(100)}),
        fx=rates,
        value_currency="GBP",
        start=None,
        valuation_day=MON,
    )
    assert in_pounds.days[0].value == d(1200)
    alone = asset_price_history(
        a,
        [euro, dollar],
        PriceHistory({MON: d(100)}),
        value_currency="EUR",
        start=None,
        valuation_day=MON,
    )
    # the USD account has no rate to EUR: left out (D-73), the day partial
    assert (alone.days[0].value, alone.days[0].value_partial) == (d(1000), True)
    assert alone.value_unavailable == ("USD",)


# The detected note (Q6) -------------------------------------------------------------------


def _suspect(
    asset: Asset, trades: list[tuple[int, str]], close: str = "100", currency: str = "EUR"
) -> bool:
    txs = [buy(asset, MON + timedelta(n), "1", price, unit_price=d(price)) for n, price in trades]
    closes = PriceHistory({MON + timedelta(n): d(close) for n, _ in trades})
    return _chart(
        asset, [_account(*txs, currency=currency)], closes, MON + timedelta(30)
    ).adjusted_suspect


def test_two_trade_days_over_25_percent_raise_the_note_one_does_not() -> None:
    a = etf()
    assert _suspect(a, [(0, "130"), (3, "126")])
    assert not _suspect(a, [(0, "130"), (3, "120")])
    assert not _suspect(a, [(0, "130"), (0, "131")])  # one day, twice


def test_one_trade_day_over_40_percent_raises_the_note() -> None:
    assert _suspect(etf(), [(0, "141")])
    assert not _suspect(etf(), [(0, "140")])
    assert _suspect(etf(), [(0, "59")])


def test_bonds_pence_and_other_currencies_are_never_compared() -> None:
    assert not _suspect(bond(), [(0, "200"), (1, "200")])
    assert not _suspect(stock_gbx(), [(0, "200"), (1, "200")], currency="GBP")
    assert not _suspect(etf("USD"), [(0, "200"), (1, "200")])


def test_a_manual_price_or_a_carried_close_is_never_compared() -> None:
    a = etf()
    txs = [buy(a, MON + timedelta(n), "1", "200", unit_price=d(200)) for n in (1, 2)]
    manual = PriceHistory(
        {MON + timedelta(1): d(100), MON + timedelta(2): d(100)},
        {MON + timedelta(1), MON + timedelta(2)},
    )
    carried = PriceHistory({MON: d(100)})
    for prices in (manual, carried):
        assert not _chart(a, [_account(*txs)], prices, MON + timedelta(5)).adjusted_suspect


def test_a_trade_before_a_split_is_compared_in_today_units() -> None:
    a = etf()
    txs = [
        buy(a, MON, "1", "200", unit_price=d(200)),
        buy(a, MON + timedelta(1), "1", "200", unit_price=d(200)),
        split(a, MON + timedelta(2), "2", "1"),
    ]
    closes = PriceHistory({MON: d(100), MON + timedelta(1): d(100)})
    assert not _chart(a, [_account(*txs)], closes, MON + timedelta(5)).adjusted_suspect
    without_split = [*txs[:2]]
    assert _chart(a, [_account(*without_split)], closes, MON + timedelta(5)).adjusted_suspect


def test_comparable_trade_prices_are_units_compatible_with_factor_one() -> None:
    for kind, unit, quote, account in itertools.product(
        AssetType, QuoteUnit, ("EUR", "GBP", "USD"), ("EUR", "GBP", "USD")
    ):
        asset = Asset(uuid4(), kind, quote, unit)
        # the asset's quote against the trade price, read as the account currency's own unit
        expected = compatible(quote, unit, kind, account, QuoteUnit.CURRENCY) == Rescale(d(1))
        assert trade_price_comparable(asset, account) is expected, (kind, unit, quote, account)
