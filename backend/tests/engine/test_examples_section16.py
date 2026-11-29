"""domain-rules.md §16: every worked example is an acceptance test (CLAUDE.md hard rule 4)."""

import dataclasses
from datetime import date, time
from uuid import uuid4

import pytest
from factories import (
    assets_by_id,
    bond,
    buy,
    coupon,
    d,
    deposit,
    dividend,
    etf,
    sell,
    split,
    stock_gbx,
)

from portfolio_tracker.engine.breakdown import CASH, breakdown, breakdown_input
from portfolio_tracker.engine.edits import delete, delete_all_for_asset, edit
from portfolio_tracker.engine.history import (
    DateRange,
    HistoryAccount,
    MarkerKind,
    account_history,
    asset_price_history,
    portfolio_history,
)
from portfolio_tracker.engine.ledger import NegativeQuantityError, cost_removed_for, replay
from portfolio_tracker.engine.metrics import summarize
from portfolio_tracker.engine.model import Asset, AssetType, QuoteUnit, Transaction
from portfolio_tracker.engine.portfolio import (
    AccountInput,
    AccountPositions,
    aggregate,
    aggregate_positions,
    portfolio_value_on,
)
from portfolio_tracker.engine.valuation import FxRates, PriceHistory, value_account

JAN, FEB, MAR, APR = date(2026, 1, 15), date(2026, 2, 16), date(2026, 3, 16), date(2026, 4, 15)


def test_e1_average_cost() -> None:
    a = etf()
    first_buy = buy(a, JAN, "10", "1000.00", fees="5.00")
    ledger = replay([first_buy])
    assert ledger.positions[a.id].cost_basis == d("1005.00")
    assert ledger.positions[a.id].pmc == d("100.50")

    the_sell = sell(a, FEB, "4", "480.00", fees="2.00")
    ledger = replay([first_buy, the_sell])
    pos = ledger.positions[a.id]
    assert pos.cost_removed == d("402.00")
    assert pos.realized_gross == d("76.00")
    assert (pos.quantity, pos.cost_basis, pos.pmc) == (d("6"), d("603.00"), d("100.50"))

    ledger = replay([first_buy, the_sell, buy(a, MAR, "4", "440.00", fees="1.00")])
    pos = ledger.positions[a.id]
    assert (pos.quantity, pos.cost_basis, pos.pmc) == (d("10"), d("1044.00"), d("104.40"))


def test_e2_splits() -> None:
    a = etf()
    txs = [buy(a, JAN, "10", "1000"), split(a, FEB, "2", "1")]
    pos = replay(txs).positions[a.id]
    assert (pos.quantity, pos.pmc, pos.cost_basis) == (d("20"), d("50"), d("1000"))

    ledger = replay([*txs, split(a, MAR, "1", "10")])
    pos = ledger.positions[a.id]
    assert (pos.quantity, pos.pmc, pos.cost_basis) == (d("2"), d("500"), d("1000"))
    assert pos.realized_gross == 0
    assert ledger.cash == d("-1000")  # only the BUY moved cash


def test_e3_gross_vs_net_realized_and_income() -> None:
    a = etf()
    pos = replay(
        [
            buy(a, JAN, "10", "1000.00"),
            sell(a, FEB, "4", "480.00", taxes="20.80"),
            dividend(a, MAR, "20.00", taxes="5.20"),
        ]
    ).positions[a.id]
    assert pos.cost_removed == d("400.00")
    assert (pos.realized_gross, pos.realized_taxes, pos.realized_net) == (
        d("80.00"),
        d("20.80"),
        d("59.20"),
    )
    assert (pos.realized_pct_gross, pos.realized_pct_net) == (d("0.20"), d("0.148"))
    assert (pos.income_gross, pos.income_taxes, pos.income_net) == (
        d("20.00"),
        d("5.20"),
        d("14.80"),
    )
    assert pos.taxes == d("26.00")


def _e4_bond_ledger() -> tuple[Asset, list[Transaction]]:
    b = bond()
    txs = [
        buy(b, JAN, "5000", "4875.00", fees="5.00", accrued="12.34", taxes="-2.44"),
        coupon(b, FEB, "50.00", taxes="6.25"),
    ]
    return b, txs


def test_e4_bond_bought_on_the_secondary_market() -> None:
    b, txs = _e4_bond_ledger()
    assert txs[0].total_amount == d("4889.90")

    ledger = replay(txs[:1])
    pos = ledger.positions[b.id]
    assert pos.cost_basis == d("4880.00")
    assert pos.pmc * 100 == d("97.60")  # bond PMC shown as % of nominal
    assert ledger.cash == d("-4889.90")

    ledger = replay(txs)
    pos = ledger.positions[b.id]
    assert ledger.cash == d("-4889.90") + d("43.75")
    assert (pos.income_gross, pos.income_taxes, pos.income_net) == (
        d("37.66"),
        d("3.81"),
        d("33.85"),
    )
    assert pos.cost_basis == d("4880.00")  # accrued interest and BUY taxes are not cost


def test_e9_bond_sold_on_the_secondary_market() -> None:
    b, txs = _e4_bond_ledger()
    the_sell = sell(b, MAR, "2000", "1980.00", fees="3.00", accrued="8.00", taxes="3.13")
    assert the_sell.total_amount == d("1981.87")

    ledger = replay([*txs, the_sell])
    pos = ledger.positions[b.id]
    assert pos.cost_removed == d("1952.00")
    assert pos.realized_gross == d("25.00")
    assert pos.realized_taxes == d("3.13")
    assert pos.realized_net == d("21.87")
    assert pos.realized_pct_gross == d("0.01280738")  # 1.28%
    assert pos.realized_pct_net == d("0.01120389")  # 1.12%
    assert (pos.quantity, pos.cost_basis, pos.pmc * 100) == (d("3000"), d("2928.00"), d("97.60"))
    assert (pos.income_gross, pos.income_taxes, pos.income_net) == (
        d("45.66"),
        d("3.81"),
        d("41.85"),
    )
    assert ledger.cash == d("-2864.28")


def test_account_summary_adds_up_positions() -> None:
    b, txs = _e4_bond_ledger()
    a = etf()
    ledger = replay(
        [
            *txs,
            sell(b, MAR, "2000", "1980.00", fees="3.00", accrued="8.00", taxes="3.13"),
            buy(a, JAN, "10", "1000.00"),
            sell(a, FEB, "4", "480.00", taxes="20.80"),
            dividend(a, MAR, "20.00", taxes="5.20"),
        ]
    )
    totals = summarize(ledger)
    assert totals.cost_removed == d("2352.00")
    assert totals.realized_gross == d("105.00")
    assert totals.realized_taxes == d("23.93")
    assert totals.realized_net == d("81.07")
    assert totals.realized_pct_gross == d("0.04464286")
    assert totals.income_gross == d("65.66")
    assert totals.income_taxes == d("9.01")
    assert totals.income_net == d("56.65")
    assert totals.invested_capital == d("2928.00") + d("600.00")


def test_e5_existing_holding() -> None:
    a = etf()
    existing = buy(a, JAN, "50", "400.00", affects_cash=False)
    ledger = replay([existing])
    pos = ledger.positions[a.id]
    assert (ledger.cash, pos.cost_basis, pos.pmc) == (0, d("400.00"), d("8.00"))

    ledger = replay([existing, buy(a, FEB, "10", "90.00")])
    pos = ledger.positions[a.id]
    assert ledger.cash == d("-90.00")
    assert (pos.quantity, pos.cost_basis, pos.pmc) == (d("60"), d("490.00"), d("8.16666667"))


def test_e6_editing() -> None:
    a = etf()
    assets = assets_by_id(a)
    the_buy = buy(a, JAN, "10", "1000")
    the_sell = sell(a, FEB, "10", "1100")
    ledger = [the_buy, the_sell]

    outcome = delete(ledger, assets, [the_buy.id])  # the Feb SELL would need 10 units
    assert not outcome.accepted
    assert outcome.conflict is not None and outcome.conflict.transaction_id == the_sell.id

    twelve = dataclasses.replace(
        the_buy, quantity=d("12"), gross_amount=d("1200"), total_amount=d("1200")
    )
    outcome = edit(ledger, assets, twelve)
    assert outcome.accepted
    assert outcome.ledger is not None and outcome.ledger.positions[a.id].quantity == d("2")

    eight = dataclasses.replace(
        the_buy, quantity=d("8"), gross_amount=d("800"), total_amount=d("800")
    )
    assert not edit(ledger, assets, eight).accepted

    moved_after_the_sell = dataclasses.replace(the_buy, trade_date=MAR)
    assert not edit(ledger, assets, moved_after_the_sell).accepted

    assert delete(ledger, assets, [the_sell.id]).accepted

    outcome = delete_all_for_asset(ledger, assets, a.id)
    assert outcome.accepted
    assert outcome.transactions == ()


def test_e7_same_day_ordering() -> None:
    a = etf()
    # Untimed BUY and SELL: the SELL is passed first and has the lower insertion sequence, so
    # only the type priority (BUY before SELL) makes the ledger valid.
    untimed_sell = sell(a, JAN, "10", "1000")
    untimed_buy = buy(a, JAN, "10", "1000")
    assert untimed_sell.sequence < untimed_buy.sequence
    assert replay([untimed_sell, untimed_buy]).positions[a.id].quantity == 0

    untimed_sell = sell(a, JAN, "10", "1000")  # lower insertion sequence than the BUY
    timed_buy = buy(a, JAN, "10", "1000", at=time(10, 0))
    with pytest.raises(NegativeQuantityError) as exc:
        replay([timed_buy, untimed_sell])
    assert exc.value.transaction_id == untimed_sell.id
    assert exc.value.quantity == d("-10")

    # The same SELL at 11:00: only the time puts it after the BUY.
    later_sell = dataclasses.replace(untimed_sell, trade_time=time(11, 0))
    assert later_sell.sequence < timed_buy.sequence
    assert replay([later_sell, timed_buy]).positions[a.id].quantity == 0


def test_e8_rounding_without_drift() -> None:
    a = etf()
    first = buy(a, JAN, "3", "100.00")
    pos = replay([first]).positions[a.id]
    assert pos.pmc == d("33.33333333")

    one = sell(a, FEB, "1", "40.00")
    pos = replay([first, one]).positions[a.id]
    assert pos.cost_removed == d("33.33333333")
    assert pos.realized_gross == d("6.66666667")
    assert (pos.quantity, pos.cost_basis, pos.pmc) == (d("2"), d("66.66666667"), d("33.33333334"))

    pos = replay([first, one, sell(a, MAR, "2", "80.00")]).positions[a.id]
    assert pos.realized_gross == d("20.00000000")
    assert pos.cost_removed == d("100.00000000")
    assert (pos.quantity, pos.cost_basis, pos.pmc) == (0, 0, None)


def test_e10_moving_a_holding_between_accounts() -> None:
    a = etf()
    the_buy = buy(a, JAN, "10", "1000.00", fees="5.00")
    held = replay([the_buy]).positions[a.id]
    # The app computes the transfer amount (§3.1), never quantity x displayed PMC.
    moved_cost = cost_removed_for(held.cost_basis, held.quantity, d("4"))
    assert moved_cost == d("402.00")

    ledger_a = replay([the_buy, sell(a, FEB, "4", str(moved_cost), affects_cash=False)])
    pos = ledger_a.positions[a.id]
    assert pos.cost_removed == d("402.00")
    assert pos.realized_gross == 0
    assert pos.realized_pct_gross == 0  # 0.00% on base 402.00
    assert (pos.quantity, pos.cost_basis, pos.pmc) == (d("6"), d("603.00"), d("100.50"))
    assert ledger_a.cash == d("-1005.00")

    ledger_b = replay([buy(a, FEB, "4", str(moved_cost), affects_cash=False)])
    assert ledger_b.positions[a.id].pmc == d("100.50")
    assert ledger_b.cash == 0


def test_e3_full_table_with_unrealized_and_total_gain() -> None:
    a = etf()
    ledger = replay(
        [
            buy(a, JAN, "10", "1000.00"),
            sell(a, FEB, "4", "480.00", taxes="20.80"),
            dividend(a, MAR, "20.00", taxes="5.20"),
        ]
    )
    prices = {a.id: PriceHistory({MAR: d("110.00")})}
    result = value_account(ledger, assets_by_id(a), prices, FxRates({}), "EUR", APR)
    pv = result.positions[a.id]
    assert (pv.value, pv.unrealized, pv.unrealized_pct) == (d("660.00"), d("60.00"), d("0.1"))
    assert (result.unrealized, result.unrealized_pct) == (d("60.00"), d("0.1"))
    assert result.totals.realized_gross == d("80.00")
    assert result.totals.income_gross == d("20.00")
    assert result.gain_gross == d("160.00")
    assert result.totals.taxes == d("26.00")
    assert result.gain_net == d("134.00")


def test_e4_bond_valuation() -> None:
    b, txs = _e4_bond_ledger()
    prices = {b.id: PriceHistory({MAR: d("98.20")})}
    result = value_account(replay(txs), assets_by_id(b), prices, FxRates({}), "EUR", MAR)
    pv = result.positions[b.id]
    assert (pv.value, pv.unrealized) == (d("4910.00"), d("30.00"))
    assert pv.unrealized_pct == d("0.00614754")  # +0.61%


def test_e11_quote_in_pence() -> None:
    g = stock_gbx()
    ledger = replay([buy(g, JAN, "100", "1500.00", fees="5.00")])
    assert ledger.positions[g.id].cost_basis == d("1505.00")

    prices = {g.id: PriceHistory({FEB: d("1250")})}
    fx = FxRates({"GBP": {FEB: d("0.80")}})
    result = value_account(ledger, assets_by_id(g), prices, fx, "EUR", FEB)
    pv = result.positions[g.id]
    assert pv.value == d("1562.50")
    assert pv.unrealized == d("57.50")
    assert pv.unrealized_pct == d("0.03820598")  # +3.82%


def test_e12_reporting_currency_with_a_usd_account() -> None:
    today, past = date(2026, 6, 30), date(2026, 3, 31)
    fx = FxRates({"USD": {past: d("1.20"), today: d("1.25")}})

    # USD account: cost basis 1000.00, securities 1200.00, cash 100.00, realized +50.00
    u = etf("USD")
    usd_txs = [
        deposit(JAN, "1050.00"),
        buy(u, JAN, "20", "1000.00"),
        buy(u, JAN, "10", "500.00"),
        sell(u, FEB, "10", "550.00"),
    ]
    usd_ledger = replay(usd_txs)
    usd_prices = {u.id: PriceHistory({past: d("52.00"), today: d("60.00")})}
    usd_now = value_account(usd_ledger, assets_by_id(u), usd_prices, fx, "USD", today)
    assert (usd_now.totals.invested_capital, usd_now.securities_value) == (d("1000"), d("1200"))
    assert (usd_now.cash, usd_now.totals.realized_gross) == (d("100.00"), d("50.00"))

    e = etf()
    eur_ledger = replay([deposit(JAN, "2000.00")])
    eur_now = value_account(eur_ledger, assets_by_id(e), {}, fx, "EUR", today)

    result = aggregate(
        [AccountInput("USD", usd_now), AccountInput("EUR", eur_now)], fx, "EUR", today
    )
    assert not result.partial
    assert result.invested_capital == d("800.00")
    assert result.securities_value == d("960.00")
    assert result.cash == d("80.00") + d("2000.00")
    assert result.unrealized == d("160.00")
    assert result.realized_gross == d("40.00")  # today's rate, no historical attribution
    assert result.cost_removed == d("400.00")  # 500.00 USD
    assert (result.realized_pct_gross, result.unrealized_pct) == (d("0.1"), d("0.2"))
    assert result.total_value == d("3040.00")

    # History: USD account worth 1140.00 USD on a past day at 1.20 -> 950.00 EUR
    usd_past_ledger = replay(usd_txs, as_of=past)
    usd_past = value_account(usd_past_ledger, assets_by_id(u), usd_prices, fx, "USD", past)
    assert usd_past.total_value == d("1140.00")
    eur_past_ledger = replay([deposit(JAN, "1900.00")], as_of=past)
    eur_past = value_account(eur_past_ledger, {}, {}, fx, "EUR", past)
    value, partial = portfolio_value_on(
        [AccountInput("USD", usd_past), AccountInput("EUR", eur_past)], fx, "EUR", past
    )
    assert (value, partial) == (d("2850.00"), False)


def test_e13_allocation_income_by_month_and_accounts_with_nothing_in_them() -> None:
    day = date(2026, 10, 20)
    fx = FxRates({"USD": {date(2026, 10, 19): d("1.25")}})  # no CHF or GBP rate
    x, y, z = etf(), Asset(uuid4(), AssetType.STOCK, "EUR", QuoteUnit.CURRENCY), bond("USD")

    def ledger_of(acc):
        return replay(list(acc[1].transactions)).positions

    def account(currency, transactions, assets=(), prices=None):
        ledger = replay(transactions)
        histories = {a.id: PriceHistory({day: d(p)}) for a, p in (prices or {}).items()}
        valuation = value_account(ledger, assets_by_id(*assets), histories, fx, currency, day)
        return AccountInput(currency, valuation, bool(transactions)), breakdown_input(
            currency, valuation, assets_by_id(*assets), transactions
        )

    # A: X valued 600.00, Y valued at cost 300.00 (no price), cash 100.00, a dividend of Y.
    a = account("EUR", [deposit(JAN, "885.20"), buy(x, JAN, "5", "500.00"),
                        buy(y, JAN, "3", "300.00"),
                        dividend(y, date(2026, 3, 10), "20.00", taxes="5.20")],
                [x, y], {x: "120"})  # fmt: skip
    # B: Z valued 500.00 USD, cash -50.00 USD, a coupon of Z.
    b = account("USD", [deposit(JAN, "418.13"), buy(z, JAN, "500", "490.00"),
                        coupon(z, date(2026, 6, 1), "25.00", taxes="3.13")],
                [z], {z: "100"})  # fmt: skip
    c = account("CHF", [])  # no transactions
    d_ = account("GBP", [deposit(JAN, "10.00")])  # cash only, no rate
    assert a[0].valuation.cash == d("100.00") and b[0].valuation.cash == d("-50.00")

    result = breakdown([a[1], b[1], c[1], d_[1]], fx, "EUR", day)
    assert [(s.key, s.value, s.share) for s in result.by_type] == [
        ("ETF", d("600.00"), d("0.42857143")),
        ("BOND", d("400.00"), d("0.28571429")),
        ("STOCK", d("300.00"), d("0.21428571")),
        (CASH, d("100.00"), d("0.07142857")),
    ]
    assert [(s.key, s.value, s.share) for s in result.by_currency] == [
        ("EUR", d("1000.00"), d("0.71428571")),
        ("USD", d("400.00"), d("0.28571429")),
    ]
    assert [(s.key, s.value) for s in result.by_asset] == [
        (x.id, d("600.00")), (z.id, d("400.00")), (y.id, d("300.00"))]  # fmt: skip
    assert result.negative_cash == d("-40.00")
    months = {(m.year, m.month): m.amounts for m in result.income_by_month}
    assert (months[2026, 3].gross, months[2026, 3].taxes, months[2026, 3].net) == (
        d("20.00"), d("5.20"), d("14.80"))  # fmt: skip
    assert (months[2026, 6].gross, months[2026, 6].taxes, months[2026, 6].net) == (
        d("20.00"), d("2.504"), d("17.496"))  # fmt: skip
    assert sum(1 for m in result.income_by_month if m.amounts.gross == 0) == 10
    (year,) = result.income_by_year
    assert (year.year, year.amounts.gross, year.amounts.taxes, year.amounts.net) == (
        2026, d("40.00"), d("7.704"), d("32.296"))  # fmt: skip
    assert result.partial and result.unavailable_currencies == ("GBP",)

    holdings = aggregate_positions(
        [AccountPositions(uuid4(), acc[0].currency, ledger_of(acc), acc[0].valuation.positions)
         for acc in (a, b, c, d_)],
        fx, "EUR", day,
    )  # fmt: skip
    assert not holdings.partial and holdings.unavailable_currencies == ()  # C and D do not count
    assert set(holdings.positions) == {x.id, y.id, z.id}

    portfolio = aggregate([a[0], b[0], c[0], d_[0]], fx, "EUR", day)
    assert portfolio.partial and portfolio.unavailable_currencies == ("GBP",)
    without_d = aggregate([a[0], b[0], c[0]], fx, "EUR", day)
    assert not without_d.partial and without_d.unavailable_currencies == ()


def test_e14_manual_price_before_a_split() -> None:
    a = etf()
    bought, priced, first, second, repriced = (
        date(2026, 3, 2), date(2026, 3, 31), date(2026, 4, 15), date(2026, 5, 20),
        date(2026, 5, 25),
    )  # fmt: skip
    txs = [buy(a, bought, "10", "1000.00"), split(a, first, "2", "1"), split(a, second, "3", "1")]
    manual = PriceHistory({priced: d("120.00")}, {priced})

    def on(day: date, prices: PriceHistory = manual):
        ledger = replay(txs, as_of=day)
        result = value_account(ledger, assets_by_id(a), {a.id: prices}, FxRates({}), "EUR", day)
        return ledger.positions[a.id], result.positions[a.id]

    pos, pv = on(date(2026, 4, 30))
    assert (pos.quantity, pv.price, pv.value) == (d("20"), d("60.00"), d("1200.00"))
    assert (pv.unrealized, pv.unrealized_pct, pv.price_date) == (d("200.00"), d("0.2"), priced)
    pos, pv = on(date(2026, 5, 31))
    assert (pos.quantity, pv.price, pv.value) == (d("60"), d("20.00"), d("1200.00"))
    newer = PriceHistory({priced: d("120.00"), repriced: d("21.00")}, {priced, repriced})
    _, pv = on(date(2026, 5, 31), newer)
    assert (pv.price, pv.value, pv.price_date) == (d("21.00"), d("1260.00"), repriced)
    on_split_day = PriceHistory({first: d("50.00")}, {first})
    _, pv = on(date(2026, 4, 30), on_split_day)
    assert (pv.price, pv.value) == (d("50.00"), d("1000.00"))
    _, pv = on(date(2026, 5, 31), on_split_day)
    assert (pv.price, pv.value) == (d("16.66666667"), d("1000.00000020"))


def test_e14_through_the_history_engine() -> None:
    """E14 on the value series and the price chart: the same price the totals use."""
    a = etf()
    txs = (
        buy(a, date(2026, 3, 2), "10", "1000.00"),
        split(a, date(2026, 4, 15), "2", "1"),
        split(a, date(2026, 5, 20), "3", "1"),
    )
    account = HistoryAccount(uuid4(), "EUR", txs)
    manual = PriceHistory({date(2026, 3, 31): d("120.00")}, {date(2026, 3, 31)})
    end = date(2026, 5, 31)
    history = account_history(
        account, assets_by_id(a), {a.id: manual}, FxRates({}), start=None, valuation_day=end
    )
    value = {p.day: p.securities for p in history.points}
    assert value[date(2026, 4, 14)] == d("1200.00")  # 10 x 120.00, before the first split
    assert value[date(2026, 4, 30)] == d("1200.00")  # 20 x 60.00
    assert value[end] == d("1200.00")  # 60 x 20.00
    assert history.estimated == (a.id,) and history.stale == ()
    chart = asset_price_history(a, [account], manual, start=None, valuation_day=end)
    assert [(p.day, p.price) for p in chart.points] == [(date(2026, 3, 31), d("20.00"))]
    assert {p.price for p in chart.days if p.price is not None} == {d("20.00")}
    assert {p.pmc for p in chart.days} == {d("16.66666667")}  # 1000 / 60 in today's units


def test_e15_a_split_on_the_value_series_and_the_price_chart() -> None:
    a = etf()
    bought, split_day, end = date(2026, 3, 2), date(2026, 6, 1), date(2026, 6, 30)
    txs = (buy(a, bought, "10", "1000.00", unit_price=d("100.00")), split(a, split_day, "2", "1"))
    closes = PriceHistory(
        {bought: d("50.00"), date(2026, 5, 29): d("52.00"), split_day: d("52.50"), end: d("55.00")}
    )
    account = HistoryAccount(uuid4(), "EUR", txs)
    history = account_history(
        account, assets_by_id(a), {a.id: closes}, FxRates({}), start=None, valuation_day=end
    )
    value = {p.day: p.securities for p in history.points}
    assert value[bought] == d("1000.00")  # 10 x 2 x 50.00, not 500.00
    assert value[date(2026, 5, 29)] == d("1040.00")
    assert value[split_day] == d("1050.00")
    assert value[end] == d("1100.00")
    assert {p.invested_capital for p in history.points} == {d("1000.00")}
    chart = asset_price_history(a, [account], closes, start=None, valuation_day=end)
    assert [p.price for p in chart.points] == [d("50.00"), d("52.00"), d("52.50"), d("55.00")]
    assert {p.pmc for p in chart.days} == {d("50")}  # 1000.00 / (10 x 2), then 1000.00 / 20
    assert [(m.kind, m.price) for m in chart.markers] == [
        (MarkerKind.BUY, d("50.00")),
        (MarkerKind.SPLIT, None),
    ]
    assert not chart.adjusted_suspect
    # The value of the position on the price chart (D-209): the same figures, in today's units.
    held = {p.day: (p.quantity, p.value) for p in chart.days}
    assert held[bought] == (d("20"), d("1000.00"))
    assert held[date(2026, 5, 29)] == (d("20"), d("1040.00"))
    assert held[split_day] == (d("20"), d("1050.00"))
    assert held[end] == (d("20"), d("1100.00"))

    # A reverse split 2:3: the quantity in today's units is rounded once (§0).
    b = etf()
    reverse = (buy(b, bought, "10", "300.00"), split(b, split_day, "2", "3"))
    closes_b = PriceHistory({bought: d("45.00")})
    account_b = HistoryAccount(uuid4(), "EUR", reverse)
    history_b = account_history(
        account_b, assets_by_id(b), {b.id: closes_b}, FxRates({}), start=None, valuation_day=end
    )
    assert history_b.points[0].securities == d("300.00000015")  # 6.66666667 x 45.00
    assert history_b.points[-1].securities == d("300.00000015")
    chart_b = asset_price_history(b, [account_b], closes_b, start=None, valuation_day=end)
    assert chart_b.days[0].pmc == d("44.99999998")  # 300.00 / 6.66666667


def test_e16_fx_day_by_day() -> None:
    x = etf("USD")
    jan = [date(2026, 1, day) for day in range(1, 32)]
    txs = (deposit(jan[4], "1100.00"), buy(x, jan[4], "10", "1000.00"))
    account = HistoryAccount(uuid4(), "USD", txs)
    closes = PriceHistory(
        {
            jan[4]: d("100.00"),
            jan[6]: d("101.00"),
            jan[7]: d("102.00"),
            jan[13]: d("104.00"),
            jan[14]: d("104.00"),
        }
    )
    fx = FxRates({"USD": {jan[6]: d("1.25"), jan[7]: d("1.20"), jan[14]: d("1.30")}})
    history = portfolio_history(
        [account],
        assets_by_id(x),
        {x.id: closes},
        fx,
        "EUR",
        start=date(2026, 1, 1),
        valuation_day=jan[14],
    )
    assert history.start_currency == "USD" and history.points[0].day == jan[6]
    points = {p.day: (p.securities, p.cash, p.invested_capital) for p in history.points}
    assert points[jan[6]] == (d("808.00"), d("80.00"), d("800.00"))
    assert points[jan[7]] == (d("850.00"), d("83.33333333"), d("833.33333333"))
    assert points[jan[13]] == (d("866.66666667"), d("83.33333333"), d("833.33333333"))
    assert points[jan[14]] == (d("800.00"), d("76.92307692"), d("769.23076923"))
    assert history.stale == (DateRange(jan[13], jan[13]),)  # the rate of 8 Jan, 6 days old
    assert not history.partial
    own = account_history(
        account, assets_by_id(x), {x.id: closes}, FxRates({}), start=None, valuation_day=jan[14]
    )
    assert own.points[0].day == jan[4] and own.start_currency is None  # USD in USD: no rate
    assert own.points[0].securities == d("1000.00")

    # The price chart's value of the position (D-209): over all accounts in EUR, from the
    # range's first day; nothing held before 5 Jan, no USD rate before 7 Jan (partial).
    chart = asset_price_history(
        x,
        [account],
        closes,
        fx=fx,
        value_currency="EUR",
        start=date(2026, 1, 1),
        valuation_day=jan[14],
    )
    value = {p.day: (p.value, p.value_partial) for p in chart.days}
    assert [value[day] for day in jan[0:4]] == [(None, False)] * 4
    assert value[jan[4]] == value[jan[5]] == (None, True)
    assert value[jan[6]] == (d("808.00"), False)
    assert value[jan[7]] == value[jan[8]] == (d("850.00"), False)
    assert value[jan[13]] == (d("866.66666667"), False)
    assert value[jan[14]] == (d("800.00"), False)
    in_usd = asset_price_history(x, [account], closes, start=None, valuation_day=jan[14])
    assert in_usd.value_currency == "USD" and in_usd.days[0].value == d("1000.00")
