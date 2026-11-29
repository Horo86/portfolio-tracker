"""History series of the logged-in user (D-204, D-205): the value of a view over time and the
price chart of one security, computed on request by the history engine (`engine/history.py`,
D-203), never stored (D-84).

Thin on purpose: load the owner's accounts, transactions, assets, prices and rates, call
`portfolio_history`, `account_history` or `asset_price_history`, and add the two flags of the
price history ("being updated", "not downloaded again"). Ownership is checked by the caller,
as for the other reports (D-92); only the owner's transactions and manual prices are read
(D-116).

**Reads.** Prices and rates are read sampled for the step of the earliest day the series can
start (`prices.sampled_closes`, `fx.sampled_rates`): every sample day reads what the whole
series would give. The engine may start later (a currency's first rate, §12, or an account
left out for want of a rate), and a later start can mean a finer step; then the data are read
once more for that step, from just before the first point, and the engine called again. The
second answer is final: its start depends only on the first transaction and the first rates,
which both reads give exactly.
"""

import calendar
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal
from uuid import UUID

from sqlalchemy.orm import Session

from portfolio_tracker.db import models
from portfolio_tracker.engine.history import (
    AssetPriceHistory,
    HistoryAccount,
    Step,
    ValueHistory,
    account_history,
    asset_price_history,
    portfolio_history,
    sample_days,
    years_before,
)
from portfolio_tracker.engine.ledger import replay
from portfolio_tracker.engine.model import Asset, TransactionType
from portfolio_tracker.engine.valuation import FX_BASE, FxRates, PriceHistory
from portfolio_tracker.repositories import accounts, assets, fx, mapping, prices
from portfolio_tracker.repositories import transactions as txs
from portfolio_tracker.services import price_sources
from portfolio_tracker.services.reports import valuation_day

T = TransactionType

# The ranges (D-204): the value of a view and, since D-209, the price of a security over the
# same six, so the two charts cannot drift apart.
HistoryRange = Literal["1M", "6M", "1Y", "3Y", "5Y", "MAX"]
DEFAULT_RANGE = "1Y"

# A split recorded this recently may still be ahead of the provider's rescale (D-201 (7)).
SPLIT_SETTLE_DAYS = 7


# Ranges ----------------------------------------------------------------------------------


def months_before(day: date, months: int) -> date:
    """The same calendar day `months` earlier, clamped to the end of a shorter month."""
    index = day.year * 12 + day.month - 1 - months
    year, month = divmod(index, 12)
    month += 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def range_start(name: str, valuation_day: date) -> date | None:
    """The first day of a range ending on the valuation day, both included: the same calendar
    day 1 or 6 months, or 1, 3 or 5 years earlier; None for MAX (from the first transaction
    in view)."""
    if name == "MAX":
        return None
    count, unit = int(name[:-1]), name[-1]
    if unit == "Y":
        return years_before(valuation_day, count)
    if unit == "M":
        return months_before(valuation_day, count)
    raise ValueError(f"unknown range {name}")


# Flags (D-205) -----------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class MarketState:
    """What decides whether a listing's history can be downloaded again now: market data on
    (`PT_MARKET_DATA`), its engine enabled in the stored configuration and in this version."""

    on: bool
    enabled: frozenset[str]
    known: frozenset[str]

    def live(self, engine: str) -> bool:
        return self.on and engine in self.enabled and engine in self.known


def market_state(db: Session, on: bool, known: Sequence[str]) -> MarketState:
    """Read the way the price-sources page reads it (D-188): the stored configuration's
    enabled engines and the registry's names."""
    return MarketState(on, frozenset(price_sources.stored(db).enabled), frozenset(known))


@dataclass(frozen=True, slots=True)
class HistoryFlags:
    pending: bool  # past values may change at the next run
    unverified: int  # securities whose history is marked but cannot be downloaded again now


NO_FLAGS = HistoryFlags(False, 0)


def held_in_range(accounts: Sequence[HistoryAccount], start: date | None) -> set[UUID]:
    """The securities held at some point of a range starting on `start`: a position at the
    range's start (after the day before it) or a transaction on or after that day; a
    position open on the valuation day is one of the two. MAX: every security with a
    transaction. Read from the transactions already loaded: one replay per account."""
    held: set[UUID] = set()
    for account in accounts:
        for tx in account.transactions:
            if tx.asset_id is not None and (start is None or tx.trade_date >= start):
                held.add(tx.asset_id)
        if start is not None:
            ledger = replay(account.transactions, as_of=start - timedelta(days=1))
            held.update(a for a, p in ledger.positions.items() if p.quantity > 0)
    return held


def history_flags(
    db: Session,
    owner_id: UUID,
    accounts: Sequence[HistoryAccount],
    scope: set[UUID],
    today: date,
    market: MarketState,
) -> HistoryFlags:
    """The two notes of a history (D-205), over the owner's securities in `scope` fed by a
    listing (`prices.feeding_listings`, one query; a security priced by hand, not linked or
    mismatched has no provider history to rescale and never counts):

    - pending: a security's listing is marked to be downloaded again (D-201) and can be now
      (`MarketState.live`), or the security has a STOCK_SPLIT dated within the last
      `SPLIT_SETTLE_DAYS` days and a live listing (the rescale lag, D-201 (7));
    - unverified: the number of securities whose listing is marked but cannot be downloaded
      again now (market data off, the engine disabled or not in this version).
    """
    if not scope:
        return NO_FLAGS
    listings = prices.feeding_listings(db, owner_id, scope)
    since = today - timedelta(days=SPLIT_SETTLE_DAYS)
    recent = {
        tx.asset_id
        for account in accounts
        for tx in account.transactions
        if tx.type is T.STOCK_SPLIT and tx.trade_date >= since
    }
    pending, unverified = False, 0
    for asset_id, listing in listings.items():
        live = market.live(listing.engine)
        if listing.refetch_requested_at is not None and not live:
            unverified += 1
        elif live and (listing.refetch_requested_at is not None or asset_id in recent):
            pending = True
    return HistoryFlags(pending, unverified)


# Loading -----------------------------------------------------------------------------------


def _history_accounts(
    db: Session, owner_id: UUID, rows: Sequence[models.Account]
) -> list[HistoryAccount]:
    return [
        HistoryAccount(
            row.id,
            row.currency,
            tuple(
                mapping.to_engine_transaction(t) for t in txs.account_ledger(db, owner_id, row.id)
            ),
        )
        for row in rows
    ]


def _first_day(step: Step, first_point: date) -> date:
    """A day on or before the first day a series sampled by `step` can start, given its first
    point: the point itself (DAY), 6 days before its Sunday (WEEK), the first of its month."""
    if step is Step.DAY:
        return first_point
    if step is Step.WEEK:
        return first_point - timedelta(days=6)
    return first_point.replace(day=1)


def _sampled[R: (ValueHistory, AssetPriceHistory)](
    run: Callable[[date, Step], R], earliest: date, day: date, first: Callable[[R], date | None]
) -> R:
    """Run with data read for the step from `earliest`; again once for a finer step."""
    step = sample_days(earliest, day)[0]
    result = run(earliest, step)
    first_point = first(result)
    if first_point is not None and result.step is not step:
        result = run(max(earliest, _first_day(result.step, first_point)), result.step)
    return result


# Value over time ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ValueHistoryReport:
    range: str
    range_start: date | None
    history: ValueHistory
    flags: HistoryFlags


def portfolio_value_history(
    db: Session, user: models.User, today: date, name: str, market: MarketState
) -> ValueHistoryReport:
    """Every account of the user in the reporting currency, in the holdings list's order."""
    rows = accounts.list_accounts(db, user.id)
    return _value(db, user.id, rows, user.reporting_currency, True, today, name, market)


def account_value_history(
    db: Session,
    owner_id: UUID,
    account: models.Account,
    today: date,
    name: str,
    market: MarketState,
) -> ValueHistoryReport:
    """One already owner-checked account, in its currency (D-36)."""
    return _value(db, owner_id, [account], account.currency, False, today, name, market)


def _value(
    db: Session,
    owner_id: UUID,
    rows: Sequence[models.Account],
    currency: str,
    reporting: bool,
    today: date,
    name: str,
    market: MarketState,
) -> ValueHistoryReport:
    day = valuation_day(db, owner_id, today)
    start = range_start(name, day)
    in_view = _history_accounts(db, owner_id, rows)
    asset_ids = {tx.asset_id for a in in_view for tx in a.transactions if tx.asset_id}
    engine_assets: dict[UUID, Asset] = {
        row.id: mapping.to_engine_asset(row) for row in assets.assets_by_id(db, asset_ids).values()
    }
    currencies = {a.currency for a in in_view} | {a.quote_currency for a in engine_assets.values()}
    if reporting:
        currencies.add(currency)
    currencies.discard(FX_BASE)

    def run(load_from: date, step: Step) -> ValueHistory:
        series = prices.sampled_closes(db, owner_id, asset_ids, start=load_from, end=day, step=step)
        histories = {i: PriceHistory(s.closes, s.manual_days) for i, s in series.items()}
        rates = FxRates(fx.sampled_rates(db, currencies, start=load_from, end=day, step=step))
        if reporting:
            return portfolio_history(
                in_view, engine_assets, histories, rates, currency, start=start, valuation_day=day
            )
        return account_history(
            in_view[0], engine_assets, histories, rates, start=start, valuation_day=day
        )

    first_tx = min((tx.trade_date for a in in_view for tx in a.transactions), default=None)
    if first_tx is None:  # nothing in view: the engine answers with no point, nothing to read
        history = (
            portfolio_history(
                in_view, {}, {}, FxRates({}), currency, start=start, valuation_day=day
            )
            if reporting
            else account_history(in_view[0], {}, {}, FxRates({}), start=start, valuation_day=day)
        )
        return ValueHistoryReport(name, start, history, NO_FLAGS)
    earliest = min(max(start, first_tx) if start else first_tx, day)
    history = _sampled(run, earliest, day, lambda h: h.points[0].day if h.points else None)
    scope = held_in_range(in_view, start)
    flags = history_flags(db, owner_id, in_view, scope, today, market)
    return ValueHistoryReport(name, start, history, flags)


# The price chart of a security ---------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class PriceHistoryReport:
    range: str
    range_start: date | None
    asset: models.Asset
    history: AssetPriceHistory
    flags: HistoryFlags


def asset_price_history_report(
    db: Session,
    owner_id: UUID,
    rows: Sequence[models.Account],
    asset: models.Asset,
    today: date,
    name: str,
    market: MarketState,
    value_currency: str,
) -> PriceHistoryReport:
    """The price chart of one already visibility-checked security over the accounts in view
    (in the holdings list's order), with the value of the position in `value_currency` (the
    reporting currency over every account, the account's in one, D-209). With no transaction
    of it in view, the answer is empty: no point, no day, no flag, and nothing is read."""
    day = valuation_day(db, owner_id, today)
    start = range_start(name, day)
    in_view = _history_accounts(db, owner_id, rows)
    trades = [tx for a in in_view for tx in a.transactions if tx.asset_id == asset.id]
    if not trades:
        empty = AssetPriceHistory(
            asset.id, day, Step.DAY, (), (), (), (), (), (), False, value_currency
        )
        return PriceHistoryReport(name, start, asset, empty, NO_FLAGS)
    engine_asset = mapping.to_engine_asset(asset)
    trade_days = {tx.trade_date for tx in trades if tx.type in (T.BUY, T.SELL) and tx.unit_price}
    # The value needs the quote currency to each holding account's, each to `value_currency`.
    holding = {a.currency for a in in_view if any(tx.asset_id == asset.id for tx in a.transactions)}
    currencies = (holding | {asset.quote_currency, value_currency}) - {FX_BASE}

    def run(load_from: date, step: Step) -> AssetPriceHistory:
        series = prices.sampled_closes(
            db, owner_id, {asset.id}, start=load_from, end=day, step=step, trade_days=trade_days
        )[asset.id]
        rates = FxRates(fx.sampled_rates(db, currencies, start=load_from, end=day, step=step))
        return asset_price_history(
            engine_asset,
            in_view,
            PriceHistory(series.closes, series.manual_days),
            fx=rates,
            value_currency=value_currency,
            start=start,
            valuation_day=day,
        )

    begin = start if start is not None else min(tx.trade_date for tx in trades)
    history = _sampled(run, min(begin, day), day, lambda h: h.days[0].day if h.days else None)
    scope = held_in_range(in_view, start) & {asset.id}
    flags = history_flags(db, owner_id, in_view, scope, today, market)
    return PriceHistoryReport(name, start, asset, history, flags)
