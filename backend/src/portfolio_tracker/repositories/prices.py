"""Daily closes. Manual prices belong to one user and affect only that user (D-35); provider
closes come from the instrument an asset is linked to (D-116), read in the asset's own quote
unit (D-119).

Price of an asset on a day, for its owner (domain-rules §12, D-116): the owner's manual price
on that day if any; otherwise the most recent dated price on or before that day, whatever its
source. Merging both series by day, the manual close winning on its own day, gives exactly
that once the engine carries the last close forward.
"""

from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal
from enum import StrEnum
from uuid import UUID

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session, aliased

from portfolio_tracker.db.models import (
    Asset,
    Instrument,
    InstrumentEngineCheck,
    InstrumentListing,
    InstrumentPrice,
    Price,
)
from portfolio_tracker.engine.history import Step
from portfolio_tracker.engine.model import AssetType, QuoteUnit
from portfolio_tracker.marketdata.units import Mismatch, Rescale, compatible, to_asset_unit
from portfolio_tracker.repositories.sampling import bucket_of

_CHUNK = 500  # bound parameters per IN list


def list_manual_prices(session: Session, owner_id: UUID, asset_id: UUID) -> list[Price]:
    query = (
        select(Price)
        .where(Price.asset_id == asset_id, Price.source == "MANUAL", Price.owner_id == owner_id)
        .order_by(Price.day.desc())
    )
    return list(session.scalars(query))


def has_manual_prices(session: Session, owner_id: UUID, asset_id: UUID) -> bool:
    query = select(Price.id).where(
        Price.asset_id == asset_id, Price.source == "MANUAL", Price.owner_id == owner_id
    )
    return session.scalars(query.limit(1)).first() is not None


def get_manual_price(session: Session, owner_id: UUID, price_id: UUID) -> Price | None:
    query = select(Price).where(
        Price.id == price_id, Price.source == "MANUAL", Price.owner_id == owner_id
    )
    return session.scalars(query).one_or_none()


def manual_price_on(session: Session, owner_id: UUID, asset_id: UUID, day: date) -> Price | None:
    query = select(Price).where(
        Price.asset_id == asset_id,
        Price.day == day,
        Price.source == "MANUAL",
        Price.owner_id == owner_id,
    )
    return session.scalars(query).one_or_none()


def upsert_manual_price(
    session: Session, owner_id: UUID, asset_id: UUID, day: date, close: Decimal
) -> Price:
    """Set the owner's manual close for a day, replacing an earlier one for the same day."""
    price = manual_price_on(session, owner_id, asset_id, day)
    if price is None:
        price = Price(asset_id=asset_id, day=day, close=close, source="MANUAL", owner_id=owner_id)
        session.add(price)
    else:
        price.close = close
    session.flush()
    return price


def delete_price(session: Session, price: Price) -> None:
    session.delete(price)
    session.flush()


@dataclass
class PriceSeries:
    """The closes of one asset as its owner sees them, with where each one comes from."""

    closes: dict[date, Decimal] = field(default_factory=dict)  # merged, asset quote unit
    manual_days: set[date] = field(default_factory=set)
    mismatch: Mismatch | None = None  # the active listing cannot feed this asset (D-119)
    exchange: str | None = None  # the exchange of the listing feeding it (D-152)


@dataclass
class _Feeds:
    """Which active listing feeds which of an owner's assets, and the provider facts of each."""

    readers: dict[UUID, list[tuple[UUID, Rescale]]] = field(default_factory=dict)  # by listing
    mismatch: dict[UUID, Mismatch] = field(default_factory=dict)  # by asset
    exchange: dict[UUID, str | None] = field(default_factory=dict)  # by asset fed
    exchange_code: dict[UUID, str | None] = field(default_factory=dict)  # by asset fed
    symbol: dict[UUID, str] = field(default_factory=dict)  # by asset fed: the listing's symbol
    # by asset fed: the listing's engine and its refetch mark (D-201), for the history flags
    listing: dict[UUID, tuple[str, datetime | None]] = field(default_factory=dict)


def _feeds(session: Session, owner_id: UUID, asset_ids: set[UUID]) -> _Feeds:
    """Provider closes come only from the active listing of each asset's instrument, and only
    when that listing fits the asset's currency and unit."""
    feeds = _Feeds()
    links = (
        select(
            Asset.id,
            Asset.asset_type,
            Asset.quote_currency,
            Asset.quote_unit,
            InstrumentListing.id,
            InstrumentListing.currency,
            InstrumentListing.unit,
            InstrumentListing.exchange,
            InstrumentListing.exchange_code,
            InstrumentListing.symbol,
            InstrumentListing.provider,
            InstrumentListing.refetch_requested_at,
        )
        .join(
            Instrument,
            and_(
                Instrument.id == Asset.instrument_id,
                Instrument.isin == Asset.isin,  # a stale link never feeds an asset
                Instrument.quote_currency == Asset.quote_currency,
            ),
        )
        .join(InstrumentListing, InstrumentListing.instrument_id == Instrument.id)
        .where(
            Asset.id.in_(asset_ids),
            Asset.owner_id == owner_id,
            InstrumentListing.is_active,
        )
    )
    for row in session.execute(links):
        asset_id, a_type, a_currency, a_unit, listing_id, l_currency, l_unit, exchange, code = row[
            :9
        ]
        symbol, engine_name, refetch = row[9:12]
        rule = compatible(
            a_currency, QuoteUnit(a_unit), AssetType(a_type), l_currency, QuoteUnit(l_unit)
        )
        if isinstance(rule, Mismatch):
            feeds.mismatch[asset_id] = rule
        else:
            feeds.readers.setdefault(listing_id, []).append((asset_id, rule))
            feeds.exchange[asset_id] = exchange
            feeds.exchange_code[asset_id] = code
            feeds.symbol[asset_id] = symbol
            feeds.listing[asset_id] = (engine_name, refetch)
    return feeds


def price_series(session: Session, owner_id: UUID, asset_ids: set[UUID]) -> dict[UUID, PriceSeries]:
    """Price series by asset as seen by `owner_id`. Other users' manual prices are never
    read; provider closes come only from the active listing of each asset's instrument, and
    only when that listing fits the asset's currency and unit.

    Production no longer reads the full series: the current figures need only the latest
    price (`latest_prices`, D-154). Kept as the reference of the equivalence test and as the
    starting point of the history charts (slice 7)."""
    result = {asset_id: PriceSeries() for asset_id in asset_ids}
    if not asset_ids:
        return result
    feeds = _feeds(session, owner_id, asset_ids)
    for asset_id, mismatch in feeds.mismatch.items():
        result[asset_id].mismatch = mismatch
    for asset_id, exchange in feeds.exchange.items():
        result[asset_id].exchange = exchange
    if feeds.readers:
        closes = select(InstrumentPrice.listing_id, InstrumentPrice.day, InstrumentPrice.close)
        for listing_id, day, close in session.execute(
            closes.where(InstrumentPrice.listing_id.in_(feeds.readers))
        ):
            for asset_id, rule in feeds.readers[listing_id]:
                result[asset_id].closes[day] = to_asset_unit(close, rule)

    manual = select(Price.asset_id, Price.day, Price.close).where(
        Price.asset_id.in_(asset_ids), Price.source == "MANUAL", Price.owner_id == owner_id
    )
    for asset_id, day, close in session.execute(manual):
        result[asset_id].closes[day] = close  # the manual close wins on its own day
        result[asset_id].manual_days.add(day)
    return result


def closes_for(
    session: Session, owner_id: UUID, asset_ids: set[UUID]
) -> dict[UUID, dict[date, Decimal]]:
    """Merged closes by asset and day as seen by `owner_id` (see `price_series`; not used by
    production any more)."""
    if not asset_ids:
        return {}
    return {
        asset_id: series.closes
        for asset_id, series in price_series(session, owner_id, asset_ids).items()
    }


@dataclass(frozen=True)
class LatestPrice:
    """The price of one asset on a day as its owner sees it, with where it comes from."""

    price: tuple[date, Decimal] | None = None  # the day and close, in the asset's quote unit
    manual: bool = False  # the owner's manual price
    mismatch: Mismatch | None = None  # as in `PriceSeries`
    exchange: str | None = None
    exchange_code: str | None = None  # the engine's code of that exchange (D-152)
    symbol: str | None = None  # the listing's public symbol (D-171): with the exchange, the UI
    # names the line the closes come from; nothing about other users (D-116)


def latest_prices(
    session: Session, owner_id: UUID, asset_ids: set[UUID], day: date
) -> dict[UUID, LatestPrice]:
    """The price of each asset on `day` for `owner_id` (domain-rules §12, D-116): the newest
    of its latest provider close and the owner's latest manual price on or before `day`, the
    manual price winning a tie. Exactly what `price_series` merged gives on that day, reading
    one close per listing and asset instead of every stored one (D-154)."""
    if not asset_ids:
        return {}
    feeds = _feeds(session, owner_id, asset_ids)
    provider: dict[UUID, tuple[date, Decimal]] = {}
    for listing_id, (close_day, close) in _latest_closes(session, feeds.readers, day).items():
        for asset_id, rule in feeds.readers[listing_id]:
            provider[asset_id] = (close_day, to_asset_unit(close, rule))
    manual = _latest_manual(session, owner_id, asset_ids, day)
    result = {}
    for asset_id in asset_ids:
        own, fed = manual.get(asset_id), provider.get(asset_id)
        use_manual = own is not None and (fed is None or own[0] >= fed[0])
        result[asset_id] = LatestPrice(
            own if use_manual else fed,
            use_manual,
            feeds.mismatch.get(asset_id),
            feeds.exchange.get(asset_id),
            feeds.exchange_code.get(asset_id),
            feeds.symbol.get(asset_id),
        )
    return result


def _latest_closes(
    session: Session, listing_ids: Iterable[UUID], day: date
) -> dict[UUID, tuple[date, Decimal]]:
    """The latest stored close on or before `day` of each listing: one index seek each."""
    listing_ids = list(listing_ids)
    if not listing_ids:
        return {}
    stored = aliased(InstrumentPrice)
    latest_day = (
        select(stored.day)
        .where(stored.listing_id == InstrumentListing.id, stored.day <= day)
        .order_by(stored.day.desc())
        .limit(1)
        .correlate(InstrumentListing)
        .scalar_subquery()
    )
    query = (
        select(InstrumentPrice.listing_id, InstrumentPrice.day, InstrumentPrice.close)
        .select_from(InstrumentListing)
        .join(
            InstrumentPrice,
            and_(
                InstrumentPrice.listing_id == InstrumentListing.id,
                InstrumentPrice.day == latest_day,
            ),
        )
        .where(InstrumentListing.id.in_(listing_ids))
    )
    return {listing_id: (d, close) for listing_id, d, close in session.execute(query)}


def _latest_manual(
    session: Session, owner_id: UUID, asset_ids: set[UUID], day: date
) -> dict[UUID, tuple[date, Decimal]]:
    """The owner's latest manual price on or before `day` of each asset."""
    mine = and_(Price.source == "MANUAL", Price.owner_id == owner_id)
    latest = (
        select(Price.asset_id, func.max(Price.day).label("day"))
        .where(Price.asset_id.in_(asset_ids), mine, Price.day <= day)
        .group_by(Price.asset_id)
        .subquery()
    )
    query = (
        select(Price.asset_id, Price.day, Price.close)
        .join(latest, and_(Price.asset_id == latest.c.asset_id, Price.day == latest.c.day))
        .where(mine)
    )
    return {asset_id: (d, close) for asset_id, d, close in session.execute(query)}


def sampled_closes(
    session: Session,
    owner_id: UUID,
    asset_ids: set[UUID],
    *,
    start: date,
    end: date,
    step: Step,
    trade_days: Collection[date] = (),
) -> dict[UUID, PriceSeries]:
    """What a history series from `start` to `end` sampled by `step` needs of each asset's
    prices as `owner_id` sees them (D-204): for every sample day the same price, date and
    source as the whole series of `price_series` gives (tested), reading about one close per
    listing and sampled step instead of every stored one.

    - provider closes from `start` to `end`: every day for DAY; for WEEK and MONTH the latest
      stored day of each bucket (`sampling.bucket_of`), which is the close carried to the
      sample day that ends the bucket;
    - the carry-in: the latest provider close and manual price before `start`;
    - the closes and the owner's manual prices of `trade_days`, wherever they fall (the
      detected note compares a trade with the close of its own day, D-203 (9)); a real close
      added to the series never changes what a sample day reads;
    - the owner's manual prices from `start` to `end`, all of them (they are few), merged as
      `price_series` merges them: the manual price wins on its own day (D-116).

    Other users' manual prices are never read; provider closes come only through the owner's
    assets (`_feeds`). Plain columns, no ORM entities."""
    result = {asset_id: PriceSeries() for asset_id in asset_ids}
    if not asset_ids:
        return result
    feeds = _feeds(session, owner_id, asset_ids)
    for asset_id, mismatch in feeds.mismatch.items():
        result[asset_id].mismatch = mismatch
    for asset_id, exchange in feeds.exchange.items():
        result[asset_id].exchange = exchange
    before = start - timedelta(days=1)
    days = sorted(set(trade_days))
    if feeds.readers:
        listing_ids = list(feeds.readers)
        rows = list(_sampled_provider(session, listing_ids, start, end, step))
        carried = _latest_closes(session, listing_ids, before)
        rows += [(listing_id, d, c) for listing_id, (d, c) in carried.items()]
        for chunk in _chunks(days):
            on_days = select(
                InstrumentPrice.listing_id, InstrumentPrice.day, InstrumentPrice.close
            ).where(InstrumentPrice.listing_id.in_(listing_ids), InstrumentPrice.day.in_(chunk))
            rows += list(session.execute(on_days))
        for listing_id, day, close in rows:
            for asset_id, rule in feeds.readers[listing_id]:
                result[asset_id].closes[day] = to_asset_unit(close, rule)

    mine = and_(Price.asset_id.in_(asset_ids), Price.source == "MANUAL", Price.owner_id == owner_id)
    in_range = select(Price.asset_id, Price.day, Price.close).where(
        mine, Price.day >= start, Price.day <= end
    )
    manual = list(session.execute(in_range))
    carried_manual = _latest_manual(session, owner_id, asset_ids, before)
    manual += [(asset_id, d, c) for asset_id, (d, c) in carried_manual.items()]
    for chunk in _chunks(days):
        on_days = select(Price.asset_id, Price.day, Price.close).where(mine, Price.day.in_(chunk))
        manual += list(session.execute(on_days))
    for asset_id, day, close in manual:
        result[asset_id].closes[day] = close  # the manual close wins on its own day
        result[asset_id].manual_days.add(day)
    return result


def _chunks(days: list[date]) -> Iterable[list[date]]:
    for i in range(0, len(days), _CHUNK):
        yield days[i : i + _CHUNK]


def _sampled_provider(
    session: Session, listing_ids: list[UUID], start: date, end: date, step: Step
) -> Iterable[tuple[UUID, date, Decimal]]:
    """The stored closes of the listings from `start` to `end`: all of them for DAY, the
    latest of each bucket otherwise (one grouped read, joined back on the primary key)."""
    in_range = and_(
        InstrumentPrice.listing_id.in_(listing_ids),
        InstrumentPrice.day >= start,
        InstrumentPrice.day <= end,
    )
    columns = (InstrumentPrice.listing_id, InstrumentPrice.day, InstrumentPrice.close)
    if step is Step.DAY:
        return session.execute(select(*columns).where(in_range))
    last = (
        select(
            InstrumentPrice.listing_id.label("listing_id"),
            func.max(InstrumentPrice.day).label("day"),
        )
        .where(in_range)
        .group_by(InstrumentPrice.listing_id, bucket_of(InstrumentPrice.day, step))
        .subquery()
    )
    query = select(*columns).join(
        last,
        and_(InstrumentPrice.listing_id == last.c.listing_id, InstrumentPrice.day == last.c.day),
    )
    return session.execute(query)


@dataclass(frozen=True, slots=True)
class FeedingListing:
    """The active listing whose closes feed one of the owner's assets (D-125, D-119)."""

    engine: str  # the engine that offered it (`instrument_listings.provider`)
    refetch_requested_at: datetime | None  # marked to be downloaded again whole (D-201)


def feeding_listings(
    session: Session, owner_id: UUID, asset_ids: set[UUID]
) -> dict[UUID, FeedingListing]:
    """For each of the owner's assets fed by a listing (the same rule as `price_series`: the
    active listing of its instrument, fitting its currency and unit), that listing's engine
    and refetch mark; an asset with no listing, or a mismatched one, is absent. One query."""
    if not asset_ids:
        return {}
    feeds = _feeds(session, owner_id, asset_ids)
    return {
        asset_id: FeedingListing(engine, mark) for asset_id, (engine, mark) in feeds.listing.items()
    }


class PriceState(StrEnum):
    """Where an asset's provider prices stand (D-119, D-121, D-134), for its owner."""

    OK = "OK"  # its instrument's active listing feeds it
    MANUAL = "MANUAL"  # no ISIN: manual prices only
    PENDING = "PENDING"  # not linked yet, or its instrument is still being looked up
    NOT_AVAILABLE = "NOT_AVAILABLE"  # no engine has a listing (or none serves its class)
    MISMATCH = "MISMATCH"  # the listing cannot feed this asset, or answers in another unit
    FAILING = "FAILING"  # the listing's last fetch failed: older closes stay in use


NOT_LISTED = "NOT_LISTED"  # FAILING detail: the provider no longer knows the listing (D-144)


@dataclass(frozen=True)
class PriceStatus:
    state: PriceState
    detail: str | None = None  # the mismatch kind (CURRENCY, UNIT, LEVEL), or NOT_LISTED


def price_statuses(
    session: Session, owner_id: UUID, asset_ids: set[UUID]
) -> dict[UUID, PriceStatus]:
    """The price status of each of `owner_id`'s assets. Derived from the shared instrument's
    state only as far as it concerns this asset; nothing tells whether or how many other
    users hold the same ISIN."""
    if not asset_ids:
        return {}
    owned = session.scalars(
        select(Asset).where(Asset.id.in_(asset_ids), Asset.owner_id == owner_id)
    ).all()
    result: dict[UUID, PriceStatus] = {}
    for asset in owned:
        if asset.isin is None:
            result[asset.id] = PriceStatus(PriceState.MANUAL)
            continue
        instrument = session.get(Instrument, asset.instrument_id) if asset.instrument_id else None
        if instrument is None or (instrument.isin, instrument.quote_currency) != (
            asset.isin,
            asset.quote_currency,
        ):
            result[asset.id] = PriceStatus(PriceState.PENDING)  # linked by the next run
            continue
        result[asset.id] = _instrument_status(session, asset, instrument)
    return result


def _instrument_status(session: Session, asset: Asset, instrument: Instrument) -> PriceStatus:
    active = session.scalars(
        select(InstrumentListing).where(
            InstrumentListing.instrument_id == instrument.id, InstrumentListing.is_active
        )
    ).one_or_none()
    if active is None:
        checks = session.scalars(
            select(InstrumentEngineCheck.status).where(
                InstrumentEngineCheck.instrument_id == instrument.id
            )
        ).all()
        if (
            instrument.postponed_since is not None
            or "FAILING" in checks
            or (not checks and instrument.price_class is None)
        ):
            return PriceStatus(PriceState.PENDING)
        return PriceStatus(PriceState.NOT_AVAILABLE)
    rule = compatible(
        asset.quote_currency,
        QuoteUnit(asset.quote_unit),
        AssetType(asset.asset_type),
        active.currency,
        QuoteUnit(active.unit),
    )
    if isinstance(rule, Mismatch):
        return PriceStatus(PriceState.MISMATCH, rule.kind.value)
    if active.status == "MISMATCH":
        return PriceStatus(PriceState.MISMATCH, active.mismatch)
    if active.status == "NOT_FOUND":  # kept until a replacement is ready (D-134)
        return PriceStatus(PriceState.FAILING, NOT_LISTED)
    if active.status == "FAILING":
        return PriceStatus(PriceState.FAILING)
    return PriceStatus(PriceState.OK)
