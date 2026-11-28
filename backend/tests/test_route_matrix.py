"""Authentication and owner-isolation matrix over every API route (M2 "Done when").

Every route of the app must be listed in ROUTES, or `test_every_route_is_in_the_matrix`
fails: a new endpoint cannot ship without saying who may call it. For each route:
- without a session → 401 NOT_AUTHENTICATED (except the public ones);
- OWNED: another investor and the Administrator, using the owner's ids → 404, and nothing
  changes (D-33: no API path for the Administrator to other users' data);
- ADMIN: an investor → 404 (never 403, UI README);
- SELF: acts only on the caller; its GET responses never contain another user's ids.
Invented data only.
"""

import base64
from collections.abc import Callable
from enum import Enum
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from helpers import (
    PASSWORD,
    bearer,
    create_admin,
    details,
    enable_two_factor,
    fake_isin,
    investor,
    login_token,
)
from sqlalchemy import text
from sqlalchemy.orm import Session

import portfolio_tracker
from portfolio_tracker.config import Settings
from portfolio_tracker.main import create_app


class Access(Enum):
    PUBLIC = "public"  # no session needed
    SELF = "self"  # needs a session; acts on the caller only, takes no other user's ids
    OWNED = "owned"  # takes ids of owned data (path or body): only the owner may use them
    ADMIN = "admin"  # Administrator only


Ids = dict[str, str]
Body = Callable[[Ids], dict | None] | None

TX_FIELDS = {"type": "BUY", "trade_date": "2025-01-10", "quantity": "1", "unit_price": "10.00",
             "gross_amount": "10.00", "total_amount": "10.00"}  # fmt: skip


def _tx(ids: Ids) -> dict:
    return TX_FIELDS | {"account_id": ids["account_id"], "asset_id": ids["asset_id"]}


IMPORT_CSV = base64.b64encode(
    b"account,trade_date,type,total_amount\nMain,2025-01-02,DEPOSIT,5.00\n"
).decode()


def _import(ids: Ids) -> dict:
    """An app CSV mapped onto the owner's account: only the owner may use that account."""
    return {"content_base64": IMPORT_CSV, "accounts": {"Main": ids["account_id"]}}


def _confirm(ids: Ids) -> dict:
    return _import(ids) | {"fingerprint": "0" * 64, "selected": ["line:2"]}


# The security settings' defaults (D-177): a save that changes nothing a test relies on.
SECURITY_DEFAULTS = {"session_idle_days": 7, "session_absolute_days": 30,
                     "login_account_failures": 5, "login_address_failures": 30,
                     "block_first_minutes": 1, "block_max_minutes": 15,
                     "require_2fa_all_users": False}  # fmt: skip

A = Access
V1 = "/api/v1"
ROUTES: dict[tuple[str, str], tuple[Access, Body]] = {
    ("GET", "/api/health"): (A.PUBLIC, None),
    ("GET", f"{V1}/setup/status"): (A.PUBLIC, None),
    ("POST", f"{V1}/setup/admin"): (
        A.PUBLIC,
        lambda _: {"username": "x" * 3, "password": PASSWORD},
    ),
    ("POST", f"{V1}/setup/restore"): (A.PUBLIC, None),
    ("POST", f"{V1}/auth/login"): (A.PUBLIC, lambda _: {"username": "nobody", "password": "x"}),
    ("POST", f"{V1}/auth/login/two-factor"): (A.PUBLIC, lambda _: {"code": "000000"}),
    ("POST", f"{V1}/auth/logout"): (A.SELF, None),
    ("POST", f"{V1}/auth/logout-others"): (A.SELF, None),
    ("GET", f"{V1}/me"): (A.SELF, None),
    ("PATCH", f"{V1}/me"): (A.SELF, lambda _: {"theme": "ambra"}),
    ("POST", f"{V1}/me/password"): (
        A.SELF,
        lambda _: {"current_password": "x" * 12, "new_password": "y" * 12},
    ),
    ("GET", f"{V1}/me/sessions"): (A.SELF, None),
    ("POST", f"{V1}/me/two-factor/setup"): (A.SELF, lambda _: {"password": "x" * 12}),
    ("POST", f"{V1}/me/two-factor/confirm"): (A.SELF, lambda _: {"code": "000000"}),
    ("POST", f"{V1}/me/two-factor/disable"): (
        A.SELF,
        lambda _: {"password": "x" * 12, "code": "000000"},
    ),
    ("POST", f"{V1}/me/two-factor/recovery-codes"): (
        A.SELF,
        lambda _: {"password": "x" * 12, "code": "000000"},
    ),
    ("POST", f"{V1}/me/two-factor/notice/dismiss"): (A.SELF, None),
    ("GET", f"{V1}/admin/system"): (A.ADMIN, None),
    ("GET", f"{V1}/admin/users"): (A.ADMIN, None),
    ("POST", f"{V1}/admin/users"): (A.ADMIN, lambda _: {"username": "carol", **details("carol")}),
    ("POST", f"{V1}/admin/users/{{user_id}}/reset-password"): (
        A.ADMIN,
        lambda _: {"password": PASSWORD},
    ),
    ("POST", f"{V1}/admin/users/{{user_id}}/disable"): (A.ADMIN, None),
    ("POST", f"{V1}/admin/users/{{user_id}}/enable"): (A.ADMIN, None),
    ("POST", f"{V1}/admin/users/{{user_id}}/disable-2fa"): (
        A.ADMIN,
        lambda _: {"password": PASSWORD},
    ),
    ("GET", f"{V1}/admin/security-settings"): (A.ADMIN, None),
    ("PUT", f"{V1}/admin/security-settings"): (
        A.ADMIN,
        lambda _: {**SECURITY_DEFAULTS, "password": PASSWORD},
    ),
    ("POST", f"{V1}/admin/market-data/run"): (A.ADMIN, None),
    ("GET", f"{V1}/admin/market-data/status"): (A.ADMIN, None),
    ("GET", f"{V1}/admin/market-data/engines"): (A.ADMIN, None),
    ("PATCH", f"{V1}/admin/market-data/engines/{{name}}"): (
        A.ADMIN,
        lambda _: {"enabled": False},
    ),
    ("GET", f"{V1}/admin/market-data/routes"): (A.ADMIN, None),
    ("PUT", f"{V1}/admin/market-data/routes/{{role}}"): (A.ADMIN, lambda _: {"engines": ["yahoo"]}),
    ("PUT", f"{V1}/admin/market-data/exchanges"): (A.ADMIN, lambda _: {"exchanges": ["MIL"]}),
    ("GET", f"{V1}/accounts"): (A.SELF, None),
    ("POST", f"{V1}/accounts"): (A.SELF, lambda _: {"name": "New", "currency": "EUR"}),
    ("GET", f"{V1}/accounts/{{account_id}}"): (A.OWNED, None),
    ("PATCH", f"{V1}/accounts/{{account_id}}"): (A.OWNED, lambda _: {"name": "Taken"}),
    ("DELETE", f"{V1}/accounts/{{account_id}}"): (A.OWNED, lambda _: {"confirm_name": "Main"}),
    ("GET", f"{V1}/assets"): (A.SELF, None),
    ("POST", f"{V1}/assets"): (
        A.SELF,
        lambda _: {
            "name": "N",
            "asset_type": "ETF",
            "quote_currency": "EUR",
            "quote_unit": "CURRENCY",
        },
    ),
    ("POST", f"{V1}/assets/search"): (A.SELF, lambda _: {"q": "Example"}),
    ("POST", f"{V1}/assets/price-check"): (
        A.SELF,
        lambda _: {
            "isin": fake_isin(43),
            "quote_currency": "EUR",
            "quote_unit": "CURRENCY",
            "asset_type": "ETF",
        },
    ),
    ("GET", f"{V1}/assets/{{asset_id}}"): (A.OWNED, None),
    ("PATCH", f"{V1}/assets/{{asset_id}}"): (A.OWNED, lambda _: {"name": "Taken"}),
    ("DELETE", f"{V1}/assets/{{asset_id}}"): (A.OWNED, None),
    ("GET", f"{V1}/assets/{{asset_id}}/prices"): (A.OWNED, None),
    ("PUT", f"{V1}/assets/{{asset_id}}/prices"): (
        A.OWNED,
        lambda _: {"day": "2025-02-01", "close": "1.00"},
    ),
    ("DELETE", f"{V1}/assets/{{asset_id}}/prices/{{price_id}}"): (A.OWNED, None),
    ("GET", f"{V1}/transactions"): (A.SELF, None),
    ("POST", f"{V1}/transactions"): (A.OWNED, _tx),  # the owner's account and asset in the body
    ("POST", f"{V1}/transactions/preview"): (A.OWNED, lambda ids: {"transaction": _tx(ids)}),
    ("POST", f"{V1}/transactions/batch"): (A.OWNED, lambda ids: {"transactions": [_tx(ids)]}),
    ("POST", f"{V1}/transactions/batch/preview"): (
        A.OWNED,
        lambda ids: {"transactions": [_tx(ids)]},
    ),
    ("GET", f"{V1}/transactions/{{tx_id}}"): (A.OWNED, None),
    ("PUT", f"{V1}/transactions/{{tx_id}}"): (A.OWNED, _tx),
    ("DELETE", f"{V1}/transactions/{{tx_id}}"): (A.OWNED, None),
    ("POST", f"{V1}/transactions/bulk-edit"): (
        A.OWNED,
        lambda ids: {
            "edits": [
                {
                    "id": ids["tx_id"],
                    "quantity": "2",
                    "gross_amount": "20.00",
                    "total_amount": "20.00",
                }
            ]
        },
    ),
    ("POST", f"{V1}/transactions/bulk-delete"): (A.OWNED, lambda ids: {"ids": [ids["tx_id"]]}),
    ("DELETE", f"{V1}/accounts/{{account_id}}/assets/{{asset_id}}/transactions"): (A.OWNED, None),
    ("GET", f"{V1}/accounts/{{account_id}}/summary"): (A.OWNED, None),
    ("GET", f"{V1}/accounts/{{account_id}}/positions"): (A.OWNED, None),
    ("GET", f"{V1}/portfolio/summary"): (A.SELF, None),
    ("GET", f"{V1}/portfolio/positions"): (A.SELF, None),
    ("GET", f"{V1}/accounts/{{account_id}}/breakdown"): (A.OWNED, None),
    ("GET", f"{V1}/portfolio/breakdown"): (A.SELF, None),
    ("GET", f"{V1}/portfolio/history"): (A.SELF, None),
    ("GET", f"{V1}/accounts/{{account_id}}/history"): (A.OWNED, None),
    ("GET", f"{V1}/portfolio/assets/{{asset_id}}/history"): (A.OWNED, None),
    ("GET", f"{V1}/accounts/{{account_id}}/assets/{{asset_id}}/history"): (A.OWNED, None),
    ("POST", f"{V1}/imports/preview"): (A.OWNED, _import),  # the owner's account in the body
    ("POST", f"{V1}/imports/confirm"): (A.OWNED, _confirm),
    ("GET", f"{V1}/imports"): (A.SELF, None),
    ("GET", f"{V1}/transactions/export.csv"): (A.SELF, None),
    ("GET", f"{V1}/imports/{{batch_id}}"): (A.OWNED, None),
    ("GET", f"{V1}/currencies"): (A.SELF, None),
}


def _cases(*kinds: Access) -> list:
    return [
        pytest.param(method, path, body, id=f"{method} {path}")
        for (method, path), (kind, body) in ROUTES.items()
        if kind in kinds
    ]


def test_every_route_is_in_the_matrix(app) -> None:
    """The OpenAPI document lists every route (FastAPI keeps included routers lazily, so the
    public way to enumerate them is the document; hidden routes are forbidden below)."""
    documented = {
        (method.upper(), path)
        for path, operations in app.openapi()["paths"].items()
        for method in operations
    }
    assert documented - set(ROUTES) == set(), "add new routes to ROUTES with their access rule"
    assert set(ROUTES) - documented == set(), "ROUTES lists a route that no longer exists"


def test_no_route_is_hidden_from_the_openapi_document() -> None:
    source = Path(portfolio_tracker.__file__).parent
    hidden = [p for p in source.rglob("*.py") if "include_in_schema" in p.read_text()]
    assert hidden == [], "a hidden route would escape the matrix"


@pytest.fixture
def world(client: TestClient) -> dict:
    return _world(client)


# Alice's security: invented ("ZZ" is no country, D-166); it must never reach another user.
ALICE_ISIN, ALICE_TICKER = fake_isin(42), "ZZALICE1"


def _world(client: TestClient) -> dict:
    """Alice owns an account, a private asset, a manual price, a transaction and an import
    batch. Bob is another investor; the Administrator owns nothing. Everyone uses bearer
    tokens."""
    create_admin(client)
    client.cookies.clear()
    admin = bearer(login_token(client, "admin"))
    alice, bob = investor(client, "alice"), investor(client, "bob")

    def ok(method: str, path: str, body: dict) -> dict:
        response = client.request(method, f"{V1}{path}", headers=alice, json=body)
        assert response.status_code in (200, 201), response.text
        return response.json()

    account = ok("POST", "/accounts", {"name": "Main", "currency": "EUR"})
    asset = ok("POST", "/assets", {"name": "Alice ETF", "asset_type": "ETF",
                                   "quote_currency": "EUR", "quote_unit": "CURRENCY",
                                   "isin": ALICE_ISIN, "ticker": ALICE_TICKER})  # fmt: skip
    price = ok("PUT", f"/assets/{asset['id']}/prices", {"day": "2025-01-31", "close": "11.00"})
    ids = {"account_id": account["id"], "asset_id": asset["id"], "price_id": price["id"]}
    ids["tx_id"] = ok("POST", "/transactions", _tx(ids))["transactions"][0]["id"]
    ids["user_id"] = client.get(f"{V1}/me", headers=alice).json()["id"]
    ids["name"], ids["role"] = "yahoo", "ETF_STOCK"  # price sources: instance names
    seen = ok("POST", "/imports/preview", _import(ids))
    done = ok("POST", "/imports/confirm", _import(ids) | {"fingerprint": seen["fingerprint"],
                                                          "selected": ["line:2"]})  # fmt: skip
    ids["batch_id"] = done["batches"][0]["id"]
    return {"ids": ids, "alice": alice, "bob": bob, "admin": admin}


def _call(client: TestClient, method: str, path: str, body: Body, ids: Ids, headers=None):
    return client.request(
        method, path.format(**ids), headers=headers, json=body(ids) if body else None
    )


def _snapshot(client: TestClient, alice_id: str) -> dict:
    """Alice's data and credentials, and the instance-wide settings and audit log, to prove a
    refused request changed nothing (also if a handler ever wrote before checking the role)."""
    queries = {
        "accounts": "SELECT * FROM accounts ORDER BY id",
        "assets": "SELECT * FROM assets ORDER BY id",
        "transactions": "SELECT * FROM transactions ORDER BY id",
        "prices": "SELECT * FROM prices ORDER BY id",
        "import_batches": "SELECT * FROM import_batches ORDER BY id",
        "alice": "SELECT password_hash, must_change_password, disabled_at, theme FROM users "
        "WHERE id = :id",
        "alice_sessions": "SELECT token_hash FROM sessions WHERE user_id = :id ORDER BY 1",
        "market_data_config": "SELECT * FROM market_data_config ORDER BY id",
        "provider_routes": "SELECT * FROM provider_routes ORDER BY role, position",
        "provider_settings": "SELECT * FROM provider_settings ORDER BY name",
        "security_settings": "SELECT * FROM security_settings ORDER BY id",
        "audit_log": "SELECT * FROM audit_log ORDER BY id",
    }
    with Session(client.app.state.engine) as db:
        return {k: db.execute(text(q), {"id": alice_id}).all() for k, q in queries.items()}


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.SELF, A.OWNED, A.ADMIN))
def test_without_a_session_every_private_route_is_401(
    client: TestClient, world, method, path, body
) -> None:
    response = _call(client, method, path, body, world["ids"])
    assert response.status_code == 401, response.text
    assert response.json()["code"] == "NOT_AUTHENTICATED"


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.PUBLIC))
def test_public_routes_need_no_session(client: TestClient, world, method, path, body) -> None:
    response = _call(client, method, path, body, world["ids"])
    # A failed login, or a second step without the first, is a 401 of its own, not "no session".
    assert response.status_code != 401 or response.json()["code"] in (
        "INVALID_CREDENTIALS",
        "LOGIN_STEP_EXPIRED",
    )


@pytest.mark.parametrize("who", ["bob", "admin"])
@pytest.mark.parametrize(("method", "path", "body"), _cases(A.OWNED))
def test_others_get_404_on_owned_data_and_change_nothing(
    client: TestClient, world, who, method, path, body
) -> None:
    before = _snapshot(client, world["ids"]["user_id"])
    response = _call(client, method, path, body, world["ids"], world[who])
    assert response.status_code == 404, response.text
    assert response.json()["code"] == "NOT_FOUND"
    assert _snapshot(client, world["ids"]["user_id"]) == before


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.ADMIN))
def test_admin_routes_are_404_for_an_investor(
    client: TestClient, world, method, path, body
) -> None:
    before = _snapshot(client, world["ids"]["user_id"])
    response = _call(client, method, path, body, world["ids"], world["bob"])
    assert response.status_code == 404, response.text
    assert response.json()["code"] == "NOT_FOUND"
    assert _snapshot(client, world["ids"]["user_id"]) == before


def _temporary_password(client: TestClient, username: str) -> None:
    """As after a reset: the user must change the password before anything else."""
    with Session(client.app.state.engine) as db, db.begin():
        db.execute(text("UPDATE users SET must_change_password = 1 WHERE username = :u"),
                   {"u": username})  # fmt: skip


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.ADMIN))
def test_admin_routes_are_404_for_an_investor_with_a_temporary_password(
    client: TestClient, world, method, path, body
) -> None:
    """The role is checked first (D-93): a non-administrator never learns that an admin
    route exists, even while a password change is pending."""
    _temporary_password(client, "bob")
    before = _snapshot(client, world["ids"]["user_id"])
    response = _call(client, method, path, body, world["ids"], world["bob"])
    assert response.status_code == 404, response.text
    assert response.json()["code"] == "NOT_FOUND"
    assert _snapshot(client, world["ids"]["user_id"]) == before


OWN_ROW = {  # refused on the acting administrator's own row, D-93, D-165, D-174
    "reset-password": "CANNOT_RESET_OWN_PASSWORD",
    "disable": "CANNOT_DISABLE_SELF",
    "disable-2fa": "CANNOT_DISABLE_OWN_2FA",
}


@pytest.mark.parametrize(("action", "code"), OWN_ROW.items())
def test_an_administrator_cannot_act_on_the_own_row(client: TestClient, world, action, code):
    """409 for the administrator; for an investor the same call is the usual 404 (the role
    comes first, `test_admin_routes_are_404_for_an_investor` calls with the investor's own
    id)."""
    path = f"{V1}/admin/users/{{user_id}}/{action}"
    method, (access, body) = "POST", ROUTES[("POST", path)]
    assert access is A.ADMIN
    own = {"user_id": client.get(f"{V1}/me", headers=world["admin"]).json()["id"]}
    before = _snapshot(client, own["user_id"])

    response = _call(client, method, path, body, own, world["admin"])

    assert (response.status_code, response.json()["code"]) == (409, code), response.text
    assert _snapshot(client, own["user_id"]) == before  # same password, same sessions
    assert client.get(f"{V1}/me", headers=world["admin"]).status_code == 200


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.ADMIN))
def test_admin_routes_ask_an_administrator_with_a_temporary_password_to_change_it(
    client: TestClient, world, method, path, body
) -> None:
    _temporary_password(client, "admin")
    before = _snapshot(client, world["ids"]["user_id"])
    response = _call(client, method, path, body, world["ids"], world["admin"])
    assert response.status_code == 403, response.text
    assert response.json()["code"] == "PASSWORD_CHANGE_REQUIRED"
    assert _snapshot(client, world["ids"]["user_id"]) == before


@pytest.mark.parametrize("who", ["bob", "admin"])
@pytest.mark.parametrize(
    ("method", "path", "body"), [c for c in _cases(A.SELF, A.ADMIN) if c.values[0] == "GET"]
)
def test_reads_never_show_another_users_data(
    client: TestClient, world, who, method, path, body
) -> None:
    """Alice's account, asset, price and transaction ids, and her security's ISIN and symbol,
    never appear in what Bob or the Administrator can read, the market data admin routes
    included (the admin user list may name Alice, never her data; D-135)."""
    response = _call(client, method, path, body, world["ids"], world[who])
    if response.status_code == 404:  # admin route for Bob
        return
    assert response.status_code == 200, response.text
    for name in ("account_id", "asset_id", "price_id", "tx_id", "batch_id"):
        assert world["ids"][name] not in response.text, name
    assert ALICE_ISIN not in response.text
    assert ALICE_TICKER not in response.text


# What a user with a temporary password may still call (D-78): who they are, the password
# change and logout. The enrolment needs a permanent password first (D-174).
OPEN_WITH_A_TEMPORARY_PASSWORD = {
    ("GET", f"{V1}/me"),
    ("POST", f"{V1}/me/password"),
    ("POST", f"{V1}/auth/logout"),
}


def test_the_open_routes_with_a_temporary_password_exist() -> None:
    assert set(ROUTES) >= OPEN_WITH_A_TEMPORARY_PASSWORD


def _option_for_everyone(client: TestClient) -> None:
    """Turn the security settings' option on: every user must enrol in 2FA (D-183)."""
    from dataclasses import replace

    from portfolio_tracker.repositories import security_settings
    from portfolio_tracker.services.security_settings import refresh

    app = client.app
    with Session(app.state.engine) as db, db.begin():
        values = replace(app.state.security.values, require_2fa_all_users=True)
        security_settings.save(db, values, app.state.clock())
    refresh(app)


@pytest.mark.parametrize("option_on", [False, True], ids=["option-off", "option-on"])
@pytest.mark.parametrize(("method", "path", "body"), _cases(A.SELF, A.OWNED))
def test_an_investor_with_a_temporary_password_must_change_it_first(
    client: TestClient, world, option_on, method, path, body
) -> None:
    """Alice, on her own data, gets 403 until she replaces the temporary password, and nothing
    changes. With the D-183 option on too, the temporary password still comes first (role,
    then temporary password, then enrolment: D-93, D-174). Each case has its own world, so
    its own session: a real logout cannot affect another case."""
    if option_on:
        _option_for_everyone(client)
    _temporary_password(client, "alice")
    before = _snapshot(client, world["ids"]["user_id"])

    response = _call(client, method, path, body, world["ids"], world["alice"])

    refused = (response.status_code, response.json().get("code") if response.content else None)
    if (method, path) in OPEN_WITH_A_TEMPORARY_PASSWORD:
        assert refused != (403, "PASSWORD_CHANGE_REQUIRED"), response.text
    else:
        assert refused == (403, "PASSWORD_CHANGE_REQUIRED"), response.text
        assert _snapshot(client, world["ids"]["user_id"]) == before


# --- two-factor authentication is mandatory for administrators (D-174) --------------------

# What an administrator who has not enrolled yet may still call: who they are, the enrolment,
# the password change and logout.
OPEN_BEFORE_ENROLMENT = {
    ("GET", f"{V1}/me"),
    ("POST", f"{V1}/me/password"),
    ("POST", f"{V1}/me/two-factor/setup"),
    ("POST", f"{V1}/me/two-factor/confirm"),
    ("POST", f"{V1}/auth/logout"),
}


@pytest.fixture
def obliged(tmp_path: Path, fast_passwords, clock):
    """The same world on an app with the default `PT_REQUIRE_2FA=admins`: the Administrator
    has not enrolled."""
    settings = Settings(data_dir=tmp_path / "obliged", require_2fa="admins")
    app = create_app(settings, passwords=fast_passwords, clock=clock)
    with TestClient(app, base_url="https://testserver") as client:
        yield client, _world(client)


def test_the_open_routes_before_enrolment_exist() -> None:
    assert set(ROUTES) >= OPEN_BEFORE_ENROLMENT


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.SELF, A.OWNED, A.ADMIN))
def test_an_administrator_who_has_not_enrolled_can_only_enrol(obliged, method, path, body) -> None:
    """Checked on every route and every request, not at login: 403, and nothing changes."""
    client, world = obliged
    before = _snapshot(client, world["ids"]["user_id"])

    response = _call(client, method, path, body, world["ids"], world["admin"])

    if (method, path) in OPEN_BEFORE_ENROLMENT:
        assert response.status_code != 403, response.text
    else:
        assert response.status_code == 403, response.text
        assert response.json()["code"] == "TWO_FACTOR_SETUP_REQUIRED"
        assert _snapshot(client, world["ids"]["user_id"]) == before


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.SELF, A.OWNED))
def test_the_obligation_does_not_touch_an_investor(obliged, method, path, body) -> None:
    client, world = obliged

    response = _call(client, method, path, body, world["ids"], world["alice"])

    assert response.status_code != 403, response.text
    assert response.status_code != 401, response.text


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.ADMIN))
def test_admin_routes_stay_404_for_an_investor_under_the_obligation(
    obliged, method, path, body
) -> None:
    """The role first (D-92): the obligation never tells an investor that a route exists."""
    client, world = obliged

    response = _call(client, method, path, body, world["ids"], world["bob"])

    assert (response.status_code, response.json()["code"]) == (404, "NOT_FOUND")


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.ADMIN))
def test_the_temporary_password_comes_before_the_enrolment(obliged, method, path, body) -> None:
    """Role, then temporary password, then enrolment (D-93, D-174)."""
    client, world = obliged
    _temporary_password(client, "admin")

    response = _call(client, method, path, body, world["ids"], world["admin"])

    assert (response.status_code, response.json()["code"]) == (403, "PASSWORD_CHANGE_REQUIRED")


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.ADMIN))
def test_an_enrolled_administrator_is_let_through(obliged, method, path, body) -> None:
    client, world = obliged
    enable_two_factor(client, "admin")

    response = _call(client, method, path, body, world["ids"], world["admin"])

    assert response.status_code != 403, response.text


def test_with_the_obligation_off_an_administrator_without_two_factor_is_let_through(
    client: TestClient, world
) -> None:
    assert client.app.state.settings.require_2fa == "off"  # the tests' default (conftest)

    assert client.get(f"{V1}/admin/users", headers=world["admin"]).status_code == 200


# --- two-factor authentication for every user (D-183) -------------------------------------


@pytest.fixture
def everyone(client: TestClient, world):
    """The same world with the security settings' option on: every user must enrol, and nobody
    has. `PT_REQUIRE_2FA=off` here (conftest): the option obliges everyone anyway."""
    _option_for_everyone(client)
    return client, world


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.SELF, A.OWNED))
def test_with_the_option_on_an_investor_who_has_not_enrolled_can_only_enrol(
    everyone, method, path, body
) -> None:
    """The routes open during the administrators' enrolment are the ones open to everyone;
    every other route is 403, and nothing changes."""
    client, world = everyone
    before = _snapshot(client, world["ids"]["user_id"])

    response = _call(client, method, path, body, world["ids"], world["alice"])

    if (method, path) in OPEN_BEFORE_ENROLMENT:
        assert response.status_code != 403, response.text
    else:
        assert response.status_code == 403, response.text
        assert response.json()["code"] == "TWO_FACTOR_SETUP_REQUIRED"
        assert _snapshot(client, world["ids"]["user_id"]) == before


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.ADMIN))
def test_with_the_option_on_admin_routes_stay_404_for_an_investor(
    everyone, method, path, body
) -> None:
    """The role first (D-92), as under the administrators' obligation."""
    client, world = everyone

    response = _call(client, method, path, body, world["ids"], world["bob"])

    assert (response.status_code, response.json()["code"]) == (404, "NOT_FOUND")


@pytest.mark.parametrize(("method", "path", "body"), _cases(A.SELF, A.OWNED, A.ADMIN))
def test_with_the_option_on_an_administrator_who_has_not_enrolled_can_only_enrol(
    everyone, method, path, body
) -> None:
    """D-183 obliges administrators too, also with `PT_REQUIRE_2FA=off`: the same open routes
    as under the administrators' obligation, every other route 403, and nothing changes."""
    client, world = everyone
    assert client.app.state.settings.require_2fa == "off"
    before = _snapshot(client, world["ids"]["user_id"])

    response = _call(client, method, path, body, world["ids"], world["admin"])

    if (method, path) in OPEN_BEFORE_ENROLMENT:
        assert response.status_code != 403, response.text
    else:
        assert response.status_code == 403, response.text
        assert response.json()["code"] == "TWO_FACTOR_SETUP_REQUIRED"
        assert _snapshot(client, world["ids"]["user_id"]) == before
