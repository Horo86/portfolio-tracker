"""The stepping replayer behind `replay` (§4, §13). Invented data."""

from datetime import date, timedelta

import pytest
from factories import buy, deposit, etf, withdrawal
from hypothesis import given
from hypothesis import strategies as st
from test_engine_properties import SLOW, START, Generated, ledgers

from portfolio_tracker.engine.ledger import LedgerWarning, Replayer, WarningCode, replay

D1, D2, D3, D4 = date(2026, 1, 5), date(2026, 1, 6), date(2026, 1, 7), date(2026, 1, 8)


def test_a_snapshot_on_a_negative_day_leaves_no_second_warning() -> None:
    """Cash negative at the end of D1, more transactions on later days: the snapshot of D1
    gives the warning once, and the later steps never repeat it (whole ledgers compared)."""
    a = etf()
    txs = [
        deposit(D1, "100"),
        buy(a, D1, "1", "150"),  # cash -50 at the end of D1
        withdrawal(D2, "10"),  # still negative at the end of D2
        deposit(D3, "500"),
        withdrawal(D4, "1000"),  # negative again: no new warning (only the first date)
    ]
    stepper = Replayer(txs)
    for day in (D1, D1, D2, D3, D4, D4 + timedelta(days=3)):
        assert stepper.advance_to(day) == replay(txs, as_of=day)
    expected = (LedgerWarning(WarningCode.NEGATIVE_CASH, D1, None),)
    assert replay(txs).warnings == expected
    assert stepper.advance_to(None) == replay(txs)


def test_days_before_the_first_transaction_give_an_empty_ledger() -> None:
    txs = [deposit(D3, "10")]
    stepper = Replayer(txs)
    assert stepper.first_date == D3
    first = stepper.advance_to(D1)
    assert (dict(first.positions), first.cash, first.warnings, first.last_date) == (
        {},
        0,
        (),
        None,
    )
    assert first == replay(txs, as_of=D1)
    assert Replayer([]).first_date is None


def test_a_step_back_is_refused() -> None:
    stepper = Replayer([deposit(D1, "1")])
    stepper.advance_to(D2)
    with pytest.raises(ValueError):
        stepper.advance_to(D1)
    stepper.advance_to(None)
    with pytest.raises(ValueError):
        stepper.advance_to(D4)


def test_a_snapshot_is_not_changed_by_later_steps() -> None:
    a = etf()
    txs = [buy(a, D1, "1", "10"), buy(a, D2, "2", "20")]
    stepper = Replayer(txs)
    early = stepper.advance_to(D1)
    stepper.advance_to(D2)
    assert early.positions[a.id].quantity == 1


@SLOW
@given(ledgers(), st.lists(st.integers(0, 14), min_size=1, max_size=8))
def test_every_snapshot_equals_the_replay_as_of_that_day(
    generated: Generated, offsets: list[int]
) -> None:
    _, txs = generated
    stepper = Replayer(txs)
    for offset in sorted(offsets):
        day = START + timedelta(days=offset)
        assert stepper.advance_to(day) == replay(txs, as_of=day)  # warnings included
    assert stepper.advance_to(None) == replay(txs)
