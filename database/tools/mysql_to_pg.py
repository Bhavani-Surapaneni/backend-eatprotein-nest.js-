"""
MySQL/MariaDB schema (mysqldump --no-data) -> PostgreSQL schema for EatProtein.

Architecture rules applied to every table (see database/README.md):
- one database, tables grouped in schemas by business area (SCHEMA_OF);
  table and column names unchanged, so the app works through search_path;
- ids: integer identity (BY DEFAULT, so existing ids load as they are);
- money (double/float named price, amount, charge, tax, fee...): numeric(12,2),
  exact, no float rounding; other doubles stay double precision;
- enums: varchar + CHECK; JSON text columns: jsonb;
- datetime: timestamp (values are IST wall-clock times, as the API returns them);
- "0000-00-00" sentinel dates become NULL: deleted_at is nullable;
- every foreign key column gets an index (PostgreSQL does not add one);
- `products` (a trigger-kept copy of product_nutrition in MySQL) becomes a view.

Usage: python mysql_to_pg.py schema_mysql.sql > database/postgres/001_schema.sql
"""
import re
import sys

SCHEMAS = {
    'catalog': ['product_nutrition', 'product_image', 'product_price', 'product_rating', 'product_tag', 'uom',
                'category', 'sub_category', 'brand', 'tag', 'category_tag'],
    'store': ['store', 'store_category', 'store_product', 'store_rating', 'store_tag', 'location'],
    'customer': ['user', 'user_address', 'user_wallet', 'wallet_transaction', 'fcm_auth_token', 'user_recent_view', 'deleted_users', 'user_deleted'],
    'commerce': ['user_cart', 'user_order', 'store_order', 'order_item', 'order_address', 'order_payment', 'order_log',
                 'order_rating', 'payment', 'payment_db', 'payment_fo', 'payment_store', 'payment_util'],
    'promo': ['coupons_util', 'promocode', 'user_coupon', 'user_promocode', 'new_user_coupon_usage', 'unique_code'],
    'cms': ['banner', 'banner_store', 'settings', 'app_version', 'role'],
}
VIEWS = {'products'}
SEARCH_PATH = ['catalog', 'store', 'customer', 'commerce', 'promo', 'subscription', 'nutrition', 'cms', 'public']

MONEY = re.compile(r'(price|amount|charge|charges|tax|fee|mrp|gst|roundoff|share|balance|discount|cost|paid|refund|cart_total|item_total|wallet)')
NOT_MONEY = re.compile(r'(_id$|_ids$|count|attempts|total_items|percentage|_pct$)')
# Date columns whose MySQL data uses "0000-00-00" for "not set" (found by scanning the data): nullable.
ZERO_DATE_COLUMNS = {('payment_db', 'transaction_date'), ('payment_store', 'transaction_date'),
                     ('user_cart', 'selected_date'), ('user_order', 'slot_date')}
# Enum columns whose MySQL data holds '' (lenient mode stores it for "not set"): '' stays allowed.
ENUM_ALLOWS_EMPTY = {('promocode', 'days_limit')}
JSON_COLUMNS = {'payload', 'label_values', 'provenance', 'micronutrients', 'allergens', 'additives', 'quality_tags',
                'attributes', 'todo', 'done', 'items', 'input', 'report', 'changes', 'contents', 'steps', 'warnings'}


def schema_of(table):
    if table.startswith('nutrition_'):
        return 'nutrition'
    if table.startswith('subscription'):
        return 'subscription'
    for schema, tables in SCHEMAS.items():
        if table in tables:
            return schema
    return 'public'


def q(name):
    """Quote only what PostgreSQL needs quoted (reserved words, e.g. "user")."""
    return '"%s"' % name if name in ('user', 'order', 'group', 'role', 'desc', 'limit', 'offset', 'check', 'default') else name


def qt(table):
    return '%s.%s' % (schema_of(table), q(table))


def uname(table, name):
    """Index and constraint names are unique per schema in PostgreSQL: prefix the table."""
    return (name if table in name else '%s_%s' % (table, name))[:63]


def unbacktick(text):
    return re.sub(r'`([^`]+)`', lambda m: q(m.group(1)), text)


def pg_default(default, pg_type):
    d = default.strip()
    if re.fullmatch(r"current_timestamp\(\)|current_timestamp|now\(\)", d, re.I):
        return 'CURRENT_DATE' if pg_type == 'date' else 'CURRENT_TIMESTAMP'
    if d.upper() == 'NULL':
        return 'NULL'
    if d.startswith("'0000-00-00"):
        return None
    return d


def column(table, line):
    m = re.match(r'\s*`([^`]+)` (\w+)(\(([^)]*)\))?( unsigned)?(.*?),?$', line)
    name, mtype, _, args, _, rest = m.groups()
    mtype = mtype.lower()
    rest = rest.strip()
    checks = []
    generated = re.search(r'GENERATED ALWAYS AS \((.*)\) STORED', rest)
    comment = re.search(r"COMMENT '((?:[^']|'')*)'", rest)
    default = re.search(r"DEFAULT ('(?:[^']|'')*'|[^ ,]+(\(\))?)", rest)
    not_null = 'NOT NULL' in rest
    auto = 'AUTO_INCREMENT' in rest

    if mtype in ('int', 'mediumint'):
        pg = 'integer'
    elif mtype in ('tinyint', 'smallint'):
        pg = 'smallint'
    elif mtype == 'bigint':
        pg = 'bigint'
    elif mtype in ('double', 'float'):
        pg = 'numeric(12,2)' if MONEY.search(name) and not NOT_MONEY.search(name) else 'double precision'
    elif mtype == 'decimal':
        pg = 'numeric(%s)' % args
    elif mtype in ('varchar', 'char'):
        pg = '%s(%s)' % (mtype, args)
    elif mtype in ('text', 'mediumtext', 'longtext', 'tinytext'):
        is_json = name in JSON_COLUMNS or (default and default.group(1) in ("'[]'", "'{}'"))
        pg = 'jsonb' if is_json else 'text'
    elif mtype == 'enum':
        values = re.findall(r"'((?:[^']|'')*)'", args)
        if (table, name) in ENUM_ALLOWS_EMPTY and '' not in values:
            values.append('')
        pg = 'varchar(%d)' % max(max(len(v) for v in values), 1)
        checks.append('CHECK (%s IN (%s))' % (q(name), ', '.join("'%s'" % v for v in values)))
    elif mtype == 'datetime':
        pg = 'timestamp(%s)' % args if args else 'timestamp(0)'
    elif mtype == 'timestamp':
        pg = 'timestamp(0)'
    elif mtype in ('date', 'time'):
        pg = mtype
    elif mtype in ('blob', 'longblob', 'mediumblob'):
        pg = 'bytea'
    elif mtype == 'year':
        pg = 'smallint'
    else:
        raise ValueError('%s.%s: unmapped type %s' % (table, name, mtype))

    parts = [q(name), pg]
    if auto:
        parts.append('GENERATED BY DEFAULT AS IDENTITY')
    if generated:
        expr = unbacktick(generated.group(1))
        parts.append('GENERATED ALWAYS AS (%s) STORED' % expr)
    else:
        # "0000-00-00" meant "not deleted": NULL now, so deleted_at is nullable.
        sentinel_date = pg in ('date',) or pg.startswith('timestamp')
        if not_null and not (sentinel_date and (name == 'deleted_at' or (table, name) in ZERO_DATE_COLUMNS)):
            parts.append('NOT NULL')
        if default:
            d = pg_default(default.group(1), pg)
            if d and d != 'NULL':
                if pg == 'jsonb':
                    d = d + '::jsonb'
                parts.append('DEFAULT ' + d)
    parts.extend(checks)
    col_comment = comment.group(1) if comment else None
    return ' '.join(parts), col_comment


def convert(sql):
    out = []
    indexes, comments, fk_cols, indexed, fks = [], [], [], set(), []
    tables = re.findall(r'CREATE TABLE `(\w+)` \((.*?)\n\) ENGINE=[^;]*;', sql, re.S)
    names = [t for t, _ in tables]
    out.append('-- Generated by database/tools/mysql_to_pg.py from the live MySQL schema. Do not edit by hand:')
    out.append('-- change the MySQL-to-PostgreSQL rules in the tool, or add a new migration.\n')
    out.append('CREATE EXTENSION IF NOT EXISTS pg_trgm;')
    for schema in sorted({schema_of(t) for t in names if t not in VIEWS}):
        if schema != 'public':
            out.append('CREATE SCHEMA IF NOT EXISTS %s;' % schema)
    out.append('SET search_path = %s;\n' % ', '.join(SEARCH_PATH))

    for table, body in tables:
        if table in VIEWS:
            continue
        cols, cons = [], []
        for raw in body.split('\n'):
            line = raw.rstrip().rstrip(',')
            s = line.strip()
            if not s:
                continue
            if s.startswith('`'):
                c, cm = column(table, line)
                cols.append('  ' + c)
                if cm:
                    comments.append("COMMENT ON COLUMN %s.%s IS '%s';" % (qt(table), q(re.match(r'`([^`]+)`', s).group(1)), cm))
            elif s.startswith('PRIMARY KEY'):
                pk = unbacktick(re.search(r'\((.*)\)', s).group(1))
                cons.append('  CONSTRAINT %s_pkey PRIMARY KEY (%s)' % (table, pk))
                indexed.add((table, pk.split(',')[0].strip().strip('"')))
            elif s.startswith('UNIQUE KEY'):
                name, colspec = re.match(r'UNIQUE KEY `(\w+)` \((.*)\)', s).groups()
                colspec = re.sub(r'\(\d+\)', '', unbacktick(colspec))
                cons.append('  CONSTRAINT %s UNIQUE (%s)' % (uname(table, name), colspec))
                indexed.add((table, colspec.split(',')[0].strip().strip('"')))
            elif s.startswith('KEY'):
                name, colspec = re.match(r'KEY `(\w+)` \((.*)\)', s).groups()
                colspec = re.sub(r'\(\d+\)', '', unbacktick(colspec))
                iname = uname(table, name)
                indexes.append('CREATE INDEX %s ON %s (%s);' % (iname, qt(table), colspec))
                indexed.add((table, colspec.split(',')[0].strip().strip('"')))
            elif s.startswith('CONSTRAINT') and 'FOREIGN KEY' in s:
                name, col, ref, refcol, tail = re.match(
                    r'CONSTRAINT `(\w+)` FOREIGN KEY \(`(\w+)`\) REFERENCES `(\w+)` \(`(\w+)`\)(.*)', s).groups()
                fk_cols.append((table, col))
                # Added after every table exists (tables are created in alphabetical order).
                fks.append('ALTER TABLE %s ADD CONSTRAINT %s FOREIGN KEY (%s) REFERENCES %s (%s)%s;' % (qt(table), name, q(col), qt(ref), q(refcol), tail))
            elif s.startswith('CONSTRAINT') and 'CHECK' in s:
                cons.append('  ' + unbacktick(s))
            else:
                raise ValueError('%s: unhandled line %r' % (table, s))
        out.append('CREATE TABLE %s (\n%s\n);\n' % (qt(table), ',\n'.join(cols + cons)))

    out.append('\n'.join(fks) + '\n')

    # Foreign keys need an index on the referencing column (joins, deletes).
    for table, col in fk_cols:
        if (table, col) not in indexed:
            indexes.append('CREATE INDEX idx_%s_%s ON %s (%s);' % (table, col, qt(table), q(col)))

    # Typo-tolerant name search (Telugu included) instead of LIKE '%...%'.
    if 'product_nutrition' in names:
        indexes.append('CREATE INDEX idx_product_nutrition_name_trgm ON catalog.product_nutrition USING gin (product_name gin_trgm_ops);')
        indexes.append("CREATE INDEX idx_product_nutrition_active ON catalog.product_nutrition (category_id, subcategory_id) WHERE status = 'ACTIVE' AND deleted_at IS NULL;")

    out.append('\n'.join(indexes) + '\n')
    out.append('\n'.join(comments) + '\n')
    if 'products' in names:
        out.append("""-- Was a copy of product_nutrition kept in sync by triggers; now computed live.
CREATE VIEW catalog.products AS
SELECT p.id, p.product_name, p.category_id, c.name AS category, p.subcategory_id, s.name AS subcategory,
       p.description, p.image_path, p.status, p.created_at, p.updated_at
FROM catalog.product_nutrition p
LEFT JOIN catalog.category c ON c.id = p.category_id
LEFT JOIN catalog.sub_category s ON s.id = p.subcategory_id
WHERE p.deleted_at IS NULL;
""")
    return '\n'.join(out)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    print(convert(open(sys.argv[1], encoding='utf-8').read()))
