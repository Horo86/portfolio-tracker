"""Historical value series and the price chart of a security (domain-rules §13, D-203).

Every point is a real valuation of its day with the rules of the summary: the ledger replayed
up to that day (`Replayer`, one pass), the price and the rate on or before that day (stepping
lookups, one pass), `value_account` and `aggregate`. Two rules belong to past days only:

- a provider close is in today's share units (D-201), so on a day before a split recorded in
  the account the quantity held then is multiplied by the ratios of the splits after that day
  (§8): `F(d)`, one rounding to 8 decimals (§0);
- a manual price is in the units of its own day and is converted across the splits after it
  up to the day valued (`split_adjusted`, D-202), as on the valuation day.

On the valuation day `F = 1`, so the last point equals the summary. Nothing is cached (D-84).
"""

from bisect import bisect_left
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date, timedelta
from decimal import Decimal
from enum import StrEnum
from itertools import pairwise
from types import MappingProxyType
from uuid import UUID

from portfolio_tracker.engine.decimals import div8, engine_context, mul_div8
from portfolio_tracker.engine.ledger import Ledger, Position, Replayer
from portfolio_tracker.engine.model import (
    ZERO,
    Asset,
    AssetType,
    QuoteUnit,
    SplitRatio,
    Transaction,
    TransactionType,
)
from portfolio_tracker.engine.ordering import replay_order
from portfolio_tracker.engine.portfolio import (
    AccountInput,
    AccountPositions,
    aggregate,
    aggregate_positions,
)
from portfolio_tracker.engine.valuation import (
    FX_BASE,
    AccountValuation,
    FxRates,
    PriceHistory,
    is_stale,
    quote_divisor,
    split_adjusted,
    value_account,
)

T = TransactionType

# Sampling (D-203): every day up to this many years, the Sunday ending each week up to
# `WEEKLY_YEARS`, month ends beyond; the valuation day is always the last point.
DAILY_YEARS = 1
WEEKLY_YEARS = 5

# The detected note of the price chart (Q6, D-203): a trade price ÷ F this far from the
# provider close of its day, on at least `SUSPECT_MIN_DAYS` trade days, or `SUSPECT_ONE_DAY`
# on one.
SUSPECT_DEVIATION = Decimal("0.25")
SUSPECT_ONE_DAY = Decimal("0.40")
SUSPECT_MIN_DAYS = 2


class Step(StrEnum):
    DAY = "DAY"
    WEEK = "WEEK"
    MONTH = "MONTH"


@dataclass(frozen=True, slots=True)
class DateRange:
    """From `start` to `end`, both included."""

    start: date
    end: date


@dataclass(frozen=True, slots=True)
class HistoryAccount:
    """One account in scope: its currency and every transaction (any order)."""

    account_id: UUID
    currency: str
    transactions: tuple[Transaction, ...]


# Sampling and split factors --------------------------------------------------------------


def years_before(day: date, years: int) -> date:
    """The same calendar day `years` earlier; 29 February becomes 28 February."""
    try:
        return day.replace(year=day.year - years)
    except ValueError:
        return day.replace(year=day.year - years, day=28)


def _month_end(day: date) -> date:
    first_of_next = (day.replace(day=1) + timedelta(days=32)).replace(day=1)
    return first_of_next - timedelta(days=1)


def sample_days(start: date, end: date) -> tuple[Step, tuple[date, ...]]:
    """The days of a series from `start` to `end` (the valuation day), both by calendar
    (decision 10, D-203): at most 367 points up to a year, 262 up to five, then 12 a year + 1.
    """
    if start > end:
        raise ValueError(f"a series cannot start on {start}, after {end}")
    if start >= years_before(end, DAILY_YEARS):
        count = (end - start).days + 1
        return Step.DAY, tuple(start + timedelta(days=i) for i in range(count))
    days: list[date] = []
    if start >= years_before(end, WEEKLY_YEARS):
        step = Step.WEEK
        day = start + timedelta(days=(6 - start.weekday()) % 7)  # the first Sunday
        while day < end:
            days.append(day)
            day += timedelta(days=7)
    else:
        step = Step.MONTH
        day = _month_end(start)
        while day < end:
            days.append(day)
            day = _month_end(day + timedelta(days=1))
    days.append(end)
    return step, tuple(days)


@dataclass(frozen=True, slots=True)
class SplitFactor:
    """`F`: the product of the ratios new/old of the splits after a day (§8, D-203)."""

    new: Decimal = Decimal(1)
    old: Decimal = Decimal(1)

    @property
    def is_one(self) -> bool:
        return self.new == self.old

    def quantity_today(self, quantity: Decimal) -> Decimal:
        """A quantity of that day in today's share units: x F, rounded once (§0)."""
        return quantity if self.is_one else mul_div8(quantity, self.new, self.old)

    def price_today(self, price: Decimal) -> Decimal:
        """A price of that day in today's share units: ÷ F, rounded once (§0)."""
        return price if self.is_one else mul_div8(price, self.old, self.new)


ONE = SplitFactor()


class _Factors:
    """F of one position for days that never go back: a pointer over its split dates."""

    def __init__(self, splits: Iterable[tuple[date, SplitRatio]]) -> None:
        ordered = sorted(splits, key=lambda item: item[0])
        self._dates = [day for day, _ in ordered]
        # _suffix[i]: the product of the splits from i on
        self._suffix = [ONE] * (len(ordered) + 1)
        with engine_context():
            for i in range(len(ordered) - 1, -1, -1):
                ratio, after = ordered[i][1], self._suffix[i + 1]
                self._suffix[i] = SplitFactor(after.new * ratio.new, after.old * ratio.old)
        self._index = 0

    def at(self, day: date) -> SplitFactor:
        """The splits dated strictly after `day`."""
        while self._index < len(self._dates) and self._dates[self._index] <= day:
            self._index += 1
        return self._suffix[self._index]


def split_factors(
    splits: Iterable[tuple[date, SplitRatio]], days: Sequence[date]
) -> tuple[SplitFactor, ...]:
    """F on each of `days` (rising): the product of the `splits` dated strictly after the day.
    A split on the day itself is not counted: the replay applies it first (§4)."""
    factors = _Factors(splits)
    return tuple(factors.at(day) for day in days)


def _splits_by_asset(
    transactions: Iterable[Transaction],
) -> dict[UUID, list[tuple[date, SplitRatio]]]:
    """The splits the replay records on each position (`Position.splits`), from the
    transactions: every split up to the valuation day."""
    found: dict[UUID, list[tuple[date, SplitRatio]]] = {}
    for tx in replay_order(transactions):
        if tx.type is T.STOCK_SPLIT and tx.asset_id is not None and tx.split_ratio:
            found.setdefault(tx.asset_id, []).append((tx.trade_date, tx.split_ratio))
    return found


def _merge(days: Sequence[date], flags: Sequence[bool]) -> tuple[DateRange, ...]:
    """Runs of consecutive flagged sample days as ranges."""
    ranges: list[DateRange] = []
    begin: date | None = None
    for i, (day, flagged) in enumerate(zip(days, flags, strict=True)):
        if flagged and begin is None:
            begin = day
        if begin is not None and (not flagged or i == len(days) - 1):
            ranges.append(DateRange(begin, day if flagged else days[i - 1]))
            begin = None
    return tuple(ranges)


# Value over time ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ValuePoint:
    """One sample day, in the series currency. The dashboard draws `securities` against
    `valued_cost` (Q4, D-203); `invested_capital` equals the summary's; the two differ only on
    a partial point, by the cost of the positions that could not be valued."""

    day: date
    securities: Decimal
    invested_capital: Decimal
    valued_cost: Decimal
    cash: Decimal
    partial: bool
    stale: bool  # a provider close or a rate used is more than 5 days old (§12, D-120)

    @property
    def total(self) -> Decimal:
        with engine_context():
            return self.securities + self.cash

    @property
    def unrealized(self) -> Decimal:
        """The gap between the two lines (D-206): the unrealized gain of that day, on the cost
        of the positions counted (`valued_cost`), as the summary's `unrealized` (D-64)."""
        with engine_context():
            return self.securities - self.valued_cost


@dataclass(frozen=True, slots=True)
class ValueHistory:
    currency: str
    valuation_day: date
    step: Step
    points: tuple[ValuePoint, ...]  # empty when nothing is in scope
    # The currency whose first rate moved the start, for the note; None when it did not.
    start_currency: str | None
    stale: tuple[DateRange, ...]
    partial: bool
    unavailable_currencies: tuple[str, ...]  # needed, with no rate at all (left out, D-73)
    estimated: tuple[UUID, ...]  # assets valued with a manual price or at cost on some point


class _AccountPass:
    """One account stepped day by day: its ledger, and F of each of its positions."""

    def __init__(self, account: HistoryAccount) -> None:
        self.account = account
        self.replayer = Replayer(account.transactions)
        self.factors = {
            asset_id: _Factors(splits)
            for asset_id, splits in _splits_by_asset(account.transactions).items()
        }

    def value_on(
        self,
        day: date,
        assets: Mapping[UUID, Asset],
        prices: Mapping[UUID, PriceHistory],
        fx: FxRates,
    ) -> tuple[Ledger, AccountValuation]:
        """The ledger of `day` and its valuation: a position priced by a provider close holds
        its quantity in today's units (x F, §8); a manual price is converted by
        `value_account` itself (D-202)."""
        ledger = self.replayer.advance_to(day)
        valued = _in_today_units(ledger, self.factors, prices, day)
        valuation = value_account(valued, assets, prices, fx, self.account.currency, day)
        return ledger, valuation


def _in_today_units(
    ledger: Ledger,
    factors: Mapping[UUID, _Factors],
    prices: Mapping[UUID, PriceHistory],
    day: date,
) -> Ledger:
    """The ledger of `day` with each position priced by a provider close holding its quantity
    in today's units (x F, §8); a manual price is converted by `value_account` itself (D-202).
    One rule for the value series and the price chart's value of the position (D-209)."""
    adjusted: dict[UUID, Position] | None = None
    for asset_id, position in ledger.positions.items():
        asset_factors = factors.get(asset_id)
        factor = asset_factors.at(day) if asset_factors else ONE
        if position.quantity == 0 or factor.is_one:
            continue
        series = prices.get(asset_id)
        found = series.on_or_before(day) if series else None
        if found is None or (series is not None and series.is_manual(found[0])):
            continue
        if adjusted is None:
            adjusted = dict(ledger.positions)
        adjusted[asset_id] = replace(position, quantity=factor.quantity_today(position.quantity))
    return ledger if adjusted is None else replace(ledger, positions=MappingProxyType(adjusted))


def _pairs(
    account: HistoryAccount, assets: Mapping[UUID, Asset], target: str | None
) -> set[tuple[str, str]]:
    """The conversions an account's figures may need: each quote currency to the account
    currency, and the account currency to `target` (the reporting currency)."""
    pairs = {
        (assets[tx.asset_id].quote_currency, account.currency)
        for tx in account.transactions
        if tx.asset_id is not None
    }
    if target is not None:
        pairs.add((account.currency, target))
    return {(source, dest) for source, dest in pairs if source != dest}


def _value_history(
    accounts: Sequence[HistoryAccount],
    assets: Mapping[UUID, Asset],
    prices: Mapping[UUID, PriceHistory],
    fx: FxRates,
    currency: str,
    reporting: bool,
    start: date | None,
    valuation_day: date,
) -> ValueHistory:
    def has_rate(code: str) -> bool:
        return code == FX_BASE or fx.first_rate_date(code) is not None

    in_scope = [a for a in accounts if a.transactions]
    # D-73: an account without a rate to the reporting currency is left out of every point
    counted = [
        a
        for a in in_scope
        if not reporting or a.currency == currency or (has_rate(a.currency) and has_rate(currency))
    ]
    left_out = {a.currency for a in in_scope if a not in counted}
    needed = {
        code
        for a in counted
        for pair in _pairs(a, assets, currency if reporting else None)
        for code in pair
        if code != FX_BASE
    }
    unavailable = tuple(sorted(left_out | {c for c in needed if not has_rate(c)}))

    first_tx = min((tx.trade_date for a in counted for tx in a.transactions), default=None)
    if first_tx is None:
        return ValueHistory(
            currency, valuation_day, Step.DAY, (), None, (), bool(unavailable), unavailable, ()
        )
    begin = max(start or first_tx, first_tx)
    start_currency = None
    for code in sorted(needed):
        first_rate = fx.first_rate_date(code)
        if first_rate is not None and first_rate > begin:
            begin, start_currency = first_rate, code
    begin = min(begin, valuation_day)
    step, days = sample_days(begin, valuation_day)

    # Every account with transactions is valued, as in the summary: `aggregate` leaves out
    # one without a rate and marks the point partial (D-73).
    passes = [(_AccountPass(a), a in counted) for a in in_scope]
    views = {asset_id: series.stepping() for asset_id, series in prices.items()}
    rates = fx.stepping()
    points: list[ValuePoint] = []
    estimated: set[UUID] = set()
    with engine_context():  # one context for the whole pass (D-84)
        for day in days:
            stale = False
            valuations: list[tuple[HistoryAccount, AccountValuation]] = []
            for account_pass, is_counted in passes:
                ledger, valuation = account_pass.value_on(day, assets, views, rates)
                account = account_pass.account
                valuations.append((account, valuation))
                if not is_counted:
                    continue
                for asset_id, position in ledger.positions.items():
                    value = valuation.positions[asset_id]
                    if position.quantity == 0:
                        continue
                    if value.estimated_at_cost:
                        estimated.add(asset_id)
                        continue
                    assert value.price_date is not None
                    if views[asset_id].is_manual(value.price_date):
                        estimated.add(asset_id)
                    elif is_stale(value.price_date, day):
                        stale = True
                    if value.value is not None:
                        quote = assets[asset_id].quote_currency
                        stale = stale or _stale_rate(rates, quote, account.currency, day)
                if reporting:
                    stale = stale or _stale_rate(rates, account.currency, currency, day)
            points.append(_point(day, valuations, rates, currency, reporting, stale))
    partial = bool(unavailable) or any(p.partial for p in points)
    return ValueHistory(
        currency=currency,
        valuation_day=valuation_day,
        step=step,
        points=tuple(points),
        start_currency=start_currency,
        stale=_merge(days, [p.stale for p in points]),
        partial=partial,
        unavailable_currencies=unavailable,
        estimated=tuple(sorted(estimated, key=str)),
    )


def _stale_rate(rates: FxRates, source: str, target: str, day: date) -> bool:
    used = rates.conversion_date(source, target, day)
    return used is not None and is_stale(used, day)


def _point(
    day: date,
    valuations: list[tuple[HistoryAccount, AccountValuation]],
    rates: FxRates,
    currency: str,
    reporting: bool,
    stale: bool,
) -> ValuePoint:
    if not reporting:  # one account, in its own currency: the summary's own figures
        ((_, valuation),) = valuations
        return ValuePoint(
            day,
            valuation.securities_value,
            valuation.totals.invested_capital,
            valuation.valued_cost,
            valuation.cash,
            valuation.partial,
            stale,
        )
    figures = aggregate(
        [AccountInput(a.currency, v, bool(a.transactions)) for a, v in valuations],
        rates,
        currency,
        day,
    )
    return ValuePoint(
        day,
        figures.securities_value,
        figures.invested_capital,
        figures.valued_cost,
        figures.cash,
        figures.partial,
        stale,
    )


def account_history(
    account: HistoryAccount,
    assets: Mapping[UUID, Asset],
    prices: Mapping[UUID, PriceHistory],
    fx: FxRates,
    *,
    start: date | None,
    valuation_day: date,
) -> ValueHistory:
    """The value of one account on each sample day, in the account currency (D-36).

    `prices`: the owner's series of every asset of the account (manual prices merged, D-116),
    holding at least the price on or before each sample day; `fx`: every rate up to the
    valuation day with, for each currency, the last one before the first sample day.
    `start`: the range's first day; None = from the first transaction.
    """
    return _value_history(
        [account], assets, prices, fx, account.currency, False, start, valuation_day
    )


def portfolio_history(
    accounts: Sequence[HistoryAccount],
    assets: Mapping[UUID, Asset],
    prices: Mapping[UUID, PriceHistory],
    fx: FxRates,
    currency: str,
    *,
    start: date | None,
    valuation_day: date,
) -> ValueHistory:
    """Every account's value on each sample day converted at that day's rate (§9, §13), as
    `aggregate` sums the summary; inputs as `account_history`."""
    return _value_history(accounts, assets, prices, fx, currency, True, start, valuation_day)


# The price chart of one security -------------------------------------------------------------


class PointKind(StrEnum):
    PROVIDER = "PROVIDER"
    MANUAL = "MANUAL"


class PriceSource(StrEnum):
    PROVIDER = "PROVIDER"
    MANUAL = "MANUAL"
    STALE = "STALE"  # a provider close more than 5 days old, carried (§12)
    NONE = "NONE"  # no price on or before the day: valued at cost (D-46)


class LineStyle(StrEnum):
    SOLID = "SOLID"
    DASHED = "DASHED"


class MarkerKind(StrEnum):
    BUY = "BUY"
    SELL = "SELL"
    INCOME = "INCOME"
    SPLIT = "SPLIT"


@dataclass(frozen=True, slots=True)
class PricePoint:
    """A real price: a provider close or a manual price, in today's share units."""

    day: date
    price: Decimal
    kind: PointKind


@dataclass(frozen=True, slots=True)
class Segment:
    """A straight line between two consecutive real points, or the flat tail after the last
    one (`flat`), up to the valuation day."""

    start: date
    end: date
    style: LineStyle
    flat: bool = False


@dataclass(frozen=True, slots=True)
class PriceDay:
    """What the totals used on a sample day, in today's share units, and the average cost."""

    day: date
    price: Decimal | None
    price_day: date | None
    source: PriceSource
    pmc: Decimal | None  # None when nothing is held, or not shown (`pmc_unavailable`)
    # The position on that day (D-209): the quantity held over the accounts in view, in
    # today's share units (None before the first purchase in view), and its value in
    # `AssetPriceHistory.value_currency` with the summary's rules (the holdings list's sum
    # over several accounts, D-143): 0 once sold, the cost with no price (D-46), None when no
    # part could be converted; `value_partial` when some part could not be.
    quantity: Decimal | None = None
    value: Decimal | None = None
    value_partial: bool = False


@dataclass(frozen=True, slots=True)
class Marker:
    day: date
    kind: MarkerKind
    account_id: UUID
    transaction_id: UUID
    # BUY/SELL: unit price ÷ F (today's units), only when the account currency is the quote
    # currency; never part of the line.
    price: Decimal | None = None
    ratio: SplitRatio | None = None  # SPLIT


@dataclass(frozen=True, slots=True)
class AssetPriceHistory:
    asset_id: UUID
    valuation_day: date
    step: Step
    points: tuple[PricePoint, ...]
    segments: tuple[Segment, ...]
    days: tuple[PriceDay, ...]
    markers: tuple[Marker, ...]
    stale: tuple[DateRange, ...]
    pmc_unavailable: tuple[str, ...]  # account currencies that are not the quote currency
    adjusted_suspect: bool  # the detected note (Q6, D-203)
    value_currency: str = ""  # the currency of the value of the position (D-209)
    value_unavailable: tuple[str, ...] = ()  # currencies the value needs with no rate at all


_MARKERS = {
    T.BUY: MarkerKind.BUY,
    T.SELL: MarkerKind.SELL,
    T.DIVIDEND: MarkerKind.INCOME,
    T.COUPON: MarkerKind.INCOME,
    T.STOCK_SPLIT: MarkerKind.SPLIT,
}


def trade_price_comparable(asset: Asset, account_currency: str) -> bool:
    """Whether a trade's unit price can be compared with the provider close (Q6, D-203): a
    stock or an ETF, quoted in the account currency in that currency's own unit (never pence,
    never a bond). `units.compatible` with factor 1, without importing market data."""
    return (
        asset.asset_type in (AssetType.STOCK, AssetType.ETF)
        and asset.quote_unit is QuoteUnit.CURRENCY
        and asset.quote_currency == account_currency
    )


def asset_price_history(
    asset: Asset,
    accounts: Sequence[HistoryAccount],
    prices: PriceHistory,
    *,
    fx: FxRates | None = None,
    value_currency: str | None = None,
    start: date | None,
    valuation_day: date,
) -> AssetPriceHistory:
    """The price of one security on each sample day, its real points and their segments, the
    average cost, the value of the position and the trades, in today's share units (D-203,
    D-209).

    `accounts`: the accounts in view, in the order of the holdings list; only their
    transactions of `asset` count. `prices`: the owner's series of the asset (manual prices
    merged, D-116), with the price before the first sample day, and the closes of the trade
    days for the detected note. `start`: the range's first day; None = the first transaction.
    `fx`: the rates for the value of the position; `value_currency`: its currency (the
    reporting currency over all accounts), None = the first account's (one account in view).
    """
    holdings = [
        (a, tuple(tx for tx in a.transactions if tx.asset_id == asset.id)) for a in accounts
    ]
    holdings = [(a, txs) for a, txs in holdings if txs]
    first_tx = min((tx.trade_date for _, txs in holdings for tx in txs), default=None)
    begin = start if start is not None else first_tx
    if begin is None:
        begin = valuation_day
    step, days = sample_days(min(begin, valuation_day), valuation_day)

    splits = {a.account_id: _splits_by_asset(txs).get(asset.id, []) for a, txs in holdings}
    pmc_unavailable = tuple(
        sorted({a.currency for a, _ in holdings if a.currency != asset.quote_currency})
    )
    replayers = [(a, Replayer(txs), _Factors(splits[a.account_id])) for a, txs in holdings]
    view = prices.stepping()
    divisor = quote_divisor(asset)
    rates = (fx or FxRates({})).stepping()
    if value_currency is None:
        first = holdings[0][0] if holdings else (accounts[0] if accounts else None)
        value_currency = first.currency if first else asset.quote_currency
    value_unavailable = _without_rate(asset, [a for a, _ in holdings], rates, value_currency)

    points: list[PricePoint] = []
    out: list[PriceDay] = []
    with engine_context():
        for day in days:
            ledgers = [(a, replayer.advance_to(day), factors) for a, replayer, factors in replayers]
            held = [(a, ledger.positions.get(asset.id), f.at(day)) for a, ledger, f in ledgers]
            found = view.on_or_before(day)
            price: Decimal | None = None
            source = PriceSource.NONE
            if found is not None:
                price_day, price = found
                if view.is_manual(price_day):
                    # the units of the first account holding it, as the holdings list (D-202)
                    holder = next((a for a, p, _ in held if p is not None), None)
                    if holder is None and holdings:
                        holder = holdings[0][0]
                    account_splits = splits[holder.account_id] if holder else []
                    price = split_adjusted(price, account_splits, price_day)
                    source = PriceSource.MANUAL
                else:
                    stale = is_stale(price_day, day)
                    source = PriceSource.STALE if stale else PriceSource.PROVIDER
                if not points or points[-1].day != price_day:
                    kind = PointKind.MANUAL if source is PriceSource.MANUAL else PointKind.PROVIDER
                    points.append(PricePoint(price_day, price, kind))
            pmc = None if pmc_unavailable else _pmc(held, divisor)
            quantity, value, partial = _position_value(
                asset, ledgers, view, rates, value_currency, day
            )
            out.append(
                PriceDay(
                    day, price, found[0] if found else None, source, pmc, quantity, value, partial
                )
            )

    return AssetPriceHistory(
        asset_id=asset.id,
        valuation_day=valuation_day,
        step=step,
        points=tuple(points),
        segments=_segments(points, out, valuation_day),
        days=tuple(out),
        markers=_markers(asset, holdings, splits, begin, valuation_day),
        stale=_merge(days, [d.source is PriceSource.STALE for d in out]),
        pmc_unavailable=pmc_unavailable,
        adjusted_suspect=_adjusted_suspect(asset, holdings, splits, prices, valuation_day),
        value_currency=value_currency,
        value_unavailable=value_unavailable,
    )


def _without_rate(
    asset: Asset, accounts: Sequence[HistoryAccount], fx: FxRates, currency: str
) -> tuple[str, ...]:
    """The currencies the value of the position needs (the quote currency to each account's,
    each account's to `currency`) that have no rate at all: named, never invented."""
    pairs = {(asset.quote_currency, a.currency) for a in accounts}
    pairs |= {(a.currency, currency) for a in accounts}
    return tuple(
        sorted(
            {
                code
                for source, target in pairs
                if source != target
                for code in (source, target)
                if code != FX_BASE and fx.first_rate_date(code) is None
            }
        )
    )


def _position_value(
    asset: Asset,
    ledgers: Sequence[tuple[HistoryAccount, Ledger, _Factors]],
    prices: PriceHistory,
    fx: FxRates,
    currency: str,
    day: date,
) -> tuple[Decimal | None, Decimal | None, bool]:
    """The quantity in today's units, the value in `currency` and whether it is partial: each
    account's position valued with the summary's rules (`value_account`, in today's units as
    the value series), then summed as the holdings list sums them (`aggregate_positions`,
    D-143); on the valuation day F = 1, so the last day is the holding page's figure."""
    parts: list[AccountPositions] = []
    quantity: Decimal | None = None
    for account, ledger, factors in ledgers:
        position = ledger.positions.get(asset.id)
        if position is None:
            continue
        quantity = (quantity or ZERO) + factors.at(day).quantity_today(position.quantity)
        valued = _in_today_units(ledger, {asset.id: factors}, {asset.id: prices}, day)
        valuation = value_account(
            valued, {asset.id: asset}, {asset.id: prices}, fx, account.currency, day
        )
        parts.append(
            AccountPositions(
                account.account_id,
                account.currency,
                {asset.id: position},
                valuation.positions,
            )
        )
    if not parts:
        return None, None, False
    summed = aggregate_positions(parts, fx, currency, day)
    position_sum = summed.positions.get(asset.id)
    value = position_sum.value if position_sum else None
    return quantity, value, summed.partial


def _pmc(
    held: Iterable[tuple[HistoryAccount, Position | None, SplitFactor]], divisor: Decimal
) -> Decimal | None:
    """Σ cost ÷ Σ quantity in today's units, in the quote unit (§1, D-40, D-203)."""
    cost, quantity = ZERO, ZERO
    for _, position, factor in held:
        if position is None or position.quantity == 0:
            continue
        cost += position.cost_basis
        quantity += factor.quantity_today(position.quantity)
    return div8(cost * divisor, quantity) if quantity else None


def _segments(
    points: Sequence[PricePoint], days: Sequence[PriceDay], valuation_day: date
) -> tuple[Segment, ...]:
    """Solid only between two provider closes with no stale sample day in between; dashed
    otherwise; a flat dashed tail after a last point that is manual or stale on the valuation
    day; nothing before the first point (D-203)."""
    stale_days = [d.day for d in days if d.source is PriceSource.STALE]
    segments = []
    for a, b in pairwise(points):
        index = bisect_left(stale_days, a.day)
        stale_between = index < len(stale_days) and stale_days[index] < b.day
        both_provider = a.kind is PointKind.PROVIDER and b.kind is PointKind.PROVIDER
        style = LineStyle.SOLID if both_provider and not stale_between else LineStyle.DASHED
        segments.append(Segment(a.day, b.day, style))
    if points:
        last = points[-1]
        if last.day < valuation_day and (
            last.kind is PointKind.MANUAL or is_stale(last.day, valuation_day)
        ):
            segments.append(Segment(last.day, valuation_day, LineStyle.DASHED, flat=True))
    return tuple(segments)


def _markers(
    asset: Asset,
    holdings: Sequence[tuple[HistoryAccount, tuple[Transaction, ...]]],
    splits: Mapping[UUID, list[tuple[date, SplitRatio]]],
    first: date,
    valuation_day: date,
) -> tuple[Marker, ...]:
    """Every trade from the range's start (`first`, for MAX the first transaction in view) to
    the valuation day, on every step: a WEEK or MONTH series' first sample day comes after the
    start, never the first marker (D-203 (8))."""
    markers = []
    for account, txs in holdings:
        for tx in replay_order(txs):
            if not first <= tx.trade_date <= valuation_day:
                continue
            kind = _MARKERS[tx.type]
            price = None
            if (
                kind in (MarkerKind.BUY, MarkerKind.SELL)
                and tx.unit_price is not None
                and account.currency == asset.quote_currency
            ):
                price = split_adjusted(tx.unit_price, splits[account.account_id], tx.trade_date)
            markers.append(
                Marker(tx.trade_date, kind, account.account_id, tx.id, price, tx.split_ratio)
            )
    markers.sort(key=lambda m: m.day)  # stable: accounts in view order, then replay order
    return tuple(markers)


def _adjusted_suspect(
    asset: Asset,
    holdings: Sequence[tuple[HistoryAccount, tuple[Transaction, ...]]],
    splits: Mapping[UUID, list[tuple[date, SplitRatio]]],
    prices: PriceHistory,
    valuation_day: date,
) -> bool:
    """The detected note (Q6, D-203): on the trade days that have a provider close, a
    comparable unit price ÷ F more than 25 % from the close on at least two days, or more than
    40 % on one. A false note is worse than none, hence the guards."""
    worst: dict[date, Decimal] = {}
    with engine_context():
        for account, txs in holdings:
            if not trade_price_comparable(asset, account.currency):
                continue
            for tx in txs:
                if tx.type not in (T.BUY, T.SELL) or not tx.unit_price:
                    continue
                if tx.trade_date > valuation_day:
                    continue
                found = prices.on_or_before(tx.trade_date)
                if found is None or found[0] != tx.trade_date or prices.is_manual(found[0]):
                    continue
                close = found[1]
                if close <= 0:
                    continue
                paid = split_adjusted(tx.unit_price, splits[account.account_id], tx.trade_date)
                deviation = abs(paid - close) / close
                worst[tx.trade_date] = max(deviation, worst.get(tx.trade_date, ZERO))
    over = [d for d in worst.values() if d > SUSPECT_DEVIATION]
    return len(over) >= SUSPECT_MIN_DAYS or any(d > SUSPECT_ONE_DAY for d in over)
