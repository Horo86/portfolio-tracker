"""The history series equals the slow valuation of each day (§13, D-203). Invented data.

The slow way replays each sample day on its own (`replay(as_of=day)`), looks prices and rates
up by search, applies §8 (a provider close is in today's units: the quantity held on a day
before a split is multiplied by the splits after that day) in plain code of its own, then
calls `value_account` and `aggregate` as the summary does.
"""

from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal
from types import MappingProxyType
from uuid import UUID, uuid4

from hypothesis import event, given
from hypothesis import strategies as st
from test_engine_properties import SLOW, START, ledgers

from portfolio_tracker.engine.decimals import mul_div8
from portfolio_tracker.engine.history import (
    HistoryAccount,
    account_history,
    portfolio_history,
    sample_days,
)
from portfolio_tracker.engine.ledger import replay
from portfolio_tracker.engine.model import Asset, TransactionType
from portfolio_tracker.engine.portfolio import AccountInput, aggregate, portfolio_value_on
from portfolio_tracker.engine.valuation import (
    AccountValuation,
    FxRates,
    PriceHistory,
    value_account,
)

PRICES = st.decimals(min_value="0.01", max_value="500", places=4)
RATES = st.decimals(min_value="0.5", max_value="2", places=4)


def _slow_valuation(
    account: HistoryAccount,
    assets: dict[UUID, Asset],
    prices: dict[UUID, PriceHistory],
    fx: FxRates,
    day: date,
) -> AccountValuation:
    ledger = replay(account.transactions, as_of=day)
    positions = dict(ledger.positions)
    for asset_id, position in ledger.positions.items():
        series = prices.get(asset_id)
        found = series.on_or_before(day) if series else None
        if not position.quantity or found is None or series is None or series.is_manual(found[0]):
            continue
        later = [
            tx.split_ratio
            for tx in account.transactions
            if tx.type is TransactionType.STOCK_SPLIT
            and tx.asset_id == asset_id
            and tx.trade_date > day
            and tx.split_ratio is not None
        ]
        if later:
            new, old = Decimal(1), Decimal(1)
            for ratio in later:
                new, old = new * ratio.new, old * ratio.old
            positions[asset_id] = replace(position, quantity=mul_div8(position.quantity, new, old))
    adjusted = replace(ledger, positions=MappingProxyType(positions))
    return value_account(adjusted, assets, prices, fx, account.currency, day)


@st.composite
def scopes(draw: st.DrawFn) -> tuple:
    """One to three accounts with their own assets, prices with gaps and manual days, rates
    that may start late or not exist, a valuation day near or far, and a range start."""
    accounts, assets = [], {}
    for _ in range(draw(st.integers(1, 3))):
        account_assets, txs = draw(ledgers())
        assets.update({a.id: a for a in account_assets})
        currency = draw(st.sampled_from(["EUR", "EUR", "USD"]))
        accounts.append(HistoryAccount(uuid4(), currency, tuple(txs)))
    last = max(tx.trade_date for a in accounts for tx in a.transactions)
    far = draw(st.booleans())
    valuation_day = last + timedelta(
        days=draw(st.integers(400, 2200) if far else st.integers(0, 6))
    )
    span = (valuation_day - START).days
    prices = {}
    for asset_id in assets:
        days = draw(st.lists(st.integers(-5, span), max_size=12, unique=True))
        values = {START + timedelta(days=n): draw(PRICES) for n in days}
        manual = [day for day in values if draw(st.booleans())]
        prices[asset_id] = PriceHistory(values, manual)
    rates = {}
    for code in ("USD", "CHF"):
        if draw(st.booleans()):
            days = draw(st.lists(st.integers(-3, span), min_size=1, max_size=10, unique=True))
            rates[code] = {START + timedelta(days=n): draw(RATES) for n in days}
    start = draw(st.one_of(st.none(), st.integers(-10, span).map(lambda n: START + timedelta(n))))
    reporting = draw(st.sampled_from(["EUR", "USD", "CHF"]))
    return accounts, assets, prices, FxRates(rates), start, valuation_day, reporting


def _figures(point: object) -> tuple:
    return tuple(
        getattr(point, name)
        for name in ("securities", "invested_capital", "valued_cost", "cash", "partial")
    )


@SLOW
@given(scopes())
def test_each_point_of_an_account_equals_its_slow_valuation(scope: tuple) -> None:
    accounts, assets, prices, fx, start, valuation_day, _ = scope
    account = accounts[0]
    history = account_history(account, assets, prices, fx, start=start, valuation_day=valuation_day)
    if not history.points:
        assert history.partial
        return
    assert history.points[-1].day == valuation_day
    if any(tx.type is TransactionType.STOCK_SPLIT for tx in account.transactions):
        event("a split in the account")
    for point in history.points:
        slow = _slow_valuation(account, assets, prices, fx, point.day)
        expected = (
            slow.securities_value,
            slow.totals.invested_capital,
            slow.valued_cost,
            slow.cash,
            slow.partial,
        )
        assert _figures(point) == expected, point.day


@SLOW
@given(scopes())
def test_each_point_of_the_portfolio_equals_the_slow_aggregate(scope: tuple) -> None:
    accounts, assets, prices, fx, start, valuation_day, reporting = scope
    history = portfolio_history(
        accounts, assets, prices, fx, reporting, start=start, valuation_day=valuation_day
    )
    for point in history.points:
        inputs = [
            AccountInput(a.currency, _slow_valuation(a, assets, prices, fx, point.day), True)
            for a in accounts
        ]
        figures = aggregate(inputs, fx, reporting, point.day)
        expected = (
            figures.securities_value,
            figures.invested_capital,
            figures.valued_cost,
            figures.cash,
            figures.partial,
        )
        assert _figures(point) == expected, point.day
        # `portfolio_value_on` converts each account's total once, `aggregate` (the summary)
        # its securities and its cash apart: equal up to that rounding (§0), per account.
        value, partial = portfolio_value_on(inputs, fx, reporting, point.day)
        assert partial == point.partial
        assert abs(point.total - value) <= Decimal("0.00000001") * len(accounts)
    if history.points:
        assert history.points[-1].day == valuation_day


@SLOW
@given(scopes())
def test_the_last_point_is_the_summary_of_the_valuation_day(scope: tuple) -> None:
    """On the valuation day F = 1: the last point is `value_account(replay(...))` with no
    adjustment at all, the summary's own computation."""
    accounts, assets, prices, fx, start, valuation_day, _ = scope
    account = accounts[0]
    history = account_history(account, assets, prices, fx, start=start, valuation_day=valuation_day)
    if not history.points:
        return
    summary = value_account(
        replay(account.transactions, as_of=valuation_day),
        assets,
        prices,
        fx,
        account.currency,
        valuation_day,
    )
    last = history.points[-1]
    assert (last.securities, last.invested_capital, last.cash) == (
        summary.securities_value,
        summary.totals.invested_capital,
        summary.cash,
    )


@given(
    st.dates(date(2000, 1, 1), date(2030, 12, 31)),
    st.integers(0, 12000),
)
def test_sample_days_rise_end_on_the_valuation_day_and_stay_bounded(end: date, back: int) -> None:
    start = end - timedelta(days=back)
    step, days = sample_days(start, end)
    assert days[-1] == end and list(days) == sorted(set(days))
    assert days[0] >= start
    years = back / 365.25
    bound = {"DAY": 367, "WEEK": 262, "MONTH": int(12 * years) + 2}[step.value]
    assert len(days) <= bound
