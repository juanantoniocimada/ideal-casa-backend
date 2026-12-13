#!/usr/bin/env python3
"""Convierte una BD SQLite de Ideal Casa a un volcado SQL para MySQL.

Uso:
    python3 scripts/convert-sqlite-to-mysql.py <entrada.sqlite> <salida.sql>

Sin credenciales: lee la SQLite en modo solo lectura y genera el .sql de
carga (esquema MySQL + INSERTs) en el fichero de salida, que NO debe ir a Git.
Los conteos por tabla se imprimen al final para verificarlos contra el origen.
"""
import sqlite3
import sys


def qident(name: str) -> str:
    return "`" + name.replace("`", "``") + "`"


def sql_literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return repr(value)
    if isinstance(value, (bytes, bytearray)):
        return "0x" + bytes(value).hex()
    text = str(value)
    text = (
        text.replace("\\", "\\\\")
        .replace("'", "\\'")
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
        .replace("\0", "\\0")
        .replace("\x1a", "\\Z")
    )
    return "'" + text + "'"


def simple_default(raw):
    if raw is None:
        return None
    text = str(raw).strip()
    if text.startswith("("):
        return None  # expresión: no se porta
    upper = text.upper()
    if upper in ("CURRENT_TIMESTAMP", "CURRENT_DATE", "CURRENT_TIME"):
        return None  # solo válido en columnas temporales MySQL
    return text  # número o literal entre comillas ya escapado por SQLite


def mysql_type(sqlite_type: str, is_single_int_pk: bool, pk_or_indexed: bool) -> str:
    base = (sqlite_type or "").strip().upper() or "TEXT"
    if base == "INTEGER" and is_single_int_pk:
        return "BIGINT AUTO_INCREMENT"
    if base == "INTEGER":
        return "BIGINT"
    if base in ("REAL", "DOUBLE", "FLOAT", "NUMERIC", "DECIMAL"):
        return "DOUBLE"
    if base == "BLOB":
        return "BLOB"
    if base == "TEXT":
        # VARCHAR(191): deja los índices compuestos por debajo del límite
        # InnoDB de 3072 bytes en utf8mb4 (512 fallaba con ERROR 1071).
        # Las longitudes reales de la semilla en columnas PK/indexadas <= 19.
        return "VARCHAR(191)" if pk_or_indexed else "LONGTEXT"
    return "VARCHAR(191)"


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    src, dst = sys.argv[1], sys.argv[2]
    con = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    tables = [
        r[0]
        for r in con.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )
    ]
    out = [
        "-- Volcado MySQL generado desde SQLite (no commitear).",
        "SET NAMES utf8mb4;",
        "SET FOREIGN_KEY_CHECKS = 0;",
        "",
    ]
    summary = []
    for table in tables:
        cols = con.execute(f'PRAGMA table_info("{table}")').fetchall()
        # cols: cid, name, type, notnull, dflt_value, pk
        pk_cols = [c for c in cols if c[5] > 0]
        pk_cols.sort(key=lambda c: c[5])
        indexes = []
        indexed = set()
        for idx in con.execute(f'PRAGMA index_list("{table}")').fetchall():
            # seq, name, unique, origin, partial
            idx_name, unique = idx[1], idx[2]
            idx_cols = [r[2] for r in con.execute(f'PRAGMA index_info("{idx_name}")').fetchall()]
            indexed.update(idx_cols)
            indexes.append((idx_name, bool(unique), idx_cols))
        single_int_pk = len(pk_cols) == 1 and (pk_cols[0][2] or "").strip().upper() == "INTEGER"
        lines = []
        for _cid, name, ctype, notnull, dflt, pk in cols:
            mtype = mysql_type(ctype, single_int_pk and pk > 0, pk > 0 or name in indexed)
            line = f"  {qident(name)} {mtype}"
            if pk > 0 or notnull:
                line += " NOT NULL"
            default = simple_default(dflt)
            if default is not None and not (single_int_pk and pk > 0):
                line += f" DEFAULT {default}"
            lines.append(line)
        if pk_cols:
            lines.append("  PRIMARY KEY (" + ", ".join(qident(c[1]) for c in pk_cols) + ")")
        for idx_name, unique, idx_cols in indexes:
            keyword = "UNIQUE KEY" if unique else "KEY"
            lines.append(f"  {keyword} {qident(idx_name)} (" + ", ".join(qident(c) for c in idx_cols) + ")")
        out.append(f"DROP TABLE IF EXISTS {qident(table)};")
        out.append(f"CREATE TABLE {qident(table)} (")
        out.append(",\n".join(lines))
        out.append(") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;")
        out.append("")
        col_names = [c[1] for c in cols]
        rows = con.execute(f'SELECT * FROM "{table}"').fetchall()
        summary.append((table, len(rows)))
        col_list = ", ".join(qident(c) for c in col_names)
        for i in range(0, len(rows), 200):
            batch = rows[i : i + 200]
            values = ",\n".join("(" + ", ".join(sql_literal(v) for v in row) + ")" for row in batch)
            out.append(f"INSERT INTO {qident(table)} ({col_list}) VALUES")
            out.append(values + ";")
        if rows:
            out.append("")
    out.append("SET FOREIGN_KEY_CHECKS = 1;")
    out.append("")
    with open(dst, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out))
    for table, count in summary:
        print(f"{table}={count}")
    print(f"total_tablas={len(summary)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
