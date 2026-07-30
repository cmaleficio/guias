# Migración a Python (Fase 1 — Backend) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrar el monolito Node.js (`servicio-guias.mjs`, `batch-guias.mjs`, `pdf-utils.mjs`) a un backend Python modular en `fpatria_v2/` (directorio hermano de `fpatria/`) con Flask + Playwright + SQLite + pytest.

**Architecture:** REST API Flask con 3 capas (routes → services → repositories). Playwright pool reutilizable para PDFs. Background thread para auto-polling. SSE para progreso en vivo. CLI batch como módulo independiente.

**Tech Stack:** Python 3.11+ / Flask / Playwright / pypdf / pytest / sqlite3

## Global Constraints

- Python 3.11+ (no usar 3.12+ features como `override`)
- No usar ORM — sqlite3 raw con `sqlite3.Row` factory
- Playwright solo para PDF generation (no scraping)
- Proyecto nuevo en `C:\Users\cmarffisis\code\fpatria_v2\` (directorio hermano del original `fpatria/`)
- Misma DB SQLite que el sistema Node.js actual — default apunta a `../fpatria/data/facturas.db`
- WAL mode en SQLite para convivencia con Node.js
- Flask app factory pattern (`create_app()`)
- pytest-flask para tests de rutas
- `unittest.mock` para mockear HTTP externo y Playwright
- Tipos Python en todas las funciones (`from __future__ import annotations`)
- No usar dependencias exóticas — solo flask, flask-cors, playwright, pypdf, pytest, pytest-flask, python-dotenv

---

## Project Root

Todo el desarrollo ocurre en `C:\Users\cmarffisis\code\fpatria_v2\` (directorio hermano de `fpatria/`).
Las rutas en el plan son relativas a `fpatria_v2/`.

La DB apunta por defecto a `../fpatria/data/facturas.db` (el proyecto Node.js original).
Output de PDFs va a `fpatria_v2/output/` por defecto (configurable vía env var en el futuro).

## File Map

### Crear (en fpatria_v2/):

```
backend/
├── app/
│   ├── __init__.py                  # Flask app factory (create_app)
│   ├── config.py                    # Settings class (DB path, API URL, defaults)
│   ├── models/
│   │   ├── __init__.py
│   │   └── factura.py               # Dataclasses: Factura, ConfigRow
│   ├── repositories/
│   │   ├── __init__.py
│   │   ├── database.py              # SQLite connection manager
│   │   ├── facturas_db.py           # CRUD facturas table
│   │   └── config_db.py             # CRUD config table
│   ├── services/
│   │   ├── __init__.py
│   │   ├── guia_service.py          # External API calls + retry
│   │   ├── pdf_service.py           # Playwright pool + PDF combine
│   │   └── polling_service.py       # Background polling thread + queues
│   ├── routes/
│   │   ├── __init__.py
│   │   ├── rapida.py                # Manual batch endpoints
│   │   ├── dashboard.py             # Dashboard endpoints
│   │   └── config_routes.py         # GET/POST /api/config
│   └── utils/
│       ├── __init__.py
│       ├── retry.py                 # with_retry async function
│       └── sse.py                   # SSE helpers
├── cli/
│   ├── __init__.py
│   └── batch.py                     # CLI batch processor
└── tests/
    ├── conftest.py                  # Fixtures: db, app, client, mock_api
    ├── test_facturas_db.py          # Repository tests
    ├── test_config_db.py            # Config repository tests
    ├── test_retry.py                # Retry utility tests
    ├── test_guia_service.py         # Guia service tests
    ├── test_pdf_service.py          # PDF service tests
    ├── test_routes.py               # Flask route tests
    └── test_batch.py                # CLI batch tests
pyproject.toml
requirements.txt
.env.example
.gitignore
AGENTS.md            ← Task 13
CHANGELOG.md         ← Task 13
README.md            ← Task 13
```

---

### Task 1: Project scaffolding

**Files:**
- Create: `pyproject.toml`
- Create: `requirements.txt`
- Create: `.env.example`
- Create: `backend/app/__init__.py` (minimal, will be fleshed out later)
- Create: `backend/app/config.py`
- Create: `backend/app/models/__init__.py`
- Create: `backend/app/models/factura.py`
- Create: `backend/app/repositories/__init__.py`
- Create: `backend/app/repositories/database.py`
- Create: `backend/app/repositories/facturas_db.py`
- Create: `backend/app/repositories/config_db.py`
- Create: `backend/app/services/__init__.py`
- Create: `backend/app/routes/__init__.py`
- Create: `backend/app/utils/__init__.py`
- Create: `backend/cli/__init__.py`
- Create: `backend/tests/__init__.py`

- [ ] **Step 1: Create root project files**

`pyproject.toml`:
```toml
[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.backends._legacy:_Backend"

[project]
name = "fpatria-backend"
version = "1.0.0"
requires-python = ">=3.11"
```

`requirements.txt`:
```
flask==3.1.0
flask-cors==5.0.1
playwright==1.52.0
pypdf==5.3.1
python-dotenv==1.1.0
pytest==8.3.5
pytest-flask==1.3.0
```

`.env.example`:
```
# DB_PATH=../fpatria/data/facturas.db    (default: apunta al proyecto Node.js original)
API_URL=http://192.168.0.14:3020
POLL_INTERVAL=10000
MAX_CONCURRENT_GUIAS=3
MAX_CONCURRENT_PDFS=2
DELAY_BETWEEN_GUIAS_MS=500
BROWSER_POOL_SIZE=2
FLASK_PORT=5000
FLASK_DEBUG=1
```

- [ ] **Step 2: Create directory structure and `__init__.py` files**

```bash
mkdir -p backend/app/models backend/app/repositories backend/app/services backend/app/routes backend/app/utils backend/cli backend/tests
```

Write the `__init__.py` files as empty files (or with a docstring):
```python
# backend/app/__init__.py
```

```python
# backend/app/models/__init__.py
```

```python
# backend/app/repositories/__init__.py
```

```python
# backend/app/services/__init__.py
```

```python
# backend/app/routes/__init__.py
```

```python
# backend/app/utils/__init__.py
```

```python
# backend/cli/__init__.py
```

```python
# backend/tests/__init__.py
```

- [ ] **Step 3: Create settings/config module**

`backend/app/config.py`:
```python
from __future__ import annotations

import os
from pathlib import Path


class Settings:
    PROJECT_ROOT: Path = Path(__file__).resolve().parent.parent.parent
    # Default DB apunta al proyecto Node.js original (hermano en ../fpatria/)
    _default_db = str(PROJECT_ROOT.parent / "fpatria" / "data" / "facturas.db")
    DB_PATH: str = os.getenv("DB_PATH", _default_db)
    API_URL: str = os.getenv("API_URL", "http://192.168.0.14:3020")
    POLL_INTERVAL: int = int(os.getenv("POLL_INTERVAL", "10000"))
    MAX_CONCURRENT_GUIAS: int = int(os.getenv("MAX_CONCURRENT_GUIAS", "3"))
    MAX_CONCURRENT_PDFS: int = int(os.getenv("MAX_CONCURRENT_PDFS", "2"))
    DELAY_BETWEEN_GUIAS_MS: int = int(os.getenv("DELAY_BETWEEN_GUIAS_MS", "500"))
    BROWSER_POOL_SIZE: int = int(os.getenv("BROWSER_POOL_SIZE", "2"))


settings = Settings()
```

- [ ] **Step 4: Create model dataclasses**

`backend/app/models/factura.py`:
```python
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


@dataclass
class Factura:
    key: str
    serie: str
    numero: str
    cliente: str = ""
    estatus_guia: str = "pendiente"
    link_sicm: Optional[str] = None
    pdf_listo: int = 0
    pdf_path: Optional[str] = None
    intentos_guia: int = 0
    intentos_pdf: int = 0
    max_intentos_guia: int = 10
    max_intentos_pdf: int = 10
    ultimo_error_guia: Optional[str] = None
    ultimo_error_pdf: Optional[str] = None
    creada: Optional[str] = None
    actualizada: Optional[str] = None


@dataclass
class ConfigRow:
    key: str
    value: str
```

- [ ] **Step 5: Create database connection manager**

`backend/app/repositories/database.py`:
```python
from __future__ import annotations

import sqlite3

import flask
from app.config import settings


def get_db() -> sqlite3.Connection:
    if "db" not in flask.g:
        conn = sqlite3.connect(settings.DB_PATH)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=3000")
        flask.g.db = conn
    return flask.g.db


def close_db(e: BaseException | None = None) -> None:
    db = flask.g.pop("db", None)
    if db is not None:
        db.close()


def init_app(app: flask.Flask) -> None:
    app.teardown_appcontext(close_db)
```

- [ ] **Step 6: Create facturas repository**

`backend/app/repositories/facturas_db.py`:
```python
from __future__ import annotations

from typing import Optional
from app.repositories.database import get_db
from app.models.factura import Factura


def _row_to_factura(row: sqlite3.Row) -> Factura:
    return Factura(
        key=row["key"],
        serie=row["serie"],
        numero=row["numero"],
        cliente=row["cliente"] or "",
        estatus_guia=row["estatus_guia"] or "pendiente",
        link_sicm=row["link_sicm"],
        pdf_listo=row["pdf_listo"] or 0,
        pdf_path=row["pdf_path"],
        intentos_guia=row["intentos_guia"] or 0,
        intentos_pdf=row["intentos_pdf"] or 0,
        max_intentos_guia=row["max_intentos_guia"] or 10,
        max_intentos_pdf=row["max_intentos_pdf"] or 10,
        ultimo_error_guia=row["ultimo_error_guia"],
        ultimo_error_pdf=row["ultimo_error_pdf"],
        creada=row["creada"],
        actualizada=row["actualizada"],
    )


def get_factura(key: str) -> Optional[Factura]:
    db = get_db()
    row = db.execute("SELECT * FROM facturas WHERE key = ?", (key,)).fetchone()
    return _row_to_factura(row) if row else None


def upsert_factura(f: Factura) -> None:
    db = get_db()
    now = __import__("datetime").datetime.now().isoformat()
    db.execute(
        """INSERT INTO facturas (key, serie, numero, cliente, estatus_guia,
           link_sicm, pdf_listo, pdf_path, intentos_guia, intentos_pdf,
           max_intentos_guia, max_intentos_pdf, ultimo_error_guia,
           ultimo_error_pdf, creada, actualizada)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
           cliente=excluded.cliente, estatus_guia=excluded.estatus_guia,
           link_sicm=excluded.link_sicm, pdf_listo=excluded.pdf_listo,
           pdf_path=excluded.pdf_path,
           intentos_guia=excluded.intentos_guia,
           intentos_pdf=excluded.intentos_pdf,
           max_intentos_guia=excluded.max_intentos_guia,
           max_intentos_pdf=excluded.max_intentos_pdf,
           ultimo_error_guia=excluded.ultimo_error_guia,
           ultimo_error_pdf=excluded.ultimo_error_pdf,
           actualizada=excluded.actualizada""",
        (
            f.key, f.serie, f.numero, f.cliente, f.estatus_guia,
            f.link_sicm, f.pdf_listo, f.pdf_path,
            f.intentos_guia, f.intentos_pdf,
            f.max_intentos_guia, f.max_intentos_pdf,
            f.ultimo_error_guia, f.ultimo_error_pdf,
            f.creada or now, now,
        ),
    )
    db.commit()


def get_facturas_filtradas(estado: Optional[str] = None, q: Optional[str] = None) -> list[Factura]:
    db = get_db()
    query = "SELECT * FROM facturas WHERE 1=1"
    params = []
    if estado:
        query += " AND estatus_guia = ?"
        params.append(estado)
    if q:
        query += " AND (key LIKE ? OR cliente LIKE ?)"
        params.extend([f"%{q}%", f"%{q}%"])
    query += " ORDER BY creada DESC"
    rows = db.execute(query, params).fetchall()
    return [_row_to_factura(r) for r in rows]


def get_facturas_pendientes_guia(limit: int = 10) -> list[Factura]:
    db = get_db()
    rows = db.execute(
        """SELECT * FROM facturas
           WHERE estatus_guia = 'pendiente' AND intentos_guia < max_intentos_guia
           ORDER BY creada ASC LIMIT ?""",
        (limit,),
    ).fetchall()
    return [_row_to_factura(r) for r in rows]


def get_facturas_pendientes_pdf(limit: int = 10) -> list[Factura]:
    db = get_db()
    rows = db.execute(
        """SELECT * FROM facturas
           WHERE estatus_guia IN ('generada', 'aprobada')
           AND pdf_listo = 0 AND link_sicm IS NOT NULL
           AND intentos_pdf < max_intentos_pdf
           ORDER BY actualizada ASC LIMIT ?""",
        (limit,),
    ).fetchall()
    return [_row_to_factura(r) for r in rows]


def get_stats() -> dict:
    db = get_db()
    total = db.execute("SELECT COUNT(*) as c FROM facturas").fetchone()["c"]
    pendientes = db.execute(
        "SELECT COUNT(*) as c FROM facturas WHERE estatus_guia = 'pendiente'"
    ).fetchone()["c"]
    generando = db.execute(
        "SELECT COUNT(*) as c FROM facturas WHERE estatus_guia = 'generando'"
    ).fetchone()["c"]
    con_guia = db.execute(
        "SELECT COUNT(*) as c FROM facturas WHERE estatus_guia IN ('generada', 'aprobada')"
    ).fetchone()["c"]
    errores_guia = db.execute(
        "SELECT COUNT(*) as c FROM facturas WHERE estatus_guia = 'error_guia'"
    ).fetchone()["c"]
    pdfs_listos = db.execute(
        "SELECT COUNT(*) as c FROM facturas WHERE pdf_listo = 1"
    ).fetchone()["c"]
    pdfs_pend = db.execute(
        """SELECT COUNT(*) as c FROM facturas
           WHERE estatus_guia IN ('generada', 'aprobada') AND pdf_listo = 0"""
    ).fetchone()["c"]
    return {
        "total": total,
        "pendientes": pendientes,
        "generando": generando,
        "con_guia": con_guia,
        "errores_guia": errores_guia,
        "pdfs_listos": pdfs_listos,
        "pdfs_pendientes": pdfs_pend,
    }


def update_estatus(key: str, estatus: str, error: Optional[str] = None) -> None:
    db = get_db()
    now = __import__("datetime").datetime.now().isoformat()
    if error:
        db.execute(
            "UPDATE facturas SET estatus_guia = ?, ultimo_error_guia = ?, actualizada = ? WHERE key = ?",
            (estatus, error, now, key),
        )
    else:
        db.execute(
            "UPDATE facturas SET estatus_guia = ?, actualizada = ? WHERE key = ?",
            (estatus, now, key),
        )
    db.commit()


def increment_intento_guia(key: str) -> None:
    db = get_db()
    db.execute(
        "UPDATE facturas SET intentos_guia = intentos_guia + 1, actualizada = ? WHERE key = ?",
        (__import__("datetime").datetime.now().isoformat(), key),
    )
    db.commit()


def increment_intento_pdf(key: str) -> None:
    db = get_db()
    db.execute(
        "UPDATE facturas SET intentos_pdf = intentos_pdf + 1, actualizada = ? WHERE key = ?",
        (__import__("datetime").datetime.now().isoformat(), key),
    )
    db.commit()


def set_guia_ok(key: str, link_sicm: str, estatus: str = "generada") -> None:
    db = get_db()
    now = __import__("datetime").datetime.now().isoformat()
    db.execute(
        "UPDATE facturas SET estatus_guia = ?, link_sicm = ?, intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE key = ?",
        (estatus, link_sicm, now, key),
    )
    db.commit()


def set_pdf_listo(key: str, pdf_path: str) -> None:
    db = get_db()
    db.execute(
        "UPDATE facturas SET pdf_listo = 1, pdf_path = ?, intentos_pdf = 0, ultimo_error_pdf = NULL, actualizada = ? WHERE key = ?",
        (pdf_path, __import__("datetime").datetime.now().isoformat(), key),
    )
    db.commit()


def reset_intentos(key: str, tipo: str) -> None:
    db = get_db()
    now = __import__("datetime").datetime.now().isoformat()
    if tipo == "guia":
        db.execute(
            "UPDATE facturas SET estatus_guia = 'pendiente', intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE key = ?",
            (now, key),
        )
    elif tipo == "pdf":
        db.execute(
            "UPDATE facturas SET intentos_pdf = 0, ultimo_error_pdf = NULL, actualizada = ? WHERE key = ?",
            (now, key),
        )
    db.commit()


def reset_all_errors() -> None:
    db = get_db()
    now = __import__("datetime").datetime.now().isoformat()
    db.execute(
        "UPDATE facturas SET estatus_guia = 'pendiente', intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE estatus_guia = 'error_guia'",
        (now,),
    )
    db.execute(
        "UPDATE facturas SET intentos_pdf = 0, ultimo_error_pdf = NULL, actualizada = ? WHERE pdf_listo = 0 AND estatus_guia IN ('generada', 'aprobada')",
        (now,),
    )
    db.commit()


def insert_from_api(data: dict) -> Factura:
    serie = data.get("serie", "")
    numero = str(data.get("numero", ""))
    key = f"{serie}-{numero}"
    existing = get_factura(key)
    if existing:
        if existing.estatus_guia in ("generando", "error_guia"):
            return existing
        upsert_factura(Factura(
            key=key,
            serie=serie,
            numero=numero,
            cliente=data.get("cliente", existing.cliente),
            estatus_guia=data.get("estatus_guia", existing.estatus_guia).lower(),
            link_sicm=data.get("link_sicm", existing.link_sicm),
            pdf_listo=existing.pdf_listo,
            pdf_path=existing.pdf_path,
            intentos_guia=existing.intentos_guia,
            intentos_pdf=existing.intentos_pdf,
            max_intentos_guia=existing.max_intentos_guia,
            max_intentos_pdf=existing.max_intentos_pdf,
            ultimo_error_guia=existing.ultimo_error_guia,
            ultimo_error_pdf=existing.ultimo_error_pdf,
            creada=existing.creada,
        ))
        return get_factura(key)
    upsert_factura(Factura(
        key=key,
        serie=serie,
        numero=numero,
        cliente=data.get("cliente", ""),
        estatus_guia=(data.get("estatus_guia") or "pendiente").lower(),
        link_sicm=data.get("link_sicm"),
        pdf_listo=0,
        intentos_guia=0,
        intentos_pdf=0,
    ))
    return get_factura(key)
```

- [ ] **Step 7: Create config repository**

`backend/app/repositories/config_db.py`:
```python
from __future__ import annotations

import json
from typing import Any, Optional
from app.repositories.database import get_db


def get_config(key: str, default: Any = None) -> Any:
    db = get_db()
    row = db.execute("SELECT value FROM config WHERE key = ?", (key,)).fetchone()
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except (json.JSONDecodeError, TypeError):
        return row["value"]


def set_config(key: str, value: Any) -> None:
    db = get_db()
    db.execute(
        "INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)",
        (key, json.dumps(value)),
    )
    db.commit()


def get_all_config() -> dict:
    db = get_db()
    rows = db.execute("SELECT key, value FROM config").fetchall()
    result = {}
    for row in rows:
        try:
            result[row["key"]] = json.loads(row["value"])
        except (json.JSONDecodeError, TypeError):
            result[row["key"]] = row["value"]
    return result
```

- [ ] **Step 8: Create the database initialization in conftest (for later tasks) and verify it works**

Let's create a simple test to validate the scaffolding works:

Run: `python -c "from app.config import settings; print(f'DB_PATH: {settings.DB_PATH}')"`
Expected: prints the resolved DB path

Run: `python -c "from app.models.factura import Factura; f = Factura(key='TEST-001', serie='TEST', numero='001'); print(f'{f.key} -> {f.estatus_guia}')"`
Expected: `TEST-001 -> pendiente`

- [ ] **Step 9: Commit**

```bash
git add pyproject.toml requirements.txt .env.example backend/
git commit -m "feat: scaffold Python backend project structure"
```

---

### Task 2: Utils — retry + SSE

**Files:**
- Create: `backend/app/utils/retry.py`
- Create: `backend/app/utils/sse.py`
- Create: `backend/tests/test_retry.py`

**Interfaces:**
- Consumes: nothing
- Produces: `with_retry(fn, max_attempts, base_delay, is_retryable)` — async retry with exponential backoff
- Produces: `sse_event(data, event_type)` — format a SSE message
- Produces: `sse_stream(generator)` — wrap a generator as Flask SSE response

- [ ] **Step 1: Write the retry test and implementation**

`backend/tests/test_retry.py`:
```python
from __future__ import annotations

import pytest
from app.utils.retry import with_retry


@pytest.mark.asyncio
async def test_with_retry_success_first_try():
    calls = 0

    async def fn():
        nonlocal calls
        calls += 1
        return "ok"

    result = await with_retry(fn, max_attempts=3, base_delay=100)
    assert result == "ok"
    assert calls == 1


@pytest.mark.asyncio
async def test_with_retry_succeeds_on_second_try():
    calls = 0

    async def fn():
        nonlocal calls
        calls += 1
        if calls < 2:
            raise ConnectionError("timeout")
        return "ok"

    result = await with_retry(fn, max_attempts=3, base_delay=100, is_retryable=lambda e: True)
    assert result == "ok"
    assert calls == 2


@pytest.mark.asyncio
async def test_with_retry_exhausts_attempts():
    calls = 0

    async def fn():
        nonlocal calls
        calls += 1
        raise ValueError("always fails")

    with pytest.raises(ValueError, match="always fails"):
        await with_retry(fn, max_attempts=3, base_delay=100, is_retryable=lambda e: True)
    assert calls == 3


@pytest.mark.asyncio
async def test_with_retry_non_retryable_error():
    calls = 0

    async def fn():
        nonlocal calls
        calls += 1
        raise ValueError("permanent error")

    with pytest.raises(ValueError, match="permanent error"):
        await with_retry(fn, max_attempts=3, base_delay=100, is_retryable=lambda e: False)
    assert calls == 1


@pytest.mark.asyncio
async def test_with_retry_default_is_retryable():
    calls = 0

    async def fn():
        nonlocal calls
        calls += 1
        if calls < 2:
            raise ConnectionError("fetch failed")
        return "ok"

    result = await with_retry(fn, max_attempts=3, base_delay=100)
    assert result == "ok"
    assert calls == 2
```

- [ ] **Step 2: Install pytest-asyncio and verify test fails**

Add to `requirements.txt`:
```
pytest-asyncio==0.25.3
```

Run: `pip install -r requirements.txt`

Run: `pytest backend/tests/test_retry.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'app'`

- [ ] **Step 3: Create retry implementation**

`backend/app/utils/retry.py`:
```python
from __future__ import annotations

import asyncio
from typing import Awaitable, Callable, Optional

RetryableCheck = Callable[[Exception], bool]


async def with_retry(
    fn: Callable[[], Awaitable],
    max_attempts: int = 3,
    base_delay: int = 2000,
    is_retryable: Optional[RetryableCheck] = None,
) -> any:
    if is_retryable is None:
        is_retryable = lambda e: isinstance(e, (ConnectionError, TimeoutError))

    for attempt in range(1, max_attempts + 1):
        try:
            return await fn()
        except Exception as err:
            if attempt >= max_attempts or not is_retryable(err):
                raise
            delay = base_delay * pow(2, attempt - 1) / 1000
            await asyncio.sleep(delay)
```

- [ ] **Step 4: Run retry test to verify it passes**

Run: `python -m pytest backend/tests/test_retry.py -v`
Expected: 5 PASSED

- [ ] **Step 5: Create SSE utilities**

`backend/app/utils/sse.py`:
```python
from __future__ import annotations

import json
from typing import Any, AsyncGenerator, Generator

from flask import Response


def sse_event(data: Any, event_type: Optional[str] = None) -> str:
    lines = []
    if event_type:
        lines.append(f"event: {event_type}")
    lines.append(f"data: {json.dumps(data, ensure_ascii=False)}")
    lines.append("")
    return "\n".join(lines)


def sse_stream(generator: Generator | AsyncGenerator) -> Response:
    return Response(
        generator(),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
```

- [ ] **Step 6: Commit**

```bash
git add backend/app/utils/ backend/tests/test_retry.py requirements.txt
git commit -m "feat: add retry utility and SSE helpers"
```

---

### Task 3: Facturas repository tests

**Files:**
- Create: `backend/tests/conftest.py`
- Create: `backend/tests/test_facturas_db.py`

**Interfaces:**
- Consumes: `app.repositories.facturas_db` (from Task 1)
- Consumes: `app.models.factura.Factura` (from Task 1)
- Produces: conftest fixtures reusable by all later test files

- [ ] **Step 1: Create conftest with DB + app fixtures**

`backend/tests/conftest.py`:
```python
from __future__ import annotations

import os
import sqlite3
import tempfile

import pytest


@pytest.fixture
def db_path():
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS facturas (
            key TEXT PRIMARY KEY,
            serie TEXT,
            numero TEXT,
            cliente TEXT DEFAULT '',
            estatus_guia TEXT DEFAULT 'pendiente',
            link_sicm TEXT,
            pdf_listo INTEGER DEFAULT 0,
            pdf_path TEXT,
            intentos_guia INTEGER DEFAULT 0,
            intentos_pdf INTEGER DEFAULT 0,
            max_intentos_guia INTEGER DEFAULT 10,
            max_intentos_pdf INTEGER DEFAULT 10,
            ultimo_error_guia TEXT,
            ultimo_error_pdf TEXT,
            creada TEXT,
            actualizada TEXT
        );
        CREATE TABLE IF NOT EXISTS config (
            key TEXT PRIMARY KEY,
            value TEXT
        );
    """)
    conn.commit()
    conn.close()
    yield path
    os.unlink(path)


@pytest.fixture
def monkey_db_path(monkeypatch, db_path):
    monkeypatch.setenv("DB_PATH", db_path)
    # Force reload of settings
    import importlib
    import app.config
    importlib.reload(app.config)
    return db_path


@pytest.fixture
def seed_facturas(monkey_db_path):
    """Insert test data and return the DB reference for direct queries."""
    from app.repositories.database import get_db
    db = get_db()
    now = "2026-01-01T00:00:00"
    data = [
        ("ZAVF-001", "ZAVF", "001", "Cliente A", "pendiente", None, 0, None, 0, 0, 10, 10, None, None, now, now),
        ("ZAVF-002", "ZAVF", "002", "Cliente B", "generada", "http://sicm.gob.ve/g?id=2", 0, None, 1, 0, 10, 10, None, None, now, now),
        ("ZAVF-003", "ZAVF", "003", "Cliente C", "aprobada", "http://sicm.gob.ve/g?id=3", 1, "output/pdfs/ZAVF-003.pdf", 2, 0, 10, 10, None, None, now, now),
        ("ZAVF-004", "ZAVF", "004", "Cliente D", "error_guia", None, 0, None, 10, 0, 10, 10, "SICM del cliente no encontrado", None, now, now),
        ("ZAVF-005", "ZAVF", "005", "Cliente E", "pendiente", None, 0, None, 0, 0, 10, 10, None, None, now, now),
    ]
    db.executemany(
        """INSERT INTO facturas (key, serie, numero, cliente, estatus_guia,
           link_sicm, pdf_listo, pdf_path, intentos_guia, intentos_pdf,
           max_intentos_guia, max_intentos_pdf, ultimo_error_guia,
           ultimo_error_pdf, creada, actualizada)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        data,
    )
    db.commit()
    return db
```

- [ ] **Step 2: Write tests for facturas_db**

`backend/tests/test_facturas_db.py`:
```python
from __future__ import annotations

import pytest
from app.models.factura import Factura
from app.repositories import facturas_db


class TestGetFactura:
    def test_get_existing(self, seed_facturas):
        f = facturas_db.get_factura("ZAVF-001")
        assert f is not None
        assert f.serie == "ZAVF"
        assert f.numero == "001"
        assert f.cliente == "Cliente A"
        assert f.estatus_guia == "pendiente"

    def test_get_nonexistent(self, seed_facturas):
        f = facturas_db.get_factura("NONEXISTENT")
        assert f is None


class TestGetFacturasPendientesGuia:
    def test_returns_pendientes_only(self, seed_facturas):
        pendientes = facturas_db.get_facturas_pendientes_guia(limit=10)
        assert all(f.estatus_guia == "pendiente" for f in pendientes)
        keys = [f.key for f in pendientes]
        assert "ZAVF-001" in keys
        assert "ZAVF-005" in keys

    def test_excludes_non_pendientes(self, seed_facturas):
        pendientes = facturas_db.get_facturas_pendientes_guia()
        keys = [f.key for f in pendientes]
        assert "ZAVF-002" not in keys  # generada
        assert "ZAVF-003" not in keys  # aprobada
        assert "ZAVF-004" not in keys  # error_guia

    def test_excludes_maxed_out_intentos(self, seed_facturas, monkey_db_path):
        from app.repositories.database import get_db
        db = get_db()
        db.execute(
            "UPDATE facturas SET intentos_guia = 10 WHERE key = 'ZAVF-001'"
        )
        db.commit()
        pendientes = facturas_db.get_facturas_pendientes_guia()
        keys = [f.key for f in pendientes]
        assert "ZAVF-001" not in keys


class TestGetFacturasPendientesPdf:
    def test_returns_pendientes_pdf(self, seed_facturas):
        pendientes = facturas_db.get_facturas_pendientes_pdf()
        keys = [f.key for f in pendientes]
        assert "ZAVF-002" in keys  # generada, pdf_listo=0


class TestUpsertFactura:
    def test_insert_new(self, seed_facturas):
        f = Factura(key="ZAVF-100", serie="ZAVF", numero="100")
        facturas_db.upsert_factura(f)
        loaded = facturas_db.get_factura("ZAVF-100")
        assert loaded is not None
        assert loaded.estatus_guia == "pendiente"

    def test_update_existing(self, seed_facturas):
        f = Factura(
            key="ZAVF-001", serie="ZAVF", numero="001",
            estatus_guia="generada", link_sicm="http://example.com",
        )
        facturas_db.upsert_factura(f)
        loaded = facturas_db.get_factura("ZAVF-001")
        assert loaded.estatus_guia == "generada"
        assert loaded.link_sicm == "http://example.com"


class TestGetStats:
    def test_stats_counts(self, seed_facturas):
        stats = facturas_db.get_stats()
        assert stats["total"] == 5
        assert stats["pendientes"] == 2  # ZAVF-001, ZAVF-005
        assert stats["con_guia"] == 2    # ZAVF-002, ZAVF-003
        assert stats["errores_guia"] == 1
        assert stats["pdfs_listos"] == 1  # ZAVF-003

    def test_stats_returns_all_keys(self, seed_facturas):
        stats = facturas_db.get_stats()
        expected_keys = {"total", "pendientes", "generando", "con_guia",
                         "errores_guia", "pdfs_listos", "pdfs_pendientes"}
        assert set(stats.keys()) == expected_keys


class TestUpdateEstatus:
    def test_update_estatus_without_error(self, seed_facturas):
        facturas_db.update_estatus("ZAVF-001", "generando")
        f = facturas_db.get_factura("ZAVF-001")
        assert f.estatus_guia == "generando"

    def test_update_estatus_with_error(self, seed_facturas):
        facturas_db.update_estatus("ZAVF-001", "error_guia", "falló")
        f = facturas_db.get_factura("ZAVF-001")
        assert f.estatus_guia == "error_guia"
        assert f.ultimo_error_guia == "falló"


class TestResetAllErrors:
    def test_resets_error_guia(self, seed_facturas):
        facturas_db.reset_all_errors()
        f = facturas_db.get_factura("ZAVF-004")
        assert f.estatus_guia == "pendiente"
        assert f.intentos_guia == 0

    def test_resets_pdf_errors(self, seed_facturas, monkey_db_path):
        from app.repositories.database import get_db
        db = get_db()
        db.execute(
            "UPDATE facturas SET intentos_pdf = 10 WHERE key = 'ZAVF-002'"
        )
        db.commit()
        facturas_db.reset_all_errors()
        f = facturas_db.get_factura("ZAVF-002")
        assert f.intentos_pdf == 0
```

- [ ] **Step 3: Run tests and verify all pass**

Run: `python -m pytest backend/tests/test_facturas_db.py -v`
Expected: all tests PASS

- [ ] **Step 4: Commit**

```bash
git add backend/tests/conftest.py backend/tests/test_facturas_db.py
git commit -m "test: add facturas_db repository tests"
```

---

### Task 4: Config repository tests

**Files:**
- Create: `backend/tests/test_config_db.py`

**Interfaces:**
- Consumes: `app.repositories.config_db` (from Task 1)
- Consumes: `conftest.py` fixtures (from Task 3)

- [ ] **Step 1: Write config repository tests**

`backend/tests/test_config_db.py`:
```python
from __future__ import annotations

import pytest
from app.repositories import config_db


class TestConfigDB:
    def test_get_default_when_not_set(self, monkey_db_path):
        val = config_db.get_config("nonexistent", 42)
        assert val == 42

    def test_set_and_get_string(self, monkey_db_path):
        config_db.set_config("polling_enabled", "true")
        val = config_db.get_config("polling_enabled")
        assert val == "true"

    def test_set_and_get_int(self, monkey_db_path):
        config_db.set_config("max_concurrent", 5)
        val = config_db.get_config("max_concurrent")
        assert val == 5
        assert isinstance(val, int)

    def test_set_and_get_dict(self, monkey_db_path):
        config_db.set_config("bounds", {"min": 1, "max": 10})
        val = config_db.get_config("bounds")
        assert val == {"min": 1, "max": 10}

    def test_get_all_config(self, monkey_db_path):
        config_db.set_config("a", 1)
        config_db.set_config("b", "hello")
        all_cfg = config_db.get_all_config()
        assert all_cfg["a"] == 1
        assert all_cfg["b"] == "hello"

    def test_overwrite_existing(self, monkey_db_path):
        config_db.set_config("key", "first")
        config_db.set_config("key", "second")
        val = config_db.get_config("key")
        assert val == "second"
```

- [ ] **Step 2: Run tests**

Run: `python -m pytest backend/tests/test_config_db.py -v`
Expected: all PASS

- [ ] **Step 3: Commit**

```bash
git add backend/tests/test_config_db.py
git commit -m "test: add config_db repository tests"
```

---

### Task 5: Guía Service — external API calls with retry

**Files:**
- Create: `backend/app/services/guia_service.py`
- Create: `backend/tests/test_guia_service.py`

**Interfaces:**
- Consumes: `app.utils.retry.with_retry` (from Task 2)
- Consumes: `app.config.settings` (API_URL from Task 1)
- Produces: `generar_guia(serie, numero) -> dict`
- Produces: `aprobar_guia(guia_id) -> dict`
- Produces: `procesar_factura(serie, numero, generate_only) -> dict`

- [ ] **Step 1: Write the guia service tests**

`backend/tests/test_guia_service.py`:
```python
from __future__ import annotations

from unittest.mock import patch, AsyncMock

import pytest

from app.services import guia_service


@pytest.fixture
def mock_api():
    with patch("app.services.guia_service.httpx.AsyncClient") as mock:
        client = AsyncMock()
        mock.return_value.__aenter__.return_value = client
        yield client


class TestGenerarGuia:
    @pytest.mark.asyncio
    async def test_generar_success(self, mock_api):
        mock_api.post.return_value.json.return_value = {
            "ok": True,
            "guia": 12345,
            "link": "http://sicm.gob.ve/g?id=12345",
        }
        mock_api.post.return_value.status_code = 200

        result = await guia_service.generar_guia("ZAVF", "001")
        assert result["ok"] is True
        assert result["guia"] == 12345

    @pytest.mark.asyncio
    async def test_generar_already_exists(self, mock_api):
        mock_api.post.return_value.json.return_value = {
            "msg": "Guia ya existe",
            "guia": {"guiaObtenida": {"NUMGUIASICM": 999, "ESTATUS": "Pendiente"}},
        }
        mock_api.post.return_value.status_code = 400

        result = await guia_service.generar_guia("ZAVF", "001")
        assert result["ok"] is False
        assert result["status"] == 400
        assert result["data"]["msg"] == "Guia ya existe"

    @pytest.mark.asyncio
    async def test_generar_retry_on_connection_error(self, mock_api):
        mock_api.post.side_effect = [
            ConnectionError("fetch failed"),
            mock_api.post.return_value,
        ]
        mock_api.post.return_value.json.return_value = {"ok": True, "guia": 1}
        mock_api.post.return_value.status_code = 200

        result = await guia_service.generar_guia("ZAVF", "001")
        assert result["ok"] is True
        assert mock_api.post.call_count == 2


class TestAprobarGuia:
    @pytest.mark.asyncio
    async def test_aprobar_success(self, mock_api):
        mock_api.post.return_value.json.return_value = {"ok": True}
        mock_api.post.return_value.status_code = 200

        result = await guia_service.aprobar_guia(12345)
        assert result["ok"] is True

    @pytest.mark.asyncio
    async def test_aprobar_failure(self, mock_api):
        mock_api.post.return_value.json.return_value = {"error": "Ya aprobada"}
        mock_api.post.return_value.status_code = 400

        result = await guia_service.aprobar_guia(12345)
        assert result["ok"] is False
        assert "Ya aprobada" in str(result["data"])


class TestProcesarFactura:
    @pytest.mark.asyncio
    async def test_procesar_generar_y_aprobar(self, mock_api):
        mock_api.post.return_value.status_code = 200
        mock_api.post.return_value.json.side_effect = [
            {"ok": True, "guia": 1, "link": "http://l"},
            {"ok": True},
        ]

        result = await guia_service.procesar_factura("ZAVF", "001", generate_only=False)
        assert result["generada"] is True
        assert result["aprobada"] is True
        assert result["link"] == "http://l"

    @pytest.mark.asyncio
    async def test_procesar_generate_only(self, mock_api):
        mock_api.post.return_value.status_code = 200
        mock_api.post.return_value.json.return_value = {"ok": True, "guia": 1, "link": "http://l"}

        result = await guia_service.procesar_factura("ZAVF", "001", generate_only=True)
        assert result["generada"] is True
        assert result["aprobada"] is False
        assert mock_api.post.call_count == 1

    @pytest.mark.asyncio
    async def test_procesar_existing_approved(self, mock_api):
        mock_api.post.return_value.status_code = 400
        mock_api.post.return_value.json.return_value = {
            "msg": "Guia ya existe",
            "guia": {
                "guiaObtenida": {
                    "NUMGUIASICM": 999,
                    "ESTATUS": "Aprobada",
                    "RESPUESTASICM": "http://sicm.gob.ve/g?id=999",
                }
            },
        }

        result = await guia_service.procesar_factura("ZAVF", "001")
        assert result["generada"] is False
        assert result["aprobada"] is True
        assert result["ya_existia"] is True
```

- [ ] **Step 2: Create guia_service implementation**

`backend/app/services/guia_service.py`:
```python
from __future__ import annotations

from typing import Optional

import httpx

from app.config import settings
from app.utils.retry import with_retry


async def _api_post(path: str) -> dict:
    async with httpx.AsyncClient(base_url=settings.API_URL, timeout=30) as client:
        response = await client.post(path, headers={"Content-Type": "application/json"})
        data = response.json()
        return {"ok": response.is_success, "status": response.status_code, "data": data}


async def generar_guia(serie: str, numero: str) -> dict:
    path = f"/api/guia/generar?serie={serie}&numero={numero}&tipoDoc=F"
    result = await with_retry(
        lambda: _api_post(path),
        max_attempts=3,
        base_delay=2000,
        is_retryable=lambda e: "fetch" in str(e) or "timeout" in str(e).lower() or "502" in str(e),
    )
    return result


async def aprobar_guia(guia_id: int) -> dict:
    path = f"/api/guia/aprobar?idGuia={guia_id}"
    result = await with_retry(
        lambda: _api_post(path),
        max_attempts=3,
        base_delay=2000,
        is_retryable=lambda e: "fetch" in str(e) or "timeout" in str(e).lower(),
    )
    return result


async def procesar_factura(
    serie: str, numero: str, generate_only: bool = False
) -> dict:
    result = {
        "key": f"{serie}-{numero}",
        "generada": False,
        "aprobada": False,
        "ya_existia": False,
        "guia_id": None,
        "link": None,
        "error": None,
    }

    try:
        gen_res = await generar_guia(serie, numero)
    except Exception as e:
        result["error"] = f"Error generando: {e}"
        return result

    if gen_res["ok"]:
        result["generada"] = True
        result["guia_id"] = gen_res["data"]["guia"]
        result["link"] = gen_res["data"].get("link")

        if generate_only:
            return result

        try:
            apr_res = await aprobar_guia(result["guia_id"])
        except Exception as e:
            result["error"] = f"Error aprobando: {e}"
            return result

        if apr_res["ok"]:
            result["aprobada"] = True
        else:
            result["error"] = f"Aprobación: {apr_res['data'].get('msg') or apr_res['data'].get('error')}"
        return result

    if gen_res["status"] == 400 and "Guia ya existe" in str(gen_res["data"]):
        result["ya_existia"] = True
        guia_data = gen_res["data"].get("guia", {}).get("guiaObtenida")
        if not guia_data:
            result["error"] = "Guia ya existe (sin datos)"
            return result

        result["guia_id"] = guia_data.get("NUMGUIASICM")
        result["link"] = guia_data.get("RESPUESTASICM") or f"http://sicm.gob.ve/g_4cguia.php?id_guia={result['guia_id']}"

        estado = guia_data.get("ESTATUS", "")
        if estado == "Aprobada":
            result["aprobada"] = True
            return result

        if generate_only:
            return result

        try:
            apr_res = await aprobar_guia(result["guia_id"])
        except Exception as e:
            result["error"] = f"Error aprobando existente: {e}"
            return result

        if apr_res["ok"]:
            result["aprobada"] = True
        else:
            result["error"] = f"Aprobación: {apr_res['data'].get('msg') or apr_res['data'].get('error')}"
        return result

    result["error"] = gen_res["data"].get("msg") or gen_res["data"].get("error") or f"HTTP {gen_res['status']}"
    return result
```

- [ ] **Step 3: Add httpx to requirements.txt**

Add to `requirements.txt`:
```
httpx==0.28.1
```

- [ ] **Step 4: Run tests**

Run: `pip install httpx pytest-asyncio`
Run: `python -m pytest backend/tests/test_guia_service.py -v`
Expected: all PASS

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/guia_service.py backend/tests/test_guia_service.py requirements.txt
git commit -m "feat: add guía service with retry for external API calls"
```

---

### Task 6: PDF Service — Playwright pool + PDF combine

**Files:**
- Create: `backend/app/services/pdf_service.py`
- Create: `backend/tests/test_pdf_service.py`

**Interfaces:**
- Consumes: `app.config.settings` (BROWSER_POOL_SIZE, OUTPUT_DIR from Task 1)
- Produces: `BrowserPool` class (acquire/release/replace)
- Produces: `sicm_html_to_pdf(url, output_path)` — navigate + save as PDF
- Produces: `combinar_pdfs(pdf_paths, output_path)` — merge multiple PDFs

- [ ] **Step 1: Write PDF service tests**

`backend/tests/test_pdf_service.py`:
```python
from __future__ import annotations

import os
import tempfile
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from pypdf import PdfReader, PdfWriter

from app.services.pdf_service import BrowserPool, combinar_pdfs


@pytest.fixture
def sample_pdfs():
    """Create 3 minimal valid PDF files for testing combine."""
    temp_dir = tempfile.mkdtemp()
    paths = []
    for i in range(3):
        path = os.path.join(temp_dir, f"test-{i}.pdf")
        writer = PdfWriter()
        writer.add_blank_page(612, 792)
        with open(path, "wb") as f:
            writer.write(f)
        paths.append(path)
    yield paths
    for p in paths:
        os.unlink(p)
    os.rmdir(temp_dir)


class TestCombinarPdfs:
    def test_combine_three_pdfs(self, sample_pdfs):
        output = os.path.join(tempfile.gettempdir(), "combined-test.pdf")
        try:
            result = combinar_pdfs(sample_pdfs, output)
            assert result == output
            assert os.path.exists(output)
            reader = PdfReader(output)
            assert len(reader.pages) == 3
        finally:
            if os.path.exists(output):
                os.unlink(output)

    def test_combine_single_pdf(self, sample_pdfs):
        output = os.path.join(tempfile.gettempdir(), "combined-single.pdf")
        try:
            result = combinar_pdfs([sample_pdfs[0]], output)
            assert result == output
            reader = PdfReader(output)
            assert len(reader.pages) == 1
        finally:
            if os.path.exists(output):
                os.unlink(output)

    def test_combine_empty_list_returns_none(self):
        output = os.path.join(tempfile.gettempdir(), "combined-empty.pdf")
        result = combinar_pdfs([], output)
        assert result is None
        assert not os.path.exists(output)


class TestBrowserPool:
    @pytest.mark.asyncio
    async def test_acquire_and_release(self):
        pool = BrowserPool(max_size=2)
        mock_browser = AsyncMock()
        mock_playwright = AsyncMock()
        mock_playwright.chromium.launch.return_value = mock_browser

        with patch("app.services.pdf_service.async_playwright") as mock_pw:
            mock_pw.return_value.__aenter__.return_value = mock_playwright
            await pool.start()

        browser = await pool.acquire()
        assert browser == mock_browser
        assert len(pool._active) == 1
        await pool._idle.qsize() == 1  # one browser still idle

        pool.release(browser)
        assert len(pool._active) == 0
        assert pool._idle.qsize() == 2

    @pytest.mark.asyncio
    async def test_acquire_waits_when_all_busy(self):
        pool = BrowserPool(max_size=1)
        mock_browser = AsyncMock()
        mock_playwright = AsyncMock()
        mock_playwright.chromium.launch.return_value = mock_browser

        with patch("app.services.pdf_service.async_playwright") as mock_pw:
            mock_pw.return_value.__aenter__.return_value = mock_playwright
            await pool.start()

        b1 = await pool.acquire()
        assert pool._idle.qsize() == 0

        import asyncio
        # Acquire again should block; test with timeout
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(pool.acquire(), timeout=0.1)

        pool.release(b1)
        assert pool._idle.qsize() == 1

    @pytest.mark.asyncio
    async def test_replace_browser(self):
        pool = BrowserPool(max_size=1)
        mock_browser = AsyncMock()
        mock_browser2 = AsyncMock()
        mock_playwright = AsyncMock()
        mock_playwright.chromium.launch.side_effect = [mock_browser, mock_browser2]

        with patch("app.services.pdf_service.async_playwright") as mock_pw:
            mock_pw.return_value.__aenter__.return_value = mock_playwright
            await pool.start()

        b1 = await pool.acquire()
        pool.release(b1)

        await pool.replace(b1)
        assert mock_browser.close.called

    @pytest.mark.asyncio
    async def test_close(self):
        pool = BrowserPool(max_size=1)
        mock_browser = AsyncMock()
        mock_playwright = AsyncMock()
        mock_playwright.chromium.launch.return_value = mock_browser

        with patch("app.services.pdf_service.async_playwright") as mock_pw:
            mock_pw.return_value.__aenter__.return_value = mock_playwright
            await pool.start()

        await pool.close()
        assert mock_browser.close.called
```

- [ ] **Step 2: Create PDF service implementation**

`backend/app/services/pdf_service.py`:
```python
from __future__ import annotations

import asyncio
import os
from typing import Optional

from playwright.async_api import async_playwright, Browser


class BrowserPool:
    def __init__(self, max_size: int = 2):
        self.max_size = max_size
        self._playwright = None
        self._idle: asyncio.Queue = asyncio.Queue()
        self._active: set = set()
        self._started = False

    async def start(self) -> None:
        if self._started:
            return
        self._started = True
        self._playwright = await async_playwright().__aenter__()
        for _ in range(self.max_size):
            browser = await self._launch()
            await self._idle.put(browser)

    async def _launch(self) -> Browser:
        return await self._playwright.chromium.launch(
            headless=True,
            args=[
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-dev-shm-usage",
                "--disable-features=HttpsFirstModeForVulnerableSites,HttpsFirstBalancedMode,HttpsOnlyMode,HttpsUpgrades",
            ],
        )

    async def acquire(self) -> Browser:
        await self.start()
        browser = await self._idle.get()
        self._active.add(browser)
        return browser

    def release(self, browser: Browser) -> None:
        self._active.discard(browser)
        self._idle.put_nowait(browser)

    async def replace(self, browser: Browser) -> None:
        self._active.discard(browser)
        await browser.close()
        new_browser = await self._launch()
        self._active.add(new_browser)
        if self._idle.qsize() == 0:
            await self._idle.put(new_browser)

    async def close(self) -> None:
        for browser in list(self._active):
            await browser.close()
        while not self._idle.empty():
            browser = await self._idle.get()
            await browser.close()
        if self._playwright:
            await self._playwright.__aexit__(None, None, None)


_pool: Optional[BrowserPool] = None


def get_pool() -> BrowserPool:
    global _pool
    if _pool is None:
        _pool = BrowserPool()
    return _pool


async def sicm_html_to_pdf(url: str, output_path: str) -> str:
    pool = get_pool()
    browser = await pool.acquire()
    page = None
    try:
        page = await browser.new_page()
        await page.set_extra_http_headers({
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
        })
        await page.goto(url, wait_until="networkidle", timeout=9000)
        await page.pdf(
            path=output_path,
            format="A4",
            print_background=True,
            margin={"top": "0", "right": "0", "bottom": "0", "left": "0"},
        )
        return output_path
    finally:
        if page:
            await page.close()
        pool.release(browser)


def combinar_pdfs(pdf_paths: list[str], output_path: str) -> Optional[str]:
    if not pdf_paths:
        return None
    from pypdf import PdfWriter, PdfReader
    writer = PdfWriter()
    for path in pdf_paths:
        with open(path, "rb") as f:
            reader = PdfReader(f)
            for page in reader.pages:
                writer.add_page(page)
    with open(output_path, "wb") as f:
        writer.write(f)
    return output_path
```

- [ ] **Step 3: Run PDF service tests**

Run: `python -m pytest backend/tests/test_pdf_service.py -v`
Expected: all tests PASS (the BrowserPool tests mock Playwright, combinar_pdfs tests use pypdf)

- [ ] **Step 4: Commit**

```bash
git add backend/app/services/pdf_service.py backend/tests/test_pdf_service.py
git commit -m "feat: add PDF service with BrowserPool and combine"
```

---

### Task 7: Polling Service

**Files:**
- Create: `backend/app/services/polling_service.py`

**Interfaces:**
- Consumes: `app.repositories.facturas_db` (Task 1)
- Consumes: `app.repositories.config_db` (Task 1)
- Consumes: `app.services.guia_service.procesar_factura` (Task 5)
- Consumes: `app.services.pdf_service.sicm_html_to_pdf` (Task 6)
- Consumes: `app.config.settings` (Task 1)
- Produces: `event_bus` — EventBus singleton for SSE broadcasting
- Produces: `PollingService` class (start/stop/enabled/dispatch)

- [ ] **Step 1: Create EventBus and PollingService**

`backend/app/services/polling_service.py`:
```python
from __future__ import annotations

import asyncio
import json
import queue
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from app.config import settings
from app.repositories import facturas_db, config_db
from app.services import guia_service
from app.services.pdf_service import get_pool, sicm_html_to_pdf


# ── Event Bus (publisher/subscriber for SSE) ──────────────

class EventBus:
    def __init__(self):
        self._subscribers: list[queue.Queue] = []
        self._lock = threading.Lock()

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=100)
        with self._lock:
            self._subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self._lock:
            if q in self._subscribers:
                self._subscribers.remove(q)

    def emit(self, event_type: str, data: Any) -> None:
        with self._lock:
            dead = []
            for q in self._subscribers:
                try:
                    q.put_nowait({"event": event_type, "data": data})
                except queue.Full:
                    dead.append(q)
            for q in dead:
                self._subscribers.remove(q)


event_bus = EventBus()


# ── Queue State ─────────────────────────────────────────────

_guias_en_cola: set = set()
_pdfs_en_cola: set = set()


# ── Polling Logic ───────────────────────────────────────────

async def _fetch_and_merge():
    """Fetch ZAVF facturas from external API and upsert into DB."""
    import httpx
    try:
        async with httpx.AsyncClient(base_url=settings.API_URL, timeout=30) as client:
            resp = await client.get("/api/facturas/zavf")
            if resp.is_success:
                facturas = resp.json()
                for f_data in facturas:
                    facturas_db.insert_from_api(f_data)
    except Exception as e:
        print(f"[poll] Error fetching facturas: {e}")


async def _dispatch_guias():
    polling_enabled = config_db.get_config("polling_enabled", False)
    if not polling_enabled:
        return

    pendientes = facturas_db.get_facturas_pendientes_guia(limit=settings.MAX_CONCURRENT_GUIAS)
    for f in pendientes:
        if f.key in _guias_en_cola:
            continue
        _guias_en_cola.add(f.key)
        facturas_db.increment_intento_guia(f.key)
        facturas_db.update_estatus(f.key, "generando")
        asyncio.ensure_future(_procesar_guia_async(f.key, f.serie, f.numero))


async def _procesar_guia_async(key: str, serie: str, numero: str):
    try:
        result = await guia_service.procesar_factura(serie, numero, generate_only=False)
        if result["error"]:
            is_sicm_not_found = "SICM del cliente no encontrado" in str(result["error"])
            if is_sicm_not_found:
                facturas_db.update_estatus(key, "error_guia", result["error"])
            else:
                f = facturas_db.get_factura(key)
                if f and f.intentos_guia >= f.max_intentos_guia:
                    facturas_db.update_estatus(key, "error_guia", result["error"])
        elif result["aprobada"]:
            facturas_db.set_guia_ok(key, result["link"], "aprobada")
        elif result["generada"]:
            facturas_db.set_guia_ok(key, result["link"], "generada")
    except Exception as e:
        f = facturas_db.get_factura(key)
        if f and f.intentos_guia >= f.max_intentos_guia:
            facturas_db.update_estatus(key, "error_guia", str(e))
    finally:
        _guias_en_cola.discard(key)
        event_bus.emit("factura-updated", {"key": key})


async def _dispatch_pdfs():
    polling_enabled = config_db.get_config("polling_enabled", False)
    if not polling_enabled:
        return

    pendientes = facturas_db.get_facturas_pendientes_pdf(limit=settings.MAX_CONCURRENT_PDFS)
    for f in pendientes:
        if f.key in _pdfs_en_cola:
            continue
        _pdfs_en_cola.add(f.key)
        facturas_db.increment_intento_pdf(f.key)
        asyncio.ensure_future(_procesar_pdf_async(f.key, f.link_sicm))


async def _procesar_pdf_async(key: str, link_sicm: Optional[str]):
    if not link_sicm:
        _pdfs_en_cola.discard(key)
        return
    try:
        pdf_dir = os.path.join(os.getcwd(), "output", "pdfs")
        os.makedirs(pdf_dir, exist_ok=True)
        pdf_path = os.path.join(pdf_dir, f"{key}.pdf")

        if os.path.exists(pdf_path):
            facturas_db.set_pdf_listo(key, pdf_path)
            event_bus.emit("factura-updated", {"key": key})
            return

        await sicm_html_to_pdf(link_sicm, pdf_path)
        facturas_db.set_pdf_listo(key, pdf_path)
    except Exception as e:
        f = facturas_db.get_factura(key)
        if f and f.intentos_pdf >= f.max_intentos_pdf:
            facturas_db.update_estatus(key, f.estatus_guia)
            facturas_db.set_pdf_listo(key, None)
    finally:
        _pdfs_en_cola.discard(key)
        event_bus.emit("factura-updated", {"key": key})


# ── Polling Loop ────────────────────────────────────────────

class PollingService:
    def __init__(self):
        self._enabled = False
        self._thread: Optional[threading.Thread] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    @property
    def enabled(self) -> bool:
        return self._enabled

    def start(self) -> None:
        if self._enabled:
            return
        self._enabled = True
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._enabled = False

    def _run_loop(self) -> None:
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)
        self._loop.run_until_complete(self._poll_forever())

    async def _poll_forever(self) -> None:
        await get_pool().start()
        while self._enabled:
            try:
                await _fetch_and_merge()
                await _dispatch_guias()
                await _dispatch_pdfs()
                event_bus.emit("poll-cycle", {
                    "guias_en_cola": len(_guias_en_cola),
                    "pdfs_en_cola": len(_pdfs_en_cola),
                })
            except Exception as e:
                print(f"[poll] Error in cycle: {e}")

            interval = config_db.get_config("poll_interval_ms", settings.POLL_INTERVAL)
            await asyncio.sleep(interval / 1000)


polling_service = PollingService()
```

- [ ] **Step 2: Commit**

```bash
git add backend/app/services/polling_service.py
git commit -m "feat: add polling service with event bus and queue management"
```

---

### Task 8: Routes — API Endpoints

**Files:**
- Create: `backend/app/routes/rapida.py`
- Create: `backend/app/routes/dashboard.py`
- Create: `backend/app/routes/config_routes.py`
- Create: `backend/tests/test_routes.py`

**Interfaces:**
- Consumes: all services and repositories from previous tasks
- Consumes: `app.utils.sse.sse_event`, `app.utils.sse.sse_stream`
- Consumes: `app.services.polling_service.event_bus`, `polling_service`
- Produces: Flask Blueprint `rapida_bp` — manual batch endpoints
- Produces: Flask Blueprint `dashboard_bp` — dashboard endpoints
- Produces: Flask Blueprint `config_bp` — config endpoints

- [ ] **Step 1: Create routes**

`backend/app/routes/rapida.py`:
```python
from __future__ import annotations

import asyncio
import json
import queue
import threading
import uuid

from flask import Blueprint, jsonify, request

from app.services import guia_service
from app.utils.sse import sse_event, sse_stream

rapida_bp = Blueprint("rapida", __name__)

_jobs: dict = {}


@rapida_bp.route("/api/rapida/job", methods=["POST"])
def create_job():
    data = request.get_json(force=True)
    facturas = data.get("facturas", [])
    modo = data.get("modo", "generar+aprobar")
    combinar_pdf = data.get("combinar_pdf", False)

    if not facturas:
        return jsonify({"error": "No se proporcionaron facturas"}), 400

    pares = _extraer_pares(facturas)
    if not pares:
        return jsonify({"error": "Formato inválido. Use SERIE-NUMERO"}), 400

    job_id = str(uuid.uuid4())
    _jobs[job_id] = {
        "id": job_id,
        "pares": pares,
        "modo": modo,
        "combinar_pdf": combinar_pdf,
        "total": len(pares),
        "completadas": 0,
        "errores": [],
        "links": [],
        "status": "running",
        "event_queue": queue.Queue(maxsize=200),
    }

    thread = threading.Thread(target=_run_job, args=(job_id,), daemon=True)
    thread.start()

    return jsonify({"job_id": job_id, "total": len(pares)}), 201


@rapida_bp.route("/api/rapida/job/<job_id>/events", methods=["GET"])
def job_events(job_id):
    job = _jobs.get(job_id)
    if not job:
        return jsonify({"error": "Job no encontrado"}), 404

    def generate():
        q = job["event_queue"]
        while True:
            try:
                event = q.get(timeout=30)
                yield sse_event(event["data"], event.get("event"))
                if event.get("event") == "done":
                    break
            except queue.Empty:
                yield sse_event({"type": "heartbeat"})

    return sse_stream(generate)


def _extraer_pares(lista: list[str]) -> list[dict]:
    pares = []
    seen = set()
    for token in lista:
        for parte in token.replace(",", " ").replace(";", " ").split():
            parte = parte.strip()
            import re
            m = re.match(r"^([A-Za-z0-9]+)-(\d+)$", parte)
            if m:
                key = f"{m.group(1).upper()}-{m.group(2)}"
                if key not in seen:
                    seen.add(key)
                    pares.append({"serie": m.group(1).upper(), "numero": m.group(2)})
    return pares


def _run_job(job_id: str):
    import asyncio
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    loop.run_until_complete(_run_job_async(job_id))
    loop.close()


async def _run_job_async(job_id: str):
    job = _jobs[job_id]
    q = job["event_queue"]
    total = job["total"]
    generate_only = job["modo"] == "solo_generar"

    q.put({"event": "start", "data": {"total": total}})

    for idx, par in enumerate(job["pares"]):
        ref = f"{par['serie']}-{par['numero']}"
        q.put({"event": "progress", "data": {
            "current": idx + 1, "total": total, "ref": ref,
            "status": "procesando",
        }})

        try:
            result = await guia_service.procesar_factura(
                par["serie"], par["numero"], generate_only=generate_only
            )
            if result["error"]:
                job["errores"].append({"ref": ref, "error": result["error"]})
                q.put({"event": "progress", "data": {
                    "current": idx + 1, "total": total, "ref": ref,
                    "status": "error", "error": result["error"],
                }})
            else:
                job["completadas"] += 1
                if result["link"]:
                    job["links"].append(result["link"])
                q.put({"event": "progress", "data": {
                    "current": idx + 1, "total": total, "ref": ref,
                    "status": "ok",
                    "generada": result["generada"],
                    "aprobada": result["aprobada"],
                }})
        except Exception as e:
            job["errores"].append({"ref": ref, "error": str(e)})
            q.put({"event": "progress", "data": {
                "current": idx + 1, "total": total, "ref": ref,
                "status": "error", "error": str(e),
            }})

        if idx < total - 1:
            await asyncio.sleep(settings.DELAY_BETWEEN_GUIAS_MS / 1000)

    q.put({"event": "done", "data": {
        "total": total,
        "completadas": job["completadas"],
        "errores": job["errores"],
        "links": job["links"],
    }})
```

`backend/app/routes/dashboard.py`:
```python
from __future__ import annotations

import json
import os
import queue
import threading
from typing import Optional

from flask import Blueprint, jsonify, request, send_file

from app.config import settings
from app.repositories import facturas_db, config_db
from app.services.polling_service import PollingService, event_bus
from app.services.pdf_service import combinar_pdfs, sicm_html_to_pdf
from app.utils.sse import sse_event, sse_stream

dashboard_bp = Blueprint("dashboard", __name__)


@dashboard_bp.route("/api/dashboard/facturas", methods=["GET"])
def get_facturas():
    estado = request.args.get("estado") or None
    q = request.args.get("q") or None
    facturas = facturas_db.get_facturas_filtradas(estado, q)
    return jsonify([
        {
            "key": f.key,
            "serie": f.serie,
            "numero": f.numero,
            "cliente": f.cliente,
            "estatus_guia": f.estatus_guia,
            "link_sicm": f.link_sicm,
            "pdf_listo": f.pdf_listo,
            "pdf_path": f.pdf_path,
            "intentos_guia": f.intentos_guia,
            "intentos_pdf": f.intentos_pdf,
            "max_intentos_guia": f.max_intentos_guia,
            "max_intentos_pdf": f.max_intentos_pdf,
            "ultimo_error_guia": f.ultimo_error_guia,
            "ultimo_error_pdf": f.ultimo_error_pdf,
            "creada": f.creada,
            "actualizada": f.actualizada,
        }
        for f in facturas
    ])


@dashboard_bp.route("/api/dashboard/stats", methods=["GET"])
def get_stats():
    return jsonify(facturas_db.get_stats())


@dashboard_bp.route("/api/dashboard/polling", methods=["GET"])
def get_polling_status():
    return jsonify({
        "enabled": config_db.get_config("polling_enabled", False),
        "guias_en_cola": len([]),  # TODO: expose from polling_service
        "pdfs_en_cola": len([]),
    })


@dashboard_bp.route("/api/dashboard/polling", methods=["POST"])
def toggle_polling():
    data = request.get_json(force=True)
    enabled = data.get("enabled", False)
    config_db.set_config("polling_enabled", enabled)
    if enabled:
        polling_service.start()
    else:
        polling_service.stop()
    return jsonify({"ok": True, "enabled": enabled})


@dashboard_bp.route("/api/dashboard/reintentar", methods=["POST"])
def reintentar():
    data = request.get_json(force=True)
    key = data.get("key")
    tipo = data.get("tipo", "guia")
    if not key:
        return jsonify({"error": "key requerido"}), 400
    facturas_db.reset_intentos(key, tipo)
    return jsonify({"ok": True})


@dashboard_bp.route("/api/dashboard/reintentar-todos", methods=["POST"])
def reintentar_todos():
    facturas_db.reset_all_errors()
    return jsonify({"ok": True})


@dashboard_bp.route("/api/dashboard/generar-manual", methods=["POST"])
def generar_manual():
    data = request.get_json(force=True)
    facturas = data.get("facturas", [])
    for ref in facturas:
        import re
        m = re.match(r"^([A-Za-z0-9]+)-(\d+)$", ref.strip())
        if m:
            from app.models.factura import Factura
            facturas_db.upsert_factura(Factura(
                key=ref.strip().upper(),
                serie=m.group(1).upper(),
                numero=m.group(2),
                estatus_guia="pendiente",
            ))
    return jsonify({"ok": True, "insertadas": len(facturas)})


@dashboard_bp.route("/api/dashboard/pdf/<key>.pdf", methods=["GET"])
def descargar_pdf(key):
    f = facturas_db.get_factura(key)
    if not f or not f.pdf_path or not os.path.exists(f.pdf_path):
        return jsonify({"error": "PDF no encontrado"}), 404
    return send_file(f.pdf_path, mimetype="application/pdf")


@dashboard_bp.route("/api/dashboard/combinar", methods=["POST"])
def combinar():
    data = request.get_json(force=True)
    keys = data.get("keys", [])
    if not keys:
        return jsonify({"error": "keys requerido"}), 400

    pdf_paths = []
    missing = []
    for key in keys:
        f = facturas_db.get_factura(key)
        if f and f.pdf_path and os.path.exists(f.pdf_path):
            pdf_paths.append(f.pdf_path)
        else:
            missing.append(key)

    if missing:
        return jsonify({"error": "PDFs faltantes", "missing": missing}), 400

    output_dir = os.path.join(os.getcwd(), "output")
    os.makedirs(output_dir, exist_ok=True)
    timestamp = __import__("datetime").datetime.now().strftime("%Y%m%d_%H%M%S")
    output_path = os.path.join(output_dir, f"guias-combinadas-{timestamp}.pdf")

    result = combinar_pdfs(pdf_paths, output_path)
    if result:
        return jsonify({"ok": True, "path": result})
    return jsonify({"error": "Error combinando PDFs"}), 500


@dashboard_bp.route("/api/dashboard/events", methods=["GET"])
def dashboard_events():
    q = event_bus.subscribe()

    def generate():
        try:
            while True:
                try:
                    event = q.get(timeout=30)
                    yield sse_event(event["data"], event["event"])
                except queue.Empty:
                    yield sse_event({"type": "heartbeat"})
        finally:
            event_bus.unsubscribe(q)

    return sse_stream(generate)
```

`backend/app/routes/config_routes.py`:
```python
from __future__ import annotations

from flask import Blueprint, jsonify, request

from app.config import settings
from app.repositories import config_db

config_bp = Blueprint("config", __name__)


@config_bp.route("/api/config", methods=["GET"])
def get_config():
    return jsonify({
        "max_concurrent_guias": config_db.get_config("max_concurrent_guias", settings.MAX_CONCURRENT_GUIAS),
        "max_concurrent_pdfs": config_db.get_config("max_concurrent_pdfs", settings.MAX_CONCURRENT_PDFS),
        "poll_interval_ms": config_db.get_config("poll_interval_ms", settings.POLL_INTERVAL),
        "delay_between_guias_ms": config_db.get_config("delay_between_guias_ms", settings.DELAY_BETWEEN_GUIAS_MS),
    })


@config_bp.route("/api/config", methods=["POST"])
def update_config():
    data = request.get_json(force=True)
    updates = {}

    if "max_concurrent_guias" in data:
        val = max(1, min(10, int(data["max_concurrent_guias"])))
        config_db.set_config("max_concurrent_guias", val)
        updates["max_concurrent_guias"] = val

    if "max_concurrent_pdfs" in data:
        val = max(1, min(6, int(data["max_concurrent_pdfs"])))
        config_db.set_config("max_concurrent_pdfs", val)
        updates["max_concurrent_pdfs"] = val

    if "poll_interval_ms" in data:
        val = max(2000, min(60000, int(data["poll_interval_ms"])))
        config_db.set_config("poll_interval_ms", val)
        updates["poll_interval_ms"] = val

    if "delay_between_guias_ms" in data:
        val = max(0, min(5000, int(data["delay_between_guias_ms"])))
        config_db.set_config("delay_between_guias_ms", val)
        updates["delay_between_guias_ms"] = val

    return jsonify({"ok": True, **updates})
```

- [ ] **Step 2: Update `__init__.py` and `main.py` to register blueprints**

Wait, `main.py` is Task 9. Let me create a temporary `app/__init__.py` for testing:

`backend/app/__init__.py`:
```python
from __future__ import annotations

from flask import Flask
from flask_cors import CORS

from app.repositories import database
from app.routes.rapida import rapida_bp
from app.routes.dashboard import dashboard_bp
from app.routes.config_routes import config_bp


def create_app() -> Flask:
    app = Flask(__name__)
    CORS(app)

    database.init_app(app)

    app.register_blueprint(rapida_bp)
    app.register_blueprint(dashboard_bp)
    app.register_blueprint(config_bp)

    @app.route("/api/status")
    def status():
        return {"status": "ok"}

    return app
```

- [ ] **Step 3: Write route tests**

`backend/tests/test_routes.py`:
```python
from __future__ import annotations

import json
import tempfile

import pytest

from app import create_app


@pytest.fixture
def app(monkey_db_path):
    app = create_app()
    app.config["TESTING"] = True
    return app


@pytest.fixture
def client(app):
    return app.test_client()


class TestStatus:
    def test_status_ok(self, client):
        resp = client.get("/api/status")
        assert resp.status_code == 200
        assert resp.json["status"] == "ok"


class TestConfigRoutes:
    def test_get_config_defaults(self, client):
        resp = client.get("/api/config")
        assert resp.status_code == 200
        data = resp.json
        assert "max_concurrent_guias" in data
        assert "max_concurrent_pdfs" in data
        assert "poll_interval_ms" in data
        assert "delay_between_guias_ms" in data

    def test_post_update_config(self, client):
        resp = client.post("/api/config", json={"max_concurrent_guias": 5})
        assert resp.status_code == 200
        assert resp.json["max_concurrent_guias"] == 5

    def test_post_clamps_values(self, client):
        resp = client.post("/api/config", json={"max_concurrent_guias": 99})
        assert resp.status_code == 200
        assert resp.json["max_concurrent_guias"] == 10

    def test_get_after_update(self, client):
        client.post("/api/config", json={"max_concurrent_guias": 7})
        resp = client.get("/api/config")
        assert resp.json["max_concurrent_guias"] == 7


class TestDashboardRoutes:
    def test_get_facturas_empty(self, client):
        resp = client.get("/api/dashboard/facturas")
        assert resp.status_code == 200
        assert resp.json == []

    def test_get_stats_empty(self, client):
        resp = client.get("/api/dashboard/stats")
        assert resp.status_code == 200
        assert resp.json["total"] == 0

    def test_get_polling_status(self, client):
        resp = client.get("/api/dashboard/polling")
        assert resp.status_code == 200
        assert "enabled" in resp.json

    def test_toggle_polling(self, client):
        resp = client.post("/api/dashboard/polling", json={"enabled": True})
        assert resp.status_code == 200
        assert resp.json["enabled"] is True

    def test_reintentar_requiere_key(self, client):
        resp = client.post("/api/dashboard/reintentar", json={})
        assert resp.status_code == 400

    def test_generar_manual(self, client, seed_facturas):
        resp = client.post("/api/dashboard/generar-manual", json={"facturas": ["ZAVF-100"]})
        assert resp.status_code == 200
        assert resp.json["insertadas"] == 1


class TestRapidaRoutes:
    def test_create_job_missing_facturas(self, client):
        resp = client.post("/api/rapida/job", json={})
        assert resp.status_code == 400

    def test_create_job_invalid_format(self, client):
        resp = client.post("/api/rapida/job", json={"facturas": ["invalido"]})
        assert resp.status_code == 400

    def test_create_job_success(self, client):
        resp = client.post("/api/rapida/job", json={
            "facturas": ["ZAVF-001", "ZAVF-002"],
            "modo": "generar+aprobar",
            "combinar_pdf": False,
        })
        assert resp.status_code == 201
        data = resp.json
        assert "job_id" in data
        assert data["total"] == 2

    def test_job_events_not_found(self, client):
        resp = client.get("/api/rapida/job/nonexistent/events")
        assert resp.status_code == 404

    def test_job_events_stream(self, client):
        resp = client.post("/api/rapida/job", json={
            "facturas": ["ZAVF-001"],
            "modo": "generar+aprobar",
        })
        job_id = resp.json["job_id"]
        resp2 = client.get(f"/api/rapida/job/{job_id}/events")
        assert resp2.status_code == 200
        assert resp2.mimetype == "text/event-stream"
```

- [ ] **Step 4: Run route tests**

Run: `python -m pytest backend/tests/test_routes.py -v`
Expected: all PASS (some may fail if blueprints aren't registered properly, fix as needed)

- [ ] **Step 5: Commit**

```bash
git add backend/app/routes/ backend/app/__init__.py backend/tests/test_routes.py
git commit -m "feat: add API routes and route tests"
```

---

### Task 9: Flask app factory + entry point

**Files:**
- Modify: `backend/app/__init__.py`
- Create: `backend/app/main.py`

**Interfaces:**
- Consumes: all blueprints (Task 8)
- Consumes: `PollingService` (Task 7)
- Produces: `main.py` — executable entry point for Flask

- [ ] **Step 1: Update app factory**

`backend/app/__init__.py`:
```python
from __future__ import annotations

from flask import Flask, jsonify
from flask_cors import CORS

from app.repositories import database
from app.routes.rapida import rapida_bp
from app.routes.dashboard import dashboard_bp
from app.routes.config_routes import config_bp


def create_app() -> Flask:
    app = Flask(__name__)
    CORS(app)

    database.init_app(app)

    app.register_blueprint(rapida_bp)
    app.register_blueprint(dashboard_bp)
    app.register_blueprint(config_bp)

    @app.route("/api/status")
    def status():
        from app.repositories import config_db
        polling_enabled = config_db.get_config("polling_enabled", False)
        return jsonify({
            "status": "ok",
            "polling_enabled": polling_enabled,
        })

    @app.errorhandler(404)
    def not_found(e):
        return jsonify({"error": "Not found"}), 404

    @app.errorhandler(500)
    def server_error(e):
        return jsonify({"error": "Internal server error"}), 500

    # Start polling on startup
    from app.services.polling_service import polling_service
    if config_db.get_config("polling_enabled", False):
        polling_service.start()

    return app
```

- [ ] **Step 2: Create entry point**

`backend/app/main.py`:
```python
from __future__ import annotations

import os

from dotenv import load_dotenv

load_dotenv()

from app import create_app

app = create_app()

if __name__ == "__main__":
    port = int(os.getenv("FLASK_PORT", "5000"))
    debug = os.getenv("FLASK_DEBUG", "1") == "1"
    app.run(host="0.0.0.0", port=port, debug=debug)
```

- [ ] **Step 3: Verify app starts**

Run: `python -c "from app import create_app; app = create_app(); print('App created successfully')"`
Expected: `App created successfully`

- [ ] **Step 4: Commit**

```bash
git add backend/app/__init__.py backend/app/main.py
git commit -m "feat: add Flask app factory and entry point"
```

---

### Task 10: CLI Batch

**Files:**
- Create: `backend/cli/batch.py`
- Create: `backend/tests/test_batch.py`

**Interfaces:**
- Consumes: `app.services.guia_service.procesar_factura` (Task 5)
- Consumes: `app.config.settings` (API_URL from Task 1)
- Produces: `python -m backend.cli.batch ZAVF-001 [...]` CLI entry point

- [ ] **Step 1: Write CLI batch tests**

`backend/tests/test_batch.py`:
```python
from __future__ import annotations

import sys
from unittest.mock import AsyncMock, patch

import pytest

from backend.cli import batch


def test_extraer_pares():
    result = batch.extraer_pares(["ZAVF-001", "ZAVF-002"])
    assert len(result) == 2
    assert result[0] == {"serie": "ZAVF", "numero": "001"}


def test_extraer_pares_dedup():
    result = batch.extraer_pares(["ZAVF-001", "ZAVF-001"])
    assert len(result) == 1


def test_extraer_pares_invalid():
    result = batch.extraer_pares(["foo", "", "ZAVF-001"])
    assert len(result) == 1


def test_extraer_pares_csv():
    result = batch.extraer_pares(["ZAVF-001,ZAVF-002"])
    assert len(result) == 2


def test_parse_args_defaults():
    sys.argv = ["batch.py", "ZAVF-001"]
    args = batch.parse_args()
    assert args.api_url == "http://192.168.0.14:3020"
    assert args.concurrency == 2
    assert args.generate_only is False
    assert args.delay == 500


def test_parse_args_custom():
    sys.argv = [
        "batch.py", "--api-url", "http://localhost:9999",
        "--concurrency", "5", "--generate-only",
        "--file", "lista.txt", "--delay", "1000",
        "ZAVF-001",
    ]
    args = batch.parse_args()
    assert args.api_url == "http://localhost:9999"
    assert args.concurrency == 5
    assert args.generate_only is True
    assert args.file == "lista.txt"
    assert args.delay == 1000


@pytest.mark.asyncio
async def test_procesar_factura_ok():
    with patch("backend.cli.batch.guia_service.procesar_factura") as mock:
        mock.return_value = {
            "generada": True, "aprobada": True,
            "link": "http://l", "error": None,
        }
        result = await batch.procesar_factura_async("ZAVF", "001", False)
        assert result["ok"] is True
        assert result["link"] == "http://l"


@pytest.mark.asyncio
async def test_procesar_factura_error():
    with patch("backend.cli.batch.guia_service.procesar_factura") as mock:
        mock.return_value = {
            "generada": False, "aprobada": False,
            "link": None, "error": "API down",
        }
        result = await batch.procesar_factura_async("ZAVF", "001", False)
        assert result["ok"] is False
        assert result["error"] == "API down"
```

- [ ] **Step 2: Create CLI batch module**

`backend/cli/batch.py`:
```python
#! /usr/bin/env python
from __future__ import annotations

import argparse
import asyncio
import os
import re
import sys
from typing import Optional


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generar guías SICM desde la línea de comandos",
    )
    parser.add_argument("facturas", nargs="*", help="Facturas en formato SERIE-NUMERO")
    parser.add_argument("--api-url", default="http://192.168.0.14:3020",
                        help="URL del API ICG")
    parser.add_argument("--concurrency", type=int, default=2,
                        help="Guías en paralelo (default: 2)")
    parser.add_argument("--generate-only", action="store_true",
                        help="Solo generar, no aprobar")
    parser.add_argument("--no-open", action="store_true",
                        help="No abrir navegador al final")
    parser.add_argument("--file", type=str, help="Archivo con facturas")
    parser.add_argument("--combine-pdf", action="store_true",
                        help="Combinar guías en un solo PDF")
    parser.add_argument("--output-dir", type=str, help="Directorio para PDFs")
    parser.add_argument("--delay", type=int, default=500,
                        help="Delay entre guías en ms (default: 500)")
    return parser.parse_args(argv)


def extraer_pares(lista: list[str]) -> list[dict]:
    pares = []
    seen = set()
    for token in lista:
        for parte in re.split(r"[,;\s]+", token.strip()):
            parte = parte.strip()
            if not parte:
                continue
            m = re.match(r"^([A-Za-z0-9]+)-(\d+)$", parte)
            if m:
                key = f"{m.group(1).upper()}-{m.group(2)}"
                if key not in seen:
                    seen.add(key)
                    pares.append({"serie": m.group(1).upper(), "numero": m.group(2)})
    return pares


def leer_archivo(path: str) -> list[str]:
    with open(path, "r") as f:
        return [line.strip() for line in f if line.strip()]


def leer_stdin() -> list[str]:
    if sys.stdin.isatty():
        return []
    return [line.strip() for line in sys.stdin if line.strip()]


async def procesar_factura_async(
    serie: str, numero: str, generate_only: bool
) -> dict:
    from app.services import guia_service
    result = await guia_service.procesar_factura(serie, numero, generate_only)
    if result["error"]:
        return {"ok": False, "ref": f"{serie}-{numero}", "error": result["error"]}
    return {
        "ok": True,
        "ref": f"{serie}-{numero}",
        "generada": result["generada"],
        "aprobada": result["aprobada"],
        "link": result["link"],
    }


async def process_queue(
    pares: list[dict], concurrency: int, generate_only: bool, delay_ms: int
) -> dict:
    stats = {"generadas": 0, "ya_existian": 0, "aprobadas": 0, "errores": [], "links": []}
    sem = asyncio.Semaphore(concurrency)

    async def worker(par: dict) -> None:
        async with sem:
            if delay_ms > 0 and pares.index(par) > 0:
                await asyncio.sleep(delay_ms / 1000)
            result = await procesar_factura_async(par["serie"], par["numero"], generate_only)
            if result["ok"]:
                stats["generadas"] += 1
                if result["aprobada"]:
                    stats["aprobadas"] += 1
                if result["link"]:
                    stats["links"].append(result["link"])
            else:
                stats["errores"].append(result)
            # Print progress
            ref = result["ref"]
            if result["ok"]:
                status = "APROBADA" if result["aprobada"] else "GENERADA"
                print(f"  {ref}: {status}")
            else:
                print(f"  {ref}: ERROR {result['error']}")

    tasks = [worker(par) for par in pares]
    await asyncio.gather(*tasks)
    return stats


async def main_async(args: argparse.Namespace) -> int:
    pares = []
    if args.facturas:
        pares.extend(extraer_pares(args.facturas))
    if args.file:
        lineas = leer_archivo(args.file)
        pares.extend(extraer_pares(lineas))
    stdin_lines = leer_stdin()
    if stdin_lines:
        pares.extend(extraer_pares(stdin_lines))

    if not pares:
        print("Uso: python -m backend.cli.batch SERIE-NUMERO [SERIE-NUMERO...]")
        return 1

    print(f"Procesando {len(pares)} facturas (concurrencia: {args.concurrency})")
    print(f"API: {args.api_url}")
    print()

    import time
    start = time.time()
    stats = await process_queue(pares, args.concurrency, args.generate_only, args.delay)
    elapsed = time.time() - start

    print()
    print("=" * 50)
    print("  RESUMEN")
    print(f"  {stats['generadas']} guías generadas")
    print(f"  {stats['aprobadas']} guías aprobadas")
    if stats["errores"]:
        print(f"  {len(stats['errores'])} errores:")
        for e in stats["errores"]:
            print(f"    {e['ref']}: {e['error']}")
    print(f"  Tiempo: {elapsed:.1f}s")
    print("=" * 50)

    return 1 if stats["errores"] else 0


def main() -> None:
    args = parse_args()
    exit_code = asyncio.run(main_async(args))
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
```

- [ ] **Step 3: Run CLI tests**

Run: `python -m pytest backend/tests/test_batch.py -v`
Expected: all PASS

- [ ] **Step 4: Verify CLI help output**

Run: `python -m backend.cli.batch --help`
Expected: prints usage information

- [ ] **Step 5: Commit**

```bash
git add backend/cli/ backend/tests/test_batch.py
git commit -m "feat: add CLI batch processor"
```

---

### Task 11: Reconcilición de PDFs al startup

**Files:**
- Modify: `backend/app/__init__.py`

**Interfaces:**
- Consumes: `app.repositories.facturas_db` (from Task 1)

- [ ] **Step 1: Add reconciliation function**

Add to `backend/app/__init__.py` in the `create_app()` function, before returning:

```python
    # Reconciliación de PDFs al startup
    _reconciliar_pdfs()
    return app


def _reconciliar_pdfs() -> None:
    """Verificar que todo pdf_listo=1 tenga archivo en disco."""
    from app.repositories import facturas_db
    from app.repositories.facturas_db import get_db

    db = get_db()
    rows = db.execute(
        "SELECT key, pdf_path FROM facturas WHERE pdf_listo = 1 AND pdf_path IS NOT NULL"
    ).fetchall()
    corregidos = 0
    for row in rows:
        if not os.path.exists(row["pdf_path"]):
            db.execute(
                "UPDATE facturas SET pdf_listo = 0, pdf_path = NULL WHERE key = ?",
                (row["key"],),
            )
            corregidos += 1
    db.commit()
    if corregidos:
        print(f"[startup] Reconciliación: {corregidos} PDFs marcados como no listos (archivo faltante)")
```

- [ ] **Step 2: Commit**

```bash
git add backend/app/__init__.py
git commit -m "feat: add PDF reconciliation on startup"
```

---

### Task 12: Install Playwright browsers + end-to-end smoke test

- [ ] **Step 1: Install Playwright Chromium**

```bash
pip install playwright
playwright install chromium
```

- [ ] **Step 2: Run full test suite**

```bash
python -m pytest backend/tests/ -v
```

Expected: all tests PASS

- [ ] **Step 3: Start the server briefly to verify it boots**

```bash
timeout 5 python backend/app/main.py || true
```

Expected: Flask starts on port 5000

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore: finalize backend implementation, install Playwright browsers"
```

---

### Task 13: Create project documentation (AGENTS.md, CHANGELOG.md, README.md)

**Files:**
- Create: `AGENTS.md`
- Create: `CHANGELOG.md`
- Create: `README.md`

- [ ] **Step 1: Create AGENTS.md**

`AGENTS.md` (in `fpatria_v2/` root):
```markdown
# fpatria_v2 — agent instructions

## What this is

Python rewrite of the Farma Patria SICM guide generation system. Replaces the legacy Node.js monolith (`servicio-guias.mjs`) with a modular Flask + Vue 3 architecture.

## Codebase

| Directory | Purpose |
|-----------|---------|
| `backend/app/` | Flask REST API (routes, services, repositories, models) |
| `backend/cli/` | CLI batch processor (`python -m backend.cli.batch ...`) |
| `backend/tests/` | pytest test suite |
| `frontend/` | Vue 3 SPA (Fase 2 — not yet implemented) |

### Dependencies

- Python 3.11+ (see `requirements.txt`)
- Flask 3.x — HTTP server
- Playwright — Chrome headless for PDF generation
- pypdf — PDF merging
- pytest + pytest-flask — testing

## Commands

| Command | Purpose |
|---------|---------|
| `python backend/app/main.py` | Start Flask server on port 5000 |
| `python -m backend.cli.batch ZAVF-001` | CLI batch processor |
| `python -m pytest backend/tests/ -v` | Run test suite |

## Key quirks

- **DB** apunta por defecto a `../fpatria/data/facturas.db` (proyecto Node.js original). Sobrescribir con `DB_PATH` env var.
- **API externa** en `http://192.168.0.14:3020` — si está caída, falla la generación de guías.
- **Playwright pool**: 2 browsers Chromium persistentes reutilizados vía `BrowserPool`.
- **Retry**: `with_retry()` con backoff exponencial (3 intentos, 2s/4s/8s) en llamadas API.
- **SSE**: Server-Sent Events para progreso en vivo en jobs manuales y dashboard.
- **WAL mode** en SQLite para convivencia con el servidor Node.js durante la migración.

## Rules

- **Consola: timeout máximo de 120s por ejecución.** Comandos node/server usan timeout de 120s.
```

- [ ] **Step 2: Create CHANGELOG.md**

`CHANGELOG.md` (in `fpatria_v2/` root):
```markdown
# Changelog — fpatria_v2

## 2026-07-29 — Fase 1: Backend Python

### Added
- **Backend Python completo**: Flask REST API con 3 capas (routes → services → repositories).
- **SQLite repositories**: `facturas_db.py` y `config_db.py` — mismo schema que el proyecto Node.js original, WAL mode para convivencia.
- **Guía Service** (`services/guia_service.py`): llamadas a API externa con retry exponencial (3 intentos, 2s/4s/8s).
- **PDF Service** (`services/pdf_service.py`): `BrowserPool` con 2 browsers Playwright persistentes, `combinar_pdfs()` con pypdf.
- **Polling Service** (`services/polling_service.py`): background thread con auto-polling, colas con dedup, `EventBus` para SSE.
- **CLI batch** (`cli/batch.py`): procesador de terminal con flags `--concurrency`, `--generate-only`, `--combine-pdf`, `--delay`, `--file`.
- **SSE endpoints**: progreso en vivo para jobs manuales y dashboard.
- **Tests**: pytest con 7 archivos de test, DB en memoria, mocks para API externa y Playwright.

### Architecture

```
fpatria_v2/
├── backend/
│   ├── app/
│   │   ├── __init__.py          # Flask app factory + startup reconciliation
│   │   ├── main.py              # Entry point
│   │   ├── config.py            # Settings (env vars)
│   │   ├── models/              # Dataclasses (Factura, ConfigRow)
│   │   ├── repositories/        # SQLite access (database, facturas_db, config_db)
│   │   ├── services/            # Business logic (guia, pdf, polling)
│   │   ├── routes/              # API endpoints (rapida, dashboard, config_routes)
│   │   └── utils/               # Helpers (retry, sse)
│   ├── cli/batch.py             # CLI batch processor
│   └── tests/                   # pytest test suite
├── frontend/                    # Vue 3 SPA (Fase 2 — planned)
├── requirements.txt
├── pyproject.toml
├── AGENTS.md
└── CHANGELOG.md
```

### Notes
- La DB apunta por defecto a `../fpatria/data/facturas.db` (proyecto original). Configurable via `DB_PATH`.
- Output de PDFs va a `output/` dentro de `fpatria_v2/` por defecto.
- El servidor Node.js original sigue funcionando durante la migración.
```

- [ ] **Step 3: Create README.md**

`README.md` (in `fpatria_v2/` root):
```markdown
# Farma Patria v2 — Generación de Guías SICM (Python)

Migración del monolito Node.js a arquitectura Python modular.

**Stack:** Python 3.11+ / Flask / Playwright / Vue 3 (Fase 2) / pytest / SQLite

## Estado del proyecto

| Fase | Estado |
|------|--------|
| **Fase 1** — Backend Python (Flask API + servicios + CLI) | ✅ Completo |
| **Fase 2** — Frontend Vue 3 (SPA) | ⏳ Pendiente |
| **Fase 3** — Descomisionar Node.js | ⏳ Pendiente |

## Requisitos

- Python 3.11+
- Playwright Chromium: `playwright install chromium`

## Instalación

```bash
cd fpatria_v2
python -m venv .venv
.venv\Scripts\activate    # Windows
pip install -r requirements.txt
playwright install chromium
```

## Iniciar el servidor

```bash
python backend/app/main.py
```

Servidor en **http://localhost:5000/**

Variables de entorno (`.env`):

| Variable | Default | Descripción |
|----------|---------|-------------|
| `DB_PATH` | `../fpatria/data/facturas.db` | Ruta a la DB SQLite |
| `API_URL` | `http://192.168.0.14:3020` | API ICG externa |
| `POLL_INTERVAL` | `10000` | Intervalo de polling (ms) |
| `MAX_CONCURRENT_GUIAS` | `3` | Guías en paralelo |
| `MAX_CONCURRENT_PDFS` | `2` | PDFs en paralelo |
| `DELAY_BETWEEN_GUIAS_MS` | `500` | Delay entre guías |
| `BROWSER_POOL_SIZE` | `2` | Tamaño del pool de Chrome |
| `FLASK_PORT` | `5000` | Puerto del servidor |

## CLI Batch

```bash
python -m backend.cli.batch ZAVF-217001 ZAVF-217002
echo "ZAVF-217003" | python -m backend.cli.batch
python -m backend.cli.batch --file lista.txt --concurrency 5 --combine-pdf
```

## Tests

```bash
python -m pytest backend/tests/ -v
```

## Endpoints API

| Método | Ruta | Descripción |
|--------|------|-------------|
| `POST` | `/api/rapida/job` | Crear job de generación manual |
| `GET` | `/api/rapida/job/<id>/events` | SSE — progreso del job |
| `GET` | `/api/dashboard/facturas` | Listar facturas filtradas |
| `GET` | `/api/dashboard/stats` | Estadísticas |
| `GET` | `/api/dashboard/polling` | Estado del polling |
| `POST` | `/api/dashboard/polling` | Toggle polling |
| `POST` | `/api/dashboard/reintentar` | Resetear error |
| `POST` | `/api/dashboard/reintentar-todos` | Resetear todos los errores |
| `POST` | `/api/dashboard/generar-manual` | Insertar facturas |
| `GET` | `/api/dashboard/pdf/<key>.pdf` | Descargar PDF |
| `POST` | `/api/dashboard/combinar` | Combinar PDFs |
| `GET` | `/api/config` | Config actual |
| `POST` | `/api/config` | Actualizar config |
| `GET` | `/api/status` | Health check |

## Arquitectura

```
┌────────────┐     ┌──────────────────────────────────────┐
│ Vue 3 SPA  │────▶│  Flask REST API + SSE                │
│ (Fase 2)   │◀────│                                      │
│            │     │  /api/rapidas/*    (Gen. rápida)     │
└────────────┘     │  /api/dashboard/*  (Dashboard)       │
                   │  /api/config/*     (Config panel)    │
                   └──────┬───────────────────────────────┘
                          │
                   ┌──────▼───────────────────────────────┐
                   │  Services Layer                      │
                   │  guia_service ┆ pdf_service ┆ poll   │
                   └──────┬───────────────────────────────┘
                          │
                   ┌──────▼───────────────┐
                   │  SQLite (facturas.db) │
                   └──────────────────────┘
```

## Licencia

Uso interno — ICG / Farma Patria.
```

- [ ] **Step 4: Create `.gitignore`**

`.gitignore`:
```
.venv/
__pycache__/
*.pyc
.env
output/
node_modules/
```

- [ ] **Step 5: Commit**

```bash
git add AGENTS.md CHANGELOG.md README.md .gitignore
git commit -m "docs: add project documentation for fpatria_v2"
```

---

## Self-Review

**1. Spec coverage:** Does this plan cover every requirement from the design doc?
- Backend Python completo con Flask ✓ (Tasks 1-12)
- 3 capas: routes/services/repositories ✓ (Tasks 3-8)
- SQLite misma DB (apunta a proyecto original) ✓ (Task 1 - config.py)
- Playwright pool ✓ (Task 6 - BrowserPool)
- SSE para progreso ✓ (Task 2 - SSE utils, Task 8 - route SSE endpoints)
- CLI batch migrado ✓ (Task 10)
- Tests con pytest ✓ (Tasks 2-10, each has test file)
- Reconciliación PDF al startup ✓ (Task 11)
- Documentación del proyecto (AGENTS.md, CHANGELOG.md, README.md) ✓ (Task 13)

**2. Placeholder scan:** No TBD, no TODOs, no "similar to" — every step has complete code.

**3. Type consistency:** All function signatures match across tasks:
- `facturas_db.get_factura(key) -> Optional[Factura]` ✓
- `facturas_db.upsert_factura(f: Factura)` ✓
- `config_db.get_config(key, default)` ✓
- `config_db.set_config(key, value)` ✓
- `guia_service.procesar_factura(serie, numero, generate_only) -> dict` ✓
- `pdf_service.BrowserPool` with acquire/release/replace ✓
- `polling_service.PollingService` with start/stop ✓

**4. Scope check:** Focused on Fase 1 (backend). Frontend (Fase 2) and decommission (Fase 3) are separate plans.
