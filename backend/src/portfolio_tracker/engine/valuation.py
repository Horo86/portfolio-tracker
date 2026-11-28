"""Valuation of an account on a date from in-memory prices and FX rates (D-55).

Rules: domain-rules §2 quote units, §5 unrealized, §8 a manual price older than a split
(D-202), §9 FX, §12 missing data (D-46), one rounding on every value (D-71). Providers and
stored history are M4.
"""

import copy
from bisect import bisect_right
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Self
from uuid import UUID

from portfolio_tracker.engine.decimals import (
    check_decimal,
    engine_context,
    exact,
    mul_div8,
    q8,
    ratio8,
)
from portfolio_tracker.engine.ledger import Ledger, Position
from portfolio_tracker.engine.metrics import AccountTotals, summarize
from portfolio_tracker.engine.model import ZERO, Asset, QuoteUnit, SplitRatio

FX_BASE = "EUR"  # ECB reference rates: units of a currency per 1 EUR
# A price or a rate older than this many calendar days on the valuation day is stale: still
# used, with a notice (§12, D-120).
STALE_AFTER_DAYS = 5

_QUOTE_DIVISOR = {
    QuoteUnit.CURRENCY: Decimal(1),
    QuoteUnit.MINOR_CURRENCY_UNIT: Decimal(100),
    QuoteUnit.PERCENT_OF_NOMINAL: Decimal(100),
}


@exact
def quote_amount(asset: Asset, quantity: Decimal, price: Decimal) -> Decimal:
    """quantity x price in the asset's quote currency, applying the quote unit (§2, D-44).

    Exact (not rounded): valuation rounds it once; the UI can offer it as `gross_amount`
    when the asset is quoted in the account currency.
    """
    return quantity * price / _QUOTE_DIVISOR[asset.quote_unit]


def quote_divisor(asset: Asset) -> Decimal:
    """What a price in the asset's quote unit is divided by to give an amount (§2, D-44)."""
    return _QUOTE_DIVISOR[asset.quote_unit]


class _DatedSeries:
    """Values by date with carry-forward of the last value on or before a day."""

    # Set only on a stepping copy: the index of the next date not yet passed.
    _pointer: int | None = None
    _pointer_day: date | None = None

    def __init__(self, values: Mapping[date, Decimal]) -> None:
        for day, value in values.items():
            check_decimal(f"value on {day}", value)
        self._dates = sorted(values)
        self._values = [values[day] for day in self._dates]

    def on_or_before(self, day: date) -> tuple[date, Decimal] | None:
        stepping = self._pointer is not None
        index = self._advance(day) if stepping else bisect_right(self._dates, day)
        if index == 0:
            return None
        return self._dates[index - 1], self._values[index - 1]

    @property
    def first_date(self) -> date | None:
        return self._dates[0] if self._dates else None

    def stepping(self) -> Self:
        """A copy for days that never go back (the history series, §13): the same answers as
        `on_or_before`, found by moving a pointer forward instead of a search. It shares the
        values; a day before the previous one raises ValueError."""
        view = copy.copy(self)
        view._pointer = 0
        view._pointer_day = None
        return view

    def _advance(self, day: date) -> int:
        assert self._pointer is not None
        if self._pointer_day is not None and day < self._pointer_day:
            raise ValueError(f"a stepping series cannot go back to {day}")
        self._pointer_day = day
        index, dates = self._pointer, self._dates
        while index < len(dates) and dates[index] <= day:
            index += 1
        self._pointer = index
        return index


def is_stale(last: date, day: date) -> bool:
    """Whether a price or rate dated `last` is stale on `day` (§12, D-120)."""
    return (day - last).days > STALE_AFTER_DAYS


class PriceHistory(_DatedSeries):
    """Daily closes of one asset, in its quote unit (already merged with manual prices).

    `manual_days`: the days whose price is the owner's manual price. A manual price is in the
    share units of its own day, so valuation converts it across a later split (§8, D-202);
    provider closes are already in today's units (D-201) and are used as stored.
    """

    def __init__(self, values: Mapping[date, Decimal], manual_days: Iterable[date] = ()) -> None:
        super().__init__(values)
        self._manual_days = frozenset(manual_days)

    def is_manual(self, day: date) -> bool:
        return day in self._manual_days


def split_adjusted(
    price: Decimal, splits: Iterable[tuple[date, SplitRatio]], price_day: date
) -> Decimal:
    """A manual price of `price_day` in the units after the `splits` dated strictly after that
    day (§8, D-202): price x product of old / product of new, rounded once to 8 decimals (§0).

    A split on `price_day` itself is not counted: the replay applies a split before the other
    transactions of its day (§4), so that day's quantity and close are already in the new
    units. With no later split the price is returned as it is, never re-rounded.
    """
    later = [ratio for day, ratio in splits if day > price_day]
    if not later:
        return price
    with engine_context():
        old, new = Decimal(1), Decimal(1)
        for ratio in later:
            old *= ratio.old
            new *= ratio.new
    return mul_div8(price, old, new)


class FxRates:
    def __init__(self, rates: Mapping[str, Mapping[date, Decimal]]) -> None:
        self._series = {currency: _DatedSeries(values) for currency, values in rates.items()}

    def stepping(self) -> Self:
        """A copy whose series step forward (`_DatedSeries.stepping`): for days that never go
        back, with the same answers."""
        view = copy.copy(self)
        view._series = {currency: series.stepping() for currency, series in self._series.items()}
        return view

    def first_rate_date(self, currency: str) -> date | None:
        """The date of the first rate given for `currency`; None for EUR (no rate is needed)
        or when there is none."""
        series = self._series.get(currency) if currency != FX_BASE else None
        return series.first_date if series else None

    def rate(self, currency: str, day: date) -> Decimal | None:
        """Units of `currency` per 1 EUR, last available on or before `day`."""
        if currency == FX_BASE:
            return Decimal(1)
        series = self._series.get(currency)
        found = series.on_or_before(day) if series else None
        return found[1] if found else None

    def rate_date(self, currency: str, day: date) -> date | None:
        """The date of the rate `rate` uses for `currency` on `day`; None for EUR (no rate is
        needed) or when there is none."""
        series = self._series.get(currency) if currency != FX_BASE else None
        found = series.on_or_before(day) if series else None
        return found[0] if found else None

    def conversion_date(self, source: str, target: str, day: date) -> date | None:
        """The date of the older rate a conversion from `source` to `target` uses on `day`;
        None when it uses none (same currency, or both EUR) or a rate is missing."""
        if source == target:
            return None
        dates = [self.rate_date(c, day) for c in (source, target) if c != FX_BASE]
        if not dates or any(d is None for d in dates):
            return None
        return min(d for d in dates if d is not None)

    def convert(self, amount: Decimal, source: str, target: str, day: date) -> Decimal | None:
        """Convert through EUR, rounded once; None when a rate is missing (never invented)."""
        if source == target:
            return amount
        source_rate, target_rate = self.rate(source, day), self.rate(target, day)
        if source_rate is None or target_rate is None:
            return None
        with engine_context():
            return q8(amount * target_rate / source_rate)


@dataclass(frozen=True, slots=True)
class PositionValue:
    asset_id: UUID
    cost_basis: Decimal
    value: Decimal | None  # account currency; None when FX is missing
    estimated_at_cost: bool  # no price on or before the day (D-46)
    price_date: date | None
    # The price used, in the quote unit: a manual price older than a split converted (D-202);
    # None when valued at cost or closed.
    price: Decimal | None = None

    @property
    @exact
    def unrealized(self) -> Decimal | None:
        return None if self.value is None else self.value - self.cost_basis

    @property
    @exact
    def unrealized_pct(self) -> Decimal | None:
        unrealized = self.unrealized
        return None if unrealized is None else ratio8(unrealized, self.cost_basis)


@dataclass(frozen=True, slots=True)
class AccountValuation:
    """Account figures in the account currency on one day (D-36)."""

    day: date
    positions: dict[UUID, PositionValue]
    cash: Decimal
    totals: AccountTotals
    partial: bool  # some position could not be converted (missing FX)

    @property
    @exact
    def securities_value(self) -> Decimal:
        return sum((p.value for p in self._valued()), ZERO)

    @property
    @exact
    def total_value(self) -> Decimal:
        return self.securities_value + self.cash

    @property
    @exact
    def valued_cost(self) -> Decimal:
        """Cost basis of the valued positions: the base of unrealized when partial (D-64).

        Differs from `totals.invested_capital` only when some position is unavailable.
        """
        return sum((p.cost_basis for p in self._valued()), ZERO)

    @property
    @exact
    def unrealized(self) -> Decimal:
        return self.securities_value - self.valued_cost

    @property
    def unrealized_pct(self) -> Decimal | None:
        return ratio8(self.unrealized, self.valued_cost)

    @property
    @exact
    def gain_gross(self) -> Decimal:
        return self.unrealized + self.totals.realized_gross + self.totals.income_gross

    @property
    @exact
    def gain_net(self) -> Decimal:
        return self.gain_gross - self.totals.taxes

    def _valued(self) -> list[PositionValue]:
        return [p for p in self.positions.values() if p.value is not None]


def value_account(
    ledger: Ledger,
    assets: Mapping[UUID, Asset],
    prices: Mapping[UUID, PriceHistory],
    fx: FxRates,
    account_currency: str,
    day: date,
) -> AccountValuation:
    """Value `ledger` (replayed up to `day`) with the prices and rates known on `day`.

    The ledger must hold exactly the transactions up to `day`: `replay(txs, as_of=day)`, or a
    full replay whose last transaction is not after `day`. Anything else raises ValueError.
    """
    too_late = ledger.last_date is not None and ledger.last_date > day
    too_early = ledger.as_of is not None and ledger.as_of < day
    if too_late or too_early:
        raise ValueError(
            f"ledger replayed to {ledger.as_of or ledger.last_date} cannot be valued on {day}"
        )
    values = {
        asset_id: _value_position(
            pos, assets[asset_id], prices.get(asset_id), fx, account_currency, day
        )
        for asset_id, pos in ledger.positions.items()
    }
    return AccountValuation(
        day=day,
        positions=values,
        cash=ledger.cash,
        totals=summarize(ledger),
        partial=any(v.value is None for v in values.values()),
    )


def _value_position(
    pos: Position,
    asset: Asset,
    prices: PriceHistory | None,
    fx: FxRates,
    account_currency: str,
    day: date,
) -> PositionValue:
    if pos.quantity == 0:
        return PositionValue(pos.asset_id, pos.cost_basis, ZERO, False, None)
    found = prices.on_or_before(day) if prices else None
    if found is None:
        return PositionValue(pos.asset_id, pos.cost_basis, pos.cost_basis, True, None)
    price_date, price = found
    if prices is not None and prices.is_manual(price_date):
        price = split_adjusted(price, pos.splits, price_date)  # the ledger ends on `day`
    in_quote_currency = quote_amount(asset, pos.quantity, price)
    if asset.quote_currency == account_currency:
        value: Decimal | None = q8(in_quote_currency)  # rounded once, like a conversion (D-71)
    else:
        value = fx.convert(in_quote_currency, asset.quote_currency, account_currency, day)
    return PositionValue(pos.asset_id, pos.cost_basis, value, False, price_date, price)
