"""The history routes (D-204, D-205): the value of a view over time and the price chart of a
security, thin over the history engine (D-203). The test clock says 2026-01-15 (UTC). Provider
data is stored directly. Invented ISINs, symbols, prices and rates only."""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from helpers import CSRF, bearer, create_admin, fake_isin, investor, login_token
from test_api_reports import ETF, US_STOCK, get, post, price, tx

from portfolio_tracker.db import db_transaction, models
from portfolio_tracker.engine.history import Step, portfolio_history
from portfolio_tracker.engine.valuation import FxRates, PriceHistory
from portfolio_tracker.marketdata.base import Rate
from portfolio_tracker.repositories import accounts, fx, instruments, market_config, prices
from portfolio_tracker.repositories.instruments import StoredClose
from portfolio_tracker.services import history as service
from portfolio_tracker.services.market_data import link_assets

NOW = datetime(2026, 1, 15, 9, 0, tzinfo=UTC)
TODAY = NOW.date()
V1 = "/api/v1"
MANUAL = {"name": "Unlisted Fund", "asset_type": "ETF", "quote_currency": "EUR",
          "quote_unit": "CURRENCY"}  # fmt: skip


def weekdays(first: date, last: date, value: str, *, skip: set[date] = frozenset()) -> dict:
    day, closes = first, {}
    while day <= last:
        if day.weekday() < 5 and day not in skip:
            closes[day] = value
        day += timedelta(days=1)
    return closes


def listing(
    client: TestClient,
    isin: str,
    closes: dict[date, str],
    *,
    currency: str = "EUR",
    engine: str = "yahoo",
    marked: bool = False,
) -> UUID:
    """Link the assets, then give the ISIN's instrument an active listing with `closes`."""
    app_engine = client.app.state.engine
    link_assets(app_engine)
    with db_transaction(app_engine, write=True) as session:
        instrument = instruments.get_instrument(session, isin, currency)
        row = instruments.save_listing(
            session, instrument.id, engine, f"EXMPL{isin[-3:]}.MI", exchange="Milan",
            exchange_code="MIL", currency=currency, unit="CURRENCY",
        )  # fmt: skip
        instruments.activate(session, row, NOW)
        stored = [StoredClose(d, Decimal(c)) for d, c in closes.items()]
        instruments.store_closes(session, row.id, stored)
        if marked:
            row.refetch_requested_at = NOW
        return row.id


def rates(client: TestClient, currency: str, first: date, value: str = "1.10") -> None:
    with db_transaction(client.app.state.engine, write=True) as session:
        days = weekdays(first, TODAY - timedelta(days=1), value)
        fx.store_rates(session, [Rate(d, currency, Decimal(v)) for d, v in days.items()], "test")


def history(client, path, headers=None, **params) -> dict:
    return get(client, f"{V1}{path}", headers, **params)


def dec(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


@pytest.fixture
def account(client: TestClient) -> dict:
    create_admin(client)
    return post(client, f"{V1}/accounts", {"name": "Conto", "currency": "EUR"})


@pytest.fixture
def world(client: TestClient, account) -> dict:
    """A EUR account and a USD account: a listed ETF with a 2:1 split, a security priced by
    hand with a later split (D-202), one never priced (at cost, D-46), a listed US share in
    the USD account, rates from June 2023."""
    usd = post(client, f"{V1}/accounts", {"name": "Broker USD", "currency": "USD"})
    tx(client, account, "DEPOSIT", "2024-01-02", total_amount="100000.00")
    tx(client, usd, "DEPOSIT", "2024-01-02", total_amount="10000.00")
    etf = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(601)})
    by_hand = post(client, f"{V1}/assets", MANUAL)
    at_cost = post(client, f"{V1}/assets", MANUAL | {"name": "Never Priced"})
    us = post(client, f"{V1}/assets", US_STOCK | {"isin": fake_isin(602)})
    tx(client, account, "BUY", "2024-01-10", asset_id=etf["id"], quantity="10",
       unit_price="100.00", gross_amount="1000.00", total_amount="1000.00")  # fmt: skip
    tx(client, account, "STOCK_SPLIT", "2025-03-03", asset_id=etf["id"], split_ratio="2:1")
    tx(client, account, "BUY", "2024-02-01", asset_id=by_hand["id"], quantity="5",
       unit_price="20.00", gross_amount="100.00", total_amount="100.00")  # fmt: skip
    price(client, by_hand, "2024-06-03", "22.00")
    tx(client, account, "STOCK_SPLIT", "2025-05-05", asset_id=by_hand["id"], split_ratio="2:1")
    tx(client, account, "BUY", "2024-03-01", asset_id=at_cost["id"], quantity="3",
       unit_price="30.00", gross_amount="90.00", total_amount="90.00")  # fmt: skip
    tx(client, usd, "BUY", "2024-01-12", asset_id=us["id"], quantity="4",
       unit_price="100.00", gross_amount="400.00", total_amount="400.00")  # fmt: skip
    listing(client, fake_isin(601), weekdays(date(2024, 1, 1), date(2026, 1, 14), "52.50"))
    listing(client, fake_isin(602), weekdays(date(2024, 1, 1), date(2026, 1, 14), "110.00"),
            currency="USD")  # fmt: skip
    rates(client, "USD", date(2023, 6, 1))
    return {"usd": usd, "etf": etf, "by_hand": by_hand, "at_cost": at_cost, "us": us}


# --- the value of a view over time ---------------------------------------------------------


@pytest.mark.parametrize("name", ["1M", "6M", "1Y", "3Y", "5Y", "MAX"])
def test_the_last_point_is_the_summary(client: TestClient, account, world, name) -> None:
    """Q4: the securities and the invested capital of the valuation day are the summary's,
    for the portfolio (FX) and for one account; the summary's total is not compared."""
    for path, summary in (
        ("/portfolio/history", "/portfolio/summary"),
        (f"/accounts/{account['id']}/history", f"/accounts/{account['id']}/summary"),
        (f"/accounts/{world['usd']['id']}/history", f"/accounts/{world['usd']['id']}/summary"),
    ):
        body, figures = history(client, path, range=name), history(client, summary)
        last = body["points"][-1]
        assert last["day"] == body["valuation_day"] == "2026-01-15"
        assert dec(last["securities"]) == dec(figures["securities_value"]), path
        assert dec(last["invested_capital"]) == dec(figures["invested_capital"]), path
        assert dec(last["valued_cost"]) == dec(figures["valued_cost"]), path
        assert dec(last["unrealized"]) == dec(figures["unrealized"]), path
        assert body["currency"] == figures["currency"] and body["range"] == name
    portfolio = history(client, "/portfolio/history", range=name)
    assert set(portfolio["estimated"]) == {world["by_hand"]["id"], world["at_cost"]["id"]}


def test_the_ranges_and_the_first_point(client: TestClient, account, world) -> None:
    """D-203 (2): DAY up to a year, the first Sunday for WEEK, a month end for MONTH."""
    month = history(client, "/portfolio/history", range="1M")
    assert (month["step"], month["range_start"], month["first_day"]) == (
        "DAY", "2025-12-15", "2025-12-15",
    )  # fmt: skip
    assert len(month["points"]) == 32
    year = history(client, "/portfolio/history")  # 1Y by default
    assert (year["range"], year["step"], year["range_start"]) == ("1Y", "DAY", "2025-01-15")
    assert len(year["points"]) == 366
    three = history(client, "/portfolio/history", range="3Y")
    assert three["range_start"] == "2023-01-15" and three["step"] == "WEEK"
    first = date.fromisoformat(three["first_day"])
    assert first.weekday() == 6 and date(2024, 1, 2) <= first < date(2024, 1, 9)
    assert [p["day"] for p in three["points"][:2]] == ["2024-01-07", "2024-01-14"]
    assert three["start_currency"] is None  # USD rates are older than the first transaction


def test_a_long_history_is_sampled_by_month_end(client: TestClient, account) -> None:
    tx(client, account, "DEPOSIT", "2019-03-12", total_amount="10.00")
    body = history(client, "/portfolio/history", range="MAX")
    assert (body["range_start"], body["step"], body["first_day"]) == (None, "MONTH", "2019-03-31")
    assert body["points"][1]["day"] == "2019-04-30" and body["points"][-1]["day"] == "2026-01-15"
    five = history(client, f"/accounts/{account['id']}/history", range="5Y")
    assert five["step"] == "WEEK" and date.fromisoformat(five["first_day"]).weekday() == 6


def test_the_start_moves_to_a_currencys_first_rate(client: TestClient, account) -> None:
    """§12: the chart starts on the first day with a rate for every currency it needs. Here
    that turns a three-year range into a daily series: the data are read again for the finer
    step (the step guard), and the answer equals the engine's on every stored price."""
    usd = post(client, f"{V1}/accounts", {"name": "Broker USD", "currency": "USD"})
    us = post(client, f"{V1}/assets", US_STOCK | {"isin": fake_isin(611)})
    tx(client, account, "DEPOSIT", "2023-06-01", total_amount="100.00")
    tx(client, usd, "BUY", "2023-06-05", asset_id=us["id"], quantity="1", unit_price="10.00",
       gross_amount="10.00", total_amount="10.00", affects_cash=False)  # fmt: skip
    listing(client, fake_isin(611), weekdays(date(2023, 1, 2), date(2026, 1, 14), "12.00"),
            currency="USD")  # fmt: skip
    rates(client, "USD", date(2025, 3, 4))
    body = history(client, "/portfolio/history", range="3Y")
    assert (body["step"], body["first_day"], body["start_currency"]) == ("DAY", "2025-03-04", "USD")

    engine = client.app.state.engine
    with db_transaction(engine, write=False) as db:
        user = db.get(models.User, UUID(get(client, f"{V1}/me")["id"]))
        state = service.MarketState(True, frozenset({"yahoo"}), frozenset({"yahoo"}))
        report = service.portfolio_value_history(db, user, TODAY, "3Y", state)
        in_view = service._history_accounts(db, user.id, accounts.list_accounts(db, user.id))
        ids = {UUID(us["id"])}
        engine_assets = {i: service.mapping.to_engine_asset(a)
                         for i, a in service.assets.assets_by_id(db, ids).items()}  # fmt: skip
        whole = prices.price_series(db, user.id, ids)
        full = portfolio_history(
            in_view, engine_assets,
            {i: PriceHistory(s.closes, s.manual_days) for i, s in whole.items()},
            FxRates(fx.rates_for(db, {"USD"})), "EUR",
            start=date(2023, 1, 15), valuation_day=TODAY,
        )  # fmt: skip
    assert report.history == full and full.step is Step.DAY


def test_a_currency_without_any_rate_is_left_out(client: TestClient, account) -> None:
    chf = post(client, f"{V1}/accounts", {"name": "Conto CHF", "currency": "CHF"})
    tx(client, account, "DEPOSIT", "2025-06-02", total_amount="100.00")
    tx(client, chf, "DEPOSIT", "2025-06-02", total_amount="100.00")
    body = history(client, "/portfolio/history", range="6M")
    assert body["unavailable_currencies"] == ["CHF"] and body["partial"] is True
    assert dec(body["points"][-1]["cash"]) == Decimal(100)


def test_an_unknown_range_is_refused(client: TestClient, account, world) -> None:
    for path in ("/portfolio/history", f"/accounts/{account['id']}/history"):
        response = client.get(f"{V1}{path}", params={"range": "2Y"})
        assert response.status_code == 422, response.text
    asset = world["etf"]["id"]
    for path in (f"/portfolio/assets/{asset}/history",
                 f"/accounts/{account['id']}/assets/{asset}/history"):  # fmt: skip
        for name in ("2Y", "ALL", "1y"):
            response = client.get(f"{V1}{path}", params={"range": name})
            assert response.status_code == 422, (path, name)
        for name in ("1M", "6M", "1Y", "3Y", "5Y", "MAX"):  # the dashboard's six (D-209)
            body = history(client, path, range=name)
            assert body["range"] == name, (path, name)


def test_every_history_route_is_never_cached(client: TestClient, account, world) -> None:
    asset = world["etf"]["id"]
    for path in ("/portfolio/history", f"/accounts/{account['id']}/history",
                 f"/portfolio/assets/{asset}/history",
                 f"/accounts/{account['id']}/assets/{asset}/history"):  # fmt: skip
        response = client.get(f"{V1}{path}")
        assert response.status_code == 200, response.text
        assert response.headers["Cache-Control"] == "no-store"


# --- the price chart of a security -------------------------------------------------------


@pytest.mark.parametrize("name", ["1M", "6M", "1Y", "3Y", "5Y", "MAX"])
def test_the_last_day_value_of_the_position_is_the_holdings(
    client: TestClient, account, world, name
) -> None:
    """D-209: the value of the position on the valuation day is the holdings list's, over
    every account in the reporting currency and in one account in its own; so is the
    quantity, on the valuation day in today's units."""
    holdings = {p["asset_id"]: p for p in history(client, "/portfolio/positions")["positions"]}
    for key in ("etf", "by_hand", "at_cost", "us"):
        asset = world[key]["id"]
        body = history(client, f"/portfolio/assets/{asset}/history", range=name)
        last = body["days"][-1]
        assert body["value_currency"] == "EUR", key
        assert dec(last["value"]) == dec(holdings[asset]["value"]), (key, name)
        assert dec(last["quantity"]) == dec(holdings[asset]["quantity"]), (key, name)
        assert last["value_partial"] is False and body["value_unavailable"] == []
    for owner, key in ((account, "etf"), (account, "by_hand"), (world["usd"], "us")):
        rows = history(client, f"/accounts/{owner['id']}/positions")
        row = next(r for r in rows if r["asset_id"] == world[key]["id"])
        body = history(client, f"/accounts/{owner['id']}/assets/{row['asset_id']}/history",
                       range=name)  # fmt: skip
        assert body["value_currency"] == owner["currency"], key
        assert dec(body["days"][-1]["value"]) == dec(row["value"]), (key, name)


def test_the_value_starts_with_the_purchase_and_needs_a_rate(client: TestClient, account) -> None:
    """D-209 over the routes: no value before the first purchase in the range, a security of
    another currency converted at each day's rate, partial before its first rate."""
    us = post(client, f"{V1}/assets", US_STOCK | {"isin": fake_isin(611)})
    tx(client, account, "BUY", "2025-12-22", asset_id=us["id"], quantity="2", unit_price="50.00",
       gross_amount="100.00", total_amount="100.00", affects_cash=False)  # fmt: skip
    listing(client, fake_isin(611), weekdays(date(2025, 11, 3), date(2026, 1, 14), "55.00"),
            currency="USD")  # fmt: skip
    rates(client, "USD", date(2026, 1, 5), "1.10")
    body = history(client, f"/portfolio/assets/{us['id']}/history", range="1M")
    by_day = {d["day"]: d for d in body["days"]}
    assert (body["step"], body["value_currency"]) == ("DAY", "EUR")
    assert (by_day["2025-12-21"]["quantity"], by_day["2025-12-21"]["value"]) == (None, None)
    assert by_day["2025-12-23"]["value"] is None and by_day["2025-12-23"]["value_partial"]
    assert dec(by_day["2026-01-05"]["value"]) == Decimal("100.00")  # 2 x 55.00 / 1.10
    assert by_day["2026-01-05"]["value_partial"] is False
    assert body["value_unavailable"] == []


def test_the_long_ranges_of_the_price_chart_are_sampled_as_the_dashboards(
    client: TestClient, account
) -> None:
    """1M every day, 3Y and 5Y on Sundays, MAX by month ends beyond five years (D-203 (2),
    D-209); every trade from the range's start has its marker on every step."""
    etf = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(612)})
    tx(client, account, "BUY", "2019-03-06", asset_id=etf["id"], quantity="1",
       unit_price="10.00", gross_amount="10.00", total_amount="10.00",
       affects_cash=False)  # fmt: skip
    tx(client, account, "BUY", "2021-01-15", asset_id=etf["id"], quantity="1",
       unit_price="11.00", gross_amount="11.00", total_amount="11.00",
       affects_cash=False)  # fmt: skip
    listing(client, fake_isin(612), weekdays(date(2019, 1, 1), date(2026, 1, 14), "12.00"))
    path = f"/portfolio/assets/{etf['id']}/history"
    expected = {"1M": ("DAY", "2025-12-15", 32), "3Y": ("WEEK", "2023-01-15", 158),
                "5Y": ("WEEK", "2021-01-17", 262), "MAX": ("MONTH", "2019-03-31", 83)}  # fmt: skip
    for name, (step, first, count) in expected.items():
        body = history(client, path, range=name)
        assert (body["step"], body["first_day"], len(body["days"])) == (step, first, count), name
        assert body["days"][-1]["day"] == "2026-01-15"
    five = history(client, path, range="5Y")  # from Friday 15 January 2021
    assert [m["day"] for m in five["markers"]] == ["2021-01-15"]  # before the first Sunday
    assert dec(five["days"][0]["value"]) == Decimal("24.00")  # 2 x 12.00


def test_provider_closes_give_solid_lines_and_a_gap_gives_a_dashed_one(
    client: TestClient, account
) -> None:
    """D-203 (7): solid between fresh closes; a stretch more than 5 days without a close is
    stale on the sample days, dashed, and named; no tail after a fresh last close."""
    etf = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(621)})
    tx(client, account, "BUY", "2025-06-02", asset_id=etf["id"], quantity="2",
       unit_price="50.00", gross_amount="100.00", total_amount="100.00",
       affects_cash=False)  # fmt: skip
    gap = {date(2025, 11, 3) + timedelta(days=i) for i in range(10)}
    listing(client, fake_isin(621),
            weekdays(date(2025, 1, 1), date(2026, 1, 14), "51.00", skip=gap))  # fmt: skip
    body = history(client, f"/portfolio/assets/{etf['id']}/history", range="6M")
    assert (body["step"], body["first_day"], body["currency"]) == ("DAY", "2025-07-15", "EUR")
    assert {p["kind"] for p in body["points"]} == {"PROVIDER"}
    dashed = [s for s in body["segments"] if s["style"] == "DASHED"]
    assert dashed == [{"start": "2025-10-31", "end": "2025-11-13", "style": "DASHED",
                       "flat": False}]  # fmt: skip
    assert body["stale"] == [{"start": "2025-11-06", "end": "2025-11-12"}]
    by_day = {d["day"]: d for d in body["days"]}
    assert by_day["2025-11-08"]["source"] == "STALE"
    assert by_day["2025-11-08"]["price_day"] == "2025-10-31"
    assert by_day["2025-11-04"]["source"] == "PROVIDER"  # 4 days: not stale
    assert by_day["2026-01-15"]["source"] == "PROVIDER"
    assert not any(s["flat"] for s in body["segments"])  # a fresh last close: no tail
    assert dec(by_day["2026-01-15"]["pmc"]) == Decimal(50)


def test_manual_prices_give_a_dashed_line_a_flat_tail_and_no_price_before_them(
    client: TestClient, account
) -> None:
    asset = post(client, f"{V1}/assets", MANUAL)
    tx(client, account, "BUY", "2025-08-01", asset_id=asset["id"], quantity="4",
       unit_price="25.00", gross_amount="100.00", total_amount="100.00",
       affects_cash=False)  # fmt: skip
    price(client, asset, "2025-09-01", "26.00")
    price(client, asset, "2025-12-01", "27.00")
    body = history(client, f"/accounts/{account['id']}/assets/{asset['id']}/history", range="6M")
    assert body["points"] == [
        {"day": "2025-09-01", "price": "26.00", "kind": "MANUAL"},
        {"day": "2025-12-01", "price": "27.00", "kind": "MANUAL"},
    ]
    assert body["segments"] == [
        {"start": "2025-09-01", "end": "2025-12-01", "style": "DASHED", "flat": False},
        {"start": "2025-12-01", "end": "2026-01-15", "style": "DASHED", "flat": True},
    ]
    by_day = {d["day"]: d for d in body["days"]}
    assert (by_day["2025-07-20"]["source"], by_day["2025-07-20"]["pmc"]) == ("NONE", None)
    assert (by_day["2025-08-20"]["source"], by_day["2025-08-20"]["price"]) == ("NONE", None)
    assert dec(by_day["2025-08-20"]["pmc"]) == Decimal(25)
    day = by_day["2025-10-15"]
    assert (day["source"], day["price"], day["price_day"]) == ("MANUAL", "26.00", "2025-09-01")
    assert body["stale"] == []  # a manual price is never stale


def test_markers_splits_and_the_average_cost_in_another_currency(
    client: TestClient, account
) -> None:
    usd = post(client, f"{V1}/accounts", {"name": "Broker USD", "currency": "USD"})
    etf = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(631)})
    tx(client, account, "DEPOSIT", "2025-01-02", total_amount="1000.00")
    buy = tx(client, account, "BUY", "2025-02-03", asset_id=etf["id"], quantity="10",
             unit_price="40.00", gross_amount="400.00", total_amount="400.00")  # fmt: skip
    split = tx(client, account, "STOCK_SPLIT", "2025-04-01", asset_id=etf["id"],
               split_ratio="2:1")  # fmt: skip
    tx(client, account, "SELL", "2025-05-02", asset_id=etf["id"], quantity="4",
       unit_price="21.00", gross_amount="84.00", total_amount="84.00")  # fmt: skip
    tx(client, account, "DIVIDEND", "2025-06-02", asset_id=etf["id"], gross_amount="5.00",
       total_amount="5.00")  # fmt: skip
    listing(client, fake_isin(631), weekdays(date(2025, 1, 1), date(2026, 1, 14), "20.00"))
    mine = f"/accounts/{account['id']}/assets/{etf['id']}/history"
    body = history(client, mine, range="MAX")
    assert body["first_day"] == "2025-02-03" and body["step"] == "DAY"
    kinds = [(m["day"], m["kind"]) for m in body["markers"]]
    assert kinds == [("2025-02-03", "BUY"), ("2025-04-01", "SPLIT"), ("2025-05-02", "SELL"),
                     ("2025-06-02", "INCOME")]  # fmt: skip
    assert body["markers"][0]["transaction_id"] == buy["id"]
    assert body["markers"][0]["account_id"] == account["id"]
    assert dec(body["markers"][0]["price"]) == Decimal(20)  # 40 before a 2:1 split, today's units
    assert body["markers"][1]["transaction_id"] == split["id"]
    assert (dec(body["markers"][1]["ratio"]["new"]), dec(body["markers"][1]["ratio"]["old"])) == (
        Decimal(2), Decimal(1),
    )  # fmt: skip
    assert body["pmc_unavailable"] == [] and dec(body["days"][-1]["pmc"]) == Decimal(20)
    assert body["adjusted_suspect"] is False

    tx(client, usd, "BUY", "2025-07-01", asset_id=etf["id"], quantity="1", unit_price="25.00",
       gross_amount="25.00", total_amount="25.00", affects_cash=False)  # fmt: skip
    both = history(client, f"/portfolio/assets/{etf['id']}/history", range="1Y")
    assert both["pmc_unavailable"] == ["USD"]
    assert all(d["pmc"] is None for d in both["days"])
    usd_buy = next(m for m in both["markers"] if m["account_id"] == usd["id"])
    assert usd_buy["price"] is None  # the account currency is not the quote currency


def test_the_first_purchase_has_its_marker_on_a_weekly_series(client: TestClient, account) -> None:
    """MAX starts on the first purchase, a Wednesday; the first sample day is the Sunday after,
    yet the purchase is the first marker and its row (D-203 (8))."""
    asset = post(client, f"{V1}/assets", MANUAL)
    buy = tx(client, account, "BUY", "2024-07-10", asset_id=asset["id"], quantity="4",
             unit_price="25.00", gross_amount="100.00", total_amount="100.00",
             affects_cash=False)  # fmt: skip
    price(client, asset, "2024-09-02", "26.00")
    body = history(client, f"/portfolio/assets/{asset['id']}/history", range="MAX")
    assert (body["step"], body["first_day"]) == ("WEEK", "2024-07-14")
    assert [(m["day"], m["kind"], m["price"]) for m in body["markers"]] == [
        ("2024-07-10", "BUY", "25.00"),
    ]
    assert body["markers"][0]["transaction_id"] == buy["id"]


def test_the_detected_note_is_forwarded(client: TestClient, account) -> None:
    """Q6: two trade prices more than 25 % from the provider close of their days."""
    etf = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(641)} | {"asset_type": "STOCK"})
    for day in ("2025-03-03", "2025-04-01"):
        tx(client, account, "BUY", day, asset_id=etf["id"], quantity="1", unit_price="13.00",
           gross_amount="13.00", total_amount="13.00", affects_cash=False)  # fmt: skip
    listing(client, fake_isin(641), weekdays(date(2024, 1, 1), date(2026, 1, 14), "10.00"))
    body = history(client, f"/portfolio/assets/{etf['id']}/history", range="6M")
    assert body["adjusted_suspect"] is True  # trades outside the range still count


def test_a_security_not_in_that_account_gives_empty_arrays(
    client: TestClient, account, world
) -> None:
    body = history(client, f"/accounts/{world['usd']['id']}/assets/{world['etf']['id']}/history")
    assert body["asset_id"] == world["etf"]["id"]
    for name in ("points", "segments", "days", "markers", "stale", "pmc_unavailable"):
        assert body[name] == [], name
    assert (body["first_day"], body["history_pending"], body["history_unverified"]) == (
        None, False, 0,
    )  # fmt: skip


def test_another_users_asset_is_not_found_in_my_account(client: TestClient, account) -> None:
    bob = investor(client, "bob")
    theirs = post(client, f"{V1}/assets", ETF, headers=CSRF | bob)
    for path in (f"/portfolio/assets/{theirs['id']}/history",
                 f"/accounts/{account['id']}/assets/{theirs['id']}/history"):  # fmt: skip
        response = client.get(f"{V1}{path}")
        assert response.status_code == 404 and response.json()["code"] == "NOT_FOUND", path


def test_only_my_manual_prices_count_on_a_shared_security(client: TestClient, account) -> None:
    """D-116: on a shared (owner-less) row both users use, each sees only their own price."""
    bob = investor(client, "bob")
    bobs_account = post(client, f"{V1}/accounts", {"name": "Bob", "currency": "EUR"},
                        headers=CSRF | bob)  # fmt: skip
    engine = client.app.state.engine
    with db_transaction(engine, write=True) as db:
        shared = models.Asset(name="Shared Fund", asset_type="ETF", quote_currency="EUR",
                              quote_unit="CURRENCY", owner_id=None)  # fmt: skip
        db.add(shared)
        db.flush()
        shared_id = shared.id
    body = {"asset_id": str(shared_id), "quantity": "1", "unit_price": "10.00",
            "gross_amount": "10.00", "total_amount": "10.00", "affects_cash": False}  # fmt: skip
    tx(client, account, "BUY", "2025-06-02", **body)
    tx(client, bobs_account, "BUY", "2025-06-02", headers=CSRF | bob, **body)
    me = get(client, f"{V1}/me")["id"]
    bob_id = get(client, f"{V1}/me", headers=bob)["id"]
    with db_transaction(engine, write=True) as db:
        prices.upsert_manual_price(db, UUID(me), shared_id, date(2025, 7, 1), Decimal("11.00"))
        prices.upsert_manual_price(db, UUID(bob_id), shared_id, date(2025, 8, 1), Decimal("99"))
    mine = history(client, f"/portfolio/assets/{shared_id}/history")
    assert [p["price"] for p in mine["points"]] == ["11.00"]
    value = history(client, "/portfolio/history", range="6M")
    assert dec(value["points"][-1]["securities"]) == Decimal(11)
    theirs = history(client, f"/portfolio/assets/{shared_id}/history", headers=bob)
    assert [p["price"] for p in theirs["points"]] == ["99"]


# --- the flags (D-205) ----------------------------------------------------------------------


def _flags(client: TestClient, path: str = "/portfolio/history", **params) -> tuple:
    body = history(client, path, **params)
    return body["history_pending"], body["history_unverified"]


def _set_enabled(client: TestClient, enabled: set[str]) -> None:
    with db_transaction(client.app.state.engine, write=True) as db:
        config = market_config.load(db)
        market_config.save(db, replace(config, enabled=frozenset(enabled)))


def _held(client, account, serial: int, *, day: str = "2025-06-02", currency="EUR") -> dict:
    asset = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(serial)})
    tx(client, account, "BUY", day, asset_id=asset["id"], quantity="1", unit_price="10.00",
       gross_amount="10.00", total_amount="10.00", affects_cash=False)  # fmt: skip
    return asset


CLOSES = weekdays(date(2025, 1, 1), date(2026, 1, 14), "10.00")


@pytest.fixture
def market_on(client: TestClient) -> None:
    """Market data on as the routes read it (`MarketData.on`). The tests run with
    `PT_MARKET_DATA=off`, so the loop has no job and nothing is ever called."""
    client.app.state.market_data.on = True


def test_a_marked_listing_of_an_enabled_engine_is_pending(
    client: TestClient, account, market_on
) -> None:
    asset = _held(client, account, 651)
    listing(client, fake_isin(651), CLOSES, marked=True)
    assert _flags(client) == (True, 0)
    assert _flags(client, f"/accounts/{account['id']}/history") == (True, 0)
    assert _flags(client, f"/portfolio/assets/{asset['id']}/history") == (True, 0)
    _set_enabled(client, {"frankfurter", "openfigi"})  # Yahoo off
    assert _flags(client) == (False, 1)
    assert _flags(client, f"/accounts/{account['id']}/assets/{asset['id']}/history") == (False, 1)


def test_an_engine_not_in_this_version_is_unverified(
    client: TestClient, account, market_on
) -> None:
    _held(client, account, 652)
    listing(client, fake_isin(652), CLOSES, engine="retired", marked=True)
    assert _flags(client) == (False, 1)


def test_with_market_data_off_a_mark_is_unverified(client: TestClient, account) -> None:
    assert client.app.state.market_data.on is False  # PT_MARKET_DATA=off
    asset = _held(client, account, 653)
    listing(client, fake_isin(653), CLOSES, marked=True)
    tx(client, account, "STOCK_SPLIT", "2026-01-13", asset_id=asset["id"], split_ratio="2:1")
    assert _flags(client) == (False, 1)  # no run will rescale: never "being updated"


def test_a_recent_split_of_a_listed_security_is_pending(
    client: TestClient, account, market_on
) -> None:
    """D-201 (7): within 7 days of a recorded split the provider may not have rescaled yet;
    never for a security priced by hand (nothing to rescale)."""
    listed = _held(client, account, 654)
    listing(client, fake_isin(654), CLOSES)
    by_hand = post(client, f"{V1}/assets", MANUAL)
    tx(client, account, "BUY", "2025-06-02", asset_id=by_hand["id"], quantity="1",
       unit_price="10.00", gross_amount="10.00", total_amount="10.00",
       affects_cash=False)  # fmt: skip
    split = tx(client, account, "STOCK_SPLIT", "2026-01-07", asset_id=by_hand["id"],
               split_ratio="2:1")  # fmt: skip
    assert _flags(client) == (False, 0)  # 8 days ago, and priced by hand
    client.delete(f"{V1}/transactions/{split['id']}", headers=CSRF)
    tx(client, account, "STOCK_SPLIT", "2026-01-12", asset_id=by_hand["id"], split_ratio="2:1")
    assert _flags(client) == (False, 0)  # priced by hand: no rescale lag
    old = tx(client, account, "STOCK_SPLIT", "2026-01-07", asset_id=listed["id"],
             split_ratio="2:1")  # fmt: skip
    assert _flags(client) == (False, 0)  # 8 days ago
    client.delete(f"{V1}/transactions/{old['id']}", headers=CSRF)
    tx(client, account, "STOCK_SPLIT", "2026-01-12", asset_id=listed["id"], split_ratio="2:1")
    assert _flags(client) == (True, 0)
    assert _flags(client, f"/portfolio/assets/{by_hand['id']}/history") == (False, 0)


def test_a_security_sold_long_ago_never_counts(client: TestClient, account, market_on) -> None:
    """Only securities held at some point of the range: a position at its start, or a
    transaction inside it (maintainer, 28 November 2026)."""
    old = _held(client, account, 655, day="2021-03-01")
    tx(client, account, "SELL", "2021-09-01", asset_id=old["id"], quantity="1",
       unit_price="12.00", gross_amount="12.00", total_amount="12.00",
       affects_cash=False)  # fmt: skip
    listing(client, fake_isin(655), CLOSES, marked=True)
    _set_enabled(client, {"frankfurter", "openfigi"})
    assert _flags(client, range="1Y") == (False, 0)
    assert _flags(client, range="5Y") == (False, 1)  # it was held in that range
    assert _flags(client, range="MAX") == (False, 1)
    assert _flags(client, f"/portfolio/assets/{old['id']}/history", range="1Y") == (False, 0)
    assert _flags(client, f"/portfolio/assets/{old['id']}/history", range="MAX") == (False, 1)
    still = _held(client, account, 656, day="2020-01-02")  # bought before, held through
    listing(client, fake_isin(656), CLOSES, marked=True)
    assert _flags(client, range="1M") == (False, 1)
    assert still["id"]


def test_flags_count_only_the_callers_securities(client: TestClient, account, market_on) -> None:
    bob = investor(client, "bob")
    bobs_account = post(client, f"{V1}/accounts", {"name": "Bob", "currency": "EUR"},
                        headers=CSRF | bob)  # fmt: skip
    theirs = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(657)}, headers=CSRF | bob)
    tx(client, bobs_account, "BUY", "2025-06-02", headers=CSRF | bob, asset_id=theirs["id"],
       quantity="1", unit_price="10.00", gross_amount="10.00", total_amount="10.00",
       affects_cash=False)  # fmt: skip
    listing(client, fake_isin(657), CLOSES, marked=True)
    _held(client, account, 658)
    listing(client, fake_isin(658), CLOSES)
    assert _flags(client) == (False, 0)
    body = history(client, "/portfolio/history", headers=bob)
    assert (body["history_pending"], body["history_unverified"]) == (True, 0)
    admin = bearer(login_token(client, "admin"))
    assert history(client, "/portfolio/history", headers=admin)["history_pending"] is False


# --- sampled reads against the whole series, through the service ---------------------------


def _spiky(first: date, last: date) -> dict[date, str]:
    """Weekday closes with every Monday far from its week (a Sunday that read Monday would
    show), and the end of some buckets without closes: Thursday and Friday of every fourth
    week, the last two weekdays of every third month."""
    closes = {}
    day = first
    while day <= last:
        month_end = (day + timedelta(days=3)).month != day.month
        gap = (day.isocalendar().week % 4 == 0 and day.weekday() in (3, 4)) or (
            day.month % 3 == 0 and month_end
        )
        if day.weekday() < 5 and not gap:
            closes[day] = "999.00" if day.weekday() == 0 else f"{40 + day.toordinal() % 17}.25"
        day += timedelta(days=1)
    return closes


def test_the_sampled_service_equals_the_engine_on_the_whole_series(
    client: TestClient, account
) -> None:
    """For the portfolio and for the price route, on every step (DAY, WEEK, MONTH): the
    service's sampled reads give exactly what the engine gives on every stored close and
    rate, Mondays after the sampled Sundays and gaps at the ends of buckets included."""
    usd = post(client, f"{V1}/accounts", {"name": "Broker USD", "currency": "USD"})
    old = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(671)})
    young = post(client, f"{V1}/assets", ETF | {"isin": fake_isin(672)})
    us = post(client, f"{V1}/assets", US_STOCK | {"isin": fake_isin(673)})
    by_hand = post(client, f"{V1}/assets", MANUAL)
    tx(client, account, "DEPOSIT", "2019-05-06", total_amount="5000.00")
    tx(client, account, "BUY", "2019-05-07", asset_id=old["id"], quantity="10",
       unit_price="41.00", gross_amount="410.00", total_amount="410.00")  # fmt: skip
    tx(client, account, "BUY", "2023-02-14", asset_id=young["id"], quantity="5",
       unit_price="45.00", gross_amount="225.00", total_amount="225.00")  # fmt: skip
    tx(client, account, "SELL", "2025-07-03", asset_id=young["id"], quantity="2",
       unit_price="50.00", gross_amount="100.00", total_amount="100.00")  # fmt: skip
    tx(client, account, "BUY", "2024-04-02", asset_id=by_hand["id"], quantity="3",
       unit_price="10.00", gross_amount="30.00", total_amount="30.00")  # fmt: skip
    tx(client, usd, "BUY", "2022-09-01", asset_id=us["id"], quantity="2", unit_price="80.00",
       gross_amount="160.00", total_amount="160.00", affects_cash=False)  # fmt: skip
    for serial, currency in ((671, "EUR"), (672, "EUR"), (673, "USD")):
        listing(client, fake_isin(serial), _spiky(date(2018, 1, 1), date(2026, 1, 14)),
                currency=currency)  # fmt: skip
    price(client, by_hand, "2024-06-03", "11.00")
    price(client, by_hand, "2025-11-30", "12.00")  # a Sunday
    price(client, old, "2025-12-01", "43.00")  # a Monday, a manual price winning its day
    with db_transaction(client.app.state.engine, write=True) as db:
        days = _spiky(date(2018, 6, 1), date(2026, 1, 14))
        fx.store_rates(db, [Rate(d, "USD", Decimal("1.0") + Decimal(len(v)) / 100)
                            for d, v in days.items()], "test")  # fmt: skip

    state = service.MarketState(False, frozenset(), frozenset())
    with db_transaction(client.app.state.engine, write=False) as db:
        user = db.get(models.User, UUID(get(client, f"{V1}/me")["id"]))
        rows = accounts.list_accounts(db, user.id)
        in_view = service._history_accounts(db, user.id, rows)
        ids = {UUID(a["id"]) for a in (old, young, us, by_hand)}
        engine_assets = {i: service.mapping.to_engine_asset(a)
                         for i, a in service.assets.assets_by_id(db, ids).items()}  # fmt: skip
        whole = {i: PriceHistory(s.closes, s.manual_days)
                 for i, s in prices.price_series(db, user.id, ids).items()}  # fmt: skip
        every_rate = FxRates(fx.rates_for(db, {"USD"}))
        steps = set()
        for name in ("1M", "1Y", "3Y", "5Y", "MAX"):
            report = service.portfolio_value_history(db, user, TODAY, name, state)
            full = portfolio_history(
                in_view, engine_assets, whole, every_rate, "EUR",
                start=service.range_start(name, TODAY), valuation_day=TODAY,
            )  # fmt: skip
            assert report.history == full, name
            steps.add(full.step)
        for asset in (old, young, by_hand, us):
            row = service.assets.assets_by_id(db, {UUID(asset["id"])})[UUID(asset["id"])]
            for name in ("1M", "6M", "1Y", "3Y", "5Y", "MAX"):
                report = service.asset_price_history_report(
                    db, user.id, rows, row, TODAY, name, state, "EUR"
                )
                full = service.asset_price_history(
                    engine_assets[row.id], in_view, whole[row.id], fx=every_rate,
                    value_currency="EUR", start=service.range_start(name, TODAY),
                    valuation_day=TODAY,
                )  # fmt: skip
                assert report.history == full, (asset["name"], name)
                steps.add(full.step)
            if asset is not us:
                continue
            usd_view = [a for a in rows if a.currency == "USD"]
            report = service.asset_price_history_report(
                db, user.id, usd_view, row, TODAY, "3Y", state, "USD"
            )
            full = service.asset_price_history(
                engine_assets[row.id], service._history_accounts(db, user.id, usd_view),
                whole[row.id], fx=every_rate, value_currency="USD",
                start=service.range_start("3Y", TODAY), valuation_day=TODAY,
            )  # fmt: skip
            assert report.history == full, (asset["name"], "USD")
    assert steps == {Step.DAY, Step.WEEK, Step.MONTH}
